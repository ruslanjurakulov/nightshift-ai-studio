"""The Film Studio segment worker (modules/film_orchestrator.py) against a fake 0171 and fake adapters.

What would break, and which test says so:

* a take kind the worker cannot make (key frame, clip, extend, narration), or a clip handed in without its last frame;
* a second model tried when the take's model fails (CLAUDE.md #4: no fallback model, ever), or a retry loop of the worker's own on top of
  0171's one attempt-2 take;
* a provider error stored under a word the live view does not know (FILM_ERROR_CODES), or the wrong one (an unknown voice read as a
  bad request; a moderation refusal read as a provider error, which loses what 0171 records about vendor billing);
* a worker that dies mid-take and a later worker that pays again (submits instead of polling the stored task id), or resubmits a
  call whose answer it cannot know;
* a take begun after the deadline, or after the organization's switch went off;
* the assembly begun without a usable clip, or never handed to the assembly session; settle called twice, or not at all;
* the narration's provenance drifting from the assembly's contract (segments on the film's clock, loudness null when unmeasured);
* a secret reaching a log line or a stored error.
"""

from __future__ import annotations

import copy
import logging
import subprocess
import sys
import tempfile
import threading
import unittest
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from modules import creative_worker as cw
from modules import film_orchestrator as fo
from modules import credits as credit_rules
from modules import media_library as ml

ORG = "0a000000-0000-4000-8000-00000000000a"
FILM = "0f000000-0000-4000-8000-00000000000f"
SEG = "5e000000-0000-4000-8000-000000000005"
SA = "51000000-0000-4000-8000-000000000001"
SB = "52000000-0000-4000-8000-000000000002"
SECRET = "sk-live-THIS-IS-A-SECRET-0123456789"


def tid() -> str:
    return str(uuid.uuid4())


class FakeDb:
    """0171's state machine as far as the worker can see it: the lease, the takes, the one retry, the 0.9 rule, the assembly, the
    settle. Every call is recorded."""

    def __init__(self, *, shots_b=1, deadline="2999-01-01T00:00:00Z", narration=True):
        self.calls = []
        self.on = True
        self.lost = False
        self.seg = {"id": SEG, "org_id": ORG, "film_id": FILM, "status": "running", "deadline_at": deadline,
                    "assembly": {"status": "planned"}}
        self.output = {"aspect": "16:9", "resolution": None}
        self.scenes_ = [
            {"id": SA, "position": 0, "first_frame": "keyframe", "last_frame": "none", "shot_count": 1, "planned_seconds": 10,
             "narration": "It begins."},
            {"id": SB, "position": 1, "first_frame": "previous", "last_frame": "none", "shot_count": shots_b, "planned_seconds": 8,
             "narration": "It ends."},
        ]
        self.takes_ = [self._take("keyframe", SA, 0, "img-key", {"aspect_ratio": "16:9"}),
                       self._take("clip", SA, 1, "vid-clip", {"duration_s": 10}, duration=10),
                       self._take("clip", SB, 1, "vid-clip", {"duration_s": 10}, duration=10)]
        for i in range(2, shots_b + 1):
            self.takes_.append(self._take("extend", SB, i, "vid-clip", {"duration_s": 10}, duration=10))
        if narration:
            self.takes_.append(self._take("narration", None, 0, "tts-a", {"voice_id": "voice_lab_1"}))
        self.jobs = {}
        self.assets = {}
        self.settles = []
        self.failed = []
        self.off_sale = set()
        self.registry = {}
        self.switched_off = set()
        self.sale_down = False

    @staticmethod
    def _take(kind, scene, shot, model, params, duration=None):
        return {"id": tid(), "kind": kind, "scene_id": scene, "shot_index": shot, "attempt": 1, "status": "planned", "model": model,
                "params": params, "quantity": 1, "duration_s": duration, "job": None}

    def _t(self, take):
        return next(t for t in self.takes_ if t["id"] == take)

    def _lease(self, worker):
        if self.lost or self.seg.get("worker") != worker:
            raise fo.FilmRefused("lease_lost")

    # 0171 / 0198
    def claim(self, worker, stale):
        self.calls.append(("claim", worker))
        self.seg["worker"] = worker
        self.lost = False
        return copy.deepcopy(self.seg)

    def heartbeat(self, segment, worker):
        self.calls.append(("heartbeat",))
        return not self.lost and self.seg.get("worker") == worker

    def studio_on_for(self, org):
        return self.on

    def begin_take(self, take, worker):
        self._lease(worker)
        t = self._t(take)
        self.calls.append(("begin", t["kind"], t["scene_id"], t["attempt"]))
        if t["status"] == "running":
            return {"began": True}
        if self.seg["status"] != "running":
            raise fo.FilmRefused("not_running")
        if not self.on:  # 0198: a planned take never begins while off (a running one is answered above)
            raise fo.FilmRefused("film_studio_disabled")
        t["status"] = "running"
        return {"began": True}

    def take_job(self, take, worker):
        self._lease(worker)
        t = self._t(take)
        cap = {"keyframe": "t2i", "clip": "i2v", "extend": "i2v", "narration": "tts"}[t["kind"]]
        if t["job"]:
            j = self.jobs[t["job"]]
            if not self.on and not (j["submitting"] or j["task"]):
                raise fo.FilmRefused("film_studio_disabled")
            if j["status"] not in ("completed", "failed", "cancelled", "expired"):
                j["worker"] = worker  # 0198: a live job follows the segment's lease to the worker that holds it now
            return {"ok": True, "replayed": True, "job_id": j["id"], "job_status": j["status"], "capability": cap,
                    "params": j["params"], "provider_task_id": j["task"], "submit_started": j["submitting"], "job_worker": j["worker"],
                    "inputs": j["inputs"], "narration": j["narration"]}
        if not self.on:
            raise fo.FilmRefused("film_studio_disabled")
        params = dict(t["params"])
        inputs = []
        if cap == "i2v":
            params["source_asset_id"] = "src"
            inputs = [{"role": "first", "asset_id": "src", "mime": "image/png", "variants": []}]
        if cap in ("t2i", "i2v"):
            params["prompt"] = "a lighthouse"
        narration = None
        if cap == "tts":
            narration = [{"scene_id": s["id"], "position": s["position"], "planned_seconds": s["planned_seconds"],
                          "narration": s["narration"]} for s in self.scenes_]
        j = {"id": tid(), "status": "running", "task": None, "submitting": False, "worker": worker, "params": params,
             "inputs": inputs, "narration": narration, "steps": [], "assets": [], "finished": None}
        self.jobs[j["id"]] = j
        t["job"] = j["id"]
        return {"ok": True, "replayed": False, "job_id": j["id"], "job_status": "running", "capability": cap, "params": params,
                "provider_task_id": None, "submit_started": False, "job_worker": worker, "inputs": inputs, "narration": narration}

    def _fail_locked(self, t, failure, code, error):
        self.failed.append((t["kind"], failure, code, error))
        if t["attempt"] == 1 and self.seg["status"] == "running":
            t["status"] = "superseded"
            nt = dict(t, id=tid(), attempt=2, status="planned", job=None)
            self.takes_.append(nt)
            return {"status": "superseded", "retry_take_id": nt["id"]}
        t["status"] = "failed"
        return {"status": "failed"}

    def take_succeeded(self, take, worker, seconds, result, last_frame, task):
        self._lease(worker)
        t = self._t(take)
        self.calls.append(("succeeded", t["kind"], result, last_frame, task))
        if t["kind"] in ("clip", "extend"):
            secs = self.assets[result].get("duration_s")
            if secs is None or secs < 0.9 * t["duration_s"]:
                return {**self._fail_locked(t, "provider_error", "output_too_short", "short"), "accepted": False}
        t["status"] = "completed"
        t["result"], t["last_frame"] = result, last_frame
        return {"status": "completed", "accepted": True}

    def take_failed(self, take, worker, failure, code, error=None, units_done=None):
        self._lease(worker)
        t = self._t(take)
        self.calls.append(("failed", t["kind"], failure, code))
        return self._fail_locked(t, failure, code, error)

    def begin_assembly(self, segment, worker):
        self._lease(worker)
        self.calls.append(("begin_assembly",))
        if any(t["status"] not in ("completed", "superseded") for t in self.takes_):
            raise fo.FilmRefused("not_complete")
        self.seg["assembly"]["status"] = "running"
        return copy.deepcopy(self.seg)

    def record_assembly(self, segment, worker, ok, result):
        self._lease(worker)
        self.calls.append(("record_assembly", ok, result))
        self.seg["assembly"]["status"] = "completed" if ok else "failed"
        return copy.deepcopy(self.seg)

    def settle(self, segment, worker, reason):
        self.calls.append(("settle", reason))
        self.settles.append(reason)
        self.seg["status"] = "settled"
        return {"status": "settled", "settled": True}

    def expire(self):
        return 0

    def takes(self, segment):
        return [{k: v for k, v in t.items() if k not in ("job",)} for t in self.takes_]

    def film_output(self, film):
        return self.output.copy()

    def scenes(self, film):
        return copy.deepcopy(self.scenes_)

    # the take's creative job
    def heartbeat_job(self, job, worker):
        return True

    def advance_job(self, job, worker, step, task=None, route=None):
        j = self.jobs[job]
        j["steps"].append(step)
        if step == "submitting":
            j["submitting"] = True
        if step == "submitted":
            j["task"] = task
        return True

    def attach_job_assets(self, job, worker, assets):
        self.jobs[job]["assets"] = list(assets)
        return True

    def finish_job(self, job, worker, ok, *, result=None, error_code=None, error=None):
        self.jobs[job]["finished"] = (ok, error_code, error)
        self.jobs[job]["status"] = "completed" if ok else "failed"

    def record_cost(self, job, usage):
        pass

    # still on sale (cw.not_on_sale): every model is, unless a test took it off
    def on_sale(self, capability):
        self.calls.append(("on_sale", capability))
        if self.sale_down:
            raise cw.CreativeUnavailable("sellable_models: HTTP 503")
        return [m for m in ("img-key", "vid-clip", "tts-a") if m not in self.off_sale]

    def model_switched_on(self, model):
        self.calls.append(("model_switched_on", model))
        return model not in self.switched_off

    def registry_row(self, model):
        # 0235: only a take of the operator's own exempt organization may ask about an operator preview; a customer's never does.
        self.calls.append(("registry_row", model))
        if self.seg["org_id"] != credit_rules.DEFAULT_ORG_ID:
            raise AssertionError("a customer organization's take read a registry row: previews are the exempt organization's only")
        return self.registry.get(model)

    def count(self, name):
        return sum(1 for c in self.calls if c[0] == name)


