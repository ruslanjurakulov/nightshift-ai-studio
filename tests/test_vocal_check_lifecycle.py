"""S6 (Probe): the Lyria job's whole life through the creative worker with the REAL music-check client against a loopback service,
and the rule's and the decoder's edges. tests/test_vocal_check.py drives the worker with an in-process FakeMusicCheck; these tests
put the HTTP client in between, so a service answer (401, 503, 408, 500) is proven to end the job uncaptured, not just a raised
exception from a stand-in.

What would break without these tests:

* a service that refuses the worker's token, is out of memory, cut off the upload or crashed, and the song captured anyway, or the
  routed job handed to another music model (which has no instrumental check);
* a worker that restarts in the middle of the check paying Google a second time, or capturing a song nobody measured;
* a number one ulp under a threshold refused, or one ulp over the range read as a measurement;
* a 0-second, 601-second, half-frame or NaN song measured instead of refused.
"""

from __future__ import annotations

import math
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from modules import creative_adapters as ca
from modules import creative_worker as cw
from modules import model_registry as reg
from modules import vocal_check as vc
from modules import vocal_chunks as vchunks
from modules.capabilities import build_adapter
from tests.loopback_vendor import FakeVendor, Resp, cleanup_certificate
from tests.music_check_fakes import TOKEN, FakeMusicCheck, fake_library, with_check
from tests.test_creative_worker import FakeCredits, FakeQueue
from tests.test_vocal_check import KEY, LYRIA, MEASURED, MP3, NUMBERS, POST, VENDOR, Script, _answer, music_job, serve
from tools import vocal_activity as va

READY = (200, {"ready": True, "depth": 0}, 0)
ELSEWHERE = "elevenlabs-music-v1"


def tearDownModule():
    cleanup_certificate()


class LifecycleBase(unittest.TestCase):
    def setUp(self):
        self.vendor = FakeVendor()
        self.addCleanup(self.vendor.close)
        self.env = {"GEMINI_API_KEY": KEY, "GEMINI_BASE_URL": self.vendor.base_url + "/v1beta"}
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))

    def service(self, answers):
        script = Script(answers)
        httpd, url = serve(script)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return script, vc.MusicCheckClient(url, token=TOKEN, timeout_s=5.0, sleep=lambda s: None)

    def run_job(self, check, *, sync_store=None, **job):
        adapter = build_adapter("audio.google_lyria", env=self.env, session=self.vendor.session())
        if check is not None:
            with_check(adapter, check)
        ra = ca.RegistryAdapter(reg.load()[LYRIA], adapter, sync_store={} if sync_store is None else sync_store)
        before = len(self.vendor.seen("POST", POST))
        q = FakeQueue(music_job(**job))
        q.reroutes = [{"model": ELSEWHERE, "params": {"prompt": "a calm solo piano piece"}}]
        resolved = []

        def resolve(m):
            resolved.append(m)
            return ra if m == LYRIA else None

        w = cw.CreativeWorker(q, resolve, worker_id="w1", out_dir=self.tmp, credits=FakeCredits(), library=fake_library(self.tmp), enforce=True,
                              sleep=lambda s: None, heartbeat_seconds=0)
        self.assertTrue(w.run_once())
        self.assertNotIn(ELSEWHERE, resolved)          # never another model, whatever happened
        q.google_calls = len(self.vendor.seen("POST", POST)) - before
        return q

    def settlements(self, q):
        return [c for c in q.calls if c[0] == "finish"]

    def assert_released_with_one_row(self, q, code):
        self.assertEqual(self.settlements(q), [("finish", False, code)])
        self.assertIsNone(q.finished["charge"])
        self.assertEqual(q.google_calls, 1)       # Google asked once, never a second model or a retry
        self.assertEqual(len(q.costs), 1)
        self.assertEqual((q.costs[0].usd, q.costs[0].price_source), (None, cw.FAILED_CALL_PRICE_SOURCE))
        self.assertEqual(q.reroutes and q.reroutes[0]["model"], ELSEWHERE)   # the failover target was never taken


