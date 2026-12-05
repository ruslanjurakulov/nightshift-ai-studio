"""Probe's gap tests for the film captions' Whisper child (PR #1270), on top of tests/test_film_assembly.py.

What would break if these failed: a transcription that fails (model gone, narration undecodable, out of memory, hung,
killed, wrote nothing) and still lets the film through with an empty or missing subtitle file, or names a remedy that
cannot work (rule 4, 5, 6); a hung child left running after its budget, holding the memory the render needs; a damaged
word cache that pins a wrong cut or crashes the assembly; Russian, Uzbek or CJK words mangled on the way to the viewer;
a film with no narration that starts a 1.25 GB transcription for nothing."""

import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from modules import film_assembly as fa
from modules import film_whisper as fw
from tests.test_film_assembly import NARR, Base, run

# A child with the modes tests/test_film_assembly.py's FAKE_CHILD does not have.
CHILD = r"""
import json, os, sys, time
mode = sys.argv[1]
args = sys.argv[2:]
out = args[args.index("--out") + 1]
if mode == "noout":
    sys.exit(0)
elif mode == "nan":
    open(out, "w").write('[{"word": "x", "start": NaN, "end": 1.0}]')
elif mode == "boolword":
    json.dump([{"word": "x", "start": False, "end": True}], open(out, "w"))
elif mode == "nulltime":
    json.dump([{"word": "x", "start": None, "end": 1.0}], open(out, "w"))
elif mode == "unicode":
    json.dump([{"word": " Привет.", "start": 0.1, "end": 0.5}, {"word": " oʻzbekcha", "start": 0.6, "end": 0.9},
               {"word": "你好。", "start": 1.0, "end": 1.3}], open(out, "w", encoding="utf-8"), ensure_ascii=False)
elif mode == "pidsleep":
    open(os.path.join(os.environ["TMPDIR"], "pid"), "w").write(str(os.getpid()))
    time.sleep(60)
elif mode == "sleep":
    time.sleep(60)
elif mode == "ok":
    json.dump([{"word": "Scene", "start": 0.35, "end": 0.7}], open(out, "w"))
else:
    sys.stderr.write("child says why\n")
    sys.exit(int(mode))
"""

REMEDY_TAIL = "or set captions to none"


