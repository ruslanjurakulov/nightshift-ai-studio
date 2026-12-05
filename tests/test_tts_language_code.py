"""The narration request tells a v3/v4 model which language it reads (docs/studio/S6_GAPS.md G4).

Without ``language_code`` Eleven v3/v4 guess the language from the text, and Uzbek written in Latin letters can come out
with another language's numbers and stress: nothing fails, the film just sounds wrong (rule 4). Multilingual v2 refuses the
field by name in the API reference, so it must never get it. A fake HTTP layer records the body; nothing reaches a network.
"""

from __future__ import annotations

import json
import unittest

from modules import model_registry as reg
from modules import tts_languages as tl
from modules.capabilities import build_adapter
from modules.capabilities.base import AdapterError, CapabilityRequest
from tests.test_capabilities import FakeResp, FakeSession

ENV = {"ELEVENLABS_API_KEY": "xi-test-key-not-real-000"}
VOICE = "AbCdEfGhIjKlMnOpQrSt"
MP3 = b"ID3\x04\x00" + b"\x00" * 32


def sent_body(vendor_model, language):
    session = FakeSession([("POST", "/v1/text-to-speech/", FakeResp(200, content=MP3))])
    adapter = build_adapter("audio.elevenlabs_tts", env=ENV, session=session)
    adapter.submit(CapabilityRequest("tts", "Salom, dunyo", voice_id=VOICE, text_language=language), vendor_model)
    (method, url, kw), = session.calls
    return kw["json"]


class TheBodyNamesTheLanguage(unittest.TestCase):
    def test_v3_and_v4_get_the_two_letter_code(self):
        for model in ("eleven_v3", "eleven_v4"):
            for language, code in (("uz", "uz"), ("Uzbek", "uz"), ("Oʻzbek", "uz"), ("ru", "ru"), ("English", "en")):
                body = sent_body(model, language)
                self.assertEqual(body, {"text": "Salom, dunyo", "model_id": model, "language_code": code}, (model, language))

    def test_multilingual_v2_never_gets_the_field(self):
        """The API reference: language_code 'is not supported for multilingual_v2 models'."""
        for language in ("ru", "en", "Russian"):
            body = sent_body("eleven_multilingual_v2", language)
            self.assertEqual(body, {"text": "Salom, dunyo", "model_id": "eleven_multilingual_v2"})

    def test_flash_is_not_sent_a_field_its_docs_do_not_promise(self):
        self.assertNotIn("language_code", sent_body("eleven_flash_v2_5", "ru"))

    def test_no_language_named_sends_none(self):
        self.assertEqual(sent_body("eleven_v3", None), {"text": "Salom, dunyo", "model_id": "eleven_v3"})

    def test_a_language_v3_v4_cannot_be_told_is_refused_before_any_call(self):
        """Arabic was never checked against the model page. Sending it unchecked would be "ignored" by the vendor if unsupported,
        and leaving it out lets the model guess: both say nothing and sound wrong (rule 4). 0214 calls it unknown and refuses
        it before the hold; the adapter refuses it before the call, with the fix named (rule 6)."""
        for model in sorted(tl.LANGUAGE_CODE_MODELS):
            for language in ("ar", "German", "Klingon"):
                session = FakeSession([])
                adapter = build_adapter("audio.elevenlabs_tts", env=ENV, session=session)
                with self.assertRaises(AdapterError) as cm:
                    adapter.submit(CapabilityRequest("tts", "Salom", voice_id=VOICE, text_language=language), model)
                self.assertEqual(cm.exception.code, "bad_request", (model, language))
                self.assertIn("only English, Russian and Uzbek", cm.exception.message)
                self.assertIn("no other language or model is substituted", cm.exception.message)
                self.assertEqual(session.calls, [], (model, language))

    def test_the_same_refusal_is_listed_before_the_job_is_taken(self):
        entry = reg.registry()["elevenlabs-v3"]
        adapter = build_adapter("audio.elevenlabs_tts", env=ENV, session=FakeSession([]))
        problems = adapter.problems(CapabilityRequest("tts", "Salom", voice_id=VOICE, text_language="ar"), entry)
        self.assertTrue(any("only English, Russian and Uzbek" in p for p in problems), problems)

    def test_a_model_that_is_not_told_the_language_is_not_refused_for_an_unchecked_one(self):
        """Multilingual v2 and Flash detect the language themselves and never get the field: nothing is dropped there."""
        for model in ("eleven_multilingual_v2", "eleven_flash_v2_5"):
            self.assertIsNone(tl.refusal(model, "ar"), model)
            self.assertNotIn("language_code", sent_body(model, "ar"))


