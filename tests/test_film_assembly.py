"""Film Studio P4b (modules/film_assembly.py): one assembling segment → one finished, registered mp4.

What would break if these failed: an assembly that renders for a workspace the flag does not cover, a
crash that leaves the segment's money unrecorded, a retry that renders and charges twice, a missing
clip quietly rendered as a shorter film, a film whose sound drifts off its picture, a film longer or
shorter than its scenes, a 9:16 film rendered 16:9, or captions that cross from one scene into the next.

The fixture renders use the real editor path (timeline_render → render_backend → ffmpeg) on tiny clips
made here by ffmpeg; they skip where ffmpeg is not installed."""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
import urllib.request
import unittest
from pathlib import Path
from unittest import mock

from modules import film_assembly as fa
from modules import film_whisper as fw
# Breach's regressions (BR-L-207 to -210) need no database, so the unit suite runs them as well.
from tests.security.test_film_whisper_security import (  # noqa: F401
    ChildDecodeTest, ChildOutputTest, CueInjectionTest, TimingTest, WordCacheTest as SecWordCacheTest)
from modules import film_timeline as ft
from modules import media_library as ml

FFMPEG, FFPROBE = shutil.which("ffmpeg"), shutil.which("ffprobe")
ORG = "0a000000-0000-4000-8000-000000000001"
OTHER_ORG = "0a000000-0000-4000-8000-000000000002"
SEG = "5e000000-0000-4000-8000-000000000001"
FILM = "f1000000-0000-4000-8000-000000000001"
NARR = "aa000000-0000-4000-8000-000000000001"
ENV = {fa.ENABLE_ENV: "on"}


def _u(n: int, kind: int) -> str:
    return f"{kind:08x}-0000-4000-8000-{n:012x}"


# ── fakes ────────────────────────────────────────────────────────────────────

class FakeDb:
    """0171's assembly calls as the migration defines them: begin is idempotent while running; record
    happens once (a retry with the same outcome and file answers as it is, another is a conflict); the
    charge is the recorded length in whole minutes at the rate, never above the line."""

    def __init__(self, film, scenes, takes, assets, *, rate=2.0, line=10.0, worker="w-1"):
        self.film_row, self.scene_rows, self.take_rows = film, scenes, takes
        self.asset_rows = {ml.canonical_id(k): {"id": k, **v} for k, v in assets.items()}
        self.seg = {"id": SEG, "film_id": FILM, "org_id": ORG, "status": "running", "film_version": 1,
                    "assembly": {"status": "running", "asset_id": None, "charged_credits": None}}
        self.rate, self.line, self.worker = rate, line, worker
        self.calls = []
        self.record_failures = 0       # how many record calls raise a connection error first
        self.enabled_orgs = {ORG}      # film_studio_on_for(org)
        self.lease_alive = True        # film_heartbeat_segment
        self.discarded = []

    def org_enabled(self, org):
        self.calls.append(("org_enabled", org))
        return org in self.enabled_orgs

    def heartbeat(self, sid, worker):
        return self.lease_alive and worker == self.worker

    def discard_unrecorded(self, sid, asset):
        self.calls.append(("discard", asset))
        if self.seg["assembly"]["status"] == "running" or self.seg["assembly"]["asset_id"] == asset:
            return 0
        self.discarded.append(asset)
        self.asset_rows[asset]["deleted_at"] = "now"
        return 1

    # AssemblyStore
    def film(self, fid):
        return self.film_row

    def scenes(self, fid):
        return self.scene_rows

    def takes(self, sid):
        return self.take_rows

    def assets(self, org, ids):
        return [r for i, r in self.asset_rows.items() if i in {ml.canonical_id(x) for x in ids}
                and r.get("org_id", ORG) == org and not r.get("deleted_at")]

    def _lease(self, worker):
        if worker != self.worker:
            raise fa.DbRefused("film", 409, "lease_lost")

    def begin(self, sid, worker):
        self.calls.append(("begin", worker))
        self._lease(worker)
        # As 0171: answered as it is only while running; ended (or never begun) it refuses.
        if self.seg["assembly"]["status"] != "running":
            raise fa.DbRefused("film_begin_assembly", 409, "not_running")
        return json.loads(json.dumps(self.seg))

    def segment(self, sid):
        a = self.seg["assembly"]
        return {"id": SEG, "status": self.seg["status"], "assembly_status": a["status"],
                "assembly_asset_id": a["asset_id"], "assembly_charged_credits": a["charged_credits"]}

    def record(self, sid, worker, ok, asset):
        self.calls.append(("record", ok, asset))
        self._lease(worker)
        if self.record_failures:
            self.record_failures -= 1
            raise fa.DbUnavailable("database unreachable")
        a = self.seg["assembly"]
        if a["status"] in ("completed", "failed"):
            if ok != (a["status"] == "completed") or (ok and asset != a["asset_id"]):
                raise fa.DbRefused("film_record_assembly", 409, "idempotency_conflict")
            return json.loads(json.dumps(self.seg))
        charge = 0.0
        if ok:
            secs = self.asset_rows[asset]["duration_s"]
            charge = min(-(-secs // 60) * self.rate, self.line)
        a.update(status="completed" if ok else "failed", asset_id=asset if ok else None, charged_credits=charge)
        return json.loads(json.dumps(self.seg))

    def records(self):
        return [c for c in self.calls if c[0] == "record"]


class FakeMedia:
    """register_asset: the same id gets the same row (0038)."""

    def __init__(self, db: FakeDb):
        self.db = db
        self.registered = []

    def register(self, **kw):
        aid = kw["asset_id"]
        self.registered.append(aid)
        self.db.asset_rows.setdefault(aid, {"id": aid, "org_id": kw["org"], "kind": kw["kind"], "mime": kw["mime"],
                                            "duration_s": kw["duration_s"], "width": kw["width"],
                                            "height": kw["height"], "variants": kw["variants"], "source": kw["source"],
                                            "provenance": kw["provenance"]})
        return {"id": aid}


# ── a small film on disk ─────────────────────────────────────────────────────

def ff(*args):
    subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args], check=True, timeout=120)


