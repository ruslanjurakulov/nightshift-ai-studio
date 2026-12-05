"""The vendor balance gate on the channel pipeline's side (modules/vendor_balance_gate.py, tools/queue_worker.py; migration 0285).

What would break without these:

* a run whose channel names no voice provider, on a deployment that narrates with ElevenLabs, paid for a topic, research, a script and
  a fact-check and then died at the audio stage on an empty ElevenLabs account (the database cannot see the runner's own default, so
  only the worker can stop it before the spend: CLAUDE.md #6);
* a refused run quietly went to another voice or generator (CLAUDE.md #4), or was re-queued to try again on the same empty account;
* an unknown balance (stale, never read, unreadable) was read as "enough" in the log or as "empty" in a refusal (CLAUDE.md #5);
* an unreachable database stopped the pipeline, or a malformed answer read as "nothing is low";
* the vendor's money reached the customer's words, or a key reached a log.

Nothing here touches a network: the database is a fake that answers run_vendor_balance_state().
"""

from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from modules import render_error, run_request  # noqa: E402
from modules import vendor_balance_gate as vg  # noqa: E402
from tools import queue_worker as qw  # noqa: E402
from tests.test_queue_worker import FakeQueue, job  # noqa: E402


def answer(*vendors, state=None):
    """run_vendor_balance_state's document: the worst state first, then every vendor."""
    rank = {"empty": 5, "low": 4, "unknown": 3, "unresolved": 2, "ok": 1, "unchecked": 0}
    vs = [{"role": r, "provider": p, "state": s} for r, p, s in vendors]
    worst = max(vs, key=lambda v: rank[v["state"]]) if vs else None
    return {"state": state or (worst["state"] if worst else "unchecked"), "role": worst and worst["role"],
            "provider": worst and worst["provider"], "vendors": vs}


class FakeBalances:
    """What the worker asks: state(channel, kind, params, scene_provider, voice_fallback). It records each ask."""

    def __init__(self, doc=None, error=None):
        self.doc, self.error, self.asks = doc, error, []

    def state(self, channel_id, kind, params, scene_provider, voice_fallback):
        self.asks.append((channel_id, kind, dict(params), scene_provider, voice_fallback))
        if self.error:
            raise vg.BalanceUnavailable(self.error)
        return self.doc


# ── what a run will spend on ────────────────────────────────────────────────

class WhatARunSpendsOn(unittest.TestCase):
    def test_the_voice_a_channel_names_none_for_is_config_tts_providers_rule(self):
        self.assertEqual(vg.voice_provider({"ELEVENLABS_API_KEY": "x"}), "elevenlabs")
        self.assertEqual(vg.voice_provider({}), "edge")
        self.assertEqual(vg.voice_provider({"TTS_PROVIDER": "Edge", "ELEVENLABS_API_KEY": "x"}), "edge")
        self.assertEqual(vg.voice_provider({"TTS_PROVIDER": "  ", "ELEVENLABS_API_KEY": "x"}), "elevenlabs",
                         "an empty override is unset, as in config.py (an unset GitHub variable expands to '')")

    def test_footage_vendors_follow_the_pipelines_own_switches(self):
        _, env, _ = run_request.plan_run("news", "daily", {"video_provider": "kling", "image_provider": "leonardo"}, {})
        self.assertEqual(vg.run_vendors("daily", env), [vg.Vendor("video", "kling"), vg.Vendor("image", "leonardo")])
        self.assertEqual(vg.run_vendors("daily", {"CHRONOS_ENABLE_IMAGE_GEN": "1", "CHRONOS_IMAGE_PROVIDER": "pexels"}), [],
                         "stock footage is not a vendor with a balance")
        self.assertEqual(vg.run_vendors("daily", {}), [], "no generator asked for: none called")
        self.assertEqual(vg.run_vendors("repair", {"SCENE_REGEN_PROVIDER": "Kling", "CHRONOS_ENABLE_VIDEO_GEN": "1"}),
                         [vg.Vendor("scene", "kling")], "a repair calls its scene's generator only")

    def test_the_question_carries_the_runners_voice_and_the_footage_it_will_call(self):
        b = FakeBalances(answer(("voice", "elevenlabs", "ok")))
        vg.check(b, "news", "daily", {"ELEVENLABS_API_KEY": "k", "CHRONOS_ENABLE_VIDEO_GEN": "1", "CHRONOS_VIDEO_PROVIDER": "kling"})
        self.assertEqual(b.asks, [("news", "daily", {"video_provider": "kling"}, None, "elevenlabs")])
        b = FakeBalances(answer(("scene", "kling", "ok")))
        vg.check(b, "news", "repair", {"SCENE_REGEN_PROVIDER": "kling", "ELEVENLABS_API_KEY": "k"})
        self.assertEqual(b.asks, [("news", "repair", {}, "kling", None)], "a repair narrates nothing: no voice is asked")