class FakeMedia:
    def __init__(self, db: FakeDb, *, video_seconds=10.0, loudness=(-18.0, -2.0)):
        self.db = db
        self.video_seconds = video_seconds
        self.loud = loudness
        self.stored = {}

    def copy_input(self, item, dest, name):
        dest.mkdir(parents=True, exist_ok=True)
        p = dest / f"{name}.png"
        p.write_bytes(b"png")
        return p

    def store_file(self, path, *, asset_id, org_id, provenance, expect_kind, parent_asset_id=None):
        # What register_asset records from the service's probe: 0171 charges a clip by this, never by the reported number.
        dur = self.video_seconds if expect_kind == "video" else (4.0 if expect_kind == "audio" else None)
        row = {"id": asset_id, "kind": expect_kind, "duration_s": dur, "provenance": dict(provenance), "parent": parent_asset_id}
        self.stored[asset_id] = row
        self.db.assets[asset_id] = row
        return row

    def last_frame(self, video, out):
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"png")
        return out

    def duration(self, path):
        return 2.0

    def narration_duration(self, path, scene_seconds):
        return 2.0

    def narration_mix(self, clips, out):
        self.mixed = list(clips)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a")
        return out

    def loudness(self, path):
        return self.loud


class Err(Exception):
    def __init__(self, code, message="refused", http_status=None):
        super().__init__(message)
        self.code, self.message, self.http_status = code, message, http_status


class FakeAdapter:
    """One model's adapter. ``fail``: a list of errors (or None for success) consumed one submit at a time."""

    def __init__(self, model, fail=None, vendor_code=""):
        self.model = model
        self.fail = list(fail or [])
        self.submits = 0
        self.polls = 0
        self.adapter = type("Inner", (), {"last_vendor_code": vendor_code})()

    def submit(self, request):
        self.submits += 1
        if self.fail:
            e = self.fail.pop(0)
            if e is not None:
                raise e
        return f"task-{self.model}-{self.submits}"

    def poll(self, task_id, request, out_dir):
        self.polls += 1
        out_dir.mkdir(parents=True, exist_ok=True)
        f = out_dir / "output_0.bin"
        f.write_bytes(b"data")
        return cw.ProviderPoll(cw.SUCCEEDED, files=[f])


class Harness:
    def __init__(self, db=None, adapters=None, assemble=None, media=None, **kw):
        self.db = db or FakeDb()
        self.adapters = adapters or {m: FakeAdapter(m) for m in ("img-key", "vid-clip", "tts-a")}
        self.resolved = []
        self.tmp = tempfile.TemporaryDirectory()
        self.assembled = []

        def default_assemble(seg, **k):
            self.assembled.append((seg["id"], k["worker_id"]))
            self.db.record_assembly(seg["id"], k["worker_id"], True, "asm-asset")
            return fo.AssemblyOutcome(True, "asm-asset")

        def resolve(model):
            self.resolved.append(model)
            return self.adapters.get(model)

        self.media = media or FakeMedia(self.db)
        kw.setdefault("env", {"NIGHTSHIFT_FILM_ASSEMBLY": "on"})
        self.orch = fo.FilmOrchestrator(self.db, resolve, worker_id=kw.pop("worker_id", "w-1"), media=self.media,
                                        out_dir=Path(self.tmp.name), assemble=assemble or default_assemble,
                                        heartbeat_seconds=0, poll_seconds=0, sleep=lambda s: None, **kw)

    def run(self):
        return self.orch.run_once()


