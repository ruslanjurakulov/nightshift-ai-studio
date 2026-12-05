"""S6: the approved Lyria vocal rule, the chunked separation, the music-check client and service, and the wiring into the adapter
and the creative worker (modules/vocal_check.py, tools/music_check_server.py). Offline: the models are stubbed (a real-model test
runs only where torch and the pinned weights are present), the service is a loopback HTTP server, Google is tests/loopback_vendor.

What would break without these tests:

* a sung song accepted because the thresholds drifted from the five measured samples (docs/MEASUREMENT.md section 10), or because
  one detector's absent number read as "no vocals";
* a vocal sitting on a 30 s seam lost between two windows of the chunked UMX, or chunking changing the numbers;
* a music check that timed out, answered 500, garbage, half the numbers, or was down, and the song delivered anyway;
* a Lyria song paid for while no music check is configured, reachable or has memory;
* a refused song CAPTURED and refunded later: it must end through the worker's failure path (finish ok=false), which releases the
  whole hold, and never through finish ok=true;
* two songs measured at once in a service sized for one, or a check started with less than 1.5 GB free;
* the per-song child process failing quietly, or its failure read as numbers.
"""

from __future__ import annotations

import base64
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import numpy as np

from modules import creative_adapters as ca
from modules import creative_worker as cw
from modules import model_registry as reg
from modules import vocal_check as vc
from modules import vocal_chunks as vchunks
from modules.capabilities import build_adapter
from modules.capabilities.base import E_BAD_RESPONSE, E_NOT_CONFIGURED, E_UNAVAILABLE, MUSIC, AdapterError, CapabilityRequest
from modules.capabilities.safe_fetch import AFTER_COMPLETION
from tests.loopback_vendor import FakeVendor, Resp, cleanup_certificate
from tests.music_check_fakes import INSTRUMENTAL, TOKEN, FakeMusicCheck, fake_library, with_check
from tests.test_creative_worker import FakeCredits, FakeQueue
from tools import music_check_server as srv
from tools import vocal_activity as va

ROOT = Path(__file__).resolve().parent.parent
KEY = "AIzaSy-test-NOT-A-REAL-KEY-0123456789abcdef"
LYRIA, VENDOR, POST = "google-lyria-3.5", "lyria-3.5", "/v1beta/interactions"
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x64" + b"\x00" * 4096
RATE = va.UMX_RATE

#: docs/MEASUREMENT.md section 10, run 46132895972: (UMX share above -10 dB, PANNs voice max, UMX longest run above -10 dB in s),
#: copied from the results.
MEASURED = {"P1": (0.849, 0.245, 34), "P2": (0.661, 0.351, 14), "P3": (0.694, 0.201, 30), "N1": (0.000, 0.032, 0),
            "N2": (0.054, 0.039, 4)}


def tearDownModule():
    cleanup_certificate()


# ── the rule ──────────────────────────────────────────────────────────────────────

class RuleTests(unittest.TestCase):
    def test_every_measured_positive_is_refused_and_both_negatives_accepted(self):
        for name, (umx, panns, run) in MEASURED.items():
            with self.subTest(name):
                self.assertEqual(vc.refused_as_sung(False, vc.Signals(umx, panns, run)), name.startswith("P"))

    def test_each_signal_alone_separates_the_five_samples(self):
        # The rule keeps both as independent signals: either one going missing must not be what lets a sung song through.
        for name, (umx, panns, run) in MEASURED.items():
            with self.subTest(name):
                self.assertEqual(umx >= vc.UMX_SHARE_REFUSED_AT, name.startswith("P"))
                self.assertEqual(panns >= vc.PANNS_VOICE_MAX_REFUSED_AT, name.startswith("P"))
                self.assertEqual(run >= vc.UMX_LONGEST_RUN_REFUSED_AT_S, name.startswith("P"))
                # The run signal alone keeps every sample where it was: N2's saxophone run of 4 s is accepted.
                self.assertEqual(bool(vc.sung_by(vc.Signals(0.0, 0.0, run))), name.startswith("P"))

    def test_the_thresholds_are_the_approved_ones(self):
        self.assertEqual((vc.UMX_STEP_DB, vc.UMX_SHARE_REFUSED_AT, vc.PANNS_VOICE_MAX_REFUSED_AT, vc.UMX_LONGEST_RUN_REFUSED_AT_S,
                          vc.MEASURED_IN_RUN), (-10.0, 0.30, 0.10, 10, "46132895972"))
        self.assertIn(vc.UMX_STEP_DB, va.THRESHOLDS_DB)

    def test_at_the_threshold_is_refused(self):
        self.assertTrue(vc.sung_by(vc.Signals(0.30, 0.0, 0)))
        self.assertTrue(vc.sung_by(vc.Signals(0.0, 0.10, 0)))
        self.assertTrue(vc.sung_by(vc.Signals(0.0, 0.0, 10)))
        self.assertFalse(vc.sung_by(vc.Signals(0.2999, 0.0999, 9)))

    def test_a_nine_second_sung_run_is_accepted_and_a_ten_second_one_refused(self):
        from tools import vocal_activity as va_  # noqa: PLC0415

        for run, refused in ((9, False), (10, True)):
            ratios = [-6.0] * run + [-57.0] * (180 - run)
            measured = {"umx_vocal_to_mix": va_.ratio_summary(ratios, 0), "panns": {"voice_max": 0.03}}
            with self.subTest(run=run):
                self.assertEqual(vc.refused_as_sung(False, vc.signals_from_measurement(measured)), refused)

    def test_a_missing_run_is_never_read_as_zero_seconds(self):
        with self.assertRaises(vc.CheckDidNotRun):
            vc.sung_by(vc.Signals(0.0, 0.0))
        self.assertTrue(vc.sung_by(vc.Signals(0.5, 0.0)))     # another signal already refuses: no need to know the run

    def test_the_text_check_still_refuses_on_its_own_and_no_numbers_is_never_a_pass(self):
        self.assertTrue(vc.refused_as_sung(True, None))
        self.assertTrue(vc.refused_as_sung(True, INSTRUMENTAL))
        with self.assertRaises(vc.CheckDidNotRun):
            vc.refused_as_sung(False, None)

    def test_an_absent_or_odd_number_is_a_check_that_did_not_run(self):
        good = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.03, vc.UMX_RUN_FIELD: 4}
        self.assertEqual(vc.parse_signals(good), vc.Signals(0.0, 0.03, 4))
        for bad in ({}, {vc.UMX_FIELD: 0.0}, {vc.PANNS_FIELD: 0.0}, {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0},
                    {**good, vc.UMX_RUN_FIELD: -1}, {**good, vc.UMX_RUN_FIELD: float("inf")}, {**good, vc.UMX_RUN_FIELD: "4"},
                    {**good, vc.UMX_RUN_FIELD: 10**9}, {**good, vc.UMX_FIELD: None}, {**good, vc.UMX_FIELD: "0"},
                    {**good, vc.PANNS_FIELD: True}, {**good, vc.PANNS_FIELD: float("nan")}, {**good, vc.UMX_FIELD: 1.5},
                    {**good, vc.UMX_FIELD: -0.1}, [0.0, 0.0], "ok", None):
            with self.subTest(bad=bad), self.assertRaises(vc.CheckDidNotRun):
                vc.parse_signals(bad)

    def test_a_song_of_pure_silence_has_no_share_and_did_not_run(self):
        silent = {"umx_vocal_to_mix": va.ratio_summary([], 120), "panns": {"voice_max": 0.0}}
        with self.assertRaises(vc.CheckDidNotRun):
            vc.signals_from_measurement(silent)


# ── chunked separation ────────────────────────────────────────────────────────────

def _band(x: np.ndarray, lo: float, hi: float) -> np.ndarray:
    spec = np.fft.rfft(x, axis=-1)
    f = np.fft.rfftfreq(x.shape[-1], 1 / RATE)
    spec[..., (f < lo) | (f > hi)] = 0
    return np.fft.irfft(spec, n=x.shape[-1], axis=-1)


def _edge_blind(sep, edge_s: float):
    """A separator that is blind for ``edge_s`` at both ends of whatever it is given: what a model with no context beyond a window
    edge does at worst."""
    def run(m):
        out = np.array(sep(m), dtype=np.float64)
        k = int(edge_s * RATE)
        out[:, :k] = 0
        out[:, -k:] = 0
        return out
    return run


def _song(seconds: float, vocal=(27.0, 33.0)) -> np.ndarray:
    t = np.arange(int(seconds * RATE)) / RATE
    bed = 0.2 * np.sin(2 * np.pi * 110 * t)                                  # the "band": low
    voice = 0.2 * np.sin(2 * np.pi * 700 * t) * ((t >= vocal[0]) & (t < vocal[1]))   # the "voice": mid, only around the seam
    y = bed + voice
    return np.stack([y, y]).astype(np.float32)


