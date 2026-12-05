"""Probe on #1284 (S4 remedies): the word cache and the captions_no_speech / captions_failed split, at their edges.

What would break without each test:
  * a corrupt, empty or wrong-shape cache entry beside a narration that hears nothing is transcribed exactly ONCE per
    attempt and nothing is cached, so the failure can never be pinned for the cache's 14 days;
  * a transcriber that returns no word at all still fails with captions_no_speech (not the retryable captions_failed),
    and says "no word was transcribed" instead of inventing a dropped count (rule 5);
  * a transient failure (a crashed child, an unexpected exception) stays captions_failed, which 0215/0236 re-runs: had
    it been folded into captions_no_speech, the panel would refuse a re-run that could succeed;
  * after a transient failure the next attempt with real words succeeds and caches them (the re-run is real);
  * the refusal names each kind of dropped word, Unicode words included, and stays bounded for a very long narration.
"""
from __future__ import annotations

import json
import unittest

from modules import film_assembly as fa
from tests.test_film_assembly import NARR, Base, run


class CacheEdgesTest(Base):
    GOOD = [{"word": "Сцена", "start": 0.35, "end": 0.7}, {"word": "gapiradi.", "start": 0.7, "end": 1.2}]
    # Every word unusable, in a non-Latin script: zero-length, whitespace-only, and in the silence between segments
    # (DiskFilm's segments are 0.25-2.75 and 3.25-5.75 s).
    DEAD = [{"word": "Сцена", "start": 0.5, "end": 0.5}, {"word": "　 ", "start": 0.6, "end": 0.9},
            {"word": "ўзбек", "start": 2.8, "end": 3.1}]

    def entry(self):
        return self.root / fa.CACHE_DIRNAME / f"{NARR}.json"

    def plant_raw(self, text: str):
        self.entry().parent.mkdir(parents=True, exist_ok=True)
        self.entry().write_text(text, encoding="utf-8")

    def counting(self, words=None, raises=None):
        calls = []

        def transcribe(path, language, mime):
            calls.append(path)
            if raises is not None:
                raise raises
            return [dict(w) for w in words]
        return transcribe, calls

    def attempt(self, transcribe):
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        with self.assertLogs(fa.logger, "WARNING"):
            return run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe))

    def test_corrupt_empty_or_wrong_shape_cache_beside_a_dead_narration_transcribes_once_and_caches_nothing(self):
        for raw in ("{not json", "[]", "{}", '[{"word": "x"}]', '[{"word": "x", "start": 2, "end": 1}]', ""):
            with self.subTest(raw=raw):
                self.plant_raw(raw)
                transcribe, calls = self.counting(self.DEAD)
                out = self.attempt(transcribe)
                self.assertEqual((out.ok, out.reason), (False, "captions_no_speech"), out.detail)
                self.assertEqual(len(calls), 1, "a broken cache entry cost more (or fewer) than one transcription")
                self.assertFalse(self.entry().exists(), "an unusable entry was kept or a dead transcription cached")
                self.assertEqual(self.render_calls, [])

    def test_corrupt_cache_beside_a_good_narration_is_replaced_by_the_one_fresh_transcription(self):
        self.plant_raw("[[[[")
        transcribe, calls = self.counting(self.GOOD)
        out = self.attempt(transcribe)
        self.assertTrue(out.ok, out.detail)
        self.assertEqual(len(calls), 1)
        self.assertEqual(json.loads(self.entry().read_text(encoding="utf-8")), self.GOOD)

    def test_a_transcription_with_no_word_at_all_is_no_speech_and_invents_no_dropped_count(self):
        transcribe, calls = self.counting([])
        out = self.attempt(transcribe)
        self.assertEqual(out.reason, "captions_no_speech", out.detail)
        self.assertIn("no word was transcribed", out.detail)
        self.assertNotIn("dropped", out.detail)
        self.assertIn(fa.NO_TIMED_WORDS_REMEDY, out.detail)
        self.assertFalse(self.entry().exists())

    def test_the_refusal_names_every_kind_of_dropped_word_unicode_included(self):
        transcribe, _ = self.counting(self.DEAD)
        out = self.attempt(transcribe)
        for part in ("3 word(s) dropped", "zero length: 1", "outside speech: 1", "empty: 1", "a re-run cannot fix it"):
            self.assertIn(part, out.detail)
        self.assertNotIn("start the film again", out.detail)

    def test_a_very_long_dead_narration_gives_a_bounded_refusal_and_one_transcription(self):
        # 5,000 words, every one in the silence between the two segments.
        words = [{"word": "ш" * 40, "start": 2.76 + i * 1e-5, "end": 2.76 + i * 1e-5 + 1e-6} for i in range(5000)]
        transcribe, calls = self.counting(words)
        out = self.attempt(transcribe)
        self.assertEqual(out.reason, "captions_no_speech")
        self.assertEqual(len(calls), 1)
        self.assertIn("5000 word(s) dropped", out.detail)
        self.assertIn("…", out.detail)
        self.assertLess(len(out.detail), 2000, "the refusal grew with the narration")
        self.assertFalse(self.entry().exists())

    def test_a_transient_failure_stays_captions_failed_so_the_panel_still_offers_a_re_run(self):
        for exc in (fa.TranscriptionFailed("the transcription child exited 1: " + fa._START_AGAIN),
                    RuntimeError("boom"), MemoryError()):
            with self.subTest(exc=type(exc).__name__):
                transcribe, calls = self.counting(raises=exc)
                out = self.attempt(transcribe)
                self.assertEqual(out.reason, "captions_failed", out.detail)
                self.assertNotEqual(out.reason, "captions_no_speech")
                self.assertNotIn("start the film again", out.detail)
                self.assertFalse(self.entry().exists())
                self.assertEqual(len(calls), 1)

    def test_no_speech_heard_is_its_own_word_and_never_the_retryable_one(self):
        transcribe, _ = self.counting(raises=fa.NoSpeechHeard(f"no speech was heard in the narration: {fa.NO_TIMED_WORDS_REMEDY}"))
        out = self.attempt(transcribe)
        self.assertEqual(out.reason, "captions_no_speech")
        self.assertIn("captions_no_speech", fa.REASONS)
        self.assertTrue(issubclass(fa.NoSpeechHeard, fa.TranscriptionFailed))

    def test_after_a_transient_failure_the_next_attempt_succeeds_and_caches(self):
        transcribe, _ = self.counting(raises=fa.TranscriptionFailed("exit 1"))
        self.assertEqual(self.attempt(transcribe).reason, "captions_failed")
        transcribe, calls = self.counting(self.GOOD)
        out = self.attempt(transcribe)
        self.assertTrue(out.ok, out.detail)
        self.assertEqual(len(calls), 1)
        self.assertEqual(json.loads(self.entry().read_text(encoding="utf-8")), self.GOOD)
        # And a third attempt reads the cache back: no third transcription.
        transcribe, calls = self.counting(self.DEAD)
        f = self.film(captions="sidecar", words=False)
        db = f.db()
        self.assertTrue(run(db, self.root, deps=self.fake_deps(db, transcribe=transcribe)).ok)
        self.assertEqual(calls, [])


