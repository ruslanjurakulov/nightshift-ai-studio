"""A Film handoff exports the same cut, and an edited cut rebuilds its real sound."""
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

from modules import editor_export, editor_film_mix, film_assembly, film_editor_snapshot, film_mix, film_timeline
from modules import media_library, timeline, timeline_render
from tests.test_film_clip_sound import (AMB_HZ, DIALOGUE_HZ, FFMPEG, FFPROBE, MUSIC_HZ, NARRATION_HZ,
                                        SoundFilm, bought, ebur128, rms_db, role)
from tests.test_film_timeline import MUSIC, Film


def editor_doc(cut):
    snapshot = film_editor_snapshot.build_snapshot(cut, mix_format=2, vtt_asset_id=None,
                                                   narration_take_id="10000000-0000-4000-8000-000000000001")
    doc = deepcopy(snapshot["doc"])
    by_scene = {item["scene_id"]: item for item in snapshot["dialogue_regions"]}
    dialogue = []
    for scene in snapshot["plan"]["scenes"]:
        original = by_scene.get(scene["scene_id"])
        if original is None:
            continue
        for shot in scene["shots"]:
            in_s = shot["in_s"]
            start = shot["start_s"]
            lo = max(0, original["start_s"] - start)
            hi = min(shot["out_s"] - in_s, original["end_s"] - start)
            if hi > lo:
                dialogue.append({"clip": shot["timeline_clip_id"], "in_s": round(in_s + lo, 3), "out_s": round(in_s + hi, 3)})
    caption_mode = snapshot["caption_mode"]
    if caption_mode == "sidecar":
        doc["captions"] = {"cues": snapshot["caption_cues"]}
    doc["film_mix"] = {"format": 2, "sound": deepcopy(cut.sound), "caption_mode": caption_mode, "dialogue": dialogue}
    return doc


def prepare(doc, resolver):
    raw, metadata = editor_film_mix.split_document(doc)
    norm = timeline.load(raw)
    mix = editor_film_mix.validate(metadata, norm)
    return norm, mix, editor_film_mix.prepare(norm, mix, resolver)


class DocumentValidation(unittest.TestCase):
    def test_counts_managed_stem_against_the_film_final_mix_limit(self):
        cut = bought(Film(narration=False, captions="none")).build()
        raw, mix = editor_film_mix.split_document(editor_doc(cut))
        music = next(track for track in raw["tracks"] if track["id"] == "music")
        music["clips"] = [{"id": f"bed-{i}", "asset_id": MUSIC, "start_s": i, "in_s": 0, "out_s": 1}
                          for i in range(film_timeline.MAX_SOUND_CLIPS)]
        standard = timeline.load(raw)
        with self.assertRaisesRegex(timeline.TimelineError, "sound inputs"):
            editor_film_mix.validate(mix, standard)

    def test_rejects_duplicate_source_sound_and_unsupported_dialogue_retiming(self):
        cut = role(bought(Film(narration=False, captions="none")), 1, "dialogue").build()
        raw, mix = editor_film_mix.split_document(editor_doc(cut))
        first = raw["tracks"][0]["clips"][0]
        first["audio"] = True
        with self.assertRaisesRegex(timeline.TimelineError, "stem clip"):
            editor_film_mix.validate(mix, timeline.load(raw))
        first.pop("audio")
        carrier = next(clip for clip in raw["tracks"][0]["clips"] if clip["id"] == mix["dialogue"][0]["clip"])
        raw.update(width=320, height=180)
        carrier["reverse"] = True
        with self.assertRaisesRegex(timeline.TimelineError, "dialogue clip speed"):
            editor_film_mix.validate(mix, timeline.load(raw))

    def test_dialogue_is_remapped_to_the_edited_trim_and_new_clock(self):
        cut = role(Film(scenes=1, shots=1, shot_s=12, transition="cut", narration=False, captions="none", music_s=30), 0, "dialogue").build()
        doc = editor_doc(cut)
        available = {asset["asset_id"] for asset in doc["tracks"][0]["clips"]}
        resolver = lambda asset: timeline.ResolvedAsset(asset, "video" if asset in available else "audio", f"/{asset}", 30, True)
        norm, _, (restored, _) = prepare(doc, resolver)
        self.assertEqual(restored.sound, cut.sound)
        picture = doc["tracks"][0]["clips"][0]
        original = doc["film_mix"]["dialogue"][0]
        picture.update(start_s=2.0, in_s=original["in_s"] + 1, out_s=original["out_s"] - 1)
        _, _, (edited, _) = prepare(doc, resolver)
        self.assertEqual(edited.sound["ambience_duck_spans"], [[2.0, 2 + (original["out_s"] - original["in_s"] - 2)]])
        self.assertEqual(edited.sound["dialogue_duck_spans"], [])
        self.assertEqual(norm["tracks"][0]["clips"][0]["start_s"], 0)