class ChunkedTests(unittest.TestCase):
    def test_the_windows_cover_the_song_and_the_last_one_holds_its_fade(self):
        size, ov = 30 * RATE, 5 * RATE
        for seconds in (1, 30, 30.5, 31, 55, 56, 179.9, 180, 600):
            n = int(seconds * RATE)
            starts = vchunks.window_starts(n, size, ov)
            with self.subTest(seconds=seconds):
                self.assertEqual(starts[0], 0)
                self.assertGreaterEqual(starts[-1] + size, n)
                for a, b in zip(starts, starts[1:]):
                    self.assertEqual(b - a, size - ov)
                if len(starts) > 1:
                    self.assertGreater(n - starts[-1], ov)

    def test_the_crossfade_weights_add_to_one_everywhere(self):
        n = int(97.3 * RATE)
        ones = np.ones((2, n), dtype=np.float32)
        out = vchunks.chunked_separate(lambda m: m, ones, RATE)
        self.assertTrue(np.allclose(out, 1.0, atol=1e-6))

    def test_chunked_equals_whole_track_for_a_separator_without_edges(self):
        # A frequency mask on each window is (nearly) local: chunked and whole must agree, to the per-second ratio.
        sep = lambda m: _band(m, 400, 2000)  # noqa: E731
        for seconds in (20.0, 61.0, 180.0):
            mix = _song(seconds, vocal=(10.0, seconds - 5))
            with self.subTest(seconds=seconds):
                whole, chunked = sep(mix), vchunks.chunked_separate(sep, mix, RATE)
                rw, _ = va.per_second_ratio_db(mix, whole, RATE)
                rc, _ = va.per_second_ratio_db(mix, chunked, RATE)
                self.assertEqual(len(rw), len(rc))
                self.assertLess(max(abs(a - b) for a, b in zip(rw, rc) if a > -60), 0.5)
                sw, sc = va.ratio_summary(rw, 0), va.ratio_summary(rc, 0)
                self.assertAlmostEqual(sw["thresholds"]["-10"]["share_above"], sc["thresholds"]["-10"]["share_above"], places=2)

    def test_a_vocal_exactly_on_the_seam_is_still_caught(self):
        # The first window ends at 30 s: the voice runs 27 to 33 s, across it. The separator is blind for 1.5 s at every window edge.
        mix = _song(60.0)
        sep = _edge_blind(lambda m: _band(m, 400, 2000), 1.5)
        stem = vchunks.chunked_separate(sep, mix, RATE)
        ratios, _ = va.per_second_ratio_db(mix, stem, RATE)
        for second in range(27, 33):
            self.assertGreater(ratios[second], vc.UMX_STEP_DB, f"second {second}")
        # ...where windows cut back to back, with no overlap, would lose it around the seam (the reason for the overlap).
        cut = np.concatenate([sep(mix[:, :30 * RATE]), sep(mix[:, 30 * RATE:])], axis=1)
        lost, _ = va.per_second_ratio_db(mix, cut, RATE)
        self.assertTrue(any(lost[s] <= vc.UMX_STEP_DB for s in (28, 29, 30, 31)))

    def test_linear_not_equal_power_so_a_seam_is_not_louder(self):
        # Two windows' estimates of the same signal, faded: the stitched stem equals the stem (an equal-power fade would lift it).
        mix = _song(70.0, vocal=(0.0, 70.0))
        stem = vchunks.chunked_separate(lambda m: m * 0.5, mix, RATE)
        self.assertTrue(np.allclose(stem, mix * 0.5, atol=1e-6))

    def test_the_overlap_must_fit_twice_in_a_window(self):
        mix = _song(70.0)
        for chunk_s, overlap_s in ((30.0, 15.0), (30.0, 5.0)):
            vchunks.chunked_separate(lambda m: m, mix, RATE, chunk_s, overlap_s)
        for chunk_s, overlap_s in ((30.0, 15.5), (30.0, 0.0), (10.0, 10.0)):
            with self.subTest(overlap_s=overlap_s), self.assertRaises(ValueError):
                vchunks.chunked_separate(lambda m: m, mix, RATE, chunk_s, overlap_s)

    def test_a_bad_window_fails_the_whole_song(self):
        mix = _song(70.0)
        calls = []

        def sep(m):
            calls.append(m.shape[1])
            out = m.copy()
            if len(calls) == 2:
                out[0, 0] = np.nan
            return out
        with self.assertRaises(vc.CheckDidNotRun):
            vchunks.chunked_separate(sep, mix, RATE)
        with self.assertRaises(vc.CheckDidNotRun):
            vchunks.chunked_separate(lambda m: m[:, :-1], mix, RATE)

    def test_the_server_measures_through_the_tool_with_chunked_umx(self):
        # tools/vocal_activity's own measure() and detectors; chunked UMX; numbers only.
        from tests.test_vocal_activity import Stub, decoder_for

        seen = []

        class Counting(Stub):
            def separate_vocals(self, m):
                seen.append(m.shape[1])
                return super().separate_vocals(m)

        out = srv.measure_file(Path("/nonexistent.mp3"), detectors=Counting(gain=1.0), decoder=decoder_for(_song(70.0)))
        self.assertEqual(seen, [30 * RATE, 30 * RATE, 20 * RATE])
        self.assertEqual(out[vc.UMX_FIELD], 1.0)
        self.assertEqual(out[vc.PANNS_FIELD], 0.8)
        self.assertEqual(out[vc.UMX_RUN_FIELD], 70)
        self.assertEqual(set(out), {vc.UMX_FIELD, vc.PANNS_FIELD, vc.UMX_RUN_FIELD, "duration_s", "peak_rss_mb", "timing_s"})


def _real_models_here() -> bool:
    cache = os.environ.get("VOCAL_MEASURE_CACHE")
    if not cache or not (Path(cache) / va.UMX_VOCALS.name).is_file():
        return False
    try:
        import openunmix  # noqa: F401
        import torch  # noqa: F401
    except Exception:
        return False
    return True


@unittest.skipUnless(_real_models_here(), "needs torch, openunmix and the pinned weights (VOCAL_MEASURE_CACHE)")
class RealModelTests(unittest.TestCase):
    """The same two properties with the real UMX-HQ vocals model: a voice-like signal on the 30 s seam, and chunked against whole.

    Chunked vs whole on the five real Lyria samples is unmeasured; it is verified on the next probe run (no audio is kept)."""

    @classmethod
    def setUpClass(cls):
        cls.det = va.load_detectors(silero=False)

    def test_a_voice_on_the_seam_reads_the_same_chunked_and_whole(self):
        bed = va.synth("tone", 60.0) * 0.3
        voice = va.synth("voicelike", 60.0)
        t = np.arange(bed.shape[1]) / RATE
        mix = (bed + voice * ((t >= 26.0) & (t < 34.0))).astype(np.float32)
        whole = self.det.separate_vocals(mix)
        chunked = vchunks.chunked_separate(self.det.separate_vocals, mix, RATE)
        rw, _ = va.per_second_ratio_db(mix, whole, RATE)
        rc, _ = va.per_second_ratio_db(mix, chunked, RATE)
        for second in range(26, 34):
            self.assertGreater(rc[second], vc.UMX_STEP_DB, f"second {second}: {rc[second]:.1f} dB")
            self.assertLess(abs(rc[second] - rw[second]), 3.0, f"second {second}")
        sw = va.ratio_summary(rw, 0)["thresholds"]["-10"]["share_above"]
        sc = va.ratio_summary(rc, 0)["thresholds"]["-10"]["share_above"]
        self.assertLess(abs(sw - sc), 0.05)


# ── the client, against a loopback service ────────────────────────────────────────

class Script:
    """What the fake service answers, one entry per request: (status, body bytes or a dict, delay seconds)."""

    def __init__(self, answers):
        self.answers = list(answers)
        self.requests = []


def serve(script: Script):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _answer(self):
            n = int(self.headers.get("Content-Length") or 0)
            script.requests.append((self.command, self.path, self.rfile.read(n) if n else b""))
            status, body, delay = script.answers.pop(0) if script.answers else (500, b"", 0)
            if delay:
                time.sleep(delay)
            data = json.dumps(body).encode() if isinstance(body, (dict, list)) else body
            try:
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                pass

        do_GET = do_POST = _answer

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, f"http://127.0.0.1:{httpd.server_address[1]}"


NUMBERS = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.032, vc.UMX_RUN_FIELD: 0, "duration_s": 180.0}


