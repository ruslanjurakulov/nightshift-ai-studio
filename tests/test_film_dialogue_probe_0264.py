"""Probe's edge cases for in-clip dialogue (migration 0264) that the Lens/Breach/Sentinel suites do not reach: a film that mixes
narration and dialogue, a one-scene film that is all dialogue, a film with no scene, and saved rows read back in shapes 0264's check
never stores (a JSON string of an empty list, an object, the JSON null).

What would break if these failed: the music or the ambience not ducking under a dialogue scene in a narrated film, or the dialogue
clip ducked under itself where nobody narrates (the lines the person paid for played 12 dB down); a spoken one-scene film mixed as
if nobody spoke; a dialogue row with an empty list read as speech, so the cut ducks under silence (rule 5). No provider is called."""

import json
import unittest

from modules import film_orchestrator as fo
from modules import film_timeline as ft
from tests.test_film_clip_sound import LINES, bought, role
from tests.test_film_timeline import Film, a_track, refused


def overlaps(spans, lo, hi):
    return [s for s in spans if s[0] < hi and s[1] > lo]


class MixedNarrationAndDialogue(unittest.TestCase):
    """Scenes 1 and 3 narrated over bought ambience, scene 2 spoken in its clip and not narrated."""

    def film(self):
        f = Film(scenes=3, seconds=20, shots=1, shot_s=21.0, transition="cut", captions="none", narration=True)
        bought(f, scenes=[0, 2])
        role(f, 0, "ambience")
        role(f, 2, "ambience")
        role(f, 1, "dialogue")
        sid = f.scenes[1]["id"]
        f.scenes[1]["narration"] = ""
        f.segments = [s for s in f.segments if s["scene_id"] != sid]
        return f

    def test_the_dialogue_clip_is_never_ducked_where_nobody_narrates(self):
        cut = self.film().build()
        lo, hi = 20 + ft.NARRATION_LEAD_S, 40 - ft.NARRATION_TAIL_S
        self.assertEqual(overlaps(cut.sound["dialogue_duck_spans"], lo, hi), [],
                         "the dialogue scene's own lines are ducked under narration that is not there")
        self.assertEqual(cut.sound["dialogue_duck_spans"], [[0.25, 19.25], [40.25, 59.25]])

    def test_music_and_ambience_duck_under_the_narration_and_the_lines_alike(self):
        cut = self.film().build()
        speech = cut.sound["music_duck_spans"]
        for lo, hi in ((0.25, 19.25), (20.25, 39.75), (40.25, 59.25)):
            self.assertTrue(any(s[0] <= lo and s[1] >= hi for s in speech), (lo, hi, speech))
        self.assertEqual(cut.sound["ambience_duck_spans"], speech)
        self.assertIn("duck", a_track(cut, "music"))

    def test_the_plan_says_which_scene_speaks(self):
        cut = self.film().build()
        self.assertEqual([(p["sound_role"], p["sound_role_source"], p["dialogue_lines"]) for p in cut.plan["scenes"]],
                         [("ambience", "chosen", 0), ("dialogue", "chosen", len(LINES)), ("ambience", "chosen", 0)])
        self.assertEqual([x["role"] for x in cut.sound["stem"]], ["ambience", "dialogue", "ambience"])


class OneSceneAndNoScene(unittest.TestCase):
    def test_a_one_scene_film_that_is_all_dialogue_ducks_the_music_under_its_lines(self):
        f = role(Film(scenes=1, shots=1, shot_s=11.0, transition="cut", captions="none", narration=False), 0, "dialogue")
        cut = f.build()
        self.assertEqual(cut.sound["music_duck_spans"], [[ft.NARRATION_LEAD_S, 10 - ft.NARRATION_TAIL_S]])
        self.assertEqual(cut.sound["dialogue_duck_spans"], [])  # nobody narrates over it

    def test_a_one_scene_dialogue_film_without_music_still_plays_its_lines_and_ducks_nothing(self):
        f = role(Film(scenes=1, shots=1, shot_s=11.0, transition="cut", captions="none", narration=False, music_s=0), 0, "dialogue")
        cut = f.build()
        self.assertEqual(cut.sound["stem"], [{"clip": "v01_1", "role": "dialogue"}])
        self.assertEqual((cut.sound["music_duck_db"], cut.sound["music_duck_spans"]), (0.0, []))

    def test_a_film_with_no_scene_is_refused_by_name(self):
        refused(self, Film(scenes=0, shots=1, narration=False, captions="none"), "no_scenes")


class RowsZeroSixFourNeverStores(unittest.TestCase):
    """A row read back through PostgREST may carry the jsonb as text; an empty or non-list value is no lines, never speech."""

    def test_dialogue_lines_counts_only_a_list(self):
        for value, n in ((None, 0), ("null", 0), ("[]", 0), ("{}", 0), ({"speaker": "A"}, 0), ("not json", 0),
                         (json.dumps(LINES), len(LINES)), (LINES, len(LINES))):
            with self.subTest(value=value):
                self.assertEqual(ft.dialogue_lines({"dialogue": value}), n)

    def test_a_dialogue_role_whose_lines_are_an_empty_list_as_text_is_refused_not_ducked(self):
        for empty in ("[]", "null", "{}"):
            with self.subTest(empty=empty):
                f = role(Film(scenes=2, shots=1, shot_s=11.0, transition="cut", captions="none", narration=False), 1, "dialogue")
                f.scenes[1]["dialogue"] = empty
                e = refused(self, f, "invalid_scene", scene=2)
                self.assertIn("save its lines", e.detail)

    def test_the_worker_refuses_the_same_rows_before_the_paid_call(self):
        from modules import creative_worker as cw
        req = cw.GenerationRequest(job_id="j", org_id="o", capability="i2v", model="m", params={"prompt": "a dock"})
        for empty in ("[]", "null", "{}", '"text"'):
            with self.subTest(empty=empty), self.assertRaises(fo._TakeFailed) as e:
                fo.with_dialogue(req, "clip", {"sound_role": "dialogue", "dialogue": empty})
            self.assertEqual(e.exception.code, "bad_request")


if __name__ == "__main__":
    unittest.main()