class DiskFilm:
    """N scenes of one shot each, clips and narration written into a media_root laid out as the library.

    Scene 1's clip flashes white at FLASH_S into its clip; the narration beeps at the same film time, so
    the render's A/V sync can be read off the output."""

    FLASH_S = 1.0

    def __init__(self, root: Path, *, scenes=2, seconds=3, aspect="16:9", captions="none", words=True,
                 render_files=True):
        self.root = root
        w, h = ft.frame_for(aspect, "720p")
        self.film = {"id": FILM, "org_id": ORG, "aspect": aspect, "resolution": "720p", "transition_default": "cut",
                     "captions_mode": captions, "music_asset_id": None, "music_gain_db": None, "duck_db": None,
                     "language": "en"}
        self.scenes, self.takes, self.assets = [], [], {}
        segments, word_rows = [], []
        for i in range(scenes):
            sid, tid, res, last = _u(100 + i, 0x5), _u(1000 + i, 0x7), _u(2000 + i, 0xB), _u(3000 + i, 0xC)
            self.scenes.append({"id": sid, "position": i, "planned_seconds": seconds, "shot_count": 1,
                                "first_frame": "keyframe", "transition_in": None, "current_version": 1,
                                "narration": f"Scene {i + 1} speaks."})
            self.takes.append({"id": tid, "segment_id": SEG, "scene_id": sid, "kind": "clip", "shot_index": 1,
                               "version": 1, "attempt": 1, "status": "completed", "result_asset_id": res,
                               "result_last_frame_asset_id": last, "first_frame_asset_id": _u(4000 + i, 0xD),
                               "params": {}})
            self.assets[res] = {"org_id": ORG, "kind": "video", "mime": "video/mp4", "duration_s": seconds + 1.0,
                                "width": w, "height": h, "variants": []}
            # On the film's clock: the scene's words start NARRATION_LEAD_S into it, file time = film time.
            a = i * seconds + ft.NARRATION_LEAD_S
            segments.append({"scene_id": sid, "start_s": a, "end_s": a + seconds - 0.5})
            word_rows += [{"word": "Scene", "start": a + 0.1, "end": a + 0.5},
                          {"word": f"{i + 1}", "start": a + 0.5, "end": a + 0.9},
                          {"word": "speaks.", "start": a + 0.9, "end": a + 1.4}]
            if render_files:
                path = self._place(res)
                if i == 0:
                    ff("-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:r=30:d={seconds + 1}",
                       "-vf", f"drawbox=c=white:t=fill:enable='between(t,{self.FLASH_S},{self.FLASH_S + 0.2})'",
                       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", str(path))
                else:
                    ff("-f", "lavfi", "-i", f"color=c=0x202020:s={w}x{h}:r=30:d={seconds + 1}",
                       "-c:v", "libx264", "-pix_fmt", "yuv420p", "-f", "mp4", str(path))
        total = scenes * seconds
        params = {"segments": segments, "loudness_lufs": None, "true_peak_db": None}
        if words:
            params["words"] = word_rows
        self.takes.append({"id": _u(9000, 0x7), "segment_id": SEG, "scene_id": None, "kind": "narration",
                           "shot_index": 0, "version": 1, "attempt": 1, "status": "completed",
                           "result_asset_id": NARR, "params": params})
        self.assets[NARR] = {"org_id": ORG, "kind": "audio", "mime": "audio/mpeg", "duration_s": float(total),
                             "variants": []}
        if render_files:
            # Silence with a 1 kHz beep at the flash's film time.
            ff("-f", "lavfi", "-i", f"aevalsrc='0.8*sin(2*PI*1000*t)*between(t,{self.FLASH_S},{self.FLASH_S + 0.1})'"
               f":s=48000:d={total}", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3",
               str(self._place(NARR)))

    def _place(self, aid):
        d = ml.asset_dir(self.root, aid)
        d.mkdir(parents=True, exist_ok=True)
        return d / ml.VARIANT_FILES["original"]

    def db(self, **kw):
        return FakeDb(self.film, self.scenes, self.takes, self.assets, **kw)


def run(db: FakeDb, root: Path, *, worker="w-1", deps=None, **dk):
    deps = deps or fa.Deps(env=ENV, **dk)
    tools = ml.Tools(ffprobe=FFPROBE or "ffprobe", ffmpeg=FFMPEG or "ffmpeg")
    return fa.assemble_segment(db.seg, worker_id=worker, store=db, media=FakeMedia(db), media_root=root, tools=tools,
                               deps=deps)


def fake_render(length_s, w, h):
    """A render that writes a file the fake probe reads back as (length_s, w, h, sound)."""
    calls = []

    def render(norm, resolver, out, timings=None, **kw):
        calls.append(kw)
        if timings is not None:       # as render_backend reports a full-quality render
            timings.mode, timings.intermediate = "sequential", "fast"
        Path(out).write_bytes(b"\0" * 64)
        return out
    return render, calls, (lambda p: fa.Probed(length_s, w, h, True))


LINEAR = {"target": {"I": -14.0, "TP": -1.0, "LRA": 11.0}, "measured": {"I": -16.0, "TP": -4.0, "LRA": 5.0, "thresh": -26.0},
          "mode": "linear", "status": "linear", "result": {"I": -14.0, "TP": -2.0, "LRA": 5.0}}


def fake_mix(loudness=None):
    """film_mix.master without ffmpeg: the placeholder files here carry no sound to mix."""
    calls = []

    def mix(norm, cut, resolver, **kw):
        calls.append(cut)
        return fa.film_mix.Mixed(tracks=(), loudness=loudness or LINEAR, stem_shots=len((cut.sound or {}).get("stem", [])))
    mix.calls = calls
    return mix


def fake_store_file(db: FakeDb, root: Path, proxy_bytes=1000, duration=6.0):
    def store_file(path, *, asset_id, org_id, store, media_root, tools, provenance, **kw):
        d = ml.asset_dir(media_root, asset_id)
        d.mkdir(parents=True, exist_ok=True)
        (d / "proxy.mp4").write_bytes(b"\0" * proxy_bytes)
        return store.register(asset_id=asset_id, org=org_id, kind="video", mime="video/mp4", bytes=64, sha256="x",
                              source=kw.get("source"), width=1280, height=720, duration_s=duration,
                              provenance=provenance, derived_bytes=0, variants=["thumb", "proxy"],
                              parent_asset_id=None)
    return store_file


class Base(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)

    def fake_deps(self, db, *, length=6.0, w=1280, h=720, **kw):
        render, calls, probe = fake_render(length, w, h)
        self.render_calls = calls
        d = dict(env=ENV, render=render, probe=probe, store_file=fake_store_file(db, self.root),
                 store_captions=lambda path, **k: k["store"].register(
                     asset_id=k["asset_id"], org=k["org_id"], kind="caption", mime="text/vtt", bytes=10, sha256="x",
                     source="generated", width=None, height=None, duration_s=None, provenance=k["provenance"],
                     derived_bytes=0, variants=[], parent_asset_id=None),
                 has_audio=lambda p, m: False, mix=fake_mix(),
                 free_mb=lambda p: 1e9)
        d.update(kw)
        return fa.Deps(**d)

    def film(self, **kw):
        # Files on disk (so the resolver finds them) but placeholders: the render itself is faked.
        f = DiskFilm(self.root, render_files=False, **kw)
        for aid in f.assets:
            f._place(aid).write_bytes(b"\0")
        return f


# ── the flag ─────────────────────────────────────────────────────────────────

class FlagTest(Base):
    def test_a_workspace_the_database_does_not_enable_is_recorded_at_zero_and_never_assembled(self):
        f = self.film()
        for orgs in (set(), {OTHER_ORG}):
            db = f.db()
            db.enabled_orgs = orgs
            out = run(db, self.root, deps=self.fake_deps(db))
            self.assertEqual((out.ok, out.reason, out.recorded), (False, "assembly_not_enabled", True), orgs)
            self.assertEqual(self.render_calls, [])
            # The database said false: that is a decision, recorded at 0. Nothing begun, nothing rendered.
            self.assertEqual([c for c in db.calls if c[0] != "org_enabled"], [("record", False, None)])
            self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)

    def test_the_kill_switch_off_stops_before_the_database_and_records_nothing(self):
        f = self.film()
        for env in ({}, {fa.ENABLE_ENV: "off"}, {fa.ENABLE_ENV: "1"}):
            db = f.db()
            with self.assertRaises(fa.AssemblyDisabled):
                run(db, self.root, deps=self.fake_deps(db, env=env))
            self.assertEqual(db.calls, [], env)
            self.assertEqual(self.render_calls, [])
            self.assertEqual(db.seg["assembly"]["status"], "running")

    def test_a_flag_the_database_cannot_answer_assembles_nothing_and_records_nothing(self):
        f = self.film()
        db = f.db()

        def unanswered(org):
            raise fa.DbUnavailable("film_studio_on_for did not answer")
        db.org_enabled = unanswered
        with self.assertRaises(fa.DbUnavailable):
            run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(db.records(), [])
        self.assertEqual(self.render_calls, [])

    def test_the_enabled_workspace_is_assembled(self):
        f = self.film()
        db = f.db()
        out = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(out.ok, out)
        self.assertEqual(len(self.render_calls), 1)


class EditorSnapshotTest(Base):
    def record_editor(self, db, seg, worker, asset, snapshot):
        return db.record(seg, worker, True, asset)

    def test_the_master_record_uses_the_exact_rendered_sources_and_sidecar_cues(self):
        film = self.film(captions="sidecar")
        # A saved dialogue scene carries its lines (0264's film_scenes_sound_check); film_timeline refuses one that does not.
        film.scenes[1].update(transition_in="crossfade", sound_role="dialogue",
                              dialogue=[{"speaker": "Aziz", "line": "Salom, dada!", "lang": "uz"}])
        db = film.db()
        db.record_editor = mock.Mock(side_effect=lambda *args: self.record_editor(db, *args))
        deps = self.fake_deps(db, has_audio=lambda path, mime: True)

        outcome = run(db, self.root, deps=deps)
        self.assertTrue(outcome.ok, outcome)
        args = db.record_editor.call_args.args
        self.assertEqual(args[:3], (SEG, "w-1", outcome.asset_id))
        snapshot = args[3]
        cut = deps.mix.calls[0]
        self.assertEqual(snapshot["doc"], cut.doc)
        self.assertEqual(snapshot["sound"], cut.sound)
        self.assertEqual(snapshot["cut_sha256"], ft.cut_hash(snapshot["doc"], snapshot["sound"]))
        self.assertEqual(snapshot["vtt_asset_id"], outcome.captions_asset_id)
        self.assertEqual(snapshot["caption_mode"], "sidecar")
        self.assertNotIn("captions", snapshot["doc"])
        self.assertEqual(snapshot["caption_cues"], list(cut.caption_cues))
        self.assertEqual(len(snapshot["caption_cues"]), 2)
        self.assertEqual(snapshot["caption_cues"][0]["text"], "Scene 1 speaks.")
        self.assertEqual(snapshot["dialogue_regions"], [{
            "scene_id": film.scenes[1]["id"], "start_s": 3.25, "end_s": 5.75,
        }])
        self.assertEqual(snapshot["plan"]["audio"]["narration"]["take_id"], film.takes[-1]["id"])
        for scene, take, clip in zip(snapshot["plan"]["scenes"], film.takes, cut.doc["tracks"][0]["clips"]):
            self.assertEqual(scene["shots"][0]["take_id"], take["id"])
            self.assertEqual(scene["shots"][0]["timeline_clip_id"], clip["id"])
        self.assertEqual(snapshot["asset_ids"], sorted(film.assets))
        self.assertEqual(db.records(), [("record", True, outcome.asset_id)])

    def test_a_stored_cut_is_named_recorded(self):
        db = self.film().db()
        db.record_editor = mock.Mock(side_effect=lambda *args: self.record_editor(db, *args))
        outcome = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(outcome.ok, outcome)
        self.assertEqual(outcome.editor, "recorded")
        self.assertNotIn("editable cut", outcome.detail or "")

    def test_a_refused_cut_delivers_the_film_once_and_names_why_editing_is_unavailable(self):
        # The film is good (rendered, probed, registered) and is what the price is for, so it completes and is charged
        # once. What it must not be is a plain success: the refusal is named on the outcome and logged as an error, and
        # Studio's read of the cut answers editor_snapshot_missing, so "Open in editor" is never offered for it.
        db = self.film().db()
        db.record_editor = mock.Mock(side_effect=fa.DbRefused("film_record_editor_assembly", 400, "snapshot_invalid"))
        with self.assertLogs(fa.logger, level="ERROR") as logs:
            outcome = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(outcome.ok, outcome)
        db.record_editor.assert_called_once()
        self.assertEqual(db.records(), [("record", True, outcome.asset_id)])
        self.assertEqual(outcome.editor, "snapshot_invalid")
        self.assertIn("no editable cut (snapshot_invalid)", outcome.detail)
        self.assertTrue(any("snapshot_invalid" in line and SEG in line for line in logs.output), logs.output)

    def test_a_database_without_the_snapshot_rpc_completes_the_film_and_says_so(self):
        db = self.film().db()
        db.record_editor = mock.Mock(return_value=None)
        outcome = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(outcome.ok, outcome)
        db.record_editor.assert_called_once()
        self.assertEqual(db.records(), [("record", True, outcome.asset_id)])
        self.assertEqual(outcome.editor, "unsupported")
        self.assertIn("no editable cut (unsupported)", outcome.detail)

    def test_a_cut_the_worker_could_not_build_is_named_not_built(self):
        db = self.film().db()
        db.record_editor = mock.Mock()
        with mock.patch.object(fa.film_editor_snapshot, "build_snapshot", side_effect=ValueError("bad cut")), \
                self.assertLogs(fa.logger, level="ERROR"):
            outcome = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(outcome.ok, outcome)
        db.record_editor.assert_not_called()
        self.assertEqual(db.records(), [("record", True, outcome.asset_id)])
        self.assertEqual(outcome.editor, "not_built")

    def test_any_other_refusal_of_the_cut_is_not_turned_into_a_completed_film(self):
        db = self.film().db()
        db.record_editor = mock.Mock(side_effect=fa.DbRefused("film_record_editor_assembly", 409, "idempotency_conflict"))
        outcome = run(db, self.root, deps=self.fake_deps(db))
        self.assertFalse(outcome.ok, outcome)
        self.assertEqual(outcome.reason, "store_failed")
        self.assertNotIn(("record", True, outcome.asset_id), db.records())

    def test_a_retry_uses_the_registered_master_and_checks_the_saved_sidecar_before_staging(self):
        for changed_sidecar in (False, True):
            with self.subTest(changed_sidecar=changed_sidecar):
                db = self.film(captions="sidecar").db()
                db.record_editor = mock.Mock(side_effect=fa.DbUnavailable("timeout recording editable cut"))
                deps = self.fake_deps(db)
                original_store = deps.store_captions
                original_path = []

                def persist_caption(path, *, asset_id, **kwargs):
                    registered = original_store(path, asset_id=asset_id, **kwargs)
                    target = ml.asset_file(self.root, asset_id, "original")
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(path.read_bytes())
                    original_path.append(target)
                    return registered

                deps.store_captions = persist_caption
                with self.assertRaises(fa.DbUnavailable):
                    run(db, self.root, deps=deps)
                original_args = db.record_editor.call_args.args
                if changed_sidecar:
                    original_path[0].write_text("WEBVTT\n\n", encoding="utf-8")
                db.record_editor = mock.Mock(side_effect=lambda *args: self.record_editor(db, *args))
                outcome = run(db, self.root, deps=deps)
                self.assertTrue(outcome.ok, outcome)
                self.assertFalse(outcome.rendered)
                self.assertEqual(db.records(), [("record", True, outcome.asset_id)])
                if changed_sidecar:
                    db.record_editor.assert_not_called()
                else:
                    db.record_editor.assert_called_once_with(*original_args)