class ClientTests(unittest.TestCase):
    def client(self, answers, **kw):
        self.script = Script(answers)
        httpd, url = serve(self.script)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        kw.setdefault("timeout_s", 5.0)
        return vc.MusicCheckClient(url, token=TOKEN, sleep=lambda s: None, **kw)

    def test_the_two_numbers_come_back_and_the_song_was_sent_as_is(self):
        c = self.client([(200, NUMBERS, 0)])
        self.assertEqual(c.measure(MP3), vc.Signals(0.0, 0.032, 0))
        (method, path, body), = self.script.requests
        self.assertEqual((method, path, body), ("POST", "/check", MP3))

    def test_every_failure_is_a_check_that_did_not_run(self):
        cases = {
            "non-200": [(500, {"code": "check_failed"}, 0)],
            "memory": [(503, {"code": "insufficient_memory", "remedy": srv.LOW_MEMORY_REMEDY}, 0)],
            "malformed": [(200, b"<html>not json</html>", 0)],
            "missing field": [(200, {vc.UMX_FIELD: 0.0}, 0)],
            "null field": [(200, {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: None}, 0)],
            "a redirect": [(302, b"", 0)],
        }
        for name, answers in cases.items():
            with self.subTest(name), self.assertRaises(vc.CheckDidNotRun):
                self.client(answers).measure(MP3)

    def test_the_memory_refusal_names_its_remedy(self):
        with self.assertRaises(vc.CheckDidNotRun) as cm:
            self.client([(503, {"code": "insufficient_memory", "remedy": srv.LOW_MEMORY_REMEDY}, 0)]).measure(MP3)
        self.assertIn("1.5 GB free", str(cm.exception))

    def test_a_check_slower_than_the_timeout_did_not_run(self):
        c = self.client([(200, NUMBERS, 2.0)], timeout_s=0.5)
        t = time.monotonic()
        with self.assertRaises(vc.CheckDidNotRun) as cm:
            c.measure(MP3)
        self.assertLess(time.monotonic() - t, 1.8)
        self.assertIn("did not answer within", str(cm.exception))

    def test_a_service_that_is_down_did_not_run(self):
        httpd, url = serve(Script([]))
        httpd.shutdown()
        httpd.server_close()
        with self.assertRaises(vc.CheckDidNotRun):
            vc.MusicCheckClient(url, token=TOKEN, timeout_s=2.0).measure(MP3)
        with self.assertRaises(vc.MusicCheckNotReady):
            vc.MusicCheckClient(url, token=TOKEN, timeout_s=2.0).ready()

    def test_busy_is_asked_again_within_the_timeout_and_never_after_it(self):
        busy = (503, {"code": "busy"}, 0)
        self.assertEqual(self.client([busy, busy, (200, NUMBERS, 0)]).measure(MP3), vc.Signals(0.0, 0.032, 0))
        self.assertEqual(len(self.script.requests), 3)
        # Time passes the deadline once the second "busy" has been asked for: no third request.
        c = self.client([busy] * 10, timeout_s=30.0, clock=lambda: 0.0 if len(self.script.requests) < 2 else 99.0)
        with self.assertRaises(vc.CheckDidNotRun):
            c.measure(MP3)
        self.assertEqual(len(self.script.requests), 2)

    def test_ready_reads_the_service_and_names_the_remedy(self):
        self.client([(200, {"ready": True, "busy": True, "depth": 1}, 0)]).ready()
        with self.assertRaises(vc.MusicCheckNotReady) as cm:
            self.client([(503, {"ready": False, "code": "insufficient_memory", "remedy": srv.LOW_MEMORY_REMEDY}, 0)]).ready()
        self.assertIn("1.5 GB free", str(cm.exception))
        for answer in ((200, {"ready": "yes", "depth": 0}, 0), (200, b"ok", 0), (500, b"", 0),
                       # L1: no depth reported is not "empty", and a queue of two is full.
                       (200, {"ready": True}, 0), (200, {"ready": True, "depth": "0"}, 0), (200, {"ready": True, "depth": True}, 0),
                       (200, {"ready": True, "depth": vc.MAX_QUEUE_DEPTH}, 0)):
            with self.subTest(answer=answer), self.assertRaises(vc.MusicCheckNotReady):
                self.client([answer]).ready()

    def test_the_env(self):
        self.assertIsNone(vc.MusicCheckClient.from_env({}))
        self.assertIsNone(vc.MusicCheckClient.from_env({vc.TOKEN_ENV: TOKEN}))
        c = vc.MusicCheckClient.from_env({vc.URL_ENV: "http://music-check:8765/", vc.TOKEN_ENV: TOKEN})
        self.assertEqual((c.url, c.timeout_s), ("http://music-check:8765", vc.DEFAULT_TIMEOUT_S))
        self.assertGreaterEqual(vc.DEFAULT_TIMEOUT_S, 4 * 180)
        self.assertEqual(vc.MusicCheckClient.from_env({vc.URL_ENV: "http://x:1", vc.TOKEN_ENV: TOKEN,
                                                       vc.TIMEOUT_ENV: "120"}).timeout_s, 120.0)
        ok = {vc.TOKEN_ENV: TOKEN}
        for bad in ({vc.URL_ENV: "ftp://x", **ok}, {vc.URL_ENV: "http://u:p@x:1", **ok}, {vc.URL_ENV: "http://x:1/?a=1", **ok},
                    {vc.URL_ENV: "http://x:1", vc.TIMEOUT_ENV: "soon", **ok}, {vc.URL_ENV: "http://x:1", vc.TIMEOUT_ENV: "1", **ok},
                    {vc.URL_ENV: "http://x:1", vc.TIMEOUT_ENV: "nan", **ok}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                vc.MusicCheckClient.from_env(bad)

    def test_a_url_without_its_token_is_misconfigured_and_says_only_the_variable(self):
        # A URL set without NIGHTSHIFT_MUSIC_CHECK_TOKEN (or with one too short, or with characters a header would mangle) is a
        # configuration error, not "not configured"; its message names the variable and never the value or its length.
        for value in (None, "", "   ", "short-but-real-0123", TOKEN + " x", TOKEN + "\u00e9"):
            env = {vc.URL_ENV: "http://music-check:8765"}
            if value is not None:
                env[vc.TOKEN_ENV] = value
            with self.subTest(value=value), self.assertRaises(ValueError) as cm:
                vc.MusicCheckClient.from_env(env)
            msg = str(cm.exception)
            self.assertIn(vc.TOKEN_ENV, msg)
            if value and value.strip():
                self.assertNotIn(value.strip(), msg)
                self.assertNotIn(value.strip()[:6], msg)
                self.assertNotIn(str(len(value.strip())), msg)

    def test_the_token_rides_on_the_clients_own_session_and_never_in_a_message(self):
        seen = []

        class Recorder(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _answer(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                seen.append(self.headers.get("Authorization"))
                self.send_response(401)
                data = b'{"code": "unauthorized"}'
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = _answer

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        client = vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN, timeout_s=5.0)
        with self.assertLogs(level="DEBUG") as logs:
            import logging

            logging.getLogger("music-check-test").debug("marker")
            with self.assertRaises(vc.MusicCheckNotReady) as ready:
                client.ready()
            with self.assertRaises(vc.CheckDidNotRun) as check:
                client.measure(MP3)
        self.assertEqual(seen, [vc.auth_header(TOKEN)] * 2)
        for text in (str(ready.exception), str(check.exception), "\n".join(logs.output)):
            self.assertNotIn(TOKEN, text)
            self.assertNotIn(TOKEN[:8], text)
        self.assertIn(vc.TOKEN_ENV, str(ready.exception))
        # Only this client's session carries it: a fresh requests session has no such header.
        import requests

        self.assertNotIn("Authorization", requests.Session().headers)

    def test_ready_names_its_own_budget_not_the_checks(self):
        c = self.client([(200, {"ready": True, "depth": 0}, 0)], timeout_s=900.0,
                        clock=iter([0.0] + [100.0] * 10).__next__)
        with self.assertRaises(vc.MusicCheckNotReady) as cm:
            c.ready()
        self.assertIn(f"{vc.READY_BUDGET_S:g} s", str(cm.exception))
        self.assertNotIn("900", str(cm.exception))


# ── the adapter ───────────────────────────────────────────────────────────────────

def _answer(text="[Instrumental]") -> dict:
    return {"id": "v1_lyria-1", "status": "completed", "model": VENDOR,
            "steps": [{"type": "model_output", "content": [{"type": "text", "text": text},
                                                           {"type": "audio", "mime_type": "audio/mpeg",
                                                            "data": base64.b64encode(MP3).decode()}]}]}


def music(**kw) -> CapabilityRequest:
    return CapabilityRequest(**{**dict(capability=MUSIC, prompt="a calm solo piano piece"), **kw})


class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.vendor = FakeVendor()
        self.addCleanup(self.vendor.close)
        self.env = {"GEMINI_API_KEY": KEY, "GEMINI_BASE_URL": self.vendor.base_url + "/v1beta"}

    def lyria(self, check=None, env=None):
        a = build_adapter("audio.google_lyria", env=env or self.env, session=self.vendor.session())
        return with_check(a, check) if check is not False else a

    def test_an_instrumental_song_is_measured_and_delivered(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        check = FakeMusicCheck()
        (out,) = self.lyria(check).submit(music(), VENDOR).outputs
        self.assertEqual(out.data, MP3)
        self.assertEqual(check.sent, [MP3])

    def test_a_song_the_audio_calls_sung_is_refused_after_completion_and_never_moved(self):
        for name, (umx, panns, run) in MEASURED.items():
            if not name.startswith("P"):
                continue
            with self.subTest(name):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                with self.assertRaises(AdapterError) as cm:
                    self.lyria(FakeMusicCheck(vc.Signals(umx, panns, run))).submit(music(), VENDOR)
                e = cm.exception
                self.assertEqual(e.code, E_BAD_RESPONSE)
                self.assertTrue(e.message.startswith(AFTER_COMPLETION))
                self.assertIn("heard singing", e.message)
                self.assertFalse(e.not_accepted)

    def test_a_check_that_did_not_run_refuses_with_its_own_code(self):
        for err in (vc.CheckDidNotRun("the music check answered HTTP 500"), RuntimeError("client bug")):
            with self.subTest(err=type(err).__name__):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                with self.assertRaises(AdapterError) as cm:
                    self.lyria(FakeMusicCheck(error=err)).submit(music(), VENDOR)
                e = cm.exception
                self.assertEqual(e.code, vc.CHECK_DID_NOT_RUN)
                self.assertTrue(e.message.startswith(AFTER_COMPLETION))
                self.assertFalse(e.not_accepted)
                self.assertFalse(e.retryable)

    def test_no_url_refuses_before_anything_is_sent(self):
        a = self.lyria(check=False)
        with self.assertRaises(AdapterError) as cm:
            a.submit(music(), VENDOR)
        self.assertEqual(cm.exception.code, E_NOT_CONFIGURED)
        self.assertFalse(cm.exception.not_accepted)            # never a failover to a model without the check
        self.assertIn(vc.URL_ENV, cm.exception.message)
        self.assertEqual(self.vendor.seen("POST", POST), [])
        with self.assertRaises(AdapterError) as cm:
            a.ready(music())
        self.assertEqual((cm.exception.code, cm.exception.not_accepted), (vc.MUSIC_CHECK_UNAVAILABLE, False))
        self.assertIn(vc.URL_ENV, cm.exception.message)

    def test_a_url_without_its_token_refuses_before_anything_is_sent_and_never_fails_over(self):
        a = self.lyria(check=False, env={**self.env, vc.URL_ENV: "http://127.0.0.1:9"})
        with self.assertRaises(AdapterError) as cm:
            a.ready(music())
        self.assertEqual((cm.exception.code, cm.exception.not_accepted), (vc.MUSIC_CHECK_UNAVAILABLE, False))
        self.assertIn(vc.TOKEN_ENV, cm.exception.message)
        with self.assertRaises(AdapterError) as cm:
            a.submit(music(), VENDOR)
        self.assertEqual((cm.exception.code, cm.exception.not_accepted), (E_NOT_CONFIGURED, False))
        self.assertEqual(self.vendor.seen("POST", POST), [])

    def test_ready_refuses_an_unreachable_or_short_service_before_anything_is_sent(self):
        with self.assertRaises(AdapterError) as cm:
            self.lyria(FakeMusicCheck(not_ready=srv.LOW_MEMORY_REMEDY)).ready(music())
        self.assertEqual((cm.exception.code, cm.exception.not_accepted), (vc.MUSIC_CHECK_UNAVAILABLE, False))
        self.assertIn("1.5 GB free", cm.exception.message)
        self.lyria(FakeMusicCheck()).ready(music())

    def test_the_audio_rule_is_the_one_implementation_with_the_run_signal(self):
        # N2: a song only the longest-run signal calls sung is refused by the adapter too.
        self.vendor.on("POST", POST, Resp(200, _answer()))
        with self.assertRaises(AdapterError) as cm:
            self.lyria(FakeMusicCheck(vc.Signals(0.05, 0.03, 15))).submit(music(), VENDOR)
        self.assertEqual(cm.exception.code, E_BAD_RESPONSE)
        self.assertIn("longest run", cm.exception.message)
        # ...and a stand-in that reports no run is a check that did not run, never a pass.
        self.vendor.on("POST", POST, Resp(200, _answer()))
        with self.assertRaises(AdapterError) as cm:
            self.lyria(FakeMusicCheck(vc.Signals(0.0, 0.03))).submit(music(), VENDOR)
        self.assertEqual(cm.exception.code, vc.CHECK_DID_NOT_RUN)

    def test_the_text_check_still_runs_first(self):
        self.vendor.on("POST", POST, Resp(200, _answer(text="[Verse]\nHello my love, sing with me")))
        check = FakeMusicCheck()
        with self.assertRaises(AdapterError) as cm:
            self.lyria(check).submit(music(), VENDOR)
        self.assertIn("returned singing", cm.exception.message)
        self.assertEqual(check.sent, [])

    def test_the_adapter_does_not_load_the_detectors(self):
        import ast

        for f in (ROOT / "modules" / "vocal_check.py", ROOT / "modules" / "capabilities" / "google_interactions.py",
                  ROOT / "modules" / "creative_worker.py", ROOT / "modules" / "creative_adapters.py"):
            names = set()
            for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"))):
                if isinstance(node, ast.Import):
                    names |= {a.name for a in node.names}
                elif isinstance(node, ast.ImportFrom):
                    names.add(node.module or "")
            for heavy in ("numpy", "torch", "openunmix", "modules.vocal_chunks", "tools.vocal_activity", "tools.vendor_panns"):
                self.assertFalse(any(n == heavy or n.startswith(heavy + ".") for n in names), f"{f.name} imports {heavy}")


# ── the worker: money ─────────────────────────────────────────────────────────────

JOB = "0f0e0d0c-0b0a-4000-8000-0000000000a6"
ORG = "11111111-2222-3333-4444-555555555555"


def music_job(**over):
    j = {"id": JOB, "org_id": ORG, "capability": "music", "mode": "exact", "payer": "credits",
         "requested_model": LYRIA, "routed_model": LYRIA, "params": {"prompt": "a calm solo piano piece"},
         "status": "running", "provider_task_id": None, "credit_ref": f"cj:{JOB}", "quoted_credits": 6}
    j.update(over)
    return j


class WorkerMoneyTests(unittest.TestCase):
    """S2's constraint: a refused song ends through finish(ok=false) (0126's finish_creative_job, whose failure branch is
    creative_end_locked -> release of the whole hold), never through finish(ok=true), which captures."""

    def setUp(self):
        self.vendor = FakeVendor()
        self.addCleanup(self.vendor.close)
        self.env = {"GEMINI_API_KEY": KEY, "GEMINI_BASE_URL": self.vendor.base_url + "/v1beta"}
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))

    def run_job(self, check, **job):
        adapter = build_adapter("audio.google_lyria", env=self.env, session=self.vendor.session())
        if check is not None:
            with_check(adapter, check)
        ra = ca.RegistryAdapter(reg.load()[LYRIA], adapter, sync_store={})
        q = FakeQueue(music_job(**job))
        # A routed job has somewhere to go if anything asks: the tests below prove nothing does.
        q.reroutes = [{"model": "elevenlabs-music-v1", "params": {"prompt": "a calm solo piano piece"}}]
        w = cw.CreativeWorker(q, lambda m: ra if m == LYRIA else None, worker_id="w1", out_dir=self.tmp,
                              credits=FakeCredits(), library=fake_library(self.tmp), enforce=True, sleep=lambda s: None, heartbeat_seconds=0)
        self.assertTrue(w.run_once())
        return q

    def settlements(self, q):
        return [c for c in q.calls if c[0] == "finish"]

    def test_a_sung_song_ends_failed_and_is_never_captured(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(FakeMusicCheck(vc.Signals(*MEASURED["P2"])))
        self.assertEqual(self.settlements(q), [("finish", False, "bad_response")])
        self.assertIsNone(q.finished["charge"])
        self.assertIn("heard singing", q.finished["error"])
        self.assertEqual(len(self.vendor.seen("POST", POST)), 1)          # one song made, no second model asked
        self.assertNotIn(("advance", "processing", None), q.calls)       # nothing was stored as a result

    def test_a_refused_song_still_records_what_the_platform_may_have_paid(self):
        # Lens M3: Google made the song, so the call gets its one cost row (a failed_call, no USD), sung or unchecked.
        for check in (FakeMusicCheck(vc.Signals(*MEASURED["P1"])), FakeMusicCheck(error=vc.CheckDidNotRun("HTTP 500"))):
            with self.subTest(check=check.signals):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                q = self.run_job(check)
                self.assertEqual(len(q.costs), 1)
                (usage,) = q.costs
                self.assertEqual((usage.provider, usage.vendor_model, usage.usd, usage.price_source),
                                 ("google", VENDOR, None, cw.FAILED_CALL_PRICE_SOURCE))
        q = self.run_job(None)                                           # nothing sent: no row
        self.assertEqual(q.costs, [])

    def test_the_worker_and_safe_fetch_agree_on_the_after_completion_note(self):
        self.assertTrue(AFTER_COMPLETION.startswith(cw._AFTER_COMPLETION))

    def test_a_check_that_did_not_run_ends_failed_and_is_never_captured(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(FakeMusicCheck(error=vc.CheckDidNotRun("the music check did not answer within 900 s")))
        self.assertEqual(self.settlements(q), [("finish", False, vc.CHECK_DID_NOT_RUN)])
        self.assertIsNone(q.finished["charge"])

    def test_an_instrumental_song_is_the_only_one_that_reaches_finish_ok(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(FakeMusicCheck())
        self.assertEqual(self.settlements(q), [("finish", True, None)])

    def test_no_url_ends_the_job_before_submitting_and_google_is_never_asked(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(None)
        self.assertEqual(self.settlements(q), [("finish", False, vc.MUSIC_CHECK_UNAVAILABLE)])
        self.assertNotIn(("advance", "submitting", None), q.calls)
        self.assertEqual(self.vendor.seen("POST", POST), [])
        self.assertIn(vc.URL_ENV, q.finished["error"])

    def test_a_service_short_of_memory_ends_the_job_before_submitting(self):
        self.vendor.on("POST", POST, Resp(200, _answer()))
        q = self.run_job(FakeMusicCheck(not_ready=srv.LOW_MEMORY_REMEDY))
        self.assertEqual(self.settlements(q), [("finish", False, vc.MUSIC_CHECK_UNAVAILABLE)])
        self.assertNotIn(("advance", "submitting", None), q.calls)
        self.assertEqual(self.vendor.seen("POST", POST), [])
        self.assertIn("1.5 GB free", q.finished["error"])

    def test_a_routed_job_is_never_moved_after_a_ready_refusal(self):
        # Lens M1: only Lyria carries the instrumental check, so a job its check cannot take ends; it is not handed to another
        # music model by the database's failover.
        for check in (None, FakeMusicCheck(not_ready=srv.LOW_MEMORY_REMEDY),
                      FakeMusicCheck(not_ready="the music check already has 2 songs in flight or waiting")):
            with self.subTest(check=getattr(check, "not_ready", "no url")):
                self.vendor.on("POST", POST, Resp(200, _answer()))
                q = self.run_job(check, mode="auto")
                self.assertFalse([c for c in q.calls if c[0] == "reroute"], q.calls)
                self.assertEqual(self.settlements(q), [("finish", False, vc.MUSIC_CHECK_UNAVAILABLE)])
                self.assertEqual(self.vendor.seen("POST", POST), [])


# ── the service ───────────────────────────────────────────────────────────────────

class ServiceTests(unittest.TestCase):
    def test_the_lock_serialises_two_checks(self):
        gate, started = threading.Event(), threading.Event()
        live, peak = [0], [0]

        def run(path):
            live[0] += 1
            peak[0] = max(peak[0], live[0])
            started.set()
            gate.wait(5)
            live[0] -= 1
            return dict(NUMBERS)

        checker = srv.Checker(run=run, memory=lambda: None)
        first = threading.Thread(target=checker.check, args=(MP3,))
        first.start()
        self.assertTrue(started.wait(5))
        with self.assertRaises(srv.Refused) as cm:
            checker.check(MP3)
        self.assertEqual((cm.exception.status, cm.exception.code), (503, "busy"))
        self.assertIsNone(checker.ready())          # busy is ready: the next song waits its turn
        gate.set()
        first.join(5)
        self.assertEqual(checker.check(MP3), NUMBERS)
        self.assertEqual(peak[0], 1)

    def test_two_clients_at_once_over_http_both_get_numbers_one_at_a_time(self):
        live, peak = [0], [0]
        lock = threading.Lock()

        def run(path):
            with lock:
                live[0] += 1
                peak[0] = max(peak[0], live[0])
            time.sleep(0.3)
            with lock:
                live[0] -= 1
            return dict(NUMBERS)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(srv.Checker(run=run, memory=lambda: None), token=TOKEN))
        httpd.daemon_threads = True
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        url = f"http://127.0.0.1:{httpd.server_address[1]}"
        results = []

        def one():
            results.append(vc.MusicCheckClient(url, token=TOKEN, timeout_s=10.0, sleep=lambda s: time.sleep(0.05)).measure(MP3))

        threads = [threading.Thread(target=one) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(10)
        self.assertEqual(results, [vc.Signals(0.0, 0.032, 0)] * 2)
        self.assertEqual(peak[0], 1)

    def test_input_is_bounded_and_sniffed(self):
        checker = srv.Checker(run=lambda p: self.fail("measured"), memory=lambda: None)
        for body, code in ((b"", "empty"), (b"<html>" + b"x" * 64, "not_audio"), (b"\x89PNG" + b"x" * 64, "not_audio"),
                           (b"ID3" + b"x" * (srv.MAX_BYTES), "too_large")):
            with self.subTest(code=code), self.assertRaises(srv.Refused) as cm:
                checker.check(body)
            self.assertEqual(cm.exception.code, code)
        self.assertEqual(srv.sniff(b"RIFF\x00\x00\x00\x00WAVEfmt "), ".wav")
        self.assertEqual(srv.sniff(MP3[:16]), ".mp3")
        self.assertEqual(srv.sniff(b"\xff\xfb\x90\x64"), ".mp3")

    def test_an_oversized_body_is_refused_without_being_read(self):
        import http.client

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(srv.Checker(run=lambda p: {}, memory=lambda: None), token=TOKEN))
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        conn = http.client.HTTPConnection("127.0.0.1", httpd.server_address[1], timeout=5)
        conn.putrequest("POST", "/check")
        conn.putheader("Authorization", vc.auth_header(TOKEN))
        conn.putheader("Content-Length", str(srv.MAX_BYTES + 1))
        conn.endheaders()
        r = conn.getresponse()
        self.assertEqual((r.status, json.loads(r.read())["code"]), (413, "too_large"))

    def test_the_memory_precheck_refuses_under_one_and_a_half_gigabytes(self):
        checker = srv.Checker(run=lambda p: self.fail("measured"),
                              memory=lambda: srv.memory_refusal(lambda: srv.MIN_FREE_BYTES - 1))
        with self.assertRaises(srv.Refused) as cm:
            checker.check(MP3)
        self.assertEqual((cm.exception.status, cm.exception.code, cm.exception.remedy),
                         (503, "insufficient_memory", "the music check needs 1.5 GB free on the worker"))
        self.assertIsNotNone(checker.ready())
        self.assertIsNone(srv.memory_refusal(lambda: srv.MIN_FREE_BYTES))
        self.assertEqual(srv.memory_refusal(lambda: None).code, "insufficient_memory")   # unreadable is not "enough"

    def test_the_bind_address_must_be_internal(self):
        for ok in ("127.0.0.1", "::1", "10.1.2.3", "172.18.0.4", "192.168.1.9", "localhost"):
            self.assertEqual(srv.internal_bind(ok), ok)
        for bad in ("0.0.0.0", "::", "8.8.8.8", "169.254.1.1"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                srv.internal_bind(bad)


GIB = 1 << 30


class CgroupTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.meminfo = self.root / "meminfo"
        self.meminfo.write_text(f"MemTotal: {16 * GIB // 1024} kB\nMemAvailable: {12 * GIB // 1024} kB\n")

    def write(self, rel, text):
        p = self.root / "cg" / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def free(self, self_cgroup=None):
        # The process's own cgroup line: v2 at the namespace's root, unless a test says otherwise. A tree with only v1 files gets
        # a v1 memory line.
        if self_cgroup is None:
            self_cgroup = "4:memory:/\n0::/\n" if (self.root / "cg" / "memory").is_dir() else "0::/\n"
        own = self.root / "self_cgroup"
        own.write_text(self_cgroup)
        return srv.free_memory_bytes(self.root / "cg", self.meminfo, own)

    def test_v2_is_max_minus_current_less_inactive_cache(self):
        self.write("memory.max", str(2 * GIB))
        self.write("memory.current", str(GIB))
        self.write("memory.stat", "anon 1\ninactive_file 0\n")
        self.assertEqual(self.free(), GIB)
        self.assertIsNotNone(srv.memory_refusal(self.free))
        self.write("memory.stat", f"anon 1\ninactive_file {GIB // 2}\n")
        self.assertEqual(self.free(), GIB + GIB // 2)
        self.assertIsNone(srv.memory_refusal(self.free))

    def test_v2_without_a_limit_is_the_hosts_available_memory(self):
        self.write("memory.max", "max\n")
        self.write("memory.current", str(GIB))
        self.assertEqual(self.free(), 12 * GIB)

    def test_v1_fallback(self):
        self.write("memory/memory.limit_in_bytes", str(3 * GIB))
        self.write("memory/memory.usage_in_bytes", str(2 * GIB))
        self.write("memory/memory.stat", "cache 5\ntotal_inactive_file 0\n")
        self.assertEqual(self.free(), GIB)
        self.assertIsNotNone(srv.memory_refusal(self.free))
        self.write("memory/memory.limit_in_bytes", "9223372036854771712")
        self.assertEqual(self.free(), 12 * GIB)

    def test_the_host_caps_a_generous_cgroup(self):
        self.meminfo.write_text(f"MemAvailable: {GIB // 1024} kB\n")
        self.write("memory.max", str(8 * GIB))
        self.write("memory.current", "0")
        self.assertEqual(self.free(), GIB)

    def test_a_parent_slice_limit_binds_a_child_without_one(self):
        self.write("memory.stat", "anon 1\n")
        self.write("work.slice/memory.max", str(2 * GIB))
        self.write("work.slice/memory.current", str(int(1.9 * GIB)))
        self.write("work.slice/check.scope/memory.max", "max")
        self.write("work.slice/check.scope/memory.current", str(GIB))
        free = self.free("0::/work.slice/check.scope\n")
        self.assertLess(free, GIB // 5)
        self.assertIsNotNone(srv.memory_refusal(lambda: free))

    def test_a_host_path_outside_the_namespace_lands_on_the_containers_own_cgroup(self):
        # Docker on v1 without a cgroup namespace: /proc/self/cgroup names /docker/<id>, the mount shows only the container's
        # own cgroup at its root.
        self.write("memory/memory.limit_in_bytes", str(2 * GIB))
        self.write("memory/memory.usage_in_bytes", str(int(1.8 * GIB)))
        free = self.free("9:memory:/docker/0123abcd\n")
        self.assertIsNotNone(srv.memory_refusal(lambda: free))

    def test_no_own_cgroup_line_is_unknown_and_refused(self):
        self.write("memory.max", str(8 * GIB))
        self.write("memory.current", "0")
        self.assertIsNone(self.free("1:name=systemd:/\n"))
        missing = self.root / "nothing"
        self.assertIsNone(srv.free_memory_bytes(self.root / "cg", self.meminfo, missing))

    def test_an_unreadable_cgroup_is_refused(self):
        self.write("memory.max", "garbage")
        self.write("memory.current", str(GIB))
        self.assertIsNone(self.free())
        self.assertIsNotNone(srv.memory_refusal(self.free))


class ChildTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))
        self.song = self.tmp / "song.mp3"
        self.song.write_bytes(MP3)

    def run_with(self, code, timeout_s=20.0):
        return srv.run_child(self.song, timeout_s=timeout_s, command=lambda p: [sys.executable, "-c", code, str(p)])

    def test_the_child_returns_numbers(self):
        out = self.run_with(f"import json; print(json.dumps({json.dumps(NUMBERS)}))")
        self.assertEqual(vc.parse_signals(out), vc.Signals(0.0, 0.032, 0))

    def test_a_failing_child_is_a_failure_and_its_reason_stays_in_the_services_log(self):
        # BR-S6V-11: the child's words can name the weights cache (a path on the server); they go to the service's own stderr,
        # and the caller gets the fixed vocabulary only.
        code = ("import json, sys; print(json.dumps({'error': 'MeasurementError', 'detail': "
                "'vocals-b62c91ce.pth: delete /home/x/.cache/nightshift-vocal-measure and fetch again'}), "
                "file=sys.stderr); sys.exit(1)")
        with mock.patch("sys.stderr", io.StringIO()) as err, self.assertRaises(srv.Refused) as cm:
            self.run_with(code)
        self.assertEqual((cm.exception.code, cm.exception.remedy), ("check_failed", srv.CHECK_FAILED_REMEDY))
        self.assertNotIn("/home/x", cm.exception.remedy)
        self.assertIn("/home/x/.cache", err.getvalue())
        self.assertIn('"exit": 1', err.getvalue())

    def test_a_child_that_answers_half_the_numbers_or_hangs_is_a_failure(self):
        with self.assertRaises(srv.Refused):
            self.run_with(f"import json; print(json.dumps({{'{vc.UMX_FIELD}': 0.0}}))")
        with self.assertRaises(srv.Refused):
            self.run_with("print('hello')")
        with self.assertRaises(srv.Refused) as cm:
            self.run_with("import time; time.sleep(30)", timeout_s=0.5)
        self.assertIn("did not finish", cm.exception.remedy)

    def test_the_real_child_entrypoint_propagates_a_measurement_failure(self):
        # The server's own --child, on a file the decoder cannot read (or without torch here): exit 1 and a reason, never numbers.
        bad = self.tmp / "song.wav"
        bad.write_bytes(b"RIFF\x00\x00\x00\x00WAVE" + b"\x00" * 64)
        # A cache whose files do not match their pins: refused without a download, wherever torch is installed.
        cache = self.tmp / "cache"
        cache.mkdir()
        for pin in (va.UMX_VOCALS, va.PANNS_CNN14, va.PANNS_LABELS):
            (cache / pin.name).write_bytes(b"not the pinned file")
        env = {**os.environ, "VOCAL_MEASURE_CACHE": str(cache)}
        with mock.patch("sys.stderr", io.StringIO()) as err, self.assertRaises(srv.Refused) as cm:
            srv.run_child(bad, timeout_s=120.0, env=env)
        self.assertEqual((cm.exception.code, cm.exception.remedy), ("check_failed", srv.CHECK_FAILED_REMEDY))
        self.assertIn('"exit": 1', err.getvalue())


class ImportTests(unittest.TestCase):
    def test_the_product_imports_without_numpy_or_torch(self):
        # The security workflow's environment has no numpy: every capability import reaches the Lyria adapter, so the rule and
        # the client must not need it (the chunked separation is modules/vocal_chunks.py, the service's only).
        import subprocess

        code = ("import sys; sys.modules['numpy'] = None; sys.modules['torch'] = None; "
                "import modules.capabilities, modules.vocal_check, modules.creative_adapters, modules.creative_worker; "
                "import modules.capabilities.google_interactions as g; print(g.vocal_check.MAX_QUEUE_DEPTH)")
        proc = subprocess.run([sys.executable, "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=120)
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:])
        self.assertEqual(proc.stdout.strip(), str(vc.MAX_QUEUE_DEPTH))


class AdmissionTests(unittest.TestCase):
    """L1: /ready reports how many songs are in flight or waiting, and the worker does not pay for a song behind a full queue."""

    def test_depth_counts_in_flight_and_recent_waiters_once_each(self):
        now = [0.0]
        c = srv.Checker(run=lambda p: dict(NUMBERS), memory=lambda: None, clock=lambda: now[0])
        self.assertEqual(c.depth(), 0)
        c.begin("a")
        c.note_waiting("b")
        c.note_waiting("b")                       # one song asking twice is one song
        self.assertEqual(c.depth(), 2)
        c.end("a", waiting=False)
        self.assertEqual(c.depth(), 1)
        now[0] = srv.WAITING_TTL_S + 1            # a waiter that stopped asking is no longer counted
        self.assertEqual(c.depth(), 0)
        c.begin("c")
        c.end("c", waiting=True)                  # answered busy: waiting now
        self.assertEqual(c.depth(), 1)

    def test_ready_over_http_reports_the_depth_and_the_client_refuses_a_full_queue(self):
        checker = srv.Checker(run=lambda p: dict(NUMBERS), memory=lambda: None)
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(checker, token=TOKEN))
        httpd.daemon_threads = True
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        client = vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN, timeout_s=5.0)
        client.ready()
        checker.note_waiting("x")
        client.ready()                            # one waiting: still room
        checker.note_waiting("y")
        with self.assertRaises(vc.MusicCheckNotReady) as cm:
            client.ready()
        self.assertIn("2 songs", str(cm.exception))

    def test_the_client_sends_one_id_for_all_its_asks(self):
        script = Script([(503, {"code": "busy"}, 0), (200, NUMBERS, 0)])
        seen = []

        class Recorder(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                seen.append(self.headers.get(vc.REQUEST_ID_HEADER))
                status, body, _ = script.answers.pop(0)
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Recorder)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN, timeout_s=5.0, sleep=lambda s: None).measure(MP3)
        self.assertEqual(len(seen), 2)
        self.assertEqual(seen[0], seen[1])
        self.assertTrue(seen[0])

    def test_the_client_never_touches_a_callers_session(self):
        import inspect

        self.assertNotIn("session", inspect.signature(vc.MusicCheckClient).parameters)
        self.assertFalse(vc.MusicCheckClient("http://x:1", token=TOKEN).session.trust_env)


class ServiceConfigTests(unittest.TestCase):
    def test_every_numeric_setting_must_be_sane_or_the_service_does_not_start(self):
        base = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1"}
        self.assertEqual(srv.config_from(base), ("127.0.0.1", srv.DEFAULT_PORT, srv.DEFAULT_CHILD_TIMEOUT_S))
        self.assertEqual(srv.config_from({**base, "NIGHTSHIFT_MUSIC_CHECK_PORT": "9000",
                                          "NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": "120"}), ("127.0.0.1", 9000, 120.0))
        bad = [("NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S", v) for v in ("inf", "nan", "0", "-5", "1", "86400", "soon")] + \
              [("NIGHTSHIFT_MUSIC_CHECK_PORT", v) for v in ("0", "-1", "65536", "80.5", "x")]
        for name, value in bad:
            env = {**base, "NIGHTSHIFT_MUSIC_CHECK_PORT": "9000", name: value}
            with self.subTest(**{name: value}):
                with self.assertRaises(ValueError) as cm:
                    srv.config_from(env)
                self.assertIn(name, str(cm.exception))
                with mock.patch.object(srv, "ThreadingHTTPServer", side_effect=AssertionError("started")), \
                        mock.patch("sys.stderr", io.StringIO()) as err:
                    self.assertEqual(srv.serve(env), 2)
                self.assertIn(name, err.getvalue())

    def test_the_service_does_not_start_without_its_token_and_never_says_it(self):
        base = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1", "NIGHTSHIFT_MUSIC_CHECK_PORT": "8765"}
        for value in (None, "", "seventeen-chars-x", "x" * 31, TOKEN + "\u00e9"):
            env = dict(base)
            if value is not None:
                env[vc.TOKEN_ENV] = value
            with self.subTest(value=value), \
                    mock.patch.object(srv, "ThreadingHTTPServer", side_effect=AssertionError("started")), \
                    mock.patch.object(srv, "preflight", side_effect=AssertionError("got past the token")), \
                    mock.patch("sys.stderr", io.StringIO()) as err:
                self.assertEqual(srv.serve(env), 2)
            said = err.getvalue()
            self.assertIn(vc.TOKEN_ENV, said)
            self.assertIn("bad_config", said)
            if value:
                self.assertNotIn(value, said)
                self.assertNotIn(value[:6], said)
                self.assertNotIn(str(len(value)), said)

    def test_the_handler_times_its_sockets_out(self):
        self.assertEqual(srv.make_handler(srv.Checker(run=lambda p: {}), token=TOKEN).timeout, srv.SOCKET_TIMEOUT_S)
        self.assertLessEqual(srv.MAX_UPLOADS, 2)


def _service(checker, **kw):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(checker, token=TOKEN, **kw))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def _raw(port, request: bytes, *, timeout=5.0) -> bytes:
    import socket

    c = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    try:
        c.sendall(request)
        out = b""
        while True:
            got = c.recv(65536)
            if not got:
                return out
            out += got
    finally:
        c.close()


class AuthTests(unittest.TestCase):
    """NIGHTSHIFT_MUSIC_CHECK_TOKEN: only the creative worker may take an upload slot, be counted as waiting, or ask /ready."""

    class Slots:
        def __init__(self):
            self.acquired = 0

        def acquire(self, blocking=True):
            self.acquired += 1
            return True

        def release(self):
            pass

    def setUp(self):
        self.slots = self.Slots()
        self.checker = srv.Checker(run=lambda p: self.fail("measured"), memory=lambda: None)
        self.httpd = _service(self.checker, uploads=self.slots)
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)
        self.port = self.httpd.server_address[1]

    def test_a_check_without_the_token_is_401_before_a_slot_a_waiting_id_or_a_byte_of_the_body(self):
        for auth in (b"", b"Authorization: Bearer wrong-token-of-plenty-length-000000000000\r\n",
                     b"Authorization: " + TOKEN.encode() + b"\r\n",                 # the bare value is not the header
                     b"Authorization: Bearer " + TOKEN[:-1].encode() + b"\r\n"):
            with self.subTest(auth=auth[:30]):
                t = time.monotonic()
                # 1 MB declared and never sent: a server that read the body would wait for it (the socket timeout is 30 s).
                head = (b"POST /check HTTP/1.1\r\nHost: x\r\nContent-Length: 1000000\r\n" + auth
                        + vc.REQUEST_ID_HEADER.encode() + b": spoof1\r\n\r\nID3")
                out = _raw(self.port, head)
                self.assertLess(time.monotonic() - t, 5.0)
                self.assertTrue(out.startswith(b"HTTP/1.0 401") or out.startswith(b"HTTP/1.1 401"), out[:40])
                self.assertEqual(json.loads(out.split(b"\r\n\r\n", 1)[1]), {"code": "unauthorized"})
                self.assertEqual(self.slots.acquired, 0)
                self.assertEqual(self.checker._waiting, {})
                self.assertEqual(self.checker.depth(), 0)

    def test_ready_without_the_token_is_401(self):
        for auth in (b"", b"Authorization: Bearer nope-nope-nope-nope-nope-nope-nope-nope\r\n"):
            with self.subTest(auth=auth[:30]):
                out = _raw(self.port, b"GET /ready HTTP/1.1\r\nHost: x\r\n" + auth + b"\r\n")
                self.assertIn(b" 401 ", out.split(b"\r\n", 1)[0] + b" ")
                self.assertNotIn(b"ready", out.split(b"\r\n\r\n", 1)[1])
        ok = _raw(self.port, b"GET /ready HTTP/1.1\r\nHost: x\r\nAuthorization: " + vc.auth_header(TOKEN).encode()
                  + b"\r\nConnection: close\r\n\r\n")
        self.assertIn(b" 200 ", ok.split(b"\r\n", 1)[0] + b" ")

    def test_a_client_with_the_wrong_token_is_told_which_variable_to_fix(self):
        client = vc.MusicCheckClient(f"http://127.0.0.1:{self.port}", token="w" * 40, timeout_s=5.0)
        with self.assertRaises(vc.MusicCheckNotReady) as cm:
            client.ready()
        self.assertIn(vc.TOKEN_ENV, str(cm.exception))
        with self.assertRaises(vc.CheckDidNotRun):
            client.measure(MP3)
        self.assertEqual(self.slots.acquired, 0)

    def test_the_handler_has_no_open_mode(self):
        for bad in (None, "", "short"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                srv.make_handler(self.checker, token=bad)
        with self.assertRaises(TypeError):
            srv.make_handler(self.checker)  # noqa  (the token is required)


class WaitingBookTests(unittest.TestCase):
    def test_the_waiting_book_is_pruned_on_insert_and_capped_oldest_first(self):
        # BR-S6V-07: busy answers note their id; ids the worker never sent cannot grow it or the depth without bound.
        now = [0.0]
        c = srv.Checker(run=lambda p: dict(NUMBERS), memory=lambda: None, clock=lambda: now[0])
        for k in range(500):
            c.note_waiting(f"spoof{k}")
        self.assertEqual(len(c._waiting), srv.WAITING_MAX)
        self.assertEqual(list(c._waiting)[-1], "spoof499")
        self.assertNotIn("spoof0", c._waiting)
        now[0] = srv.WAITING_TTL_S + 1
        c.note_waiting("real")                     # an insert prunes what expired, without a /ready in between
        self.assertEqual(list(c._waiting), ["real"])


class ServiceErrorTextTests(unittest.TestCase):
    def test_a_failed_measurement_tells_the_worker_no_path(self):
        # BR-S6V-11: the child names the cache in its detail; neither the 500 body nor the client's error carries it.
        detail = "vocals-b62c91ce.pth: the cached file's sha256 is not the pinned one; delete /home/x/.cache/nv and fetch again"
        code = f"import json, sys; print(json.dumps({{'error': 'MeasurementError', 'detail': {detail!r}}}), file=sys.stderr); sys.exit(1)"
        checker = srv.Checker(run=lambda p: srv.run_child(p, timeout_s=30.0, command=lambda q: [sys.executable, "-c", code]),
                              memory=lambda: None)
        httpd = _service(checker)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        port = httpd.server_address[1]
        with mock.patch("sys.stderr", io.StringIO()) as err:
            out = _raw(port, b"POST /check HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAuthorization: "
                       + vc.auth_header(TOKEN).encode() + b"\r\nContent-Length: %d\r\n\r\n" % len(MP3) + MP3, timeout=30)
            with self.assertRaises(vc.CheckDidNotRun) as cm:
                vc.MusicCheckClient(f"http://127.0.0.1:{port}", token=TOKEN, timeout_s=30.0).measure(MP3)
        body = json.loads(out.split(b"\r\n\r\n", 1)[1])
        self.assertEqual(body, {"code": "check_failed", "remedy": srv.CHECK_FAILED_REMEDY})
        for text in (json.dumps(body), str(cm.exception)):
            self.assertNotIn("/home/x", text)
            self.assertNotIn(".cache", text)
        self.assertIn(srv.CHECK_FAILED_REMEDY, str(cm.exception))
        self.assertIn("/home/x/.cache", err.getvalue())        # the operator still sees it, in the service's own log


def _pinned_cache(root: Path) -> Path:
    """A weights cache whose files match pins made for them (the real pins name 360 MB of weights)."""
    import hashlib

    from tools import vocal_pins

    cache = root / "cache"
    cache.mkdir()
    pins = []
    for n, pin in enumerate(vocal_pins.RULE_PINS):
        body = f"weights {n}".encode()
        (cache / pin.name).write_bytes(body)
        pins.append(vocal_pins.Pinned(pin.name, pin.url, hashlib.sha256(body).hexdigest(), len(body), pin.licence))
    return cache, tuple(pins)


class PreflightTests(unittest.TestCase):
    """Lens M2: the service proves the detectors can run before it listens, /ready notices weights that went away, and a paid
    check never downloads."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))
        self.env = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1", "NIGHTSHIFT_MUSIC_CHECK_PORT": "8765", vc.TOKEN_ENV: TOKEN}

    def serve(self, env, **kw):
        kw.setdefault("find_spec", lambda name: object())
        kw.setdefault("preflight_child", lambda e: None)
        with mock.patch.object(srv, "ThreadingHTTPServer", side_effect=AssertionError("a server was built")), \
                mock.patch("sys.stderr", io.StringIO()) as err:
            code = srv.serve(env, **kw)
        return code, err.getvalue()

    def test_an_empty_cache_stops_the_service_before_a_server_is_built(self):
        empty = self.tmp / "empty"
        empty.mkdir()
        code, err = self.serve({**self.env, "VOCAL_MEASURE_CACHE": str(empty)})
        self.assertEqual(code, 2)
        self.assertIn('"not_installed"', err)
        self.assertIn("tools/vocal_activity.py --fetch-only", err)

    def test_a_missing_package_or_a_failed_load_stops_it_too(self):
        cache, pins = _pinned_cache(self.tmp)
        env = {**self.env, "VOCAL_MEASURE_CACHE": str(cache)}
        with mock.patch("tools.vocal_pins.RULE_PINS", pins):
            code, err = self.serve(env, find_spec=lambda name: None if name == "openunmix" else object())
            self.assertEqual(code, 2)
            self.assertIn("openunmix", err)

            def child(e):
                raise srv._not_installed("the detectors did not load from the weights cache")

            code, err = self.serve(env, preflight_child=child)
            self.assertEqual(code, 2)
            self.assertIn('"not_installed"', err)
            # A file one byte off its pin is refused at start (sha256 once).
            (cache / pins[0].name).write_bytes(b"weights 0!")
            code, err = self.serve(env)
            self.assertEqual(code, 2)
            self.assertIn(pins[0].name, err)

    def test_the_children_never_see_the_token(self):
        cache, pins = _pinned_cache(self.tmp)
        seen = []
        with mock.patch("tools.vocal_pins.RULE_PINS", pins), self.assertRaises(AssertionError):
            # Past the preflight, the (patched) server is built: that is as far as this test goes.
            self.serve({**self.env, "VOCAL_MEASURE_CACHE": str(cache)}, preflight_child=seen.append)
        (env,) = seen
        self.assertNotIn(vc.TOKEN_ENV, env)
        self.assertEqual(env["VOCAL_MEASURE_CACHE"], str(cache))

    def test_a_weight_removed_or_changed_after_start_makes_ready_503_not_installed(self):
        cache, pins = _pinned_cache(self.tmp)
        with mock.patch("tools.vocal_pins.RULE_PINS", pins):
            installed = srv.preflight({"VOCAL_MEASURE_CACHE": str(cache)}, find_spec=lambda n: object(), child=lambda e: None)
        checker = srv.Checker(run=lambda p: self.fail("measured"), memory=lambda: None, installed=installed.refusal)
        httpd = _service(checker)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        client = vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN, timeout_s=5.0)
        client.ready()
        (cache / pins[1].name).unlink()
        with self.assertRaises(vc.MusicCheckNotReady) as cm:
            client.ready()
        self.assertIn("--fetch-only", str(cm.exception))
        out = _raw(httpd.server_address[1], b"GET /ready HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAuthorization: "
                   + vc.auth_header(TOKEN).encode() + b"\r\n\r\n")
        self.assertIn(b" 503 ", out.split(b"\r\n", 1)[0] + b" ")
        self.assertEqual(json.loads(out.split(b"\r\n\r\n", 1)[1])["code"], "not_installed")
        # The lock path refuses too, without running the child.
        with self.assertRaises(srv.Refused) as rc:
            checker.check(MP3)
        self.assertEqual(rc.exception.code, "not_installed")
        # A file rewritten in place (same name, other mtime) is noticed by a stat, without a rehash.
        (cache / pins[1].name).write_bytes(b"weights 1")
        os.utime(cache / pins[2].name, ns=(1, 1))
        self.assertEqual(installed.refusal().code, "not_installed")

    def test_a_check_with_a_missing_weight_fails_and_never_downloads(self):
        empty = self.tmp / "empty"
        empty.mkdir()
        with mock.patch.dict(os.environ, {"VOCAL_MEASURE_CACHE": str(empty)}), \
                mock.patch.object(va, "_download", side_effect=AssertionError("downloaded during a paid check")) as dl:
            with self.assertRaises(va.MeasurementError) as cm:
                srv.measure_file(self.tmp / "song.mp3")
        dl.assert_not_called()
        self.assertIn("--fetch-only", str(cm.exception))
        self.assertEqual(list(empty.iterdir()), [])            # no partial file left behind either


class ChildTextTests(unittest.TestCase):
    def test_only_the_measurements_own_messages_leave_the_child(self):
        for exc, shown in ((va.MeasurementError("PANNs Cnn14 did not load"), "PANNs Cnn14 did not load"),
                           (vc.CheckDidNotRun("the separator returned a window of the wrong shape"), "wrong shape"),
                           (RuntimeError("/srv/secret/path/song.mp3 exploded"), "RuntimeError")):
            with self.subTest(exc=type(exc).__name__), mock.patch.object(srv, "measure_file", side_effect=exc), \
                    mock.patch("sys.stderr", io.StringIO()) as err:
                self.assertEqual(srv.child_main("/tmp/x.mp3"), 1)
            out = json.loads(err.getvalue())
            self.assertIn(shown, out["detail"])
            self.assertNotIn("/srv/secret", err.getvalue())


class DecodeHardeningTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))

    def test_ffmpeg_is_told_the_format_and_may_open_local_files_only(self):
        song = self.tmp / "song.mp3"
        song.write_bytes(MP3)
        seen = []

        def run(cmd, **kw):
            seen.append(cmd)
            raise RuntimeError("stop")

        with mock.patch.object(va, "ffmpeg_exe", return_value="ffmpeg"), mock.patch.object(va.subprocess, "run", run):
            with self.assertRaises(RuntimeError):
                va.decode(song, RATE, 2)
        (cmd,) = seen
        i = cmd.index("-i")
        self.assertEqual(cmd[cmd.index("-protocol_whitelist") + 1], "file")
        self.assertEqual(cmd[cmd.index("-f") + 1], "mp3")
        self.assertLess(cmd.index("-protocol_whitelist"), i)
        self.assertLess(cmd.index("-f"), i)

    def test_the_format_comes_from_the_bytes_and_anything_else_is_refused(self):
        cases = {b"RIFF\x00\x00\x00\x00WAVEfmt ": "wav", MP3[:32]: "mp3", b"\xff\xfb\x90\x64" + b"\x00" * 16: "mp3"}
        for head, fmt in cases.items():
            p = self.tmp / "x"
            p.write_bytes(head)
            self.assertEqual(va.input_format(p), fmt)
        for head in (b"#EXTM3U\n", b"ffconcat version 1.0\n", b"\x89PNG\r\n", b""):
            p = self.tmp / "x"
            p.write_bytes(head)
            with self.subTest(head=head), self.assertRaises(va.MeasurementError):
                va.input_format(p)

    def test_an_ffconcat_list_behind_an_id3_tag_is_refused(self):
        try:
            va.ffmpeg_exe()
        except Exception:
            self.skipTest("no ffmpeg on this machine")
        p = self.tmp / "song.mp3"
        p.write_bytes(b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"ffconcat version 1.0\nfile '/etc/passwd'\n")
        with self.assertRaises(va.MeasurementError):
            va.decode(p, RATE, 2)


class ProbeTests(unittest.TestCase):
    def test_a_lyria_probe_without_its_music_check_is_not_configured_and_sends_nothing(self):
        # tools/probe_models.py skips a not_configured result as "nothing was called"; Lyria without NIGHTSHIFT_MUSIC_CHECK_URL
        # is exactly that, so a probe never records a failure for it, and never pays for a song it could not check.
        from tools import probe_models  # noqa: PLC0415

        vendor = FakeVendor()
        self.addCleanup(vendor.close)
        vendor.on("POST", POST, Resp(200, _answer()))
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(tmp, ignore_errors=True))
        env = {"GEMINI_API_KEY": KEY, "GEMINI_BASE_URL": vendor.base_url + "/v1beta"}
        res = probe_models.run_probe(reg.load()[LYRIA], env=env, voice_id=None, workdir=tmp, session=vendor.session(),
                                     sleep=lambda s: None)
        self.assertEqual((res.ok, res.code), (False, E_NOT_CONFIGURED))
        self.assertIn(vc.URL_ENV, res.message)
        self.assertEqual(vendor.seen("POST", POST), [])

    def test_a_check_that_did_not_run_is_recorded_as_a_probe_log_code(self):
        from modules.capabilities.base import ERROR_CODES  # noqa: PLC0415
        from tools import probe_models  # noqa: PLC0415

        vendor = FakeVendor()
        self.addCleanup(vendor.close)
        vendor.on("POST", POST, Resp(200, _answer()))
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(tmp, ignore_errors=True))
        env = {"GEMINI_API_KEY": KEY, "GEMINI_BASE_URL": vendor.base_url + "/v1beta"}
        real = probe_models.build_adapter

        def with_broken_check(*a, **kw):
            return with_check(real(*a, **kw), FakeMusicCheck(error=vc.CheckDidNotRun("HTTP 500")))

        with mock.patch.object(probe_models, "build_adapter", with_broken_check):
            res = probe_models.run_probe(reg.load()[LYRIA], env=env, voice_id=None, workdir=tmp, session=vendor.session(),
                                         sleep=lambda s: None)
        self.assertEqual(res.code, E_BAD_RESPONSE)
        self.assertIn(res.code, ERROR_CODES)
        self.assertIn("vocal check did not run", res.message)


if __name__ == "__main__":
    unittest.main()


class StrictUploadTests(unittest.TestCase):
    """Lens round-3 nits: an odd Content-Length is refused, and a disk that fails mid-upload is the service's fault (500), not
    a stalled upload the worker should resend (408)."""

    def setUp(self):
        self.checker = srv.Checker(run=lambda p: self.fail("measured"), memory=lambda: None)
        self.httpd = _service(self.checker)
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)
        self.port = self.httpd.server_address[1]
        self.auth = b"Authorization: " + vc.auth_header(TOKEN).encode() + b"\r\n"

    def _post(self, length: bytes, body: bytes) -> bytes:
        return _raw(self.port, b"POST /check HTTP/1.1\r\nHost: x\r\nConnection: close\r\n" + self.auth
                    + b"Content-Length: " + length + b"\r\n\r\n" + body)

    def test_a_content_length_that_is_not_plain_digits_is_refused_before_the_body(self):
        for length in (b"1_03", b"+103", b"0x67", b"\xd9\xa1\xd9\xa0\xd9\xa3"):
            with self.subTest(length=length):
                out = self._post(length, b"x" * 103)
                self.assertIn(b" 411 ", out.split(b"\r\n", 1)[0])
                self.assertIn(b"length_required", out)

    def test_a_disk_that_fails_while_the_song_is_written_is_check_failed_not_send_it_again(self):
        class Full:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def write(self, data):
                raise OSError(28, "No space left on device")

        with mock.patch.object(srv, "open", create=True, side_effect=lambda *a, **k: Full()):
            out = self._post(b"103", b"x" * 103)
        self.assertIn(b" 500 ", out.split(b"\r\n", 1)[0])
        self.assertIn(b"check_failed", out)
        self.assertNotIn(b"upload_timeout", out)
        self.assertNotIn(b"No space", out)

    def test_the_token_remedy_names_the_characters_it_accepts(self):
        with self.assertRaises(ValueError) as caught:
            vc.checked_token("!" * 64)
        self.assertIn("letters, digits", str(caught.exception))
        self.assertNotIn("!" * 8, str(caught.exception))