class TheAnswer(unittest.TestCase):
    def test_empty_and_low_refuse_and_name_the_role_never_the_money(self):
        for st in ("empty", "low"):
            refusal, warning = vg.check(FakeBalances(answer(("voice", "elevenlabs", st))), "news", "daily", {})
            self.assertEqual((refusal.role, refusal.provider, refusal.state), ("voice", "elevenlabs", st))
            self.assertIsNone(warning)
            self.assertIn("temporarily unavailable", refusal.text())
            self.assertIn("nothing was run, nothing was charged", refusal.text())
            self.assertNotRegex(refusal.text().lower(), r"fund|balance|top.?up|credit")

    def test_unknown_and_unresolved_go_on_and_say_not_verified_never_enough(self):
        refusal, warning = vg.check(FakeBalances(answer(("voice", "elevenlabs", "unknown"), ("video", "kling", "ok"))),
                                    "news", "daily", {})
        self.assertIsNone(refusal)
        self.assertIn("not verified", warning)
        self.assertIn("voice=elevenlabs (unknown)", warning)

    def test_ok_and_unchecked_go_on_silently(self):
        for st in ("ok", "unchecked"):
            self.assertEqual(vg.check(FakeBalances(answer(("voice", "edge", st))), "news", "daily", {}), (None, None))

    def test_an_unreadable_state_goes_on_and_says_so(self):
        refusal, warning = vg.check(FakeBalances(error="run_vendor_balance_state: HTTP 404"), "news", "daily", {})
        self.assertIsNone(refusal)
        self.assertIn("not verified", warning)
        self.assertIn("HTTP 404", warning)

    def test_a_malformed_answer_is_unreadable_not_nothing_is_low(self):
        for raw in (None, [], {"state": "empty"}, {"state": "fine", "vendors": []}, {"state": "ok", "vendors": [{"state": "?"}]}):
            with self.subTest(raw=raw):
                with self.assertRaises(vg.BalanceUnavailable):
                    vg.parse_state(raw)

    def test_no_client_and_other_kinds_ask_nothing(self):
        self.assertEqual(vg.check(None, "news", "daily", {}), (None, None))
        b = FakeBalances(error="must not be asked")
        self.assertEqual(vg.check(b, "news", "series_plan", {}), (None, None))
        self.assertEqual(b.asks, [])

    def test_the_code_is_one_the_command_center_reads(self):
        self.assertIn(vg.CODE, render_error.CODES)
        ts = (ROOT / "command-center" / "lib" / "job-errors.ts").read_text(encoding="utf-8")
        self.assertIn(f'"{vg.CODE}"', ts)
        for lang in ("en", "ru", "uz"):
            self.assertIn(f"      {vg.CODE}: ", (ROOT / "command-center" / "lib" / "i18n" / f"{lang}.ts").read_text(encoding="utf-8"))


# ── the worker ──────────────────────────────────────────────────────────────

class WorkerGate(unittest.TestCase):
    """The worker with a fake queue and the fake main.py of tests/test_queue_worker.py."""

    def setUp(self):
        from tests.test_queue_worker import FAKE_MAIN, OperatorCredits  # noqa: PLC0415

        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        (self.repo / "main.py").write_text(FAKE_MAIN)
        self.env = {"PATH": os.environ.get("PATH", ""), "ELEVENLABS_API_KEY": "eleven-secret-value-123"}
        self.out = io.StringIO()
        self.operator_credits = OperatorCredits

    def run_one(self, params, balances, **kw):
        q = FakeQueue([job(params=params)])
        opts = dict(env=self.env, repo_dir=self.repo, prelude=[],
                    resolve_channel=lambda cid: {"channel_id": cid, "is_default": False, "is_operators": True,
                                                 "token_secret": "CHRONOS_YT_TOKEN_NEWS"},
                    heartbeat_seconds=0.05, poll_seconds=0.01, grace_seconds=60, kill_after_seconds=2, out=self.out,
                    credits=self.operator_credits(), balances=balances)
        opts.update(kw)
        qw.Worker(q, worker_id="w1", **opts).run_forever(once=True)
        return q

    def main_ran(self):
        return (self.repo / "report.out").exists()

    def ends(self, q):
        (_, _, status, error), = q.ends()
        return status, error

    def test_an_empty_voice_vendor_stops_the_run_before_main_py_in_one_coded_line(self):
        b = FakeBalances(answer(("voice", "elevenlabs", "empty")))
        q = self.run_one({}, b)
        status, error = self.ends(q)
        self.assertEqual(status, "failed")
        self.assertTrue(error.startswith("[code:provider_unavailable] the voice provider elevenlabs is temporarily unavailable"), error)
        self.assertFalse(self.main_ran(), "main.py must not start: nothing may be spent")
        self.assertEqual(b.asks[0][4], "elevenlabs", "the runner's own voice, which the database could not see")

    def test_nothing_is_substituted_the_job_is_failed_not_re_queued(self):
        q = self.run_one({}, FakeBalances(answer(("voice", "elevenlabs", "low"))))
        self.assertEqual([c[0] for c in q.calls if c[0] in ("finish", "release")], ["finish"])
        self.assertFalse(self.main_ran())

    def test_the_stopped_run_opens_no_hold(self):
        from tests.test_model_switch import RecordingCredits  # noqa: PLC0415

        credits = RecordingCredits()
        calls = []
        credits.start = lambda *a, **k: calls.append(("start", a))          # type: ignore[attr-defined]
        credits.capture = lambda *a, **k: calls.append(("capture", a))      # type: ignore[attr-defined]
        self.run_one({}, FakeBalances(answer(("voice", "elevenlabs", "empty"))), credits=credits)
        self.assertEqual(calls, [])

    def test_ok_unknown_and_an_unreadable_state_run_as_before_and_unknown_is_logged_as_not_verified(self):
        for b in (FakeBalances(answer(("voice", "elevenlabs", "ok"))), FakeBalances(error="run_vendor_balance_state: HTTP 503"), None):
            with self.subTest(balances=b):
                q = self.run_one({}, b)
                self.assertEqual(self.ends(q), ("succeeded", None))
                (self.repo / "report.out").unlink()
        with self.assertLogs("queue_worker", level="WARNING") as logs:
            q = self.run_one({}, FakeBalances(answer(("voice", "elevenlabs", "unknown"))))
        self.assertEqual(self.ends(q), ("succeeded", None))
        self.assertTrue(any("not verified" in line for line in logs.output), logs.output)

    def test_the_log_carries_no_key_and_no_money(self):
        with self.assertLogs("queue_worker", level="INFO") as logs:
            self.run_one({}, FakeBalances(answer(("voice", "elevenlabs", "empty"))))
        blob = "\n".join(logs.output).lower()
        self.assertIn("is not started", blob)
        self.assertNotIn("eleven-secret-value-123", blob)
        self.assertNotIn("fund", blob)

    def test_the_gate_is_always_built_with_the_service_key(self):
        src = (ROOT / "tools" / "queue_worker.py").read_text(encoding="utf-8")
        self.assertIn("balances = vendor_balance_gate.BalanceRest(url, key)", src)
        self.assertIn("balances=balances,", src)
        # After the owner's switch and before the hold: the refusal sits between the two in the run's path.
        i_switch = src.index("use = self._switched_off(job, run_env)\n        if use is not None:\n            return self._finish")
        i_gate = src.index('refusal = self._vendor_refused(job, channel_id, "daily", run_env)')
        i_resume = src.index("topic = resume_target(job, clean, self.output_dir)")
        self.assertLess(i_switch, i_gate)
        self.assertLess(i_gate, i_resume)