class ServiceAnswerLifecycleTests(LifecycleBase):
    """ready() -> advance submitting -> Google -> POST /check over HTTP -> settle, for an exact and a routed job."""

    MODES = ("exact", "auto")

    def test_an_instrumental_song_measured_over_http_is_captured_once(self):
        for mode in self.MODES:
            with self.subTest(mode=mode):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                script, client = self.service([READY, (200, NUMBERS, 0)])
                q = self.run_job(client, mode=mode)
                self.assertEqual(self.settlements(q), [("finish", True, None)])
                self.assertEqual([r[:2] for r in script.requests], [("GET", "/ready"), ("POST", "/check")])
                self.assertEqual(script.requests[1][2], MP3)            # the song Google made, as made

    def test_a_song_the_service_calls_sung_is_released_with_one_failed_call_row_and_never_rerouted(self):
        sung = dict(zip((vc.UMX_FIELD, vc.PANNS_FIELD, vc.UMX_RUN_FIELD), MEASURED["P3"]))
        for mode in self.MODES:
            with self.subTest(mode=mode):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                _, client = self.service([READY, (200, sung, 0)])
                q = self.run_job(client, mode=mode)
                self.assert_released_with_one_row(q, "bad_response")
                self.assertIn("heard singing", q.finished["error"])

    def test_every_service_failure_after_the_song_is_check_did_not_run_released_and_never_rerouted(self):
        answers = {
            "401 token rotated between ready and check": (401, {"code": "unauthorized"}, 0),
            "503 short of memory (not busy)": (503, {"code": "low_memory", "remedy": "free memory"}, 0),
            "408 upload deadline": (408, {"code": "upload_too_slow"}, 0),
            "500 child crashed": (500, {"code": "check_failed"}, 0),
            "200 with half the numbers": (200, {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.03}, 0),
            "200 with not JSON": (200, b"<html>ok</html>", 0),
        }
        for mode in self.MODES:
            for name, answer in answers.items():
                with self.subTest(mode=mode, answer=name):
                    self.vendor.on("POST", POST, Resp(200, _answer()))
                    _, client = self.service([READY, answer])
                    q = self.run_job(client, mode=mode)
                    self.assert_released_with_one_row(q, vc.CHECK_DID_NOT_RUN)
                    self.assertNotIn(TOKEN, q.finished["error"] or "")

    def test_a_401_from_the_token_names_the_variable_to_fix(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        _, client = self.service([READY, (401, {"code": "unauthorized"}, 0)])
        q = self.run_job(client)
        self.assertIn(vc.TOKEN_ENV, q.finished["error"])

    def test_a_service_that_refuses_at_ready_ends_the_job_before_google_for_both_modes(self):
        answers = {
            "401": (401, {"code": "unauthorized"}, 0),
            "503 low memory": (503, {"ready": False, "remedy": "the service has less than 1.5 GB free"}, 0),
            "500": (500, b"", 0),
            "200 without depth": (200, {"ready": True}, 0),
            "200 full queue": (200, {"ready": True, "depth": vc.MAX_QUEUE_DEPTH}, 0),
        }
        for mode in self.MODES:
            for name, answer in answers.items():
                with self.subTest(mode=mode, answer=name):
                    self.vendor.on("POST", POST, Resp(200, _answer()))
                    script, client = self.service([answer])
                    q = self.run_job(client, mode=mode)
                    self.assertEqual(self.settlements(q), [("finish", False, vc.MUSIC_CHECK_UNAVAILABLE)])
                    self.assertNotIn(("advance", "submitting", None), q.calls)
                    self.assertEqual(q.google_calls, 0)
                    self.assertEqual(q.costs, [])                     # nothing sent, nothing recorded
                    self.assertEqual([r[:2] for r in script.requests], [("GET", "/ready")])

    def test_a_check_with_every_signal_missing_is_did_not_run_not_a_crash_and_not_a_pass(self):
        # A client bug handing back empty Signals: None >= 0.30 would raise TypeError inside the rule; it must still end as
        # check_did_not_run with its one cost row, never as worker_error or a capture.
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(FakeMusicCheck(vc.Signals(None, None, None)), mode="auto")
        self.assert_released_with_one_row(q, vc.CHECK_DID_NOT_RUN)


class RestartLifecycleTests(LifecycleBase):
    """Lyria finishes inside submit (song, then the check): a worker that dies there has 'submitting' recorded and no task id; one
    that dies after 'submitted' left its song in a process that no longer exists."""

    def test_a_job_reclaimed_after_dying_mid_check_never_asks_google_again_and_is_never_captured(self):
        for mode in ("exact", "auto"):
            with self.subTest(mode=mode):
                check = FakeMusicCheck()
                q = self.run_job(check, mode=mode, submit_started_at="before the restart")
                self.assertEqual(q.google_calls, 0)     # Google not paid a second time
                self.assertEqual(check.sent, [])                          # nothing measured, so nothing to accept
                self.assertNotIn(True, [c[1] for c in self.settlements(q)])
                self.assertEqual(q.costs, [])

    def test_a_job_reclaimed_after_submitted_but_before_storing_fails_output_lost_without_a_verdict_or_a_second_song(self):
        for mode in ("exact", "auto"):
            with self.subTest(mode=mode):
                check = FakeMusicCheck()
                q = self.run_job(check, sync_store={}, mode=mode, provider_task_id=ca.SYNC_PREFIX + "lost-in-the-restart",
                                 submit_started_at="before the restart")
                self.assertEqual(self.settlements(q), [("finish", False, "output_lost")])
                self.assertIsNone(q.finished["charge"])
                self.assertEqual(q.google_calls, 0)
                self.assertEqual(check.sent, [])
                self.assertFalse([c for c in q.calls if c[0] == "reroute"])


class RuleEdgeTests(unittest.TestCase):
    def below(self, x):
        return math.nextafter(x, -math.inf)

    def test_one_ulp_under_each_threshold_alone_is_accepted(self):
        self.assertEqual(vc.sung_by(vc.Signals(self.below(vc.UMX_SHARE_REFUSED_AT), 0.0, 0)), [])
        self.assertEqual(vc.sung_by(vc.Signals(0.0, self.below(vc.PANNS_VOICE_MAX_REFUSED_AT), 0)), [])
        self.assertEqual(vc.sung_by(vc.Signals(0.0, 0.0, self.below(float(vc.UMX_LONGEST_RUN_REFUSED_AT_S)))), [])

    def test_exactly_at_each_threshold_over_the_wire_is_refused(self):
        for field, at in ((vc.UMX_FIELD, vc.UMX_SHARE_REFUSED_AT), (vc.PANNS_FIELD, vc.PANNS_VOICE_MAX_REFUSED_AT),
                          (vc.UMX_RUN_FIELD, float(vc.UMX_LONGEST_RUN_REFUSED_AT_S))):
            with self.subTest(field=field):
                obj = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0, vc.UMX_RUN_FIELD: 0, field: at}
                self.assertTrue(vc.refused_as_sung(False, vc.parse_signals(obj)))
                obj[field] = self.below(at)
                self.assertFalse(vc.refused_as_sung(False, vc.parse_signals(obj)))

    def test_all_three_numbers_missing_is_did_not_run(self):
        for obj in ({}, {vc.UMX_FIELD: None, vc.PANNS_FIELD: None, vc.UMX_RUN_FIELD: None}, []):
            with self.subTest(obj=obj), self.assertRaises(vc.CheckDidNotRun):
                vc.parse_signals(obj)

    def test_a_run_of_600_s_is_a_measurement_and_one_over_is_not(self):
        base = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0}
        self.assertTrue(vc.refused_as_sung(False, vc.parse_signals({**base, vc.UMX_RUN_FIELD: 600})))
        for over in (math.nextafter(600.0, math.inf), 601, -0.5, float("nan")):
            with self.subTest(run=over), self.assertRaises(vc.CheckDidNotRun):
                vc.parse_signals({**base, vc.UMX_RUN_FIELD: over})

    def test_a_share_one_ulp_over_one_or_under_zero_is_not_a_measurement(self):
        for v in (math.nextafter(1.0, math.inf), math.nextafter(0.0, -math.inf)):
            with self.subTest(v=v), self.assertRaises(vc.CheckDidNotRun):
                vc.parse_signals({vc.UMX_FIELD: v, vc.PANNS_FIELD: 0.0, vc.UMX_RUN_FIELD: 0})