class TakeKinds(unittest.TestCase):
    def test_every_take_kind_is_made_and_the_assembly_then_the_settle_follow(self):
        h = Harness(FakeDb(shots_b=2))
        out = h.run()
        self.assertEqual(out.result, "settled")
        self.assertEqual({t["kind"]: t["status"] for t in h.db.takes_}, {"keyframe": "completed", "clip": "completed",
                                                                         "extend": "completed", "narration": "completed"})
        self.assertEqual(h.assembled, [(SEG, "w-1")])
        self.assertEqual(h.db.settles, ["completed"])

    def test_takes_run_key_frames_first_then_shots_in_scene_order_then_the_narration(self):
        h = Harness(FakeDb(shots_b=2))
        h.run()
        begun = [(c[1], c[2]) for c in h.db.calls if c[0] == "begin"]
        self.assertEqual(begun, [("keyframe", SA), ("clip", SA), ("clip", SB), ("extend", SB), ("narration", None)])

    def test_every_clip_is_handed_in_with_its_extracted_last_frame_registered_through_the_job(self):
        h = Harness()
        h.run()
        for c in (c for c in h.db.calls if c[0] == "succeeded" and c[1] in ("clip", "extend")):
            _, _, result, last, task = c
            self.assertIsNotNone(last)
            self.assertEqual(h.media.stored[last]["provenance"]["role"], "last_frame")
            self.assertEqual(h.media.stored[last]["parent"], result)
            self.assertTrue(task.startswith("task-vid-clip"))
        for j in h.db.jobs.values():
            for a in j["assets"]:
                self.assertEqual(h.media.stored[a]["provenance"]["job_id"], j["id"])
                self.assertIn("film_take_id", h.media.stored[a]["provenance"])

    def test_the_narration_provenance_is_the_assembly_contract(self):
        h = Harness(media=None)
        h.media.loud = (None, None)  # not measured: null, never a default
        h.run()
        narr = next(t for t in h.db.takes_ if t["kind"] == "narration")
        row = h.media.stored[narr["result"]]
        p = row["provenance"]
        self.assertEqual(set(p), {"job_id", "film_take_id", "segments", "loudness_lufs", "true_peak_db"})
        self.assertEqual(p["film_take_id"], narr["id"])
        self.assertIsNone(p["loudness_lufs"])
        self.assertIsNone(p["true_peak_db"])
        # On the film's clock: scene A starts at 0, scene B at 10 s; each one's words NARRATION_LEAD_S into it.
        self.assertEqual(p["segments"], [{"scene_id": SA, "start_s": 0.25, "end_s": 2.25},
                                         {"scene_id": SB, "start_s": 10.25, "end_s": 12.25}])
        self.assertEqual(fo.NARRATION_LEAD_S, 0.25)

    def test_the_narration_provenance_of_a_sixty_scene_film_fits_0038s_16_kb(self):
        import json
        segs = [{"scene_id": str(uuid.uuid4()), "start_s": 1200.25 - i, "end_s": 1229.75 - i} for i in range(60)]
        p = fo.narration_provenance(str(uuid.uuid4()), str(uuid.uuid4()),
                                    {"segments": segs, "loudness_lufs": -16.4, "true_peak_db": -1.9, "words": [{"word": "x"}] * 400})
        self.assertNotIn("words", p)
        self.assertLess(len(json.dumps(p).encode()), 16 * 1024)

    def test_measured_loudness_is_carried_as_measured(self):
        h = Harness()
        h.run()
        narr = next(t for t in h.db.takes_ if t["kind"] == "narration")
        p = h.media.stored[narr["result"]]["provenance"]
        self.assertEqual((p["loudness_lufs"], p["true_peak_db"]), (-18.0, -2.0))

    def test_a_narration_that_does_not_fit_its_scene_fails_whole_and_names_the_fix(self):
        h = Harness()
        h.media.narration_duration = lambda path, scene_seconds: 9.9  # The voice and margins exceed scene B.
        h.run()
        fails = [f for f in h.db.failed if f[0] == "narration"]
        self.assertEqual(fails[0][2], "bad_request")
        self.assertIn("shorten its narration", fails[0][3])


class NarrationAudioTest(unittest.TestCase):
    @unittest.skipUnless(sys.platform.startswith("linux") and ml.find_tools(), "requires native Linux FFmpeg tools")
    def test_mp3_measures_the_same_speech_as_the_mixed_narration_file(self):
        tools = ml.find_tools()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            voice = root / "voice.mp3"
            subprocess.run([tools.ffmpeg, "-v", "error", "-nostdin", "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
                            "-c:a", "libmp3lame", str(voice)], check=True, capture_output=True)
            media = fo.Media(None, root, tools)
            # Some ffprobe versions subtract MP3 gapless padding from the container duration.
            # Both must time the narration from real decoded samples, even when that header is wrong.
            with mock.patch.object(media, "duration", side_effect=AssertionError("used container duration")):
                self.assertEqual(media.narration_duration(voice, 8), 2)
                self.assertEqual(media.narration_duration(voice, 1), 1)
            mixed = media.narration_mix([(voice, 0.25), (voice, 10.25)], root / "mixed.m4a")
            self.assertGreaterEqual(media.duration(mixed), 12.25)
            self.assertAlmostEqual(media.duration(mixed), 12.25, places=3)


class NoFallback(unittest.TestCase):
    def test_a_failed_take_gets_0171s_one_retry_and_nothing_more(self):
        h = Harness(adapters={"img-key": FakeAdapter("img-key"), "tts-a": FakeAdapter("tts-a"),
                              "vid-clip": FakeAdapter("vid-clip", fail=[Err("unavailable")])})
        h.run()
        clips_a = [t for t in h.db.takes_ if t["kind"] == "clip" and t["scene_id"] == SA]
        self.assertEqual([(t["attempt"], t["status"]) for t in clips_a], [(1, "superseded"), (2, "completed")])
        self.assertEqual(h.db.settles, ["completed"])

    def test_the_takes_model_is_the_only_model_ever_asked_and_a_failure_twice_settles_without_assembly(self):
        bad = FakeAdapter("vid-clip", fail=[Err("quota")] * 10)
        h = Harness(adapters={"img-key": FakeAdapter("img-key"), "tts-a": FakeAdapter("tts-a"), "vid-clip": bad,
                              "vid-cheap": FakeAdapter("vid-cheap")})
        h.run()
        # tts-a is never asked either: after the clip failed for good the film cannot be assembled, so nothing more begins (G5).
        self.assertEqual(set(h.resolved), {"img-key", "vid-clip"})
        self.assertEqual(h.adapters["vid-cheap"].submits, 0)
        # Scene A's clip: attempt 1 and 0171's attempt 2, nothing more; scene B's clip never begins (its first frame is missing).
        self.assertEqual(bad.submits, 2)
        self.assertNotIn(("begin", "clip", SB, 1), h.db.calls)
        self.assertEqual(h.db.count("begin_assembly"), 0)
        self.assertEqual(h.db.settles, ["takes_failed"])

    def test_a_too_short_clip_is_0171s_rejection_and_its_job_says_too_short(self):
        h = Harness()
        h.media.video_seconds = 5.0
        h.run()
        jobs = [j for j in h.db.jobs.values() if j["finished"] and j["finished"][1] == "too_short"]
        self.assertTrue(jobs)
        self.assertEqual(h.db.settles, ["takes_failed"])