class RegenerationGate(unittest.TestCase):
    """A priced scene regeneration whose generator is known empty is settled as a failure, its hold released, before main.py."""

    def setUp(self):
        from tests.test_scene_regenerate import FAKE_MAIN  # noqa: PLC0415

        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        (self.repo / "main.py").write_text(FAKE_MAIN)
        self.run_dir = self.repo / "output" / "the-lost-city"
        self.run_dir.mkdir(parents=True)
        (self.run_dir / "project.json").write_text('{"old": true}')
        (self.run_dir / "final_video.mp4").write_bytes(b"OLD CUT")
        self.sink = open(os.devnull, "w")
        self.addCleanup(self.sink.close)

    def run_job(self, balances):
        from tests.test_scene_regenerate import RID, RegenCredits, RunRequest  # noqa: PLC0415

        c = RegenCredits()
        q = FakeQueue([job(kind="repair", params=dict(RunRequest.PARAMS), scene_regeneration_id=RID,
                           credit_ref="rj-sr-" + RID.replace("-", ""))])
        w = qw.Worker(q, worker_id="w1", env={"PATH": os.environ.get("PATH", "")}, repo_dir=self.repo, prelude=[],
                      resolve_channel=lambda cid: {"channel_id": cid, "is_default": False},
                      heartbeat_seconds=0.05, poll_seconds=0.01, grace_seconds=60, kill_after_seconds=2,
                      out=self.sink, credits=c, balances=balances)
        w.run_forever(once=True)
        return q, c

    def test_the_press_is_released_and_the_previous_take_is_untouched(self):
        from tests.test_scene_regenerate import PROVIDER, RID  # noqa: PLC0415

        b = FakeBalances(answer(("scene", PROVIDER, "empty")))
        q, c = self.run_job(b)
        (_, _, status, error), = q.ends()
        self.assertEqual(status, "failed")
        self.assertTrue(error.startswith("[code:provider_unavailable]"), error)
        (_, rid, jid, ok, code, _text, _), = [x for x in c.calls if x[0] == "finish"]
        self.assertEqual((rid, jid, ok, code), (RID, 7, False, "provider_unavailable"))
        self.assertEqual(b.asks[0][1:4:2], ("repair", PROVIDER))
        self.assertFalse((self.repo / "argv.out").exists(), "main.py must not start")
        self.assertEqual((self.run_dir / "final_video.mp4").read_bytes(), b"OLD CUT")

    def test_a_fine_generator_runs(self):
        from tests.test_scene_regenerate import PROVIDER  # noqa: PLC0415

        q, _c = self.run_job(FakeBalances(answer(("scene", PROVIDER, "ok"))))
        self.assertEqual(q.ends()[0][2], "succeeded")


if __name__ == "__main__":
    unittest.main()
