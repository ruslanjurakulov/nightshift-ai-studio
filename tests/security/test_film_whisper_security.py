"""Breach on S4 G1/G4 (Whisper in a child process, the word cache, the captions sidecar): BR-L-207 to BR-L-210.

No database, provider, credential or network: a temp media root, a fake transcription child, the local ffmpeg. So the
file is not a ``test_sec_*`` one (those need the lab's Postgres), and tests/test_film_assembly.py imports its classes,
so the ordinary unit suite runs them too.

The attacker is a writer of the shared ``media`` volume (uid 1000: the media, creative, brand-scan and film workers all
mount it) or a hostile narration file or transcription. Each test failed before its fix (docs/security/LEDGER.md).
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest import mock

from modules import ffmpeg_limits
from modules import film_assembly as fa
from modules import film_timeline as ft
from modules import film_whisper as fw

FFMPEG = shutil.which("ffmpeg")
GOOD = [{"word": "Hello", "start": 0.0, "end": 0.4}, {"word": "world.", "start": 0.5, "end": 0.9}]

FAKE_NESTED_CHILD = r'''
import sys
a = sys.argv
out = a[a.index("--out") + 1]
open(out, "w").write("[" * 200000)
'''


class _Cache(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        self.nid = str(uuid.uuid4())
        self.cache = self.root / fa.CACHE_DIRNAME / f"{self.nid}.json"
        self.cache.parent.mkdir(parents=True)
        self.calls = []

    def transcribe(self, path, language, mime):
        self.calls.append(path)
        return list(GOOD)

    def words(self):
        return fa.cached_words(self.root, self.nid, self.root / "n.mp3", "en", "audio/mpeg", self.transcribe)

    def assert_replaced(self, what):
        with self.assertLogs(fa.logger, "WARNING"):
            self.assertEqual(self.words(), GOOD, what)
        self.assertEqual(len(self.calls), 1, what)
        self.assertFalse(self.cache.is_symlink(), what)
        self.assertEqual(json.loads(self.cache.read_text(encoding="utf-8")), GOOD, what)


class WordCacheTest(_Cache):
    """BR-L-207: the cache folder is writable by every uid-1000 service; a bad entry must be dropped, not pinned."""

    def test_a_nested_cache_entry_is_dropped_and_transcribed_again_not_pinned_for_14_days(self):
        # json raises RecursionError (not a ValueError) on this; before the fix it escaped the cache read, the
        # assembly failed as captions_failed, and every new start of the film failed the same way until the prune.
        self.cache.write_text("[" * 200_000, encoding="utf-8")
        self.assert_replaced("nested")

    def test_an_oversized_cache_entry_is_dropped_without_being_parsed(self):
        self.cache.write_bytes(b"[" + b" " * fa.WORDS_MAX_BYTES + b"]")
        with mock.patch.object(fa.json, "loads", side_effect=AssertionError("an oversized entry was parsed")):
            with self.assertLogs(fa.logger, "WARNING"):
                self.assertEqual(self.words(), GOOD)
        self.assertEqual(len(self.calls), 1)

    def test_a_time_too_large_for_a_float_is_dropped_not_pinned(self):
        # Lens on #1270: JSON integers have no size limit and math.isfinite raises OverflowError on one this big. Before the
        # fix that escaped valid_words, the entry stayed, and every start of the film failed captions_failed until the prune.
        self.cache.write_text('[{"word": "x", "start": ' + "9" * 400 + ', "end": ' + "9" * 401 + "}]", encoding="utf-8")
        self.assert_replaced("huge integer time")

    @unittest.skipUnless(hasattr(os, "mkfifo"), "needs mkfifo")
    def test_a_fifo_in_the_cache_files_place_never_blocks_the_assembly(self):
        # A FIFO already there is refused by the lstat check before any open. The race this cannot reproduce (a FIFO
        # swapped in between lstat and open) is what O_NONBLOCK on the open covers: without it that open would wait
        # for a writer that never comes, with the segment's lease held.
        os.mkfifo(self.cache)
        self.assert_replaced("fifo")

    def test_a_symlinked_cache_entry_is_not_followed(self):
        target = self.root / "elsewhere.json"
        target.write_text(json.dumps([{"word": "planted", "start": 0.0, "end": 1.0}]), encoding="utf-8")
        self.cache.symlink_to(target)
        self.assert_replaced("symlink")
        self.assertIn("planted", target.read_text(encoding="utf-8"), "the link's target was written through")


class ChildOutputTest(unittest.TestCase):
    """BR-L-207: the child's --out goes through the same reader."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        (self.dir / "base.pt").write_bytes(b"model")
        self.script = self.dir / "child.py"
        self.script.write_text(FAKE_NESTED_CHILD)
        p = mock.patch.dict(os.environ, {fa.WHISPER_DIR_ENV: str(self.dir), "TMPDIR": str(self.dir)})
        p.start()
        self.addCleanup(p.stop)

    def test_unparseable_child_output_is_transcription_failed_not_a_crash(self):
        with mock.patch.object(fa, "WHISPER_CHILD", (sys.executable, str(self.script))):
            with self.assertRaises(fa.TranscriptionFailed) as c, self.assertLogs(fa.logger, "WARNING"):
                fa.whisper_words(self.dir / "n.mp3", "en", "audio/mpeg")
        self.assertIn("rebuild the worker image", c.exception.remedy)