class ErrorClasses(unittest.TestCase):
    def test_the_codes_map_onto_the_closed_list(self):
        cases = {("auth", None): "auth", ("not_configured", None): "auth", ("adapter_missing", None): "auth",
                 ("quota", None): "quota", ("plan_required", None): "plan_required", ("rate_limited", None): "rate_limited",
                 ("bad_request", "i2v"): "bad_request", ("policy", None): "moderated", ("provider_timeout", None): "timeout",
                 ("bad_response", None): "no_output", ("unavailable", None): "provider_error", ("weird_new_code", None): "provider_error",
                 (None, None): "provider_error"}
        for (code, cap), want in cases.items():
            self.assertEqual(fo.film_error_code(code, capability=cap), want, code)

    def test_an_unknown_voice_is_voice_not_found(self):
        self.assertEqual(fo.film_error_code("bad_request", vendor_code="voice_not_found", capability="tts"), "voice_not_found")
        self.assertEqual(fo.film_error_code("bad_request", http_status=404, capability="tts"), "voice_not_found")
        self.assertEqual(fo.film_error_code("bad_request", vendor_code="voice_not_found", capability="i2v"), "bad_request")

    def test_a_moderation_refusal_is_failed_as_moderated(self):
        h = Harness(adapters={"img-key": FakeAdapter("img-key", fail=[Err("policy"), Err("policy")]), "tts-a": FakeAdapter("tts-a"),
                              "vid-clip": FakeAdapter("vid-clip")})
        h.run()
        self.assertEqual([(f[1], f[2]) for f in h.db.failed if f[0] == "keyframe"], [("moderated", "moderated")] * 2)

    def test_plan_required_and_a_missing_voice_end_the_narration_with_their_own_words(self):
        for err, vendor, want in ((Err("plan_required"), "", "plan_required"), (Err("bad_request"), "voice_not_found", "voice_not_found")):
            tts = FakeAdapter("tts-a", fail=[err, err], vendor_code=vendor)
            h = Harness(adapters={"img-key": FakeAdapter("img-key"), "vid-clip": FakeAdapter("vid-clip"), "tts-a": tts})
            h.run()
            self.assertEqual({f[2] for f in h.db.failed if f[0] == "narration"}, {want})

    def test_every_code_the_worker_can_emit_is_in_the_closed_list(self):
        src = Path(fo.__file__).read_text(encoding="utf-8")
        import re
        emitted = set(re.findall(r'_TakeFailed\("([a-z_]+)"', src)) | set(fo._CODE_MAP.values()) | {"provider_error", "film_studio_off"}
        self.assertTrue(emitted <= fo.FILM_ERROR_CODES, emitted - fo.FILM_ERROR_CODES)
        self.assertEqual(fo.FILM_ERROR_CODES, {"auth", "quota", "plan_required", "rate_limited", "bad_request", "voice_not_found",
                                               "moderated", "provider_error", "timeout", "too_short", "no_output", "worker_lost",
                                               "film_studio_off", "provider_unavailable"})
        # And at run time: every code handed to film_take_failed in every scenario above is one of them.
        for fail in (Err("auth"), Err("strange"), Err("policy"), Err("provider_timeout")):
            h = Harness(adapters={"img-key": FakeAdapter("img-key", fail=[fail, fail]), "tts-a": FakeAdapter("tts-a"),
                                  "vid-clip": FakeAdapter("vid-clip")})
            h.run()
            for c in (c for c in h.db.calls if c[0] == "failed"):
                self.assertIn(c[3], fo.FILM_ERROR_CODES)


class Crash(unittest.TestCase):
    def test_a_worker_that_dies_after_the_submit_is_resumed_by_polling_never_by_paying_again(self):
        db = FakeDb()
        clip = FakeAdapter("vid-clip")
        adapters = {"img-key": FakeAdapter("img-key"), "tts-a": FakeAdapter("tts-a"), "vid-clip": clip}
        first = Harness(db, adapters)
        real_poll = clip.poll

        def die(task_id, request, out_dir):
            db.lost = True  # the lease lapses while this worker is gone
            first.orch._lease.lost.set()
            return cw.ProviderPoll(cw.PENDING)

        clip.poll = die
        out = first.run()
        self.assertEqual(out.result, "left")
        self.assertEqual(db.settles, [])  # a lost lease settles nothing
        clip.poll = real_poll
        second = Harness(db, adapters, worker_id="w-2")
        out = second.run()
        self.assertEqual(out.result, "settled")
        self.assertEqual(clip.submits, 2)  # scene A's clip once, scene B's clip once: never a second submit for A
        self.assertEqual(db.settles, ["completed"])

    def test_a_worker_that_died_during_the_paid_call_is_never_resubmitted(self):
        db = FakeDb()
        h = Harness(db)
        kf = db.takes_[0]
        kf["status"] = "running"
        db.seg["worker"] = "w-1"
        job = db.take_job(kf["id"], "w-1")
        db.jobs[job["job_id"]]["submitting"] = True  # 'submitting' recorded, no task id: the vendor may have it
        h.run()
        self.assertEqual(h.adapters["img-key"].submits, 1)  # only 0171's attempt 2, never the lost one again
        self.assertIn(("keyframe", "provider_error", "worker_lost", mock.ANY), [(f[0], f[1], f[2], mock.ANY) for f in db.failed])

    def test_a_synchronous_answer_lost_with_the_worker_is_no_output(self):
        db = FakeDb()
        h = Harness(db)
        kf = db.takes_[0]
        kf["status"] = "running"
        db.seg["worker"] = "w-1"
        job = db.take_job(kf["id"], "w-1")
        db.jobs[job["job_id"]].update(submitting=True, task="sync:abc")
        h.run()
        self.assertEqual(db.failed[0][2], "no_output")