class CachedWordsUnitTest(unittest.TestCase):
    """cached_words(usable=...) alone: a usable test that rejects a fresh list returns it uncached."""

    def setUp(self):
        import tempfile
        from pathlib import Path
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def test_a_rejected_fresh_list_is_returned_but_never_written(self):
        words = [{"word": "a", "start": 0.0, "end": 0.1}]
        calls = []

        def t(p, l, m):
            calls.append(1)
            return words
        got = fa.cached_words(self.root, NARR, self.root / "n.mp3", None, "audio/mpeg", t, usable=lambda ws: False)
        self.assertEqual(got, words)
        self.assertEqual(calls, [1])
        self.assertFalse((self.root / fa.CACHE_DIRNAME / f"{NARR}.json").exists())

    def test_a_cached_list_the_test_rejects_is_unlinked_before_the_one_transcription(self):
        entry = self.root / fa.CACHE_DIRNAME / f"{NARR}.json"
        entry.parent.mkdir(parents=True)
        entry.write_text(json.dumps([{"word": "old", "start": 0.0, "end": 0.1}]))
        seen = []

        def t(p, l, m):
            seen.append(entry.exists())
            return [{"word": "new", "start": 0.0, "end": 0.1}]
        with self.assertLogs(fa.logger, "WARNING"):
            fa.cached_words(self.root, NARR, self.root / "n.mp3", None, "audio/mpeg", t, usable=lambda ws: ws[0]["word"] == "new")
        self.assertEqual(seen, [False], "the rejected entry was still there while transcribing")
        self.assertEqual(json.loads(entry.read_text())[0]["word"], "new")


class RetryableBodyTest(unittest.TestCase):
    """Without a scratch Postgres the lab test (tests/security/test_sec_film_resume_0215.py) skips; this reads the body the
    database runs: the LAST migration that defines film_assembly_retryable. A later migration listing captions_no_speech
    would make the panel quote a paid re-run that hears the same nothing."""

    def test_the_live_body_retries_captions_failed_and_never_captions_no_speech(self):
        import re
        from pathlib import Path
        mig = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
        defs = [p for p in sorted(mig.glob("*.sql"))
                if re.search(r"create\s+or\s+replace\s+function\s+public\.film_assembly_retryable", p.read_text(), re.I)]
        self.assertTrue(defs)
        body = re.split(r"create\s+or\s+replace\s+function\s+public\.film_assembly_retryable", defs[-1].read_text(), flags=re.I)[-1]
        body = body.split("$$")[1]
        code = "\n".join(line.split("--")[0] for line in body.splitlines())
        self.assertIn("'captions_failed'", code)
        self.assertNotIn("captions_no_speech", code)


if __name__ == "__main__":
    unittest.main()