# ── money and retries ────────────────────────────────────────────────────────

class MoneyTest(Base):
    def test_a_crash_mid_assembly_is_recorded_at_zero_so_settle_releases_the_line(self):
        f = self.film()
        db = f.db()

        def boom(*a, **k):
            raise KeyError("something nobody expected")
        with self.assertRaises(KeyError):
            run(db, self.root, deps=self.fake_deps(db, store_file=boom))
        self.assertEqual(db.records(), [("record", False, None)])
        self.assertEqual(db.seg["assembly"], {"status": "failed", "asset_id": None, "charged_credits": 0.0})
        self.assertFalse((self.root / fa.WORK_DIRNAME / SEG).exists(), "the work folder is left behind")

    def test_a_render_that_fails_is_recorded_at_zero_by_name(self):
        f = self.film()
        db = f.db()

        def render(*a, **k):
            raise RuntimeError("ffmpeg exit 1")
        out = run(db, self.root, deps=self.fake_deps(db, render=render))
        self.assertEqual((out.ok, out.reason), (False, "render_failed"))
        self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)

    def test_a_rerun_after_a_crash_before_the_record_reuses_the_file_and_charges_once(self):
        f = self.film()
        db = f.db()
        db.record_failures = 1          # registered, then the database went away before the record
        with self.assertRaises(fa.DbUnavailable):
            run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(db.seg["assembly"]["status"], "running")
        self.assertEqual(db.records(), [("record", True, db.records()[0][2])], "a lost record was turned into a failure")
        first_renders = len(self.render_calls)
        out = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(out.ok, out)
        self.assertFalse(out.rendered, "the second attempt rendered the same cut again")
        self.assertEqual(first_renders, 1)
        self.assertEqual(self.render_calls, [])
        self.assertEqual(db.seg["assembly"]["charged_credits"], 2.0)   # 6 s → 1 minute × 2
        # Called again after it completed: answered as it is, nothing rendered or recorded again.
        n = len(db.records())
        again = run(db, self.root, deps=self.fake_deps(db))
        self.assertTrue(again.ok)
        self.assertEqual(again.asset_id, out.asset_id)
        self.assertEqual(len(db.records()), n)
        self.assertEqual(db.seg["assembly"]["charged_credits"], 2.0)

    def test_the_master_id_is_the_cut_so_a_changed_film_is_a_new_file(self):
        self.assertEqual(fa.master_asset_id(SEG, "a" * 64), fa.master_asset_id(SEG, "a" * 64))
        self.assertNotEqual(fa.master_asset_id(SEG, "a" * 64), fa.master_asset_id(SEG, "b" * 64))
        self.assertNotEqual(fa.master_asset_id(SEG, "a" * 64), fa.captions_asset_id(SEG, "a" * 64))

    def test_a_lost_lease_records_nothing(self):
        f = self.film()
        db = f.db(worker="w-2")
        out = run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual((out.ok, out.reason), (False, "lease_lost"))
        self.assertEqual(db.records(), [])
        self.assertEqual(self.render_calls, [])


# ── no silent fallback ───────────────────────────────────────────────────────

class LoudFailureTest(Base):
    def assert_fails(self, db, reason, **kw):
        out = run(db, self.root, deps=self.fake_deps(db, **kw))
        self.assertEqual((out.ok, out.reason), (False, reason), out.detail)
        self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)
        self.assertTrue(out.detail)
        return out

    def test_a_missing_clip_fails_the_film_never_renders_a_shorter_one(self):
        f = self.film(scenes=3)
        f.takes[1]["status"] = "failed"
        db = f.db()
        self.assert_fails(db, "take_failed")
        self.assertEqual(self.render_calls, [])

    def test_a_clip_deleted_from_the_library_fails_by_name(self):
        f = self.film(scenes=2)
        db = f.db()
        del db.asset_rows[f.takes[1]["result_asset_id"]]
        self.assert_fails(db, "asset_unavailable")
        self.assertEqual(self.render_calls, [])

    def test_a_clip_whose_file_is_gone_from_the_volume_fails_before_rendering(self):
        f = self.film()
        (ml.asset_dir(self.root, f.takes[0]["result_asset_id"]) / "original").unlink()
        self.assert_fails(f.db(), "asset_unavailable")
        self.assertEqual(self.render_calls, [])

    def test_too_little_disk_for_full_quality_fails_instead_of_the_compact_fallback(self):
        f = self.film()
        out = self.assert_fails(f.db(), "disk_low", free_mb=lambda p: 1.0)
        self.assertIn("free space", out.detail)
        self.assertEqual(self.render_calls, [])

    def test_an_output_shorter_than_its_scenes_fails(self):
        f = self.film()
        render, _c, probe = fake_render(5.5, 1280, 720)
        self.assert_fails(f.db(), "output_mismatch", render=render, probe=probe)

    def test_an_output_in_the_wrong_frame_fails(self):
        f = self.film()
        render, _c, probe = fake_render(6.0, 720, 1280)
        self.assert_fails(f.db(), "output_mismatch", render=render, probe=probe)

    def test_an_output_without_its_sound_fails(self):
        f = self.film()
        render, _c, _p = fake_render(6.0, 1280, 720)
        self.assert_fails(f.db(), "output_mismatch", render=render, probe=lambda p: fa.Probed(6.0, 1280, 720, False))

    def test_narration_scenes_without_a_narration_take_fail(self):
        f = self.film()
        f.takes[:] = [t for t in f.takes if t["kind"] != "narration"]
        self.assert_fails(f.db(), "narration_missing")

    def test_a_review_copy_over_the_supabase_object_ceiling_fails(self):
        f = self.film()
        db = f.db()
        self.assert_fails(db, "review_copy_too_large",
                          store_file=fake_store_file(db, self.root, proxy_bytes=fa.REVIEW_COPY_MAX_BYTES + 1))

    def test_captions_asked_for_and_not_transcribable_fail(self):
        f = self.film(captions="sidecar", words=False)

        def deaf(path, language, mime):
            raise RuntimeError("no model")
        self.assert_fails(f.db(), "captions_failed", transcribe=deaf)


# ── Lens / Breach findings ──────────────────────────────────────────────────

class FakeResponse:
    def __init__(self, status, body):
        self.status_code, self._body = status, body
        self.content = b"x" if body is not None else b""

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


class FakeHttp:
    """PostgREST as the gateway answers: per rpc name, a (status, body) or an exception."""

    def __init__(self, answers):
        self.answers, self.sent = answers, []

    def request(self, method, url, **kw):
        name = url.rsplit("/", 1)[-1]
        self.sent.append((name, kw.get("json")))
        a = self.answers.get(name, (200, True))
        if isinstance(a, Exception):
            raise a
        return FakeResponse(*a)


