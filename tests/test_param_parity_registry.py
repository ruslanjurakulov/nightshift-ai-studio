"""0272's registry fields as the worker reads them (modules/model_registry.py), and the validator that keeps them honest.

What would break without each pin:
  * aspects_for: an explicit empty list read as "use aspect_ratios" (0155's old reading) would let a shape through to an adapter that
    refuses it on i2v (G2, two live failures on minimax-h3);
  * durations_for: Luma's i2v at 10 s and LTX Fast at 4k / 16 s would pass the registry check and fail in the adapter (G4, G7);
  * the words, the voice and the end frame are refused by ModelEntry.problems with the quote's own sentence (G3, G8, G5);
  * the validator: an empty shape list anywhere but i2v, a per-capability or per-resolution length the model does not list, an
    end_frame_required without end_frame, and an adapter whose required words or voice the registry does not state are all errors.
"""

from __future__ import annotations

import copy
import json
import unittest

from modules import model_registry as mr
from modules.capabilities.base import CapabilityRequest
from modules.capabilities.ltx import LtxVideoAdapter
from modules.capabilities.audio import ElevenLabsTTSAdapter

DOC = json.loads(mr.REGISTRY_PATH.read_text(encoding="utf-8"))


def req(cap, **kw):
    kw.setdefault("prompt", "a slow push in")
    if cap == "i2v":
        kw.setdefault("input_images", ("first.png",))
    return CapabilityRequest(capability=cap, **kw)


def errors_after(mid, change):
    doc = copy.deepcopy(DOC)
    change(next(m for m in doc["models"] if m["id"] == mid))
    return [e for e in mr.validate(doc) if e.startswith(mid)]


class Readers(unittest.TestCase):
    def test_an_explicit_empty_shape_list_is_no_shape_and_an_absent_key_is_aspect_ratios(self):
        h3 = mr.get("minimax-h3")
        self.assertEqual(h3.aspects_for("i2v"), ())
        self.assertTrue(h3.keeps_picture_shape("i2v"))
        self.assertEqual(h3.aspects_for("t2v"), h3.aspect_ratios)
        self.assertFalse(h3.keeps_picture_shape("t2v"))
        self.assertEqual(h3.problems(req("i2v", aspect_ratio="16:9", resolution="768p", duration_s=5)),
                         ["minimax-h3 keeps the picture's own shape for i2v; remove the shape"])

    def test_lengths_per_capability_and_per_resolution(self):
        luma = mr.get("luma-ray-3.2")
        self.assertEqual(luma.durations_for("i2v"), (5,))
        self.assertEqual(luma.durations_for("t2v"), (5, 10))
        self.assertIn("luma-ray-3.2 makes i2v clips of 5 seconds only; choose one of those lengths",
                      luma.problems(req("i2v", duration_s=10)))
        ltx = mr.get("ltx-2.5-fast")
        self.assertEqual(ltx.durations_for("t2v", "4k"), (6, 8, 10))
        self.assertEqual(ltx.durations_for("t2v", "720p")[-1], 20)
        self.assertEqual(ltx.durations_for("t2v"), ltx.durations_for("t2v", ltx.default_resolution))
        self.assertIn("ltx-2.5-fast makes clips of 6, 8, 10 seconds only at 4k; choose one of those lengths, or another resolution",
                      ltx.problems(req("t2v", duration_s=16, resolution="4k")))
        self.assertEqual([p for p in ltx.problems(req("t2v", duration_s=16, resolution="1080p")) if "second" in p], [])

    def test_words_voice_and_last_picture(self):
        for blank in ("", "  ", "​⁠﻿", " ‌ "):
            self.assertIn("ltx-2.3-pro needs words for i2v; describe the motion or the shot",
                          mr.get("ltx-2.3-pro").problems(req("i2v", prompt=blank, duration_s=6, resolution="720p")), repr(blank))
        self.assertTrue(mr.is_blank("​ \x1c"))
        self.assertFalse(mr.is_blank("a​"))
        tts = mr.get("elevenlabs-v3")
        for voice in (None, "rachel", "A" * 21):
            self.assertTrue(any("name voice_id" in p for p in tts.problems(req("tts", voice_id=voice))), voice)
        self.assertFalse(any("name voice_id" in p for p in tts.problems(req("tts", voice_id="A" * 20))))
        pika = mr.get("pika-pikaframes")
        self.assertIn("pika-pikaframes needs a last picture as well as the first; add an end frame (end_asset_id)",
                      pika.problems(req("i2v", duration_s=5, resolution="720p")))
        self.assertFalse(any("last picture" in p for p in pika.problems(req("i2v", duration_s=5, resolution="720p", end_image="e.png"))))

    def test_the_adapters_and_the_registry_agree(self):
        self.assertEqual(set(LtxVideoAdapter.prompt_required_capabilities), {"t2v", "i2v"})
        self.assertEqual(set(ElevenLabsTTSAdapter.voice_required_capabilities), {"tts"})
        self.assertEqual(mr.validate(DOC), [])


