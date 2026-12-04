"""Regression tests from Probe on PR #1270 (they failed on 2a76e2a): the vendor's own word timings.

What would break: the per-word drop contract ("every word left out is recorded with one of DROP_REASONS, never
skipped silently") holds for Whisper's words, which valid_words screens, but not for the vendor's word timings carried
on the narration take, which reach _clean_words unscreened."""

import unittest

from modules import film_assembly as fa

SEG = [{"start_s": 0.0, "end_s": 5.0}]


class VendorWordDefectTest(unittest.TestCase):
    def test_a_time_too_large_for_a_float_is_dropped_not_crashing_the_film(self):
        # film_assembly.py:222 catches KeyError/TypeError/ValueError; float(10**400) raises OverflowError, which
        # escapes cues_from_words and fails the whole paid film as assembly_crashed instead of dropping one word.
        dropped = []
        cues = fa.cues_from_words([{"word": "big", "start": 10 ** 400, "end": 10 ** 401},
                                   {"word": "ok", "start": 0.5, "end": 0.9}], SEG, 32, dropped=dropped)
        self.assertEqual([c["text"] for c in cues], ["ok"])
        self.assertEqual([d["reason"] for d in dropped], ["missing_timing"])

    def test_bool_times_are_not_times(self):
        # valid_words refuses a bool time; _clean_words reads False/True as 0.0/1.0 and captions the word there.
        dropped = []
        cues = fa.cues_from_words([{"word": "b", "start": False, "end": True}], SEG, 32, dropped=dropped)
        self.assertEqual(cues, [])
        self.assertEqual([d["reason"] for d in dropped], ["missing_timing"])

    def test_two_cues_are_never_on_screen_at_once(self):
        # A sentence-ending word that runs past a later-starting word gives two overlapping cues (0.1-2.0, 0.5-0.8),
        # which build_cut accepts and the render stacks.
        cues = fa.cues_from_words([{"word": "Hi.", "start": 0.1, "end": 2.0},
                                   {"word": "there", "start": 0.5, "end": 0.8}], SEG, 32)
        for a, b in zip(cues, cues[1:]):
            self.assertLessEqual(a["end_s"], b["start_s"], cues)


if __name__ == "__main__":
    unittest.main()