class ReviewCopyCapTest(Base):
    """The review copy is encoded for the 50 MB object ceiling (docs/studio/S4_GAPS.md G2): a 10-minute film of real
    AI clips gave a 49.37 MB uncapped proxy, and a cross-fade film is expected near 63 MB. What would break: a paid,
    rendered film failed over its preview, the cap made silently, a short film's copy tagged at an H.264 level a
    phone refuses, or a refusal that tells the person to retry what cannot change."""

    def test_the_cap_is_what_fits_45_mb_with_the_sound(self):
        self.assertEqual(fa.review_maxrate_kbps(600), 504)        # 45 MB x 8 / 600 s = 600 kb/s, less 96 of AAC
        self.assertEqual(fa.review_maxrate_kbps(180), 1904)
        # A guard only: no film the timeline allows reaches the floor.
        self.assertGreater(fa.review_maxrate_kbps(ft.MAX_FILM_S), fa.REVIEW_MIN_VIDEO_KBPS)
        self.assertEqual(fa.review_maxrate_kbps(10_000), fa.REVIEW_MIN_VIDEO_KBPS)
        # What it allows, sound and video at the cap plus one VBV buffer, fits the ceiling with room for the container.
        cap = fa.review_maxrate_kbps(600)
        self.assertLessEqual(((cap + fa.REVIEW_AUDIO_KBPS) * 600 + 2 * cap) * 1000 / 8, fa.REVIEW_TARGET_BYTES + 200_000)
        self.assertLess(fa.REVIEW_TARGET_BYTES, fa.REVIEW_COPY_MAX_BYTES)

    def test_a_short_film_is_capped_at_the_top_so_its_h264_level_stays_phone_safe(self):
        # Uncapped at the top the formula gives 35,904 kb/s at 10 s, which x264 tags level 4.1 (6.2 at 1 s).
        for secs in (0.5, 1, 10, 30, 60):
            self.assertEqual(fa.review_maxrate_kbps(secs), fa.REVIEW_MAX_VIDEO_KBPS, secs)
        self.assertLessEqual(fa.REVIEW_MAX_VIDEO_KBPS, 2500)

    def test_a_length_that_is_not_a_positive_finite_number_is_refused(self):
        for bad in (0, 0.0, -1, float("nan"), float("inf")):
            with self.assertRaises(ValueError, msg=bad):
                fa.review_maxrate_kbps(bad)

    def stored_with(self, scenes: int, seconds: int):
        f = self.film(scenes=scenes, seconds=seconds)
        db = f.db()
        length = float(scenes * seconds)
        inner = fake_store_file(db, self.root, duration=length)
        calls = []

        def store_file(path, **kw):
            calls.append(kw)
            return inner(path, **kw)
        out = run(db, self.root, deps=self.fake_deps(db, length=length, store_file=store_file))
        self.assertTrue(out.ok, (out.reason, out.detail))
        (call,) = calls
        return call, db.asset_rows[out.asset_id]

    def test_a_ten_minute_film_stores_its_master_with_the_review_copy_capped_at_504_kbps_and_says_so(self):
        call, row = self.stored_with(60, 10)
        self.assertEqual(call["proxy_maxrate_kbps"], 504)
        # Recorded on the film's own row: "we capped the preview" survives into what a person reads (rule 5).
        self.assertEqual(row["provenance"]["review_copy"],
                         {"video_maxrate_kbps": 504, "target_bytes": fa.REVIEW_TARGET_BYTES})

    def test_a_ten_second_film_gets_the_top_cap(self):
        call, row = self.stored_with(2, 5)
        self.assertEqual(call["proxy_maxrate_kbps"], fa.REVIEW_MAX_VIDEO_KBPS)
        self.assertEqual(row["provenance"]["review_copy"]["video_maxrate_kbps"], fa.REVIEW_MAX_VIDEO_KBPS)

    def test_a_review_copy_still_too_large_names_the_copy_and_its_cap_and_never_says_retry_or_shorten(self):
        f = self.film()
        db = f.db()
        out = self.assert_fails(db, "review_copy_too_large",
                                store_file=fake_store_file(db, self.root, proxy_bytes=fa.REVIEW_COPY_MAX_BYTES + 1))
        self.assertIn("50.01 MB at the 2500 kb/s cap", out.detail)   # rounded up: never "50.00 MB, above the 50 MB"
        self.assertIn("report it", out.detail)
        for wrong in ("shorten", "retry"):
            self.assertNotIn(wrong, out.detail)

    def check(self, provenance):
        aid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        d = ml.asset_dir(self.root, aid)
        d.mkdir(parents=True, exist_ok=True)
        (d / "proxy.mp4").write_bytes(b"\0" * (fa.REVIEW_COPY_MAX_BYTES + 1))
        row = {"source": "generated", "duration_s": 6.0, "variants": ["proxy"], "provenance": provenance}
        with self.assertRaises(fa.AssemblyFailed) as cm:
            fa._check_master(row, self.root, aid, 6.0)
        self.assertEqual(cm.exception.reason, "review_copy_too_large")
        return cm.exception.detail

    def test_a_master_stored_before_the_cap_does_not_claim_one(self):
        # Crash recovery hands in a file an earlier attempt registered; one from before this change was not capped.
        for prov in ({}, {"film_segment_id": SEG}, {"review_copy": "garbage"}, None):
            detail = self.check(prov)
            self.assertNotIn("cap", detail, prov)
            self.assertIn("report it", detail)
        self.assertIn("at the 504 kb/s cap", self.check({"review_copy": {"video_maxrate_kbps": 504}}))

    def test_a_capped_proxy_encode_that_fails_is_review_copy_missing_named_in_the_log_and_not_retried(self):
        f = self.film()
        db = f.db()
        mp4 = b"\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41" + b"\x00" * 16

        def render(norm, resolver, out, timings=None, **kw):
            if timings is not None:
                timings.mode, timings.intermediate = "sequential", "fast"
            Path(out).write_bytes(mp4)
            return out

        def runner(argv, beat, **_k):
            if "-maxrate" in argv:      # the capped review copy's encode fails
                return 1
            Path(argv[-1]).write_bytes(b"\xff\xd8\xff" + b"\0" * 10)
            return 0

        def store_file(path, **kw):   # the real store_generated, with ffmpeg and ffprobe faked
            return ml.store_generated(path, runner=runner,
                                      prober=lambda *a: ml.Probe("video", "video/mp4", 1280, 720, 6.0), **kw)
        with self.assertLogs("modules.media_library", "WARNING") as logs:
            out = self.assert_fails(db, "review_copy_missing", render=render, store_file=store_file)
        self.assertTrue(any("no proxy for" in m and "ffmpeg exit 1" in m for m in logs.output), logs.output)
        self.assertIn("report it", out.detail)
        self.assertNotIn("retry", out.detail)

    assert_fails = LoudFailureTest.assert_fails


class RestStoreTest(unittest.TestCase):
    def store(self, answers):
        media = ml.MediaStore("http://db.invalid", "service-key-placeholder", session=FakeHttp(answers))
        return fa.AssemblyStore(media), media.http()

    def test_a_gateway_5xx_is_not_a_refusal(self):
        st, http = self.store({"film_record_assembly": (503, ValueError("html, not json"))})
        with self.assertRaises(fa.DbUnavailable):
            st.record(SEG, "w-1", True, NARR)

    def test_a_4xx_with_the_databases_code_and_word_is_a_refusal(self):
        for body in ({"code": "NS409", "message": "lease_lost"}, {"code": "P0001", "message": "lease_lost"}):
            st, _ = self.store({"film_record_assembly": (400, body)})
            with self.assertRaises(fa.DbRefused) as cm:
                st.record(SEG, "w-1", True, NARR)
            self.assertEqual(cm.exception.word, "lease_lost")

    def test_a_gateway_4xx_without_the_databases_word_is_not_a_refusal(self):
        for status, body in ((429, {"message": "API rate limit exceeded"}),
                             (401, {"code": "PGRST301", "message": "JWT expired"}),
                             (404, {"code": "PGRST202", "message": "Could not find the function"}),
                             (400, {"code": "NS409", "message": "Not a machine word"})):
            st, _ = self.store({"film_record_assembly": (status, body)})
            with self.assertRaises(fa.DbUnavailable, msg=(status, body)):
                st.record(SEG, "w-1", True, NARR)

    def test_no_answer_at_all_is_not_a_refusal(self):
        st, _ = self.store({"film_begin_assembly": OSError("connection reset")})
        with self.assertRaises(fa.DbUnavailable):
            st.begin(SEG, "w-1")

    def test_the_flag_is_only_ever_a_plain_true_or_false_from_the_database(self):
        self.assertTrue(self.store({"film_studio_on_for": (200, True)})[0].org_enabled(ORG))
        self.assertFalse(self.store({"film_studio_on_for": (200, False)})[0].org_enabled(ORG))
        # Missing (its migration not applied), a string, a null, a refusal: no answer, never "on".
        for a in ((404, {"code": "PGRST202", "message": "Could not find the function"}), (200, "true"), (200, None),
                  (400, {"code": "NS400", "message": "invalid_params"})):
            with self.assertRaises(fa.DbUnavailable, msg=a):
                self.store({"film_studio_on_for": a})[0].org_enabled(ORG)

    def test_a_large_film_reads_its_files_in_small_requests(self):
        st, http = self.store({})
        calls = []
        st._get = lambda table, params: calls.append(params["id"]) or []
        st.assets(ORG, [_u(i, 0xB) for i in range(130)])
        self.assertEqual(len(calls), 3)
        self.assertTrue(all(c.count(",") < fa.ID_CHUNK for c in calls))


class FilmWorkerCallTest(Base):
    """The film worker's exact call (modules/film_orchestrator.FilmOrchestrator._run_assembly): a TypeError there would
    record every assembly as failed."""

    def test_the_film_workers_call_and_its_rest_client_are_accepted(self):
        import inspect
        from modules import film_orchestrator as fo
        src = inspect.getsource(fo.FilmOrchestrator._run_assembly)
        self.assertIn("assemble(dict(seg), worker_id=self.worker_id, db=self.db, media_root=self.media_root, "
                      "tools=self.tools)", src)
        rest = fo.FilmRest("http://db.invalid", "service-key-placeholder", session=FakeHttp({}))
        st, media = fa.clients_from(rest)
        self.assertEqual((st.media.url, media.url), ("http://db.invalid", "http://db.invalid"))
        sig = inspect.signature(fa.assemble_segment)
        sig.bind({}, worker_id="w-1", db=rest, media_root=self.root, tools=None)   # raises TypeError if the call drifts

    def test_a_db_without_its_url_and_key_is_a_clear_error(self):
        with self.assertRaises(TypeError):
            fa.clients_from(object())