class TimingTest(_Cache):
    """BR-L-208: non-finite timings were "valid", and words were skipped from the captions with no record."""

    def test_nan_or_infinite_timings_are_not_valid_words(self):
        for bad in ([{"word": "a", "start": float("nan"), "end": 1.0}],
                    [{"word": "a", "start": 0.0, "end": float("inf")}],
                    [{"word": "a", "start": -0.5, "end": 1.0}],
                    [{"word": "a", "start": 2.0, "end": 1.0}]):
            self.assertFalse(fa.valid_words(bad), bad)
        # Whisper produces zero-length words: they are valid words (cues_from_words records them as dropped).
        self.assertTrue(fa.valid_words([{"word": "a", "start": 1.0, "end": 1.0}]))
        for raw in ('[{"word": "Hello", "start": NaN, "end": Infinity}]',
                    '[{"word": "Hello", "start": 0, "end": 1e999}]'):
            self.cache.write_text(raw, encoding="utf-8")
            self.calls = []
            self.assert_replaced(raw)

    def test_every_word_left_out_of_the_captions_is_recorded_as_dropped(self):
        words = [{"word": "kept", "start": 0.1, "end": 0.5},
                 {"word": "nan", "start": float("nan"), "end": 0.6},
                 {"word": "zero", "start": 0.6, "end": 0.6},
                 {"word": "  ", "start": 0.6, "end": 0.7},
                 {"word": "untimed"},
                 {"word": "stray", "start": 5.0, "end": 5.2}]
        dropped = []
        cues = fa.cues_from_words(words, [{"start_s": 0.0, "end_s": 1.0}], 40, dropped=dropped)
        self.assertEqual([c["text"] for c in cues], ["kept"])
        reasons = {d["word"] or "<empty>": d["reason"] for d in dropped}
        self.assertEqual(reasons, {"nan": "non_finite", "zero": "zero_length", "<empty>": "empty",
                                   "untimed": "missing_timing", "stray": "outside_speech"})
        self.assertEqual(len(dropped), len(words) - 1, "a word left out was not recorded")
        self.assertEqual(set(fa.DROP_REASONS), set(reasons.values()))
        # The record goes to jsonb: no NaN survives into it.
        json.dumps(dropped, allow_nan=False)
        detail = fa._dropped_detail(dropped)
        self.assertIn("5 word(s) dropped from the captions", detail)
        self.assertIn("no time", detail, "a word without a time was shown with one")


