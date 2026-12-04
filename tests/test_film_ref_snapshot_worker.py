"""A running film's style pictures are the ones it was started with (migration 0264, films.ref_snapshot, handed to the film worker by
film_take_job as ``style_refs``).

creative_job_style reads the style kit's and the @characters' pictures live. Before 0264 a picture added to a character or a kit
after the person saw the price and pressed Start reached the provider in the running film (the second-opinion review of 0239, finding
(b)). FilmOrchestrator._inputs now hands the snapshot to CreativeWorker._style, which keeps only those pictures
(creative_style.restrict). A film queued before 0264 has no snapshot and reads them live, as it always did. The database side (the
snapshot itself and film_take_job's film references) is pinned in tests/security/test_sec_film_prompt_refs_0264.py.
"""

from __future__ import annotations

import unittest

from modules import creative_style as cs
from modules import film_orchestrator as fo
from tests.test_creative_style_inputs import HERO, KIT, MIRA, R, answer, char, kit
from tests import test_film_keyframe_refs_worker as kr  # the module, so its TestCase is not collected twice


def _parsed(style, prompt):
    return cs.parse_answer(style, org_id=style["org_id"], kit_id=KIT if style.get("kit") else None, prompt=prompt)


class Restrict(unittest.TestCase):
    def test_a_picture_added_after_start_is_left_out_and_the_order_is_the_live_one(self):
        inputs = _parsed(answer(kit_=kit(refs=(R[0], R[1], R[2], R[3])), characters=[char(HERO, "hero", "red scarf", [R[4], R[5]])]),
                         "@hero at the door")
        out = cs.restrict(inputs, {"kit": [R[2], R[0], R[1]], "characters": {HERO: [R[4]]}})
        self.assertEqual([r.asset_id for r in out.kit.references], [R[0], R[1], R[2]])
        self.assertEqual([r.asset_id for r in out.characters[0].references], [R[4]])
        self.assertEqual(out.kit.description, inputs.kit.description)

    def test_a_character_the_snapshot_does_not_name_is_left_out_as_it_was_at_start(self):
        inputs = _parsed(answer(characters=[char(HERO, "hero", "red scarf", [R[0]]), char(MIRA, "mira", "green coat", [R[1]])]),
                         "@hero and @mira")
        out = cs.restrict(inputs, {"kit": None, "characters": {HERO: [R[0]]}})
        self.assertEqual([c.name for c in out.characters], ["hero"])

    def test_a_snapshot_that_cannot_be_read_refuses_rather_than_falling_back_to_the_live_pictures(self):
        inputs = _parsed(answer(kit_=kit(), characters=[char(HERO, "hero", "d", [R[3]])]), "@hero")
        for bad in ("[]", [], {"kit": "x", "characters": {}}, {"kit": None}, {"kit": None, "characters": []},
                    {"kit": [R[0]], "characters": {HERO: "x"}}):
            with self.subTest(bad=bad), self.assertRaises(cs.StyleProblem):
                cs.restrict(inputs, bad)


class FilmTakeUsesTheSnapshot(unittest.TestCase):
    """The real FilmOrchestrator._inputs -> CreativeWorker._style path (kr.FilmKeyframeReferences' harness), with film_take_job's answer."""

    setUp = kr.FilmKeyframeReferences.setUp
    tearDown = kr.FilmKeyframeReferences.tearDown
    orchestrator = kr.FilmKeyframeReferences.orchestrator
    take = kr.FilmKeyframeReferences.take

    def test_a_kit_picture_added_after_start_is_not_sent(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="warm", refs=(R[0], R[1], R[2]))))
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": [R[0], R[1]], "characters": {}}
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual([f.read_bytes() for f in out.reference_files], [kr.PNG + R[0].encode(), kr.PNG + R[1].encode()])
        self.assertEqual(out.style["references"], 2)

    def test_a_character_picture_added_after_start_is_not_sent(self):
        orch, adapter, _ = self.orchestrator(answer(characters=[char(HERO, "hero", "red scarf", [R[3], R[4]])]))
        tj, req = self.take(0, {})
        tj["style_refs"] = {"kit": None, "characters": {HERO: [R[3]]}}
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual([f.read_bytes() for f in out.reference_files], [kr.PNG + R[3].encode()])

    def test_an_undescribed_kit_left_with_no_picture_it_was_started_with_is_refused_by_name_not_sent_as_nothing(self):
        orch, adapter, _ = self.orchestrator(answer(kit_=kit(description="", refs=(R[0], R[1], R[2]))))
        tj, req = self.take(0, {"style_kit_id": KIT, "prompt": "a lighthouse"})
        tj["style_refs"] = {"kit": [R[5]], "characters": {}}  # its one snapshotted picture was deleted since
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