class FindingsTest(Base):
    def test_a_5xx_on_the_success_record_keeps_the_rendered_film_and_the_assembly_running(self):
        f = self.film()
        db = f.db()
        real = db.record

        def record(sid, worker, ok, asset):
            if ok:
                db.calls.append(("record", ok, asset))
                raise fa.DbUnavailable("film_record_assembly: HTTP 503")
            return real(sid, worker, ok, asset)
        db.record = record
        with self.assertRaises(fa.DbUnavailable):
            run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(db.seg["assembly"]["status"], "running")
        self.assertNotIn(("record", False, None), db.calls)

    def test_a_lost_answer_from_register_asset_keeps_the_rendered_film_and_the_assembly_running(self):
        import requests
        for err in (requests.ReadTimeout("read timed out"), requests.ConnectionError("connection reset")):
            f = self.film()
            db = f.db()
            stored = fake_store_file(db, self.root)

            def flaky(path, **kw):
                stored(path, **kw)        # the row is written; the answer is lost on the way back
                raise err
            with self.assertRaises(fa.DbUnavailable, msg=type(err).__name__):
                run(db, self.root, deps=self.fake_deps(db, store_file=flaky))
            self.assertEqual(db.records(), [], "a lost answer was recorded as the film's failure")
            self.assertEqual(db.seg["assembly"]["status"], "running")
            again = run(db, self.root, deps=self.fake_deps(db))
            self.assertTrue(again.ok and not again.rendered, again)
            self.assertEqual(len(db.records()), 1)

    def test_dropped_words_are_recorded_on_the_film_and_in_the_outcome(self):
        f = self.film(captions="sidecar", words=False)

        def transcribe(path, language, mime):
            return [{"word": "Scene", "start": 0.35, "end": 0.7}, {"word": "uh", "start": 2.8, "end": 3.0}]
        db = f.db()
        out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
        self.assertTrue(out.ok, out)
        self.assertEqual(out.dropped_words, ({"word": "uh", "start_s": 2.8, "end_s": 3.0, "reason": "outside_speech"},))
        self.assertIn("1 word(s) dropped from the captions (outside speech: 1)", out.detail)
        prov = db.asset_rows[out.asset_id]["provenance"]["captions_dropped_words"]
        self.assertEqual((prov["count"], prov["words"][0]["start_s"]), (1, 2.8))

    def test_fifty_long_hallucinated_words_keep_the_films_provenance_under_0038s_16_kb(self):
        # Whisper's invented "words" have no length limit; 50 x 500 characters on the row would fail 0038's
        # pg_column_size(provenance) <= 16384 check and with it the store of a paid film.
        f = self.film(captions="sidecar", words=False)

        def transcribe(path, language, mime=None):
            return ([{"word": "Scene", "start": 0.35, "end": 0.7}]
                    + [{"word": chr(0x41 + i % 26) * 500, "start": 2.8 + i * 0.003, "end": 2.802 + i * 0.003}
                       for i in range(60)])
        db = f.db()
        out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
        self.assertTrue(out.ok, out)
        prov = db.asset_rows[out.asset_id]["provenance"]
        self.assertLess(len(json.dumps(prov, ensure_ascii=False).encode()), 16384)
        dropped = prov["captions_dropped_words"]
        self.assertEqual(dropped["count"], 60)                     # the whole number, always
        self.assertEqual(len(dropped["words"]), 50)
        for w in dropped["words"]:
            self.assertLessEqual(len(w["word"]), fa.DROPPED_WORD_CHARS)
            self.assertTrue(w["word"].endswith("\u2026"), w["word"][-3:])
        self.assertEqual(dropped["words"][0]["start_s"], 2.8)

    def test_a_5xx_on_begin_records_nothing(self):
        f = self.film()
        db = f.db()

        def begin(sid, worker):
            raise fa.DbUnavailable("film_begin_assembly: HTTP 502")
        db.begin = begin
        with self.assertRaises(fa.DbUnavailable):
            run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(db.records(), [])
        self.assertEqual(self.render_calls, [])

    def test_a_refused_begin_is_reported_and_records_nothing(self):
        f = self.film()
        db = f.db()
        db.seg["assembly"]["status"] = "planned"     # S6 called before film_begin_assembly
        out = run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual((out.ok, out.reason, out.recorded), (False, "not_running", False))
        self.assertEqual(db.records(), [])

    def test_a_render_that_fell_back_to_the_compact_encode_fails(self):
        f = self.film()
        db = f.db()
        render, _c, probe = fake_render(6.0, 1280, 720)

        def degraded(*a, timings=None, **kw):
            timings.mode, timings.intermediate = "fallback", "compact"
            return render(*a, **kw)
        out = run(db, self.root, deps=self.fake_deps(db, render=degraded, probe=probe))
        self.assertEqual((out.ok, out.reason), (False, "render_degraded"))
        self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)

    def test_a_render_that_outlived_its_lease_registers_nothing(self):
        f = self.film()
        db = f.db()
        db.lease_alive = False
        media_regs = []
        deps = self.fake_deps(db)
        out = run(db, self.root, deps=deps)
        self.assertEqual((out.ok, out.reason), (False, "lease_lost"))
        self.assertEqual(db.records(), [])
        self.assertFalse(any(a.get("provenance") for a in db.asset_rows.values() if a.get("kind") == "video"
                             and a["id"] not in f.assets))

    def test_a_file_registered_before_the_lease_was_lost_is_discarded_once_the_assembly_ended(self):
        f = self.film()
        db = f.db()
        real = db.record

        def record(sid, worker, ok, asset):
            if ok:
                # Meanwhile the sweep failed the assembly and settled; this worker's record is refused.
                db.seg["assembly"].update(status="failed", charged_credits=0.0)
                raise fa.DbRefused("film_record_assembly", 409, "lease_lost")
            return real(sid, worker, ok, asset)
        db.record = record
        out = run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(out.reason, "lease_lost")
        self.assertEqual(len(db.discarded), 1, "an unpaid finished film stayed in the library")

    def test_each_attempt_works_in_its_own_folder(self):
        f = self.film()
        seen = []
        for _ in range(2):
            db = f.db()
            render, _c, probe = fake_render(6.0, 1280, 720)

            def spy(norm, resolver, out, workdir=None, **kw):
                seen.append(workdir)
                return render(norm, resolver, out, **kw)
            run(db, self.root, deps=self.fake_deps(db, render=spy, probe=probe))
            shutil.rmtree(ml.asset_dir(self.root, db.records()[-1][2]), ignore_errors=True)
            for a in list(db.asset_rows):
                if a not in f.assets:
                    del db.asset_rows[a]
        self.assertEqual(len(set(seen)), 2, seen)
        self.assertFalse((self.root / fa.WORK_DIRNAME / SEG).exists())

    def test_whisper_runs_once_per_narration_so_a_retry_builds_the_same_cut(self):
        f = self.film(captions="sidecar", words=False)
        heard = []

        def transcribe(path, language, mime):
            heard.append((path, mime))
            return [{"word": "Scene", "start": 0.35, "end": 0.7}, {"word": "speaks.", "start": 0.7, "end": 1.2}]
        shas = []
        for _ in range(2):
            db = f.db()
            out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
            self.assertTrue(out.ok, out)
            shas.append(out.cut_sha256)
        self.assertEqual(len(heard), 1)
        self.assertEqual(shas[0], shas[1])


# ── captions ─────────────────────────────────────────────────────────────────

@unittest.skipUnless(FFMPEG and FFPROBE, "ffmpeg is not installed")
class RenderBackendReportsTheEncodeTest(Base):
    """The assembly refuses anything but the fast encode, so render_backend must say which one it used on every path."""

    def render(self, **patches):
        from modules import render_backend as rb
        f = DiskFilm(self.root, scenes=1, seconds=3)
        cut = ft.build_cut(f.film, fa._with_versions(f.scenes, f.takes), f.takes, f.assets,
                           {"asset_id": NARR, "segments": f.takes[-1]["params"]["segments"]}, None)
        rows = [{"id": k, **v} for k, v in f.assets.items()]
        from modules import editor_export, timeline as tl
        resolver = editor_export.build_resolver(rows, self.root, has_audio=lambda p, m: False)
        timings = rb.RenderTimings()
        work = self.root / "w"
        work.mkdir()
        with mock.patch.multiple(rb, **patches) if patches else mock.patch.object(rb, "logger"):
            fa.render_strict(tl.load(cut.doc), resolver, str(work / "o.mp4"), ffmpeg=FFMPEG, workdir=str(work), jobs=1,
                             timeout_s=300, timings=timings)
        return timings

    def test_a_render_with_room_reports_the_fast_encode(self):
        self.assertEqual(self.render().intermediate, "fast")

    def test_a_short_disk_reports_the_compact_encode(self):
        self.assertEqual(self.render(_free_mb=lambda p: 0.0).intermediate, "compact")

    def test_a_failed_encode_redone_compact_reports_it(self):
        from modules import render_backend as rb
        real = rb._run_sequential
        calls = {"n": 0}

        def first_fails(tasks):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("an encode failed")
            return real(tasks)
        t = self.render(_run_sequential=first_fails)
        self.assertEqual((t.mode, t.intermediate), ("fallback", "compact"))


class CaptionTest(unittest.TestCase):
    SEGS = [{"start_s": 0.25, "end_s": 2.5}, {"start_s": 3.25, "end_s": 5.5}]

    def test_cues_never_cross_a_scene_and_are_deterministic(self):
        words = [{"word": w, "start": 0.3 + i * 0.3, "end": 0.55 + i * 0.3} for i, w in enumerate("a b c d e".split())]
        words += [{"word": "next", "start": 3.3, "end": 3.6}]
        cues = fa.cues_from_words(words, self.SEGS, 30)
        self.assertEqual(cues, fa.cues_from_words(list(reversed(words)), self.SEGS, 30))
        self.assertEqual([c["text"] for c in cues], ["a b c d e", "next"])
        for c in cues:
            self.assertTrue(any(s["start_s"] <= c["start_s"] and c["end_s"] <= s["end_s"] for s in self.SEGS), c)

    def test_a_first_word_aligned_just_before_its_segment_is_still_captioned(self):
        words = [{"word": "It", "start": 0.22, "end": 0.45}, {"word": "begins.", "start": 0.5, "end": 1.0}]
        self.assertEqual([c["text"] for c in fa.cues_from_words(words, self.SEGS, 30)], ["It begins."])

    def test_a_word_entirely_in_a_silent_gap_is_dropped_and_reported_never_fails_the_film(self):
        words = [{"word": "a", "start": 0.3, "end": 0.6}, {"word": "stray", "start": 2.8, "end": 3.0}]
        dropped = []
        cues = fa.cues_from_words(words, self.SEGS, 30, dropped=dropped)
        self.assertEqual([c["text"] for c in cues], ["a"])
        self.assertEqual(dropped, [{"word": "stray", "start_s": 2.8, "end_s": 3.0, "reason": "outside_speech"}])

    def test_a_word_that_overlaps_a_segment_even_slightly_is_kept(self):
        words = [{"word": "edge", "start": 2.45, "end": 2.9}]       # 50 ms inside the first segment
        dropped = []
        self.assertEqual([c["text"] for c in fa.cues_from_words(words, self.SEGS, 30, dropped=dropped)], ["edge"])
        self.assertEqual(dropped, [])

    def test_a_sentence_end_or_three_seconds_ends_a_cue(self):
        words = [{"word": "One.", "start": 0.3, "end": 0.6}, {"word": "Two", "start": 0.7, "end": 1.0}]
        self.assertEqual([c["text"] for c in fa.cues_from_words(words, self.SEGS, 30)], ["One.", "Two"])
        long_ = [{"word": f"w{i}", "start": 0.3 + i * 0.5, "end": 0.7 + i * 0.5} for i in range(5)]
        cues = fa.cues_from_words(long_, [{"start_s": 0.25, "end_s": 10}], 60)
        self.assertTrue(all(c["end_s"] - c["start_s"] <= fa.CUE_MAX_S + 1e-9 for c in cues), cues)

    def test_vtt_is_the_srt_with_points(self):
        srt = ft.srt_text([{"start_s": 1.5, "end_s": 2.25, "text": "Hi"}])
        self.assertEqual(fa.vtt_text(srt), "WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.250\nHi\n")