class CueInjectionTest(unittest.TestCase):
    """BR-L-209: a transcribed word is the narration's text, not markup or a timing line."""

    def test_a_word_holding_an_arrow_cannot_forge_a_caption_cue(self):
        words = [{"word": "Hello", "start": 0.0, "end": 0.4},
                 {"word": "00:00:00.500-->00:59:00.000", "start": 0.5, "end": 0.9}]
        cues = fa.cues_from_words(words, [{"start_s": 0.0, "end_s": 1.0}], 40)
        srt = ft.srt_text(cues)
        vtt = fa.vtt_text(srt)
        self.assertEqual(len([ln for ln in srt.splitlines() if "-->" in ln]), len(cues), srt)
        self.assertEqual(len([ln for ln in vtt.splitlines() if "-->" in ln]), len(cues), vtt)
        self.assertIn("00:00:00.500- ->00:59:00.000", srt)

    def test_a_blank_line_inside_a_cue_cannot_end_it(self):
        srt = ft.srt_text([{"start_s": 0.0, "end_s": 1.0, "text": "one\n\n2\n00:00:05,000 --> 00:59:00,000\nforged"}])
        self.assertEqual(len([ln for ln in srt.splitlines() if "-->" in ln]), 1, srt)
        self.assertNotIn("\n\n2\n", srt)

    def test_vtt_escapes_markup_in_cue_text(self):
        vtt = fa.vtt_text(ft.srt_text([{"start_s": 0.0, "end_s": 1.0, "text": "<c.evil>x</c> & <b>y"}]))
        self.assertIn("&lt;c.evil&gt;x&lt;/c&gt; &amp; &lt;b&gt;y", vtt)
        self.assertIn("00:00:00.000 --> 00:00:01.000", vtt, "the timing line was escaped too")
        self.assertTrue(vtt.startswith("WEBVTT\n\n1\n"))


@unittest.skipUnless(FFMPEG, "needs the local ffmpeg")
class ChildDecodeTest(unittest.TestCase):
    """BR-L-210: the child decoded with whisper.load_audio (`ffmpeg -i FILE`: demuxer auto-detected, every protocol,
    no limits). media_library forces the demuxer exactly because auto-detection lets a script pose as media."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        mp3 = self.dir / "tone.mp3"
        subprocess.run([FFMPEG, "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                        "-c:a", "libmp3lame", str(mp3)], check=True)
        shutil.copy(mp3, self.dir / "x.mp3")
        self.poly = self.dir / "original"
        self.poly.write_bytes(b"ffconcat version 1.0\nfile x.mp3\n" + mp3.read_bytes())

    def test_the_captions_decode_never_auto_detects_a_concat_script(self):
        # The old decode, as a control: on this ffmpeg the polyglot is read as a concat script.
        auto = subprocess.run([FFMPEG, "-nostdin", "-threads", "0", "-i", str(self.poly), "-f", "s16le", "-ac", "1",
                               "-acodec", "pcm_s16le", "-ar", "16000", "-"], capture_output=True)
        if b"[concat @" not in auto.stderr:
            self.skipTest("this ffmpeg does not auto-detect the polyglot as concat; the control proves nothing")
        r = subprocess.run(fw.decode_argv(FFMPEG, str(self.poly), "audio/mpeg"), capture_output=True,
                           env=ffmpeg_limits.child_env(), timeout=60)
        self.assertNotIn(b"[concat @", r.stderr)
        self.assertEqual(r.returncode, 0, r.stderr[-300:])
        self.assertGreater(len(r.stdout), 16000, "no audio came out of the forced mp3 decode")

    def test_the_captions_decode_argv_pins_demuxer_whitelist_and_limits(self):
        argv = fw.decode_argv(FFMPEG, str(self.poly), "audio/mpeg")
        self.assertEqual(argv[:4], [sys.executable, "-I", "-S", "-c"], "not run under ffmpeg_limits.limited_argv")
        i = argv.index("-i")
        self.assertEqual(argv[i + 1], str(self.poly))
        before = argv[:i]
        self.assertEqual(before[before.index("-f") + 1], "mp3")
        self.assertEqual(before[before.index("-protocol_whitelist") + 1], "file")
        self.assertEqual(before[before.index("-threads") + 1], str(ffmpeg_limits.DECODE_THREADS))
        self.assertIn("-nostdin", before)
        self.assertEqual(argv[i + 2:], ["-f", "s16le", "-ac", "1", "-acodec", "pcm_s16le", "-ar", "16000", "-"])
        src = (Path(fw.__file__)).read_text(encoding="utf-8")
        self.assertNotIn("whisper.load_audio(", src)
        # And the probe that sizes the timeout forces the same demuxer.
        seen = []
        with mock.patch.object(fa.subprocess, "run", side_effect=lambda a, **k: seen.append(a) or
                               subprocess.CompletedProcess(a, 0, "1.0\n", "")):
            self.assertEqual(fa._audio_seconds(self.poly, "audio/mpeg"), 1.0)
        self.assertEqual(seen[0][seen[0].index("-f") + 1], "mp3")
        self.assertLess(seen[0].index("-f"), seen[0].index(str(self.poly)))


if __name__ == "__main__":
    unittest.main()