class Resume(unittest.TestCase):
    def test_switch_off_still_reconciles_a_paid_task_after_an_unsent_take_is_refused(self):
        db = FakeDb()
        db.seg["worker"] = "w-0"
        unsent, sent = db.takes_[:2]
        unsent["status"] = sent["status"] = "running"
        job = db.take_job(sent["id"], "w-0")
        db.jobs[job["job_id"]].update(submitting=True, task="task-vid-clip-9", status="provider_pending")
        db.on = False

        h = Harness(db)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertEqual(unsent["status"], "superseded")
        self.assertEqual(sent["status"], "completed")
        self.assertEqual(h.adapters["vid-clip"].polls, 1)
        self.assertTrue(all(adapter.submits == 0 for adapter in h.adapters.values()))
        self.assertEqual(db.count("begin_assembly"), 0)

    def test_switch_off_never_resubmits_a_take_whose_paid_call_may_have_reached_the_vendor(self):
        # submit began but no task id was stored: 0198 hands the job back while off, and the worker must not send it again.
        db = FakeDb()
        db.seg["worker"] = "w-0"
        take = db.takes_[0]
        take["status"] = "running"
        job = db.take_job(take["id"], "w-0")
        db.jobs[job["job_id"]].update(submitting=True, status="running")
        db.on = False

        h = Harness(db)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertTrue(all(adapter.submits == 0 for adapter in h.adapters.values()))
        self.assertEqual([f[2] for f in db.failed], ["worker_lost"])
        self.assertEqual(db.count("begin_assembly"), 0)

    def test_switch_off_at_reclaim_begins_no_planned_take(self):
        db = FakeDb()
        db.on = False
        out = Harness(db).run()
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertEqual(db.count("begin"), 0)
        self.assertEqual(db.jobs, {})

    def test_switch_off_after_all_takes_finished_releases_the_unstarted_assembly(self):
        db = FakeDb()
        db.on = False
        for take in db.takes_:
            take["status"] = "completed"

        out = Harness(db).run()
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertEqual(db.count("begin_assembly"), 0)

    def test_a_job_left_while_storing_is_stored_again_under_the_same_ids_not_stopped(self):
        db = FakeDb()
        h = Harness(db)
        kf = db.takes_[0]
        kf["status"] = "running"
        db.seg["worker"] = "w-0"
        job = db.take_job(kf["id"], "w-0")
        db.jobs[job["job_id"]].update(submitting=True, task="task-img-key-9", status="processing")
        out = h.run()  # claimed by w-1: the job follows the lease
        self.assertEqual(out.result, "settled")
        self.assertEqual(kf["status"], "completed")
        self.assertEqual(h.adapters["img-key"].submits, 0)  # polled, never paid for again
        self.assertNotIn("processing", db.jobs[job["job_id"]]["steps"])

    def test_a_result_0171_refuses_fails_the_take_instead_of_leaving_the_segment(self):
        db = FakeDb()
        real = db.take_succeeded

        def refuse(take, worker, *a):
            if db._t(take)["kind"] == "keyframe" and db._t(take)["attempt"] == 1:
                raise fo.FilmRefused("invalid_params")
            return real(take, worker, *a)

        db.take_succeeded = refuse
        out = Harness(db).run()
        self.assertEqual(out.result, "settled")
        self.assertEqual(db.failed[0][:3], ("keyframe", "provider_error", "no_output"))