# ── real renders of fixture clips ────────────────────────────────────────────

def probe(path):
    out = subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height",
                          "-of", "json", str(path)], capture_output=True, check=True, timeout=60)
    return json.loads(out.stdout)


def stream_start_s(path, kind):
    """Where a stream starts on the file's clock: a delayed first sound is written as a later start_time
    (measured: 0.228 s for a 0.25 s narration lead), so a sample's index alone is not its time."""
    out = subprocess.run([FFPROBE, "-v", "error", "-select_streams", f"{kind}:0", "-show_entries", "stream=start_time",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True, timeout=60)
    return float(out.stdout.strip() or 0)


def first_bright_frame_s(path, fps=30):
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-vf", "scale=16:16,format=gray", "-r", str(fps),
                          "-f", "rawvideo", "-"], capture_output=True, check=True, timeout=120).stdout
    for i in range(len(raw) // 256):
        if sum(raw[i * 256:(i + 1) * 256]) / 256 > 128:
            return stream_start_s(path, "v") + i / fps
    return None


def first_loud_sample_s(path, rate=48000):
    import array
    raw = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-map", "0:a:0", "-ac", "1", "-ar", str(rate),
                          "-f", "s16le", "-"], capture_output=True, check=True, timeout=120).stdout
    a = array.array("h", raw)
    for i, s in enumerate(a):
        if abs(s) > 1500:
            return stream_start_s(path, "a") + i / rate
    return None


@unittest.skipUnless(FFMPEG and FFPROBE, "ffmpeg is not installed")
class RenderTest(Base):
    def assemble(self, f: DiskFilm, **kw):
        db = f.db()
        media = FakeMedia(db)
        tools = ml.Tools(ffprobe=FFPROBE, ffmpeg=FFMPEG)
        out = fa.assemble_segment(db.seg, worker_id="w-1", store=db, media=media, media_root=self.root, tools=tools,
                                  deps=fa.Deps(env=ENV, **kw))
        self.assertTrue(out.ok, (out.reason, out.detail))
        return db, out, ml.asset_file(self.root, out.asset_id, "original")

    def test_fixture_clips_cut_deterministically_in_sync_at_the_right_length_and_aspect(self):
        f = DiskFilm(self.root, scenes=2, seconds=3)
        db, out, path = self.assemble(f)
        info = probe(path)
        v = next(s for s in info["streams"] if s["codec_type"] == "video")
        self.assertEqual((v["width"], v["height"]), (1280, 720))
        self.assertTrue(any(s["codec_type"] == "audio" for s in info["streams"]))
        # The film lasts the sum of its scenes.
        self.assertAlmostEqual(float(info["format"]["duration"]), 6.0, delta=fa.DURATION_TOLERANCE_S)
        # A/V sync: the flash and the beep were placed at the same film time.
        flash, beep = first_bright_frame_s(path), first_loud_sample_s(path)
        self.assertIsNotNone(flash)
        self.assertIsNotNone(beep)
        self.assertLess(abs(flash - beep), 0.05, (flash, beep))
        self.assertAlmostEqual(flash, DiskFilm.FLASH_S, delta=0.05)
        # The library row carries the review copy and the provenance 0171 checks.
        row = db.asset_rows[out.asset_id]
        self.assertIn("proxy", row["variants"])
        self.assertEqual(row["source"], "generated")
        self.assertEqual(row["provenance"]["film_segment_id"], SEG)
        self.assertEqual(row["provenance"]["cut_sha256"], out.cut_sha256)
        self.assertLessEqual(ml.asset_file(self.root, out.asset_id, "proxy").stat().st_size, fa.REVIEW_COPY_MAX_BYTES)
        # Deterministic: the same rows give the same cut, so the same master id.
        cut1 = out.cut_sha256
        shutil.rmtree(ml.asset_dir(self.root, out.asset_id))
        db2 = f.db()
        out2 = fa.assemble_segment(db2.seg, worker_id="w-1", store=db2, media=FakeMedia(db2), media_root=self.root,
                                   tools=ml.Tools(ffprobe=FFPROBE, ffmpeg=FFMPEG), deps=fa.Deps(env=ENV))
        self.assertEqual((out2.cut_sha256, out2.asset_id), (cut1, out.asset_id))

    def test_a_vertical_film_renders_vertical_with_its_captions_burned_and_a_vtt_sidecar(self):
        f = DiskFilm(self.root, scenes=2, seconds=3, aspect="9:16", captions="both")
        db, out, path = self.assemble(f)
        v = next(s for s in probe(path)["streams"] if s["codec_type"] == "video")
        self.assertEqual((v["width"], v["height"]), (720, 1280))
        self.assertIsNotNone(out.captions_asset_id)
        vtt = ml.asset_file(self.root, out.captions_asset_id, "original").read_text(encoding="utf-8")
        self.assertTrue(vtt.startswith("WEBVTT"))
        self.assertIn("Scene 1 speaks.", vtt)
        self.assertEqual(db.asset_rows[out.captions_asset_id]["kind"], "caption")
        self.assertEqual(db.asset_rows[out.asset_id]["provenance"]["captions_asset_id"], out.captions_asset_id)


# ── Whisper: the model folder and the child process (docs/studio/S4_GAPS.md G1, G4) ──────────────────────────

# A stand-in for `python -m modules.film_whisper`: the first argument picks what it does, the rest is the real argv.
FAKE_CHILD = r"""
import json, os, signal, sys, time
mode = sys.argv[1]
args = sys.argv[2:]
out = args[args.index("--out") + 1]
if mode == "ok":
    json.dump([{"word": "Scene", "start": 0.35, "end": 0.7}, {"word": "speaks.", "start": 0.7, "end": 1.2}], open(out, "w"))
elif mode == "seen":
    json.dump([{"word": "x", "start": 0, "end": 1, "argv": args, "env": sorted(os.environ)}], open(out, "w"))
elif mode == "sleep":
    time.sleep(30)
elif mode == "badjson":
    open(out, "w").write("{not json")
elif mode == "notalist":
    json.dump({"words": []}, open(out, "w"))
elif mode == "kill":
    os.kill(os.getpid(), signal.SIGKILL)
elif mode == "empty":
    json.dump([], open(out, "w"))
elif mode == "badword":
    json.dump([{"word": "x"}], open(out, "w"))
elif mode == "marker":
    open(os.path.join(os.environ["TMPDIR"], "never"), "w").write("started")
else:
    sys.stderr.write("boom\n")
    sys.exit(int(mode))
"""


