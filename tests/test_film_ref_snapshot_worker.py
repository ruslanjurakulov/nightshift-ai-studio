"""A running film's style pictures are the ones it was started with (migration 0264, films.ref_snapshot, handed to the film worker by
film_take_job as ``style_refs``).

creative_job_style reads the style kit's and the @characters' pictures live. Before 0264 a picture added to a character or a kit
after the person saw the price and pressed Start reached the provider in the running film (the second-opinion review of 0239, finding
(b)). FilmOrchestrator._inputs now hands the snapshot to CreativeWorker._style, which keeps only those pictures
(creative_style.restrict). A film queued before 0264 has no snapshot and reads them live, as it always did. The database side (the
snapshot itself and film_take_job's film references) is pinned in tests/security/test_sec_film_ref_snapshot_0264.py.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

from modules import creative_style as cs
from modules import film_orchestrator as fo
from tests.test_creative_style_inputs import HERO, KIT, MIRA, R, answer, char, kit
from tests import test_film_keyframe_refs_worker as kr  # the module, so its TestCase is not collected twice


def snap(name, description, refs):
    """One character as film_ref_snapshot writes it (0264)."""
    return {"name": name, "description": description, "refs": list(refs)}


def kitsnap(description, refs, kid=KIT):
    """The style kit as film_ref_snapshot writes it (0264)."""
    return {"id": kid, "description": description, "refs": list(refs) if isinstance(refs, (list, tuple)) else refs}


def _parsed(style, prompt):
    return cs.parse_answer(style, org_id=style["org_id"], kit_id=KIT if style.get("kit") else None, prompt=prompt)


class Restrict(unittest.TestCase):
    def test_a_picture_added_after_start_is_left_out_and_the_order_is_the_live_one(self):
        inputs = _parsed(answer(kit_=kit(refs=(R[0], R[1], R[2], R[3])), characters=[char(HERO, "hero", "red scarf", [R[4], R[5]])]),
                         "@hero at the door")
        out = cs.restrict(inputs, {"kit": kitsnap(inputs.kit.description, [R[2], R[0], R[1]]),
                                   "characters": {HERO: snap("hero", "red scarf", [R[4]])}},
                          prompt="@hero at the door")
        self.assertEqual([r.asset_id for r in out.kit.references], [R[0], R[1], R[2]])
        self.assertEqual([r.asset_id for r in out.characters[0].references], [R[4]])
        self.assertEqual(out.kit.description, inputs.kit.description)

    def test_a_character_the_snapshot_does_not_name_is_left_out_as_it_was_at_start(self):
        inputs = _parsed(answer(characters=[char(HERO, "hero", "red scarf", [R[0]]), char(MIRA, "mira", "green coat", [R[1]])]),
                         "@hero and @mira")
        out = cs.restrict(inputs, {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[0]])}}, prompt="@hero and @mira")
        self.assertEqual([c.name for c in out.characters], ["hero"])

    def test_the_description_sent_is_the_one_priced_not_one_lengthened_after_start(self):
        inputs = _parsed(answer(characters=[char(HERO, "hero", "red scarf " * 40, [R[0]])]), "@hero at the door")
        out = cs.restrict(inputs, {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[0]])}}, prompt="@hero at the door")
        self.assertEqual(out.characters[0].description, "red scarf")
        self.assertIn("@hero: red scarf\n", cs.compose_prompt("@hero at the door", out, cs.pick_references(out, 0)))

    def test_the_kit_description_sent_is_the_one_priced_not_one_lengthened_after_start(self):
        inputs = _parsed(answer(kit_=kit(description="cold blue dusk " * 40)), "a lighthouse")
        out = cs.restrict(inputs, {"kit": kitsnap("cold blue dusk", [R[0], R[1], R[2]]), "characters": {}}, prompt="a lighthouse")
        self.assertEqual(out.kit.description, "cold blue dusk")
        self.assertIn("Look: cold blue dusk\n", cs.compose_prompt("a lighthouse", out, cs.pick_references(out, 0)))

    def test_a_kit_that_is_not_the_one_snapshotted_refuses_the_take_by_name(self):
        inputs = _parsed(answer(kit_=kit()), "a lighthouse")
        for at_start in (kitsnap("warm", [R[0]], kid=HERO), None):  # another kit in its place; or none at Start
            with self.subTest(at_start=at_start), self.assertRaises(cs.StyleProblem) as cm:
                cs.restrict(inputs, {"kit": at_start, "characters": {}}, prompt="a lighthouse")
            self.assertEqual(str(cm.exception), cs.KIT_GONE)

    def test_a_character_renamed_since_start_refuses_the_take_rather_than_dropping_it(self):
        # Renamed: creative_job_style finds no character called hero any more, so the live answer has none.
        inputs = _parsed(answer(characters=[]), "@hero at the door")
        with self.assertRaises(cs.StyleProblem) as cm:
            cs.restrict(inputs, {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[0]])}}, prompt="@hero at the door")
        self.assertIn("@hero was renamed or deleted since the film was started", str(cm.exception))
        self.assertIn("once the film has stopped, start it again or resume it", str(cm.exception))

    def test_a_character_deleted_and_made_again_under_the_same_name_refuses_the_take(self):
        # A new character called hero (another id) is not the one priced: its pictures and words were never counted.
        inputs = _parsed(answer(characters=[char(MIRA, "hero", "someone else", [R[1]])]), "@hero at the door")
        with self.assertRaises(cs.StyleProblem) as cm:
            cs.restrict(inputs, {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[0]])}}, prompt="@hero at the door")
        self.assertIn("@hero was renamed or deleted", str(cm.exception))

    def test_a_snapshotted_character_this_take_does_not_mention_is_not_a_problem(self):
        # The snapshot spans every scene of the film; this take's scene mentions hero only.
        inputs = _parsed(answer(characters=[char(HERO, "hero", "red scarf", [R[0]])]), "@hero at the door")
        out = cs.restrict(inputs, {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[0]]),
                                                              MIRA: snap("mira", "green coat", [R[1]])}},
                          prompt="@hero at the door")
        self.assertEqual([c.name for c in out.characters], ["hero"])

    def test_a_snapshot_that_cannot_be_read_refuses_rather_than_falling_back_to_the_live_pictures(self):
        inputs = _parsed(answer(kit_=kit(), characters=[char(HERO, "hero", "d", [R[3]])]), "@hero")
        for bad in ("[]", [], {"kit": "x", "characters": {}}, {"kit": None}, {"kit": None, "characters": []},
                    {"kit": [R[0]], "characters": {HERO: "x"}}, {"kit": None, "characters": {HERO: [R[3]]}},
                    {"kit": None, "characters": {HERO: {"name": "hero", "description": None, "refs": [R[3]]}}},
                    {"kit": None, "characters": {HERO: {"name": "hero", "description": "d", "refs": "x"}}},
                    {"kit": None, "characters": {"not-an-id": snap("hero", "d", [R[3]])}},
                    {"kit": {"id": KIT, "description": None, "refs": [R[0]]}, "characters": {}},
                    {"kit": {"id": "x", "description": "d", "refs": [R[0]]}, "characters": {}},
                    {"kit": kitsnap("d", "x"), "characters": {HERO: snap("hero", "d", [R[3]])}}):
            with self.subTest(bad=bad), self.assertRaises(cs.StyleProblem):
                cs.restrict(inputs, bad, prompt="@hero")


class TheKitGoneSentenceIsTheDatabases(unittest.TestCase):
    """creative_style.kit_gone recognises a deleted kit by creative_style_problem's exact sentence (0048). A later migration that
    rewords it would silently lose the named refusal and its remedy (the worker would fall back to the generic sentence): fail here."""

    def _latest(self, name):
        migrations = sorted((Path(__file__).resolve().parent.parent / "supabase" / "migrations").glob("*.sql"))
        bodies = []
        for p in migrations:
            text = p.read_text(encoding="utf-8")
            for m in re.finditer(rf"create or replace function public\.{name}\(.*?\n\$\$;", text, re.S | re.I):
                bodies.append((p.name, m.group(0)))
        self.assertTrue(bodies, name)
        return bodies[-1]

    def test_the_latest_creative_style_problem_still_says_no_such_kit(self):
        where, body = self._latest("creative_style_problem")
        self.assertIn("'" + cs.NO_SUCH_KIT + "'", body, f"{where} rewords the sentence creative_style.kit_gone matches")

    def test_the_latest_creative_job_style_still_answers_creative_style_problems_sentence(self):
        where, body = self._latest("creative_job_style")
        self.assertIn("problem := public.creative_style_problem(", body, where)
        self.assertIn("jsonb_build_object('ok', false, 'problem', problem)", body, where)


class FilmTakeUsesTheSnapshot(unittest.TestCase):
    """The real FilmOrchestrator._inputs -> CreativeWorker._style path (kr.FilmKeyframeReferences' harness), with film_take_job's answer."""

    setUp = kr.FilmKeyframeReferences.setUp
    tearDown = kr.FilmKeyframeReferences.tearDown
    orchestrator = kr.FilmKeyframeReferences.orchestrator
    take = kr.FilmKeyframeReferences.take

    def test_a_kit_picture_added_after_start_is_not_sent(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="warm", refs=(R[0], R[1], R[2]))))
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": kitsnap("warm", [R[0], R[1]]), "characters": {}}
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual([f.read_bytes() for f in out.reference_files], [kr.PNG + R[0].encode(), kr.PNG + R[1].encode()])
        self.assertEqual(out.style["references"], 2)

    def test_a_character_picture_added_after_start_is_not_sent(self):
        orch, adapter, _ = self.orchestrator(answer(characters=[char(HERO, "hero", "red scarf", [R[3], R[4]])]))
        tj, req = self.take(0, {})
        tj["style_refs"] = {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[3]])}}
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual([f.read_bytes() for f in out.reference_files], [kr.PNG + R[3].encode()])

    def test_a_kit_deleted_after_start_fails_the_take_by_name_before_the_paid_call(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=None))  # creative_job_style no longer finds the film's kit
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": kitsnap("warm", [R[0]]), "characters": {}}
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual(cm.exception.code, "bad_request")
        self.assertIn("the style kit was deleted or replaced since the film was started", cm.exception.message)
        self.assertIn("once the film has stopped, start it again or resume it", cm.exception.message)

    def test_a_kit_creative_job_style_no_longer_finds_is_named_for_a_started_film_only(self):
        gone = {"ok": False, "problem": cs.NO_SUCH_KIT}
        self.assertTrue(cs.kit_gone(gone, KIT, {"kit": kitsnap("warm", [R[0]]), "characters": {}}))
        self.assertFalse(cs.kit_gone(gone, KIT, None))  # a Studio job keeps 0048's own sentence
        self.assertFalse(cs.kit_gone({"ok": False, "problem": "something else"}, KIT, {"kit": None, "characters": {}}))

    def test_a_character_renamed_after_start_fails_the_take_before_the_paid_call(self):
        orch, adapter, _ = self.orchestrator(answer(characters=[]))  # nobody is called hero any more
        tj, req = self.take(0, {})
        tj["style_refs"] = {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[3]])}}
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual(cm.exception.code, "bad_request")
        self.assertIn("@hero was renamed or deleted since the film was started", cm.exception.message)

    def test_an_at_name_in_a_spoken_clips_lines_is_not_read_as_a_snapshotted_character(self):
        # The snapshot and creative_job_style read @names from the visual prompt (film_take_job's params); the request's prompt also
        # carries the lines (with_dialogue), where @mira is only a word someone says.
        orch, adapter, _ = self.orchestrator(answer(characters=[char(HERO, "hero", "red scarf", [R[3]])]))
        tj, req = self.take(0, {"prompt": "@hero at the door\nHero says in English: 'Call @mira.'"})
        tj["params"] = {"prompt": "@hero at the door"}
        tj["style_refs"] = {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[3]]),
                                                        MIRA: snap("mira", "green coat", [R[4]])}}
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual([f.read_bytes() for f in out.reference_files], [kr.PNG + R[3].encode()])

    def test_an_undescribed_kit_left_with_no_picture_it_was_started_with_is_refused_by_name_not_sent_as_nothing(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="", refs=(R[0], R[1], R[2]))))
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": kitsnap("", [R[5]]), "characters": {}}  # its one snapshotted picture was deleted since
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._inputs(req, tj, adapter, self.root / "work")
        self.assertIn("the style kit has no description", cm.exception.message)

    def test_a_film_queued_before_0264_reads_the_pictures_live(self):
        for tj_extra in ({}, {"style_refs": None}):
            with self.subTest(tj_extra=tj_extra):
                orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="warm", refs=(R[0], R[1], R[2]))))
                tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
                tj.update(tj_extra)
                out = orch._inputs(req, tj, adapter, self.root / "work")
                self.assertEqual(out.style["references"], 3)

    def test_a_started_films_take_without_its_stored_prompt_fails_rather_than_reading_the_lines(self):
        # Before: the worker fell back to the request's prompt, which a spoken clip's lines are added to (with_dialogue): an @name
        # only spoken in a line would be checked against the snapshot as if the scene showed it.
        orch, adapter, _ = self.orchestrator(answer(characters=[char(HERO, "hero", "red scarf", [R[3]])]))
        tj, req = self.take(0, {"prompt": "@hero at the door\nHero says in English: 'Call @mira.'"})
        tj["style_refs"] = {"kit": None, "characters": {HERO: snap("hero", "red scarf", [R[3]])}}
        for params in ({}, {"prompt": None}, None):
            with self.subTest(params=params):
                tj["params"] = params
                with self.assertRaises(fo._TakeFailed) as cm:
                    orch._inputs(req, tj, adapter, self.root / "work")
                self.assertEqual(cm.exception.code, "bad_request")
                self.assertIn("the take's prompt as the database stored it could not be read", cm.exception.message)

    def test_an_unreadable_snapshot_fails_the_take_before_the_paid_call(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="warm")))
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": "not a list", "characters": {}}
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual(cm.exception.code, "bad_request")
        self.assertIn("the pictures this film was started with could not be read", cm.exception.message)


if __name__ == "__main__":
    unittest.main()