class Stops(unittest.TestCase):
    def test_invalid_legacy_output_stops_before_beginning_any_provider_take(self):
        for reason in ("film_too_long", "film_output_format"):
            with self.subTest(reason=reason):
                db = FakeDb()
                if reason == "film_too_long":
                    db.scenes_ = [{**db.scenes_[0], "id": tid(), "position": i, "planned_seconds": 30} for i in range(21)]
                else:
                    db.output["resolution"] = "4k"
                h = Harness(db)
                out = h.run()
                self.assertEqual((out.result, db.settles), ("settled", [reason]))
                self.assertEqual(db.count("begin"), 0)
                self.assertFalse(h.resolved)

    def test_invalid_legacy_output_polls_saved_tasks_but_never_submits_a_new_take(self):
        for task in (None, "task-img-key-9"):
            with self.subTest(task=task):
                db = FakeDb()
                db.output["resolution"] = "2k"
                keyframe = db.takes_[0]
                keyframe["status"] = "running"
                db.seg["worker"] = "w-0"
                job = db.take_job(keyframe["id"], "w-0")
                db.jobs[job["job_id"]]["task"] = task
                h = Harness(db)
                out = h.run()
                self.assertEqual((out.result, db.settles), ("settled", ["film_output_format"]))
                self.assertEqual(db.count("begin"), 1)
                self.assertEqual(h.adapters["img-key"].submits, 0)
                self.assertEqual(h.adapters["img-key"].polls, int(task is not None))
                self.assertEqual(db.count("begin_assembly"), 0)

    def test_past_the_deadline_no_take_begins_and_the_segment_settles(self):
        h = Harness(FakeDb(deadline="2000-01-01T00:00:00Z"))
        h.run()
        self.assertEqual(h.db.count("begin"), 0)
        self.assertEqual(h.db.settles, ["deadline"])

    def test_a_take_the_last_gate_ended_reads_provider_unavailable_not_provider_error(self):
        """0273: the vendor behind the key-frame model turned empty after the job was made, so advance 'submitting' ended the job
        (provider_unavailable) and answered False. The take keeps that word, and the job the database already ended is not
        finished a second time (BR-L-225)."""
        h = Harness()
        orig = h.db.advance_job

        def advance(job, worker, step, task=None, route=None):
            if step == "submitting" and h.db.jobs[job].get("capability", "t2i") == "t2i" and not h.db.jobs[job].get("gated"):
                h.db.jobs[job]["gated"] = True
                h.db.jobs[job]["status"] = "failed"
                h.db.jobs[job]["error_code"] = "provider_unavailable"
                return False
            return orig(job, worker, step, task, route)

        h.db.advance_job = advance
        h.db.job_error_code = lambda job: h.db.jobs[job].get("error_code")
        h.run()
        fails = [c for c in h.db.calls if c[0] == "failed"]
        self.assertTrue(fails, h.db.calls)
        self.assertEqual(fails[0][3], "provider_unavailable")
        self.assertTrue([j for j in h.db.jobs.values() if j.get("gated")])
        self.assertTrue(all(j["finished"] is None for j in h.db.jobs.values() if j.get("gated")), "an ended job is not finished again")

    def test_a_take_refused_at_advance_for_another_reason_stays_provider_error(self):
        h = Harness()
        orig = h.db.advance_job
        h.db.advance_job = lambda job, worker, step, task=None, route=None: (
            False if step == "submitting" else orig(job, worker, step, task, route))
        h.db.job_error_code = lambda job: None
        h.run()
        fails = [c for c in h.db.calls if c[0] == "failed"]
        self.assertTrue(fails)
        self.assertEqual({f[3] for f in fails}, {"provider_error"})

    def test_the_organizations_switch_going_off_stops_new_takes_and_settles(self):
        h = Harness()
        orig = h.db.begin_take

        def begin(take, worker):
            out = orig(take, worker)
            h.db.on = False  # switched off while the first take runs
            return out

        h.db.begin_take = begin
        h.run()
        self.assertEqual(h.db.count("begin"), 1)
        self.assertEqual(h.db.settles, ["film_studio_off"])

    # S2_GAPS G5: P4a refuses a film with any missing take, so once one failed for good every further take is charged for nothing.

    def test_a_key_frame_failing_twice_begins_no_clip_and_no_narration_and_settles_once_takes_failed(self):
        img = FakeAdapter("img-key", fail=[Err("provider_error")] * 2)
        h = Harness(adapters={"img-key": img, "vid-clip": FakeAdapter("vid-clip"), "tts-a": FakeAdapter("tts-a")})
        out = h.run()
        self.assertEqual(img.submits, 2)  # attempt 1 and 0171's one retry
        self.assertEqual([c for c in h.db.calls if c[0] == "begin"], [("begin", "keyframe", SA, 1), ("begin", "keyframe", SA, 2)])
        self.assertEqual((h.adapters["vid-clip"].submits, h.adapters["tts-a"].submits), (0, 0))
        self.assertEqual(h.db.count("begin_assembly"), 0)
        self.assertEqual(h.db.settles, ["takes_failed"])
        self.assertEqual((out.result, out.reason), ("settled", "takes_failed"))

    def test_a_superseded_attempt_1_with_its_attempt_2_planned_still_runs_the_retry_and_the_rest(self):
        # The one retry is not "failed for good": stopping here would turn every single provider hiccup into a dead film.
        img = FakeAdapter("img-key", fail=[Err("provider_error")])
        h = Harness(adapters={"img-key": img, "vid-clip": FakeAdapter("vid-clip"), "tts-a": FakeAdapter("tts-a")})
        h.run()
        kf = [(t["attempt"], t["status"]) for t in h.db.takes_ if t["kind"] == "keyframe"]
        self.assertEqual(kf, [(1, "superseded"), (2, "completed")])
        self.assertEqual((h.adapters["vid-clip"].submits, h.adapters["tts-a"].submits), (2, 2))  # the narration is voiced per scene
        self.assertEqual(h.db.settles, ["completed"])

    def test_a_clip_of_scene_2_failing_twice_begins_neither_scene_3s_clip_nor_the_narration(self):
        db = FakeDb()
        sc = "53000000-0000-4000-8000-000000000003"
        db.scenes_.append({"id": sc, "position": 2, "first_frame": "keyframe", "last_frame": "none", "shot_count": 1,
                           "planned_seconds": 6, "narration": "Then nothing."})
        # Scene 3 starts from its own key frame, so its clip's inputs are ready: only the film-level stop keeps it from beginning.
        db.takes_.insert(1, db._take("keyframe", sc, 0, "img-key", {"aspect_ratio": "16:9"}))
        db.takes_.insert(4, db._take("clip", sc, 1, "vid-clip", {"duration_s": 10}, duration=10))
        vid = FakeAdapter("vid-clip", fail=[None, Err("provider_error"), Err("provider_error")])
        h = Harness(db, adapters={"img-key": FakeAdapter("img-key"), "vid-clip": vid, "tts-a": FakeAdapter("tts-a")})
        h.run()
        self.assertEqual(vid.submits, 3)  # scene 1's clip, scene 2's clip and its one retry
        self.assertNotIn(("begin", "clip", sc, 1), h.db.calls)
        self.assertEqual(h.adapters["tts-a"].submits, 0)
        self.assertFalse(any(c[:2] == ("begin", "narration") for c in h.db.calls))
        self.assertEqual([t["status"] for t in h.db.takes_ if t["scene_id"] == sc], ["completed", "planned"])
        self.assertEqual(h.db.settles, ["takes_failed"])

    def test_a_take_running_from_an_earlier_worker_is_still_driven_after_another_failed_for_good(self):
        # In flight is in flight: its task is polled to the end (never resubmitted), and only then does the run stop.
        db = FakeDb()
        kf, clip_a, clip_b, narr = db.takes_
        kf["status"] = "failed"
        clip_a["status"] = "running"
        h = Harness(db)
        h.run()
        self.assertIn(("begin", "clip", SA, 1), h.db.calls)
        self.assertEqual(clip_a["status"], "completed")
        self.assertEqual((clip_b["status"], narr["status"]), ("planned", "planned"))
        self.assertEqual(h.adapters["tts-a"].submits, 0)
        self.assertEqual(h.db.settles, ["takes_failed"])

    def test_a_hold_0171_lost_ends_the_drive_without_a_settle_of_ours(self):
        h = Harness()
        h.db.begin_take = lambda take, worker: {"began": False, "reason": "hold_lost"}
        out = h.run()
        self.assertEqual((out.result, out.reason), ("settled_by_db", "hold_lost"))
        self.assertEqual(h.db.settles, [])