class WhisperModelDirTest(unittest.TestCase):
    """What would break: a worker that downloads 139 MB into its tmpfs per start, or tells the person to retry an
    assembly that can only fail the same way (S4_GAPS G1)."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

    def test_a_folder_with_the_model_is_ready(self):
        (self.dir / "base.pt").write_bytes(b"model")
        self.assertEqual(fa.captions_model_ready({fa.WHISPER_DIR_ENV: str(self.dir)}), (True, str(self.dir)))

    def test_no_variable_is_not_ready_and_never_means_the_default_cache(self):
        (self.dir / "whisper").mkdir()
        (self.dir / "whisper" / "base.pt").write_bytes(b"model")
        ok, why = fa.captions_model_ready({"HOME": str(self.dir), "XDG_CACHE_HOME": str(self.dir)})
        self.assertFalse(ok)
        self.assertIn(fa.WHISPER_DIR_ENV, why)
        self.assertIn("rebuild the worker image", why)

    def test_a_folder_without_the_model_is_not_ready(self):
        ok, why = fa.captions_model_ready({fa.WHISPER_DIR_ENV: str(self.dir)})
        self.assertFalse(ok)
        self.assertIn("missing", why)
        (self.dir / "base.pt").write_bytes(b"")
        self.assertFalse(fa.captions_model_ready({fa.WHISPER_DIR_ENV: str(self.dir)})[0], "an empty file is no model")

    def test_a_relative_folder_is_not_ready(self):
        self.assertFalse(fa.captions_model_ready({fa.WHISPER_DIR_ENV: "whisper"})[0])

    def test_an_unreadable_model_is_not_ready(self):
        (self.dir / "base.pt").write_bytes(b"model")
        with mock.patch("builtins.open", side_effect=PermissionError(13, "denied")):
            ok, why = fa.captions_model_ready({fa.WHISPER_DIR_ENV: str(self.dir)})
        self.assertFalse(ok)
        self.assertIn("cannot be read", why)

    def test_no_model_raises_captions_unavailable_and_never_starts_the_child(self):
        with mock.patch.dict(os.environ, {fa.WHISPER_DIR_ENV: str(self.dir)}), \
                mock.patch.object(fa.subprocess, "run", side_effect=AssertionError("the child was started")):
            with self.assertRaises(fa.CaptionsUnavailable):
                fa.whisper_words(self.dir / "n.mp3", "en", "audio/mpeg")

    def test_the_timeout_is_the_renders_budget_for_the_same_length(self):
        self.assertEqual(fa.whisper_timeout_s(600.0), 1920.0)
        self.assertEqual(fa.whisper_timeout_s(30.0), 210.0)
        self.assertEqual(fa.whisper_timeout_s(None), 1920.0, "an unknown length is budgeted as the longest film")
        self.assertEqual(fa.whisper_timeout_s(600.0), fa.tl.render_timeout_s(600.0))


class FilmWhisperChildMainTest(unittest.TestCase):
    """The child itself, with a fake whisper: it loads "base" from the given folder only, and never downloads."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.blob = b"the base checkpoint"
        self.loads, self.heard = [], []
        self.fetch = False     # True: the fake loader behaves as whisper's does on a checksum mismatch
        sha = hashlib.sha256(self.blob).hexdigest()
        fake = types.ModuleType("whisper")
        fake._MODELS = {"base": f"https://example.invalid/models/{sha}/base.pt"}
        test = self

        class Model:
            def transcribe(self, audio, **kw):
                test.heard.append((audio, kw))
                return {"segments": [{"words": [{"word": " Hi", "start": 0.1, "end": 0.4, "probability": 0.9}]}]}

        def load_model(name, device=None, download_root=None, in_memory=False):
            if name != "base" or download_root != str(test.dir):
                raise AssertionError(f"load_model({name!r}, download_root={download_root!r}) could download")
            if test.fetch:
                urllib.request.urlopen(fake._MODELS["base"])
            test.loads.append(download_root)
            return Model()

        def load_audio(path, sr=16000):
            raise AssertionError("the child decoded through whisper.load_audio (demuxer auto-detected, BR-L-210)")

        def decode(path, mime):
            if "bad" in str(path):
                raise fw.Undecodable("ffmpeg exited 1")
            return ["samples-of", str(path), mime]
        fake.load_model, fake.load_audio = load_model, load_audio
        self.fake, self.decode = fake, decode
        self.out = self.dir / "words.json"

    def main(self, audio="n.mp3", language="en", mime="audio/mpeg"):
        # urlopen is restored afterwards: main() disables it for the rest of its (child) process.
        with mock.patch.dict(sys.modules, {"whisper": self.fake}), mock.patch.object(urllib.request, "urlopen"), \
                mock.patch.object(fw, "decode", self.decode):
            return fw.main(["--model-dir", str(self.dir), "--language", language, "--mime", mime, "--out",
                            str(self.out), "--", audio])

    def test_it_loads_base_from_the_folder_with_the_same_arguments_as_before(self):
        (self.dir / "base.pt").write_bytes(self.blob)
        self.assertEqual(self.main(), 0)
        self.assertEqual(json.loads(self.out.read_text()), [{"word": " Hi", "start": 0.1, "end": 0.4}])
        self.assertEqual(self.loads, [str(self.dir)])
        audio, kw = self.heard[0]
        self.assertEqual(audio, ["samples-of", "n.mp3", "audio/mpeg"])
        self.assertEqual(kw, {"language": "en", "word_timestamps": True, "fp16": False,
                              "condition_on_previous_text": False, "temperature": 0.0})

    def test_a_download_attempt_is_refused_inside_the_child(self):
        (self.dir / "base.pt").write_bytes(self.blob)
        self.fetch = True
        self.assertEqual(self.main(), fw.EXIT_MODEL, "a loader that tried to fetch was let through")
        self.assertEqual(self.loads, [])

    def test_a_model_that_is_not_the_checkpoint_is_refused_before_whisper_could_re_download_it(self):
        (self.dir / "base.pt").write_bytes(b"truncated")
        self.fake.load_model = mock.Mock(side_effect=AssertionError("loaded a corrupt model"))
        self.assertEqual(self.main(), fw.EXIT_MODEL)
        self.fake.load_model.assert_not_called()

    def test_a_missing_model_is_exit_model(self):
        self.assertEqual(self.main(), fw.EXIT_MODEL)

    def test_ffmpeg_that_cannot_start_is_a_broken_worker_not_a_bad_narration(self):
        (self.dir / "base.pt").write_bytes(self.blob)

        self.decode = fw.decode
        with mock.patch("shutil.which", return_value=None):
            self.assertEqual(self.main(), fw.EXIT_MODEL)
        with mock.patch("shutil.which", return_value="/usr/bin/ffmpeg"), \
                mock.patch("subprocess.run", side_effect=PermissionError(13, "denied")):
            self.assertEqual(self.main(), fw.EXIT_MODEL)

    def test_a_whisper_that_no_longer_names_the_base_checksum_is_exit_model(self):
        (self.dir / "base.pt").write_bytes(self.blob)
        for models in ({}, {"base": "not-a-url"}, None):
            self.fake._MODELS = models
            self.assertEqual(self.main(), fw.EXIT_MODEL, models)
        self.assertEqual(self.loads, [])

    def test_out_of_memory_has_its_own_exit(self):
        (self.dir / "base.pt").write_bytes(self.blob)
        self.fake.load_model = mock.Mock(side_effect=MemoryError())
        self.assertEqual(self.main(), fw.EXIT_MEMORY)

        class Hungry:
            def transcribe(self, audio, **kw):
                raise MemoryError()
        self.fake.load_model = lambda name, download_root=None, **k: Hungry()
        self.assertEqual(self.main(), fw.EXIT_MEMORY)

    def test_an_undecodable_narration_is_exit_audio(self):
        (self.dir / "base.pt").write_bytes(self.blob)
        self.assertEqual(self.main(audio="bad.mp3"), fw.EXIT_AUDIO)
        self.assertFalse(self.out.exists())


class WhisperChildProcessTest(unittest.TestCase):
    """The parent side: a real child process (a fake transcriber), so the 800 MB Whisper keeps goes back to the kernel
    before the render (S4_GAPS G4), and every way it can fail has a true remedy."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        (self.dir / "base.pt").write_bytes(b"model")
        self.script = self.dir / "fake_child.py"
        self.script.write_text(FAKE_CHILD)
        env = {fa.WHISPER_DIR_ENV: str(self.dir), "TMPDIR": str(self.dir),
               "SUPABASE_SERVICE_ROLE_KEY": "sk-never-in-the-child", "ELEVENLABS_API_KEY": "el-never"}
        p = mock.patch.dict(os.environ, env)
        p.start()
        self.addCleanup(p.stop)

    def words(self, mode, timeout=None):
        with mock.patch.object(fa, "WHISPER_CHILD", (sys.executable, str(self.script), mode)):
            if timeout is None:
                return fa.whisper_words(self.dir / "n.mp3", "en", "audio/mpeg")
            with mock.patch.object(fa, "whisper_timeout_s", lambda s: timeout):
                return fa.whisper_words(self.dir / "n.mp3", "en", "audio/mpeg")

    def test_success_returns_the_childs_words(self):
        self.assertEqual(self.words("ok")[1], {"word": "speaks.", "start": 0.7, "end": 1.2})

    def test_the_child_gets_no_secret_in_its_argv_or_environment(self):
        seen = self.words("seen")[0]
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", seen["env"])
        self.assertNotIn("ELEVENLABS_API_KEY", seen["env"])
        self.assertFalse(any("never" in a for a in seen["argv"]), seen["argv"])
        self.assertEqual(seen["argv"][seen["argv"].index("--model-dir") + 1], str(self.dir))
        self.assertEqual(seen["argv"][seen["argv"].index("--language") + 1], "en")
        self.assertEqual(seen["argv"][-2:], ["--", str(self.dir / "n.mp3")], "the narration path could be read as an option")

    def test_a_non_zero_exit_is_captions_failed_with_a_remedy(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words("1")
        self.assertIn("exit 1", c.exception.remedy)
        self.assertIn("assemble it again from the project's recovery panel (or set captions to none)", c.exception.remedy)
        self.assertNotIn("start the film again", c.exception.remedy)
        self.assertNotIn("retry", c.exception.remedy)

    def test_out_of_memory_says_start_again_when_idle(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words(str(fw.EXIT_MEMORY))
        self.assertIn("ran out of memory", c.exception.remedy)
        self.assertIn("assemble it again from the project's recovery panel when the worker is idle", c.exception.remedy)

    def test_no_words_heard_is_not_a_broken_worker(self):
        with self.assertRaises(fa.NoSpeechHeard) as c:
            self.words("empty")
        self.assertEqual(c.exception.remedy, f"no speech was heard in the narration: {fa.NO_TIMED_WORDS_REMEDY}")

    def test_the_childs_stderr_reaches_the_log(self):
        with self.assertRaises(fa.TranscriptionFailed), self.assertLogs(fa.logger, "WARNING") as logs:
            self.words("7")
        self.assertIn("boom", "\n".join(logs.output))

    def test_the_childs_model_refusal_is_captions_unavailable(self):
        with self.assertRaises(fa.CaptionsUnavailable), self.assertLogs(fa.logger, "WARNING"):
            self.words(str(fw.EXIT_MODEL))

    def test_an_undecodable_narration_names_the_narration(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words(str(fw.EXIT_AUDIO))
        self.assertIn("generate the narration again", c.exception.remedy)

    def test_a_killed_child_says_memory_not_a_bare_retry(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words("kill")
        self.assertIn("signal 9", c.exception.remedy)
        self.assertIn("assemble it again from the project's recovery panel when the worker is idle", c.exception.remedy)

    def test_a_hung_child_is_stopped_at_its_budget(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words("sleep", timeout=1.0)
        self.assertIn("did not finish within 1 s", c.exception.remedy)
        # n.mp3 does not exist, so ffprobe measured nothing: the detail must not present 600 s as measured (rule 5).
        self.assertIn("a narration of unknown length (budgeted as the longest film, 600 s)", c.exception.remedy)
        self.assertIn("assemble it again from the project's recovery panel when the worker is idle", c.exception.remedy)

    def test_bad_json_or_not_a_list_is_captions_failed(self):
        for mode in ("badjson", "notalist", "badword"):
            with self.assertRaises(fa.TranscriptionFailed, msg=mode) as c, self.assertLogs(fa.logger, "WARNING"):
                self.words(mode)
            self.assertIn("rebuild the worker image", c.exception.remedy)


# A stub `whisper` package for the real child command: the address shape whisper 20250625 uses, with the stub
# checkpoint's own sha256, so film_whisper's checksum and load path run exactly as in the image.
STUB_WHISPER = r"""
import os
HERE = os.path.dirname(__file__)
SHA = open(os.path.join(HERE, "SHA")).read().strip()
_MODELS = {"base": "https://openaipublic.azureedge.net/main/whisper/models/" + SHA + "/base.pt"}

class _Model:
    def transcribe(self, audio, **kw):
        assert kw == {"language": "en", "word_timestamps": True, "fp16": False,
                      "condition_on_previous_text": False, "temperature": 0.0}, kw
        # What load_audio would hand over: float32 samples at 16 kHz (one second of tone here).
        assert str(audio.dtype) == "float32" and 15000 < len(audio) < 17000, (audio.dtype, len(audio))
        return {"segments": [{"words": [{"word": " Scene", "start": 0.35, "end": 0.7},
                                        {"word": " speaks.", "start": 0.7, "end": 1.2}]}]}

def load_model(name, device=None, download_root=None, in_memory=False):
    if name != "base" or not download_root:
        raise AssertionError("would download")
    return _Model()

