"""The film worker's own check on the prompt it sends (the backstop behind migration 0264's quote check, review of 0239 finding (a)).

0264's film_price now refuses, before the hold, a take whose prompt with the style guide is over the model's limit. The worker keeps
its own check for what the quote cannot see (a kit or a character description lengthened after Start): FilmOrchestrator._inputs ->
CreativeWorker._style fails such a take by name before the paid call, and never sends a shortened prompt (rule 4). These tests pin
that the backstop is still there, counts the same composed text the quote counts, and truncates nothing.
"""

from __future__ import annotations

import dataclasses
import unittest

from modules import creative_adapters as ca
from modules import creative_style as cs
from modules import creative_worker as cw
from modules import film_orchestrator as fo
from modules import model_registry as reg
from modules.capabilities import build_adapter
from tests.test_creative_style_inputs import HERO, KIT, R, answer, char, kit
from tests.test_creative_worker import JOB, ORG
from tests import test_film_keyframe_refs_worker as kr  # the module, so its TestCase is not collected twice

LIMIT = 120
LOOK = "cold blue dusk, long shadows, film grain, muted teal and amber palette, soft haze over the water, a slow and quiet mood"


class FilmPromptBackstop(unittest.TestCase):
    setUp = kr.FilmKeyframeReferences.setUp
    tearDown = kr.FilmKeyframeReferences.tearDown

    def orchestrator(self, style, limit=LIMIT):
        orch, _adapter, queue = kr.FilmKeyframeReferences.orchestrator(self, style)
        entry = dataclasses.replace(reg.get(kr.LITE), max_prompt_chars=limit)
        adapter = ca.RegistryAdapter(entry, build_adapter(entry.adapter, env={}), sync_store={})
        orch.resolve_adapter = lambda _m: adapter
        return orch, adapter

    def request(self, prompt, **params):
        return {"inputs": []}, cw.GenerationRequest(job_id=JOB, org_id=ORG, capability="t2i", model=kr.LITE,
                                                    params={"prompt": prompt, **params})

    def test_a_kit_description_that_takes_the_prompt_over_the_limit_fails_the_take_by_name_and_is_never_shortened(self):
        orch, adapter = self.orchestrator(answer(kit_=kit(description=LOOK)))
        tj, req = self.request("a lighthouse at dusk", style_kit_id=KIT)
        composed = cs.compose_prompt("a lighthouse at dusk", cs.StyleInputs(cs.StyleOwner(KIT, None, LOOK, ()), ()), [])
        self.assertGreater(cs.prompt_units(composed), LIMIT)  # the case 0264's quote refuses at the price
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual(cm.exception.code, "bad_request")
        self.assertIn(f"longer than this model takes ({LIMIT} characters)", cm.exception.message)
        self.assertIn("shorten the prompt or the descriptions", cm.exception.message)

    def test_exactly_at_the_limit_is_sent_whole(self):
        base = "a lighthouse at dusk"
        room = LIMIT - cs.prompt_units(cs.compose_prompt(base, cs.StyleInputs(cs.StyleOwner(KIT, None, "x", ()), ()), [])) + 1
        look = "y" * room
        orch, adapter = self.orchestrator(answer(kit_=kit(description=look)))
        tj, req = self.request(base, style_kit_id=KIT)
        out = orch._inputs(req, tj, adapter, self.root / "work")
        self.assertEqual(cs.prompt_units(out.prompt), LIMIT)
        self.assertTrue(out.prompt.startswith(base) and out.prompt.endswith(f"Look: {look}\n{cs.GUIDE_END}"))

    def test_a_spoken_clips_lines_count_with_the_characters_description(self):
        """The clip's prompt is the visual prompt, its lines, then the guide: the worker counts all three, as the quote does."""
        lines = [{"speaker": "Aziz", "line": "Dada, qachon kelasiz?", "lang": "uz"}]
        visual = "@hero calls up the stairs"
        desc = "a young deckhand in a yellow raincoat, freckles, a red knitted hat, quick and nervous"
        sent = cs.compose_prompt(fo.clip_prompt(visual, lines), cs.StyleInputs(None, (cs.StyleOwner(HERO, "hero", desc, ()),)), [])
        orch, adapter = self.orchestrator(answer(characters=[char(HERO, "hero", desc, [R[0]])]), limit=cs.prompt_units(sent) - 1)
        req = cw.GenerationRequest(job_id=JOB, org_id=ORG, capability="i2v", model=kr.LITE, params={"prompt": visual})
        req = fo.with_dialogue(req, "clip", {"sound_role": "dialogue", "dialogue": lines})
        with self.assertRaises(cw._Refused) as cm:
            cw.CreativeWorker(orch.db.creative, lambda _m: None, worker_id="w-1", out_dir=self.root / "w",
                              media_root=self.media)._style(req, adapter)
        self.assertIn("longer than this model takes", cm.exception.message)


if __name__ == "__main__":
    unittest.main()