class Assembly(unittest.TestCase):
    def test_an_assembly_that_succeeds_settles_completed_once(self):
        h = Harness()
        h.run()
        self.assertEqual(h.db.count("settle"), 1)
        self.assertEqual(h.db.settles, ["completed"])
        self.assertEqual([c for c in h.db.calls if c[0] == "record_assembly"], [("record_assembly", True, "asm-asset")])

    def test_an_assembly_that_fails_settles_with_its_reason(self):
        def bad(seg, **k):
            h.db.record_assembly(seg["id"], k["worker_id"], False, None)
            return fo.AssemblyOutcome(False, None, "render_failed", "the render ran out of time")

        h = Harness(assemble=bad)
        h.run()
        self.assertEqual(h.db.settles, ["render_failed"])

    def test_a_completed_film_without_an_editable_cut_is_named_not_folded_into_a_plain_success(self):
        # film_assembly completes the film when 0257 refuses its cut (snapshot_invalid). If the orchestrator dropped `editor`, every
        # film could lose "Open in editor" after a timeline-format change and the worker would report nothing but "completed".
        def refused(seg, **k):
            h.db.record_assembly(seg["id"], k["worker_id"], True, "asm-asset")
            return SimpleNamespace(ok=True, asset_id="asm-asset", reason=None, recorded=True, editor="snapshot_invalid",
                                   detail="no editable cut (snapshot_invalid): Studio offers the film's download, not Open in editor")

        h = Harness(assemble=refused)
        with self.assertLogs("film_worker", level=logging.ERROR) as logs:
            out = h.run()
        self.assertEqual(h.db.settles, ["completed"])
        self.assertEqual(out.editor, "snapshot_invalid")
        line = next(m for m in logs.output if "editable cut" in m)
        self.assertIn(SEG, line)
        self.assertIn("editor=snapshot_invalid", line)

    def test_a_recorded_editable_cut_or_an_assembly_that_does_not_say_logs_no_error(self):
        for editor in ("recorded", None):
            with self.subTest(editor=editor):
                def fine(seg, **k):
                    h.db.record_assembly(seg["id"], k["worker_id"], True, "asm-asset")
                    return SimpleNamespace(ok=True, asset_id="asm-asset", reason=None, detail=None, recorded=True, editor=editor)

                h = Harness(assemble=fine)
                with self.assertNoLogs("film_worker", level=logging.ERROR):
                    out = h.run()
                self.assertEqual((h.db.settles, out.editor), (["completed"], editor))

    def test_a_failed_assembly_carries_no_editor_state(self):
        def bad(seg, **k):
            h.db.record_assembly(seg["id"], k["worker_id"], False, None)
            return SimpleNamespace(ok=False, asset_id=None, reason="render_failed", detail=None, recorded=True, editor="not_built")

        h = Harness(assemble=bad)
        out = h.run()
        self.assertEqual((h.db.settles, out.editor), (["render_failed"], None))

    def test_without_the_assembly_module_the_failure_is_recorded_then_settled(self):
        h = Harness()
        h.orch._assemble = None
        missing = ModuleNotFoundError("No module named 'modules.film_assembly'", name="modules.film_assembly")
        with mock.patch.object(fo.importlib, "import_module", side_effect=missing):
            h.run()
        self.assertEqual([c for c in h.db.calls if c[0] == "record_assembly"], [("record_assembly", False, None)])
        self.assertEqual(h.db.settles, ["assembly_unavailable"])
        self.assertLess(h.db.calls.index(("record_assembly", False, None)), h.db.calls.index(("settle", "assembly_unavailable")))

    def test_a_reclaim_during_the_assembly_runs_the_assembly_again(self):
        h = Harness()
        for t in h.db.takes_:
            t["status"] = "completed"
        h.db.seg["assembly"]["status"] = "running"
        h.run()
        self.assertEqual(h.db.count("begin"), 0)
        self.assertEqual(h.assembled, [(SEG, "w-1")])
        self.assertEqual(h.db.settles, ["completed"])

    def test_an_assembly_without_a_database_decision_is_left_for_the_next_claim_unsettled(self):
        class DbUnavailable(ConnectionError):
            pass

        def flaky(seg, **k):
            raise DbUnavailable("no answer")

        h = Harness(assemble=flaky)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "assembly_db_unavailable"))
        self.assertEqual(h.db.settles, [])
        self.assertEqual(h.db.count("record_assembly"), 0)
        self.assertEqual(h.db.seg["assembly"]["status"], "running")
        # The next claim runs the assembly again, and this time it answers.
        h.orch._assemble = None
        good = Harness(h.db, h.adapters)
        out = good.run()
        self.assertEqual(good.assembled, [(SEG, "w-1")])
        self.assertEqual(h.db.settles, ["completed"])

    def test_with_the_assembly_switched_off_it_is_not_begun_and_nothing_is_settled(self):
        h = Harness(env={})
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "assembly_switched_off"))
        self.assertEqual(h.db.count("begin_assembly"), 0)
        self.assertEqual(h.db.count("settle"), 0)
        self.assertEqual(h.assembled, [])

    def test_a_claimed_segment_whose_assembly_switch_flips_off_mid_run_follows_the_existing_path(self):
        env = {"NIGHTSHIFT_FILM_ASSEMBLY": "on"}
        h = Harness(env=env)
        orig = h.db.begin_take

        def begin(take, worker):
            out = orig(take, worker)
            env["NIGHTSHIFT_FILM_ASSEMBLY"] = "off"  # turned off while the takes run
            return out

        h.db.begin_take = begin
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "assembly_switched_off"))
        self.assertTrue(all(t["status"] == "completed" for t in h.db.takes_))
        self.assertEqual((h.db.count("begin_assembly"), h.db.count("settle")), (0, 0))

    def test_an_assembly_that_says_it_is_disabled_is_not_settled(self):
        class AssemblyDisabled(RuntimeError):
            pass

        def off(seg, **k):
            raise AssemblyDisabled("NIGHTSHIFT_FILM_ASSEMBLY is not on")

        h = Harness(assemble=off)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "assembly_switched_off"))
        self.assertEqual(h.db.settles, [])
        self.assertEqual(h.db.count("record_assembly"), 0)

    def test_a_missing_module_is_recorded_and_settled_even_with_the_switch_off(self):
        h = Harness(env={})
        h.orch._assemble = None
        missing = ModuleNotFoundError("No module named 'modules.film_assembly'", name="modules.film_assembly")
        with mock.patch.object(fo.importlib, "import_module", side_effect=missing):
            h.run()
        self.assertEqual(h.db.settles, ["assembly_unavailable"])

    def test_no_usable_clip_means_no_assembly(self):
        bad = FakeAdapter("vid-clip", fail=[Err("provider_error")] * 10)
        h = Harness(adapters={"img-key": FakeAdapter("img-key"), "tts-a": FakeAdapter("tts-a"), "vid-clip": bad})
        h.run()
        self.assertEqual(h.db.count("begin_assembly"), 0)
        self.assertEqual(h.assembled, [])
        self.assertEqual(h.db.count("settle"), 1)

    def test_the_lease_beats_through_the_assembly(self):
        h = Harness()
        h.orch.heartbeat_seconds = 0.01
        beats = []

        def slow(seg, **k):
            n = h.db.count("heartbeat")
            threading.Event().wait(0.2)
            beats.append(h.db.count("heartbeat") - n)
            h.db.record_assembly(seg["id"], k["worker_id"], True, "asm")
            return fo.AssemblyOutcome(True, "asm")

        h.orch._assemble = slow
        h.run()
        self.assertGreater(beats[0], 0)