def load_audio(path, sr=16000):
    raise AssertionError("the child decoded through whisper.load_audio")
"""


@unittest.skipUnless(FFMPEG, "ffmpeg is not installed")
class RealChildCommandTest(unittest.TestCase):
    """`python -m modules.film_whisper` itself (WHISPER_CHILD untouched), with a stub whisper on PYTHONPATH and the real
    ffmpeg decode."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.mp3 = self.dir / "n.mp3"
        subprocess.run([FFMPEG, "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                        "-c:a", "libmp3lame", str(self.mp3)], check=True)
        blob = b"stub base checkpoint"
        (self.dir / "models").mkdir()
        (self.dir / "models" / "base.pt").write_bytes(blob)
        self.pkg = self.dir / "site" / "whisper"
        self.pkg.mkdir(parents=True)
        (self.pkg / "__init__.py").write_text(STUB_WHISPER)
        (self.pkg / "SHA").write_text(hashlib.sha256(blob).hexdigest())
        p = mock.patch.dict(os.environ, {fa.WHISPER_DIR_ENV: str(self.dir / "models"),
                                         "PYTHONPATH": str(self.dir / "site"), "TMPDIR": str(self.dir)})
        p.start()
        self.addCleanup(p.stop)
        self.assertEqual(fa.WHISPER_CHILD, (sys.executable, "-m", "modules.film_whisper"))

    def test_the_real_child_returns_the_words(self):
        words = fa.whisper_words(self.mp3, "en", "audio/mpeg")
        self.assertEqual(words, [{"word": " Scene", "start": 0.35, "end": 0.7},
                                 {"word": " speaks.", "start": 0.7, "end": 1.2}])

    def test_the_real_child_names_an_undecodable_narration(self):
        self.mp3.write_bytes(b"\0not an mp3 at all" * 64)
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            fa.whisper_words(self.mp3, "en", "audio/mpeg")
        self.assertIn("generate the narration again", c.exception.remedy)


class WordCacheTest(unittest.TestCase):
    """An empty or damaged cache entry must not pin a failure (or a wrong cut) on every later attempt."""

    WORDS = [{"word": "Scene", "start": 0.35, "end": 0.7}]

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.entry = self.root / fa.CACHE_DIRNAME / f"{NARR}.json"
        self.calls = 0

    def transcribe(self, path, language, mime):
        self.calls += 1
        return list(self.WORDS)

    def words(self, transcribe=None):
        return fa.cached_words(self.root, NARR, self.root / "n.mp3", "en", "audio/mpeg", transcribe or self.transcribe)

    def test_a_good_entry_is_read_back(self):
        self.words()
        self.assertEqual((self.words(), self.calls), (self.WORDS, 1))

    def test_an_empty_list_is_never_cached(self):
        self.assertEqual(self.words(lambda p, l, m: []), [])
        self.assertFalse(self.entry.exists())

    def test_an_empty_or_damaged_entry_is_a_miss_and_is_replaced(self):
        for bad in ("[]", "{not json", '[{"word": "x"}]', '[{"word": "x", "start": true, "end": 1}]', '{"a": 1}'):
            self.entry.parent.mkdir(parents=True, exist_ok=True)
            self.entry.write_text(bad)
            self.calls = 0
            with self.assertLogs(fa.logger, "WARNING"):
                self.assertEqual(self.words(), self.WORDS, bad)
            self.assertEqual(self.calls, 1, bad)
            self.assertEqual(json.loads(self.entry.read_text()), self.WORDS, bad)


class UnusableCachedWordsTest(Base):
    """Probe (S4): a cached transcription whose every word is zero-length, empty or in a silence failed with "start the film
    again", and every later attempt read the same entry back for 14 days. The cache must not pin it, and the refusal must name
    a fix that does not loop."""

    GOOD = [{"word": "Scene", "start": 0.35, "end": 0.7}, {"word": "speaks.", "start": 0.7, "end": 1.2}]
    # Zero-length, empty and outside every segment (the segments are 0.25-2.75 and 3.25-5.75 s).
    DEAD = [{"word": "Scene", "start": 0.5, "end": 0.5}, {"word": "  ", "start": 0.6, "end": 0.9},
            {"word": "uh", "start": 2.8, "end": 3.1}]

    def entry(self):
        return self.root / fa.CACHE_DIRNAME / f"{NARR}.json"

    def plant(self, words):
        self.entry().parent.mkdir(parents=True, exist_ok=True)
        self.entry().write_text(json.dumps(words))

    def counting(self, words):
        calls = []

        def transcribe(path, language, mime):
            calls.append(path)
            return [dict(w) for w in words]
        return transcribe, calls

    def test_a_cached_entry_with_no_usable_word_is_transcribed_again_and_replaced(self):
        self.plant(self.DEAD)
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        transcribe, calls = self.counting(self.GOOD)
        with self.assertLogs(fa.logger, "WARNING"):
            out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
        self.assertTrue(out.ok, out.detail)
        self.assertEqual(len(calls), 1, "the dead cache entry was read back instead of transcribing once more")
        self.assertEqual(json.loads(self.entry().read_text()), self.GOOD)

    def test_a_fresh_transcription_with_no_usable_word_is_never_cached_and_names_a_fix_that_does_not_loop(self):
        f = self.film(captions="sidecar", words=False)
        transcribe, calls = self.counting(self.DEAD)
        for attempt in (1, 2):
            db = f.db()
            with self.assertLogs(fa.logger, "WARNING"):
                out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
            self.assertEqual((out.ok, out.reason), (False, "captions_no_speech"), out.detail)
            self.assertNotIn("start the film again", out.detail)
            self.assertIn("a re-run cannot fix it", out.detail)
            # The words that were left out are named, so the operator sees zero-length / empty / outside speech.
            self.assertIn("zero length: 1", out.detail)
            self.assertIn("outside speech: 1", out.detail)
            self.assertFalse(self.entry().exists(), "a transcription with no usable word was cached")
            self.assertEqual(len(calls), attempt, "a second attempt did not transcribe again")
            self.assertEqual(self.render_calls, [])

    def test_a_planted_dead_entry_and_a_dead_narration_fail_once_without_pinning_the_entry(self):
        self.plant(self.DEAD)
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        transcribe, calls = self.counting(self.DEAD)
        with self.assertLogs(fa.logger, "WARNING"):
            out = run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))
        self.assertEqual(out.reason, "captions_no_speech")
        self.assertEqual(len(calls), 1)
        self.assertFalse(self.entry().exists())

    def test_vendor_words_with_no_usable_word_name_the_same_fix(self):
        f = self.film(captions="sidecar")
        f.takes[-1]["params"]["words"] = [dict(w) for w in self.DEAD]
        db = f.db()
        with self.assertLogs(fa.logger, "WARNING"):
            out = run(db, self.root, deps=self.fake_deps(db))
        self.assertEqual(out.reason, "captions_no_speech")
        self.assertIn(fa.NO_TIMED_WORDS_REMEDY, out.detail)

    def test_cached_words_without_a_usable_test_keeps_its_old_contract(self):
        self.plant(self.DEAD)
        transcribe, calls = self.counting(self.GOOD)
        got = fa.cached_words(self.root, NARR, self.root / "n.mp3", "en", "audio/mpeg", transcribe)
        self.assertEqual((got, calls), (self.DEAD, []))


class AssembleWithWhisperChildTest(Base):
    """The whole assembly with the default transcriber (the real child path, a fake transcriber behind it)."""

    def setUp(self):
        super().setUp()
        self.mdir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.mdir, ignore_errors=True)
        self.script = self.mdir / "fake_child.py"
        self.script.write_text(FAKE_CHILD)

    def assemble(self, mode, model_dir):
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        deps = self.fake_deps(db)
        self.assertIs(deps.transcribe, fa.whisper_words)
        with mock.patch.dict(os.environ, {"TMPDIR": str(self.mdir)}), \
                mock.patch.object(fa, "WHISPER_CHILD", (sys.executable, str(self.script), mode)):
            os.environ.pop(fa.WHISPER_DIR_ENV, None)
            if model_dir:
                os.environ[fa.WHISPER_DIR_ENV] = str(model_dir)
            return db, run(db, self.root, deps=deps)

    def test_a_captioned_film_is_assembled_through_the_child(self):
        (self.mdir / "base.pt").write_bytes(b"model")
        db, out = self.assemble("ok", self.mdir)
        self.assertTrue(out.ok, out)
        self.assertTrue(out.captions_asset_id)
        cache = list((self.root / fa.CACHE_DIRNAME).glob("*.json"))
        self.assertEqual(len(cache), 1, "the words were not cached per narration file")

    def test_no_model_on_the_worker_is_captions_unavailable_not_retry(self):
        db, out = self.assemble("marker", self.mdir)
        self.assertEqual((out.ok, out.reason), (False, "captions_unavailable"), out.detail)
        self.assertEqual(out.detail, fa.CAPTIONS_UNAVAILABLE_REMEDY)
        self.assertNotIn("retry", out.detail)
        self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)
        self.assertFalse((self.mdir / "never").exists(), "the transcription started without a model")
        self.assertEqual(self.render_calls, [])

    def test_no_model_folder_variable_is_captions_unavailable(self):
        db, out = self.assemble("marker", None)
        self.assertEqual(out.reason, "captions_unavailable")
        self.assertFalse((self.mdir / "never").exists())

    def test_a_failing_child_is_captions_failed_with_its_remedy(self):
        (self.mdir / "base.pt").write_bytes(b"model")
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble(str(fw.EXIT_AUDIO), self.mdir)
        self.assertEqual(out.reason, "captions_failed")
        self.assertIn("generate the narration again", out.detail)

    def test_a_film_whose_narration_has_no_words_names_the_narration(self):
        (self.mdir / "base.pt").write_bytes(b"model")
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble("empty", self.mdir)
        # Its own word, not captions_failed: a re-run (0215 retries captions_failed) hears the same nothing.
        self.assertEqual(out.reason, "captions_no_speech")
        self.assertIn("no speech was heard", out.detail)
        self.assertIn(fa.NO_TIMED_WORDS_REMEDY, out.detail)
        self.assertEqual(list((self.root / fa.CACHE_DIRNAME).glob("*.json")), [], "an empty transcription was cached")


if __name__ == "__main__":
    unittest.main()