class QueuedExportAuthorization(unittest.TestCase):
    def test_an_unstamped_film_mix_never_reads_media_or_masters_audio(self):
        cut = bought(Film(narration=False, captions="none")).build()
        job = {"id": "30000000-0000-4000-8000-000000000001", "org_id": "10000000-0000-4000-8000-000000000001",
               "project_id": "20000000-0000-4000-8000-000000000001", "doc": editor_doc(cut), "duration_s": cut.length_s}
        markers = ({}, {"film_mix_authorized": False}, {"film_mix_authorized": 1}, {"film_mix_authorized": "true"})
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(film_mix, "master") as master:
            for marker in markers:
                with self.subTest(marker=marker):
                    store = mock.Mock()
                    store.finish_export.return_value = "failed"
                    render, store_file = mock.Mock(), mock.Mock()
                    status = editor_export.run_export({**job, **marker}, store=store, media_root=Path(tmp),
                                                      worker_id="editor-test", tools=media_library.Tools("ffprobe", "ffmpeg"),
                                                      render=render, store_file=store_file)
                    self.assertEqual(status, "failed")
                    store.export_assets.assert_not_called()
                    store.finish_export.assert_called_once_with(job["id"], "editor-test", None, "invalid_timeline")
                    render.assert_not_called()
                    store_file.assert_not_called()
            master.assert_not_called()