class DecodeEdgeTests(unittest.TestCase):
    """tools/vocal_activity.decode with ffmpeg stubbed: what reaches the detectors is a whole song of at most 600 s."""

    RATE = 10   # a tiny rate keeps a 600 s song at 6000 samples per channel

    def setUp(self):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(d, ignore_errors=True))
        self.path = d / "song.mp3"
        self.path.write_bytes(MP3)

    def decode(self, samples: np.ndarray, channels: int):
        done = subprocess.CompletedProcess([], 0, stdout=np.asarray(samples, dtype="<f4").tobytes(), stderr=b"")
        with mock.patch.object(va, "ffmpeg_exe", return_value="ffmpeg"), \
                mock.patch.object(va.subprocess, "run", return_value=done):
            return va.decode(self.path, self.RATE, channels)

    def test_a_zero_second_song_is_refused_not_measured_as_silence(self):
        for channels in (1, 2):
            with self.subTest(channels=channels), self.assertRaises(va.MeasurementError):
                self.decode(np.zeros(0), channels)

    def test_600_s_is_measured_and_600_s_plus_one_frame_or_601_s_is_refused(self):
        for channels in (1, 2):
            with self.subTest(channels=channels):
                pcm = self.decode(np.zeros(600 * self.RATE * channels), channels)
                self.assertEqual(pcm.shape, (channels, 600 * self.RATE))
                for n in (600 * self.RATE + 1, 601 * self.RATE):
                    with self.assertRaises(va.MeasurementError):
                        self.decode(np.zeros(n * channels), channels)

    def test_stereo_is_deinterleaved_per_channel(self):
        left, right = np.arange(5, dtype=np.float32) / 10, -np.arange(5, dtype=np.float32) / 10
        pcm = self.decode(np.stack([left, right], axis=1).reshape(-1), 2)
        np.testing.assert_array_equal(pcm[0], left)
        np.testing.assert_array_equal(pcm[1], right)

    def test_a_stereo_stream_cut_mid_frame_is_refused(self):
        with self.assertRaises(va.MeasurementError):
            self.decode(np.zeros(2 * self.RATE + 1), 2)

    def test_one_nan_sample_refuses_the_song(self):
        x = np.zeros(10 * self.RATE * 2)
        x[37] = np.nan
        with self.assertRaises(va.MeasurementError):
            self.decode(x, 2)


class ChunkEdgeTests(unittest.TestCase):
    RATE = 100

    def test_mono_and_stereo_both_reconstruct_through_the_crossfade(self):
        rng = np.random.default_rng(6)
        for channels in (1, 2):
            with self.subTest(channels=channels):
                mix = rng.standard_normal((channels, 95 * self.RATE)).astype(np.float32)
                out = vchunks.chunked_separate(lambda m: m * 0.5, mix, self.RATE)
                np.testing.assert_allclose(out, mix * 0.5, atol=1e-5)

    def test_a_nan_in_one_window_of_a_long_song_fails_the_whole_song(self):
        mix = np.zeros((2, 95 * self.RATE), dtype=np.float32)
        mix[1, 70 * self.RATE] = np.nan           # only the third window sees it
        with self.assertRaises(vc.CheckDidNotRun):
            vchunks.chunked_separate(lambda m: m.copy(), mix, self.RATE)

    def test_a_flat_mix_is_refused_not_separated(self):
        with self.assertRaises(ValueError):
            vchunks.chunked_separate(lambda m: m, np.zeros(10 * self.RATE, dtype=np.float32), self.RATE)


if __name__ == "__main__":
    unittest.main()