class _Child(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        (self.dir / "base.pt").write_bytes(b"model")
        self.script = self.dir / "child.py"
        self.script.write_text(CHILD)
        p = mock.patch.dict(os.environ, {fa.WHISPER_DIR_ENV: str(self.dir), "TMPDIR": str(self.dir)})
        p.start()
        self.addCleanup(p.stop)

    def words(self, mode, timeout=None):
        with mock.patch.object(fa, "WHISPER_CHILD", (sys.executable, str(self.script), mode)), \
                mock.patch.object(fa, "whisper_timeout_s", (lambda s: timeout) if timeout else fa.whisper_timeout_s):
            return fa.whisper_words(self.dir / "n.mp3", "ru", "audio/mpeg")


class ChildOutcomeTest(_Child):
    """Every way the child ends maps to one refusal with a fix, never to an empty list handed on as words."""

    def test_exit_zero_without_a_word_file_is_refused_not_an_empty_transcription(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words("noout")
        self.assertIn("rebuild the worker image", c.exception.remedy)
        self.assertTrue(c.exception.remedy.endswith(REMEDY_TAIL))

    def test_nan_null_or_bool_times_from_the_child_are_refused(self):
        for mode in ("nan", "boolword", "nulltime"):
            with self.assertRaises(fa.TranscriptionFailed, msg=mode) as c, self.assertLogs(fa.logger, "WARNING"):
                self.words(mode)
            self.assertIn("no readable words", c.exception.remedy, mode)

    def test_every_failing_exit_has_a_remedy_and_never_says_retry(self):
        cases = {str(fw.EXIT_MODEL): (fa.CaptionsUnavailable, "rebuild the worker image"),
                 str(fw.EXIT_AUDIO): (fa.TranscriptionFailed, "generate the narration again"),
                 str(fw.EXIT_MEMORY): (fa.TranscriptionFailed, "when the worker is idle"),
                 "2": (fa.TranscriptionFailed, "exit 2"),
                 "1": (fa.TranscriptionFailed, "exit 1")}
        for mode, (exc, says) in cases.items():
            with self.assertRaises(exc, msg=mode) as c, self.assertLogs(fa.logger, "WARNING") as logs:
                self.words(mode)
            self.assertIn(says, str(c.exception), mode)
            self.assertIn(REMEDY_TAIL, str(c.exception), mode)
            self.assertNotIn("retry", str(c.exception), mode)
            self.assertIn("child says why", "\n".join(logs.output), mode)

    def test_a_hung_child_is_killed_at_its_budget_not_left_holding_memory(self):
        with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
            self.words("pidsleep", timeout=1.5)
        self.assertIn("did not finish within 2 s", c.exception.remedy)
        pid = int((self.dir / "pid").read_text())
        with self.assertRaises(ProcessLookupError, msg="the stopped child is still running"):
            os.kill(pid, 0)

    def test_russian_uzbek_and_cjk_words_come_back_intact(self):
        self.assertEqual([w["word"] for w in self.words("unicode")], [" Привет.", " oʻzbekcha", "你好。"])


class AssemblyRefusalTest(Base):
    """At the assembly: a failed transcription fails the film by name, at 0 credits, with no caption file, no render
    and nothing cached, so no film is ever presented as captioned with an empty subtitle file."""

    def setUp(self):
        super().setUp()
        self.mdir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.mdir, ignore_errors=True)
        (self.mdir / "base.pt").write_bytes(b"model")
        self.script = self.mdir / "child.py"
        self.script.write_text(CHILD)

    def assemble(self, mode, timeout=None):
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        deps = self.fake_deps(db)
        self.stored_captions = []
        store_captions = deps.store_captions

        def spy(path, **k):
            self.stored_captions.append(Path(path).read_text(encoding="utf-8") if Path(path).exists() else None)
            return store_captions(path, **k)
        deps.store_captions = spy
        deps.transcribe = fa.whisper_words
        env = {"TMPDIR": str(self.mdir), fa.WHISPER_DIR_ENV: str(self.mdir)}
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(fa, "WHISPER_CHILD", (sys.executable, str(self.script), mode)), \
                mock.patch.object(fa, "whisper_timeout_s", (lambda s: timeout) if timeout else fa.whisper_timeout_s):
            return db, run(db, self.root, deps=deps)

    def assert_refused(self, db, out, reason, says):
        self.assertEqual((out.ok, out.reason), (False, reason), out.detail)
        self.assertIn(says, out.detail)
        self.assertIn(REMEDY_TAIL, out.detail)
        self.assertNotIn("retry", out.detail)
        self.assertIsNone(out.captions_asset_id)
        self.assertEqual(self.stored_captions, [], "a caption file was stored for a film whose transcription failed")
        self.assertEqual(self.render_calls, [])
        self.assertEqual(db.seg["assembly"]["charged_credits"], 0.0)
        self.assertFalse([r for r in db.asset_rows.values() if r.get("kind") == "caption"])
        self.assertEqual(list((self.root / fa.CACHE_DIRNAME).glob("*.json")), [], "a failure was cached")

    def test_exit_model_is_captions_unavailable(self):
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble(str(fw.EXIT_MODEL))
        self.assert_refused(db, out, "captions_unavailable", "rebuild the worker image")

    def test_exit_audio_names_the_narration(self):
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble(str(fw.EXIT_AUDIO))
        self.assert_refused(db, out, "captions_failed", "generate the narration again")

    def test_exit_memory_says_start_again_when_idle(self):
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble(str(fw.EXIT_MEMORY))
        self.assert_refused(db, out, "captions_failed", "when the worker is idle")

    def test_a_timeout_says_overloaded(self):
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble("sleep", timeout=1.0)
        self.assert_refused(db, out, "captions_failed", "the worker is overloaded")

    def test_exit_zero_without_words_is_refused(self):
        with self.assertLogs(fa.logger, "WARNING"):
            db, out = self.assemble("noout")
        self.assert_refused(db, out, "captions_failed", "no readable words")


class ModelFolderTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

    def ready(self, value):
        return fa.captions_model_ready({fa.WHISPER_DIR_ENV: value})

    def test_blank_variable_is_not_set(self):
        ok, why = self.ready("   ")
        self.assertFalse(ok)
        self.assertIn("is not set", why)

    def test_a_dangling_link_a_folder_or_a_file_as_the_folder_are_not_ready(self):
        (self.dir / "base.pt").symlink_to(self.dir / "gone.pt")
        self.assertFalse(self.ready(str(self.dir))[0], "dangling link")
        (self.dir / "base.pt").unlink()
        (self.dir / "base.pt").mkdir()
        self.assertFalse(self.ready(str(self.dir))[0], "a folder named base.pt")
        f = self.dir / "file"
        f.write_bytes(b"x")
        self.assertFalse(self.ready(str(f))[0], "the variable names a file")

    def test_the_pipeline_workers_link_to_the_baked_model_is_ready(self):
        # Dockerfile.worker links ~/.cache/whisper/base.pt to the one baked copy.
        (self.dir / "baked").mkdir()
        (self.dir / "baked" / "base.pt").write_bytes(b"model")
        (self.dir / "home").mkdir()
        (self.dir / "home" / "base.pt").symlink_to(self.dir / "baked" / "base.pt")
        self.assertTrue(self.ready(str(self.dir / "home"))[0])

    def test_reasons_never_hold_the_model_bytes(self):
        (self.dir / "base.pt").write_bytes(b"")
        ok, why = self.ready(str(self.dir))
        self.assertFalse(ok)
        self.assertIn("rebuild the worker image", why)


class WordCacheEdgeTest(unittest.TestCase):
    WORDS = [{"word": "Привет", "start": 0.1, "end": 0.5}, {"word": "你好。", "start": 0.6, "end": 0.9}]

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.entry = self.root / fa.CACHE_DIRNAME / f"{NARR}.json"
        self.entry.parent.mkdir(parents=True)
        self.calls = 0

    def transcribe(self, path, language, mime):
        self.calls += 1
        return [dict(w) for w in self.WORDS]

    def words(self):
        return fa.cached_words(self.root, NARR, self.root / "n.mp3", "ru", "audio/mpeg", self.transcribe)

    def test_truncated_negative_reversed_or_nan_entries_are_transcribed_again(self):
        for bad in ('[{"word": "x", "start": 0.1', '[{"word": "x", "start": -0.5, "end": 1}]',
                    '[{"word": "x", "start": 2, "end": 1}]', '[{"word": "x", "start": NaN, "end": 1}]',
                    '[{"word": "x", "start": Infinity, "end": 1}]', '﻿' + json.dumps(self.WORDS),
                    '[{"word": 7, "start": 0, "end": 1}]', '[{"word": "x", "start": "0", "end": 1}]'):
            self.entry.write_text(bad, encoding="utf-8")
            self.calls = 0
            with self.assertLogs(fa.logger, "WARNING"):
                self.assertEqual(self.words(), self.WORDS, bad)
            self.assertEqual(self.calls, 1, bad)

    def test_non_ascii_words_survive_the_cache_round_trip(self):
        self.assertEqual(self.words(), self.WORDS)
        self.assertEqual((self.words(), self.calls), (self.WORDS, 1))

    def test_a_folder_in_the_cache_files_place_does_not_crash_the_assembly(self):
        self.entry.mkdir()
        with self.assertLogs(fa.logger, "WARNING"):
            self.assertEqual(self.words(), self.WORDS)

    def test_a_transcription_with_bad_times_is_never_cached(self):
        self.WORDS = [{"word": "x", "start": float("nan"), "end": 1.0}]
        self.words()
        self.assertFalse(self.entry.exists())


class CueEdgeTest(unittest.TestCase):
    SEG = [{"start_s": 0.0, "end_s": 5.0}]

    def test_word_order_does_not_change_the_cues(self):
        words = [{"word": "one", "start": 0.1, "end": 0.3}, {"word": "two", "start": 0.3, "end": 0.6},
                 {"word": "three.", "start": 0.6, "end": 0.9}]
        self.assertEqual(fa.cues_from_words(words, self.SEG, 32), fa.cues_from_words(words[::-1], self.SEG, 32))

    def test_every_unusable_word_is_recorded_with_a_known_reason_and_json_safe_times(self):
        words = [{"word": "nan", "start": float("nan"), "end": 1.0}, {"word": "", "start": 0.1, "end": 0.2},
                 {"word": "z", "start": 0.3, "end": 0.3}, {"word": "nt"}, {"word": "far", "start": 1e300, "end": 1e301},
                 {"word": "ok", "start": 0.5, "end": 0.9}]
        dropped = []
        cues = fa.cues_from_words(words, self.SEG, 32, dropped=dropped)
        self.assertEqual([c["text"] for c in cues], ["ok"])
        self.assertEqual(sorted(d["reason"] for d in dropped),
                         sorted(["non_finite", "empty", "zero_length", "missing_timing", "outside_speech"]))
        self.assertTrue(all(d["reason"] in fa.DROP_REASONS for d in dropped))
        json.dumps(dropped, allow_nan=False)  # provenance goes to jsonb
        self.assertIn("no time", fa._dropped_detail(dropped))

    def test_cyrillic_uzbek_and_cjk_sentences_end_cues_and_survive_vtt(self):
        words = [{"word": "Привет.", "start": 0.1, "end": 0.5}, {"word": "Oʻzbekiston!", "start": 0.6, "end": 0.9},
                 {"word": "你好。", "start": 1.0, "end": 1.3}]
        cues = fa.cues_from_words(words, self.SEG, 32)
        self.assertEqual([c["text"] for c in cues], ["Привет.", "Oʻzbekiston!", "你好。"])
        vtt = fa.vtt_text("1\n00:00:00,100 --> 00:00:00,500\nПривет <i> & 你好\n")
        self.assertIn("Привет &lt;i&gt; &amp; 你好", vtt)


class NoNarrationTest(Base):
    def test_a_film_without_narration_never_transcribes_and_stores_no_captions(self):
        f = self.film(captions="sidecar", words=False)
        for s in f.scenes:
            s["narration"] = ""
        f.takes[:] = [t for t in f.takes if t["kind"] != "narration"]
        db = f.db()

        def never(*a):
            raise AssertionError("a film with no narration was transcribed")
        out = run(db, self.root, deps=self.fake_deps(db, transcribe=never))
        self.assertIsNone(out.captions_asset_id)
        self.assertFalse([r for r in db.asset_rows.values() if r.get("kind") == "caption"])


if __name__ == "__main__":
    unittest.main()