@unittest.skipUnless(FFMPEG and FFPROBE, "requires ffmpeg and ffprobe")
class ActualEditorExport(unittest.TestCase):
    ORG = "10000000-0000-4000-8000-000000000001"
    PROJECT = "20000000-0000-4000-8000-000000000001"
    EXPORT = "30000000-0000-4000-8000-000000000001"
    RESULT = "40000000-0000-4000-8000-000000000001"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.media = self.root / "media"
        source = SoundFilm(self.root, ["narrated", "dialogue", "wordless"])
        source.f.film["transition_default"] = "cut"
        source.f.film["captions_mode"] = "sidecar"
        source.f.cues = [{"start_s": 0.50, "end_s": 1.55, "text": "A line from the approved film."}]
        cut = source.cut()
        self.cut = replace(cut, doc={**cut.doc, "width": 320, "height": 180})
        self.resolver = source.resolver()
        self.rows = []
        for aid in timeline.asset_ids(cut.doc):
            asset = self.resolver(aid)
            path = media_library.asset_file(self.media, aid, "original")
            path.parent.mkdir(parents=True)
            shutil.copyfile(asset.path, path)
            self.rows.append({"id": aid, "kind": asset.kind, "duration_s": asset.duration_s,
                              "mime": "video/mp4" if asset.kind == "video" else "audio/wav"})

    def export(self, doc, filename):
        output = self.root / filename
        store = mock.Mock()
        store.export_assets.return_value = self.rows
        store.finish_export.side_effect = lambda eid, worker, asset, reason: "done" if asset else "failed"

        def store_file(path, **kwargs):
            shutil.copyfile(path, output)
            self.assertEqual(kwargs["provenance"]["film_mix_format"], 2)
            return {"id": self.RESULT}

        status = editor_export.run_export({"id": self.EXPORT, "org_id": self.ORG, "project_id": self.PROJECT,
                                           "doc": doc, "duration_s": self.cut.length_s, "film_mix_authorized": True},
                                          store=store, media_root=self.media,
                                          worker_id="editor-test", tools=media_library.Tools(FFPROBE, FFMPEG), store_file=store_file)
        self.assertEqual(status, "done", store.finish_export.call_args)
        return output

    def test_no_edit_preserves_frames_duration_cues_and_mixed_tones_then_trim_follows_picture(self):
        work = self.root / "film-work"
        work.mkdir()
        reference = self.root / "film.mp4"
        norm = timeline.load(self.cut.doc)
        original_mix = film_mix.master(norm, self.cut, self.resolver, ffmpeg=FFMPEG, workdir=str(work), timeout_s=90)
        timeline_render.render(norm, self.resolver, str(reference), ffmpeg=FFMPEG, workdir=str(work), jobs=1,
                               timeout_s=90, audio=original_mix.tracks, allow_compact=False)
        doc = editor_doc(self.cut)
        self.assertEqual(film_timeline.srt_text(doc["captions"]["cues"]), self.cut.srt)
        reopened = self.export(doc, "reopened.mp4")

        def frames(path):
            return subprocess.check_output([FFMPEG, "-loglevel", "error", "-i", str(path), "-map", "0:v:0", "-f", "framemd5", "-"], timeout=60)

        self.assertEqual(frames(reopened), frames(reference), "sidecar cues must not change the picture")
        probe = film_assembly.probe_output(FFPROBE, reopened)
        self.assertEqual((probe.width, probe.height, probe.has_audio), (320, 180, True))
        self.assertAlmostEqual(probe.duration_s, self.cut.length_s, delta=0.06)
        for hz, start, end in ((NARRATION_HZ, 0.6, 1.8), (AMB_HZ, 0.6, 1.8), (DIALOGUE_HZ, 3.7, 4.8), (MUSIC_HZ, 6.5, 7.5)):
            with self.subTest(hz=hz):
                actual, expected = rms_db(reopened, start, end, hz), rms_db(reference, start, end, hz)
                self.assertIsNotNone(actual)
                self.assertGreater(actual, -55)
                self.assertAlmostEqual(actual, expected, delta=0.25, msg="the same audio was added twice or dropped")
        self.assertAlmostEqual(ebur128(reopened)[0], ebur128(reference)[0], delta=0.2)

        trimmed = deepcopy(doc)
        trimmed_clip = trimmed["tracks"][0]["clips"][0]
        trimmed_clip["in_s"] += 0.5
        trimmed_clip["gain_db"] = -6
        music = next(track for track in trimmed["tracks"] if track["id"] == "music")
        music["clips"][0]["gain_db"] -= 6
        result = self.export(trimmed, "trimmed.mp4")
        self.assertNotEqual(frames(result), frames(reopened), "the timeline edit must change the output picture")
        self.assertGreater(rms_db(reopened, 2.7, 2.9, AMB_HZ) - rms_db(result, 2.7, 2.9, AMB_HZ), 12)

        def relative(path, reference_hz, other_hz, start, end):
            return rms_db(path, start, end, reference_hz) - rms_db(path, start, end, other_hz)

        self.assertGreater(relative(reopened, AMB_HZ, NARRATION_HZ, 0.6, 1.8) - relative(result, AMB_HZ, NARRATION_HZ, 0.6, 1.8), 4)
        self.assertGreater(relative(reopened, MUSIC_HZ, AMB_HZ, 6.5, 7.5) - relative(result, MUSIC_HZ, AMB_HZ, 6.5, 7.5), 4)
        restored = self.export(doc, "undo.mp4")
        self.assertEqual(frames(restored), frames(reopened))
        self.assertAlmostEqual(rms_db(restored, 2.7, 2.9, AMB_HZ), rms_db(reopened, 2.7, 2.9, AMB_HZ), delta=0.25)