class ThePipelineNarrationNamesTheLanguage(unittest.TestCase):
    """main.py's channel run narrates through audio_mixer and the ElevenLabs SDK, not the creative adapter; it must tell a
    v3/v4 model the script's language as well, and its cache must not reuse a segment read without it."""

    def _convert_kwargs(self, model, language):
        import sys
        import tempfile
        from pathlib import Path
        from types import SimpleNamespace
        from unittest.mock import MagicMock, patch
        from modules import audio_mixer

        seen = []

        def convert(**kw):
            seen.append(kw)
            yield b"ID3"

        client = MagicMock()
        client.text_to_speech.convert.side_effect = convert
        sdk = MagicMock()
        sdk.ElevenLabs.return_value = client
        with tempfile.TemporaryDirectory() as d:
            m = audio_mixer.AudioMixer.__new__(audio_mixer.AudioMixer)
            m.elevenlabs_model = model
            m.channel = SimpleNamespace(agent=SimpleNamespace(language=language))
            with patch.dict(sys.modules, {"elevenlabs": sdk}), patch.object(audio_mixer, "ELEVENLABS_API_KEY", "k"):
                m._tts_elevenlabs("Salom", VOICE, Path(d) / "seg.mp3")
        (kw,) = seen
        return kw

    def test_v3_and_v4_are_told_the_script_language(self):
        for model in ("eleven_v3", "eleven_v4"):
            for language, code in (("Uzbek", "uz"), ("ru", "ru"), ("English", "en")):
                self.assertEqual(self._convert_kwargs(model, language).get("language_code"), code, (model, language))

    def test_multilingual_v2_is_not_sent_the_field(self):
        self.assertNotIn("language_code", self._convert_kwargs("eleven_multilingual_v2", "Russian"))

    def test_a_language_v3_cannot_be_told_stops_before_the_sdk_is_called(self):
        from modules.audio_mixer import VoiceUnavailable
        with self.assertRaises(VoiceUnavailable) as cm:
            self._convert_kwargs("eleven_v3", "German")
        self.assertIn("only English, Russian and Uzbek", str(cm.exception))

    def test_the_told_language_is_part_of_the_segment_cache_key(self):
        import tempfile
        from pathlib import Path
        from types import SimpleNamespace
        from unittest.mock import patch
        from modules import audio_mixer

        names = []
        with tempfile.TemporaryDirectory() as d:
            for language in ("Uzbek", "Russian"):
                m = audio_mixer.AudioMixer.__new__(audio_mixer.AudioMixer)
                m.tts_provider, m.elevenlabs_model = "elevenlabs", "eleven_v3"
                m.main_elevenlabs_voice, m.secondary_elevenlabs_voice, m.main_edge_voice = VOICE, "narrator", "x"
                m.work_dir, m.characters_synthesized = Path(d), 0
                m.channel = SimpleNamespace(agent=SimpleNamespace(language=language))

                def fake(text, voice, out):
                    names.append(out.name)
                    out.write_bytes(b"ID3")

                with patch.object(m, "_tts_elevenlabs", side_effect=fake), \
                        patch.object(m, "_cached_segment_ok", return_value=True):
                    m._render_segment("Salom", "main")
        self.assertEqual(len(names), 2)
        self.assertNotEqual(names[0], names[1])


class TheListLivesBesideTheLanguageTable(unittest.TestCase):
    def test_every_model_that_takes_the_code_is_a_model_the_table_knows(self):
        self.assertLessEqual(set(tl.LANGUAGE_CODE_MODELS), set(tl.MODEL_LANGUAGES))

    def test_multilingual_v2_flash_and_deprecated_models_are_out(self):
        for model in ("eleven_multilingual_v2", "eleven_multilingual_sts_v2", "eleven_multilingual_ttv_v2",
                      "eleven_flash_v2_5", *tl.DEPRECATED_MODELS):
            self.assertNotIn(model, tl.LANGUAGE_CODE_MODELS, model)
            self.assertIsNone(tl.vendor_language_code(model, "uz"), model)

    def test_the_code_is_iso_639_1(self):
        self.assertEqual(tl.vendor_language_code("eleven_v4", "uz_UZ"), "uz")
        self.assertEqual(tl.vendor_language_code("eleven_v4", "uzb"), "uz")
        self.assertEqual(json.dumps(tl.vendor_language_code("eleven_v3", "Русский")), '"ru"')


if __name__ == "__main__":
    unittest.main()