class MalformedRow(unittest.TestCase):
    def test_a_wrongly_typed_rule_field_refuses_rather_than_disables(self):
        """A rule field present with the wrong type raises when the entry is built: read as "absent", the worker would accept what
        the adapter refuses (0272's quote refuses the same row as model_not_sellable)."""
        base = next(m for m in DOC["models"] if m["id"] == "minimax-h3")
        for path, value in ((("inputs", "prompt_required"), "i2v"), (("aspect_ratios_by_capability",), ["i2v"]),
                            (("aspect_ratios_by_capability", "i2v"), "none"), (("inputs", "end_frame_required"), "yes"),
                            (("inputs", "voice_required"), {"tts": True}), (("limits", "durations_s_by_capability"), [5]),
                            (("limits", "durations_s_by_resolution"), {"768p": 6})):
            m = copy.deepcopy(base)
            target = m
            for k in path[:-1]:
                target = target.setdefault(k, {})
            target[path[-1]] = value
            with self.assertRaises(mr.MalformedRegistryRow, msg=str(path)):
                mr._entry(m)
        mr._entry(copy.deepcopy(base))  # the real row builds


class Validator(unittest.TestCase):
    def test_an_empty_shape_list_is_for_i2v_only(self):
        errs = errors_after("minimax-h3", lambda m: m["aspect_ratios_by_capability"].update(t2v=[]))
        self.assertTrue(any("for i2v only" in e for e in errs), errs)

    def test_lengths_must_narrow_the_models_own(self):
        errs = errors_after("luma-ray-3.2", lambda m: m["limits"]["durations_s_by_capability"].update(i2v=[7]))
        self.assertTrue(any("must narrow durations_s" in e for e in errs), errs)
        errs = errors_after("ltx-2.5-fast", lambda m: m["limits"]["durations_s_by_resolution"].update({"2k": [6]}))
        self.assertTrue(any("resolution the model does not list" in e for e in errs), errs)
        errs = errors_after("luma-ray-3.2", lambda m: m["limits"]["durations_s_by_capability"].update(t2i=[5]))
        self.assertTrue(errs, errs)

    def test_end_frame_required_needs_end_frame(self):
        errs = errors_after("pika-pikaframes", lambda m: m.pop("end_frame"))
        self.assertTrue(any("end_frame_required needs end_frame" in e for e in errs), errs)

    def test_an_adapters_required_words_and_voice_must_be_stated(self):
        errs = errors_after("ltx-2.5-pro", lambda m: m["inputs"].pop("prompt_required"))
        self.assertTrue(any("prompt_required" in e for e in errs), errs)
        errs = errors_after("elevenlabs-v3", lambda m: m["inputs"].pop("voice_required"))
        self.assertTrue(any("voice_required" in e for e in errs), errs)


if __name__ == "__main__":
    unittest.main()