class SentinelPins(unittest.TestCase):
    """Sentinel's triage of #853: L4, L5, L7 and D on the Python side."""

    def test_l7_a_switch_with_trailing_whitespace_reads_the_same_here_and_in_the_cli(self):
        from tools import film_worker as fw
        for value in ("on ", " on", "on\r", "on\n"):
            self.assertTrue(fo.switch_on({"X": value}, "X"), repr(value))
            self.assertTrue(fw.enabled({"NIGHTSHIFT_FILM_WORKER": value}), repr(value))
            h = Harness(env={"NIGHTSHIFT_FILM_ASSEMBLY": value})
            self.assertEqual(h.run().result, "settled", repr(value))  # claimed, so it also assembles
            self.assertEqual(h.db.settles, ["completed"], repr(value))
        self.assertFalse(fo.switch_on({"X": "ON"}, "X"))

    def test_l4_the_database_out_of_reach_during_the_assembly_records_no_failure(self):
        def down(seg, **k):
            raise fo.FilmUnavailable("film_heartbeat_segment: ConnectionError")

        h = Harness(assemble=down)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "assembly_db_unavailable"))
        self.assertEqual((h.db.count("record_assembly"), h.db.settles), (0, []))

    def test_l4_a_lease_lost_during_the_assembly_is_not_the_assemblys_failure(self):
        def lost(seg, **k):
            raise fo.FilmRefused("lease_lost")

        h = Harness(assemble=lost)
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "lease_lost"))
        self.assertEqual((h.db.count("record_assembly"), h.db.settles), (0, []))

    def test_l5_a_creative_job_call_out_of_reach_leaves_the_segment(self):
        h = Harness()

        def down(*a, **k):
            raise cw.CreativeFunctionMissing("advance_creative_job: HTTP 404")

        h.db.advance_job = down
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "db_unavailable"))
        self.assertEqual(h.db.settles, [])

    def test_d_switched_off_at_begin_stops_and_settles_and_fails_nothing(self):
        h = Harness()
        real = h.db.begin_take

        def begin(take, worker):
            if h.db._t(take)["kind"] == "clip":
                raise fo.FilmRefused("film_studio_disabled")
            return real(take, worker)

        h.db.begin_take = begin
        h.run()
        self.assertEqual(h.db.settles, ["film_studio_off"])
        self.assertFalse([f for f in h.db.failed if f[0] == "clip"])

    def test_d_switched_off_before_the_job_ends_the_take_with_the_switchs_word_not_provider_error(self):
        h = Harness()
        real = h.db.take_job

        def job(take, worker):
            if h.db._t(take)["kind"] == "clip":
                raise fo.FilmRefused("film_studio_disabled")
            return real(take, worker)

        h.db.take_job = job
        h.run()
        clip_fails = [f for f in h.db.failed if f[0] == "clip"]
        self.assertEqual([f[2] for f in clip_fails], ["film_studio_off"])
        self.assertNotIn("provider_error", [f[2] for f in h.db.failed])
        self.assertEqual(h.db.settles, ["film_studio_off"])

    def _refused_at_submitting(self, kind):
        """0287: 'submitting' refuses film_studio_disabled for the first take of `kind` (the switch went off after the worker's own
        check, which read on)."""
        h = Harness()
        real = h.db.advance_job
        refused = []

        def advance(job, worker, step, task=None, route=None):
            if step == "submitting" and not refused and next(t for t in h.db.takes_ if t["job"] == job)["kind"] == kind:
                refused.append(job)
                h.db.on = False  # the owner's switch went off after the worker's own check read it on
                raise fo.FilmRefused("film_studio_disabled")
            return real(job, worker, step, task, route)

        h.db.advance_job = advance
        out = h.run()
        self.assertEqual(len(refused), 1)
        return h, out

    def test_0287_switched_off_at_submitting_ends_the_take_off_now_sends_nothing_and_settles_off(self):
        h, out = self._refused_at_submitting("keyframe")
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertEqual([f[2] for f in h.db.failed], ["film_studio_off"])
        self.assertNotIn("provider_error", [f[2] for f in h.db.failed])
        self.assertEqual(sum(a.submits for a in h.adapters.values()), 0, "a paid call was made after the refusal")
        # The retry 0171 plans is never begun, and no other take is.
        self.assertEqual([c for c in h.db.calls if c[0] == "begin"], [("begin", "keyframe", SA, 1)])
        self.assertEqual(h.db.settles, ["film_studio_off"])

    def test_0287_switched_off_at_the_narrations_submitting_ends_it_off_without_voicing_a_scene(self):
        h, out = self._refused_at_submitting("narration")
        self.assertEqual((out.result, out.reason), ("settled", "film_studio_off"))
        self.assertEqual([f[0] for f in h.db.failed if f[2] == "film_studio_off"], ["narration"])
        self.assertEqual(h.adapters["tts-a"].submits, 0)
        self.assertEqual(h.db.settles, ["film_studio_off"])

    def test_0287_any_other_refusal_at_submitting_is_not_read_as_the_switch(self):
        h = Harness()

        def advance(job, worker, step, task=None, route=None):
            raise fo.FilmRefused("lease_lost")

        h.db.advance_job = advance
        out = h.run()
        self.assertEqual((out.result, out.reason), ("left", "lease_lost"))
        self.assertNotIn("film_studio_off", [f[2] for f in h.db.failed])

    def test_0287_filmrest_sends_submitting_through_its_own_rpc_so_the_word_survives(self):
        rest = fo.FilmRest("https://x.supabase.co", "k", session=None)
        sent = []

        def rpc(name, body):
            sent.append((name, body))
            raise fo.FilmRefused("film_studio_disabled", "Film Studio is switched off: no new take is sent")

        rest.rpc = rpc
        with self.assertRaises(fo.FilmRefused) as cm:
            rest.advance_job("job-1", "w-1", "submitting")
        self.assertEqual(cm.exception.word, "film_studio_disabled")
        self.assertEqual(sent, [("advance_creative_job", {"p_job": "job-1", "p_worker": "w-1", "p_step": "submitting",
                                                          "p_provider_task_id": None, "p_route": None})])

    def test_d_takes_left_unbegun_while_switched_off_settle_as_off_not_as_failed(self):
        # Lens on #1013: a running take reconciled while off can fail for good and end the loop without `stopped` set; the
        # takes still planned were never tried, so "takes_failed" would tell the person something untrue (rule 5).
        h = Harness()
        h.db.on = False
        h.db.takes_[0]["status"] = "failed"
        self.assertTrue(any(t["status"] == "planned" for t in h.db.takes_))
        h.orch._finish(h.db.seg["id"], "org-1", None)
        self.assertEqual(h.db.settles, ["film_studio_off"])

    def test_d_a_failed_take_with_nothing_left_planned_still_reads_takes_failed_while_off(self):
        h = Harness()
        h.db.on = False
        for t in h.db.takes_:
            t["status"] = "failed"
        h.orch._finish(h.db.seg["id"], "org-1", None)
        self.assertEqual(h.db.settles, ["takes_failed"])


class Secrets(unittest.TestCase):
    def test_a_secret_in_a_provider_message_reaches_no_log_and_no_stored_error(self):
        err = Err("unavailable", f"upstream said Authorization: Bearer {SECRET}")
        h = Harness(adapters={"img-key": FakeAdapter("img-key", fail=[err, err]), "tts-a": FakeAdapter("tts-a"),
                              "vid-clip": FakeAdapter("vid-clip")},
                    scrub=lambda s: s.replace(SECRET, "[redacted]"))
        with self.assertLogs("film_worker", level=logging.DEBUG) as logs:
            logging.getLogger("film_worker").info("start")
            h.run()
        self.assertNotIn(SECRET, "\n".join(logs.output))
        for f in h.db.failed:
            self.assertNotIn(SECRET, f[3] or "")
        for j in h.db.jobs.values():
            if j["finished"]:
                self.assertNotIn(SECRET, str(j["finished"]))


class Ebur128(unittest.TestCase):
    def test_the_summary_is_read_and_a_missing_one_is_unknown(self):
        tail = ("[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -17.3 LUFS\n    Threshold: -27.6 LUFS\n\n"
                "  Loudness range:\n    LRA:         3.1 LU\n\n  True peak:\n    Peak:       -1.8 dBFS\n")
        self.assertEqual(fo.parse_ebur128(tail), (-17.3, -1.8))
        self.assertEqual(fo.parse_ebur128("no summary here"), (None, None))


if __name__ == "__main__":
    unittest.main()
