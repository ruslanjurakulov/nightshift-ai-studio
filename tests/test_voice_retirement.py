"""A retired ElevenLabs Default voice stops a run with our remedy, never with another voice.

ElevenLabs Default voices are "no longer accessible after" 31 Dec 2026. Without
this, a channel narrated by one dies on 1 January at the voice check with a bare
vendor 404, after the run was set up, and a film narration dies at the vendor.
These tests pin that both stop earlier with the voice named, the remedy named and
nothing substituted, that the run warns while there is still time, and that the
Command Center offers what the run accepts.
"""

import logging
import re
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import MagicMock, patch

from modules import voice_retirement as vr
from modules.audio_mixer import VoiceUnavailable, verify_voice

ROOT = Path(__file__).resolve().parent.parent
GEORGE = "JBFqnCBsd6RMkjVDRZzb"   # a Default voice; ElevenLabs suggests Eldrin
ADAM = "pNInz6obpgDQGcFmaJgB"     # not a Default voice
AFTER = date(2027, 1, 1)
BEFORE = date(2026, 12, 30)


def channel(narrator=ADAM, secondary="narrator"):
    ctx = MagicMock()
    ctx.agent.tts_provider = "elevenlabs"
    ctx.agent.language = "English"
    ctx.agent.elevenlabs_voice_id = narrator
    ctx.agent.elevenlabs_secondary_voice_id = secondary
    return ctx


class TheTable(unittest.TestCase):
    def test_the_last_day_still_works_and_the_next_does_not(self):
        """'No longer accessible after' 31 Dec: refusing on the 31st would stop a run that would work."""
        self.assertIsNone(vr.refusal(GEORGE, date(2026, 12, 31)))
        self.assertIsNotNone(vr.refusal(GEORGE, AFTER))
        self.assertEqual(vr.retired_on(GEORGE), AFTER)
        self.assertEqual(vr.days_left(GEORGE, date(2026, 12, 31)), 1)
        self.assertEqual(vr.days_left(GEORGE, BEFORE), 2)
        self.assertEqual(vr.days_left(GEORGE, date(2027, 3, 1)), 0)

    def test_the_clock_boundary_is_midnight_utc_with_the_last_second_of_2026_still_working(self):
        """The cut-off instant is 2027-01-01T00:00:00Z, inclusive: refused from that second on, accepted at 23:59:59Z.

        Read through utc_today(), the clock a run uses when no day is passed. A runner whose local zone is ahead of UTC
        (Tashkent, +05:00) must not refuse a voice at 03:00 local on 1 Jan, when it is still 31 Dec in UTC."""
        from datetime import datetime, timedelta, timezone

        def at(instant):
            class Clock(datetime):
                @classmethod
                def now(cls, tz=None):
                    return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)
            return patch.object(vr, "datetime", Clock)

        with at(datetime(2026, 12, 31, 23, 59, 59, tzinfo=timezone.utc)):
            self.assertIsNone(vr.refusal(GEORGE))
            self.assertEqual(vr.days_left(GEORGE), 1)
        with at(datetime(2027, 1, 1, 0, 0, 0, tzinfo=timezone.utc)):
            self.assertIsNotNone(vr.refusal(GEORGE))
            self.assertEqual(vr.days_left(GEORGE), 0)
        with at(datetime(2027, 1, 1, 3, 0, 0, tzinfo=timezone(timedelta(hours=5)))):
            self.assertIsNone(vr.refusal(GEORGE))

    def test_an_unknown_id_is_unaffected(self):
        for vid in (ADAM, "", None, "narrator", "16516516145"):
            self.assertIsNone(vr.retired_on(vid), vid)
            self.assertIsNone(vr.refusal(vid, AFTER), vid)
            self.assertIsNone(vr.days_left(vid, BEFORE), vid)

    def test_the_refusal_names_the_voice_the_date_the_list_and_substitutes_nothing(self):
        msg = vr.refusal(GEORGE, AFTER)
        for part in ("George", GEORGE, "Default voice", "31 Dec 2026", "account's own list",
                     "Agents → Voice", "No voice is substituted"):
            self.assertIn(part, msg)
        # The suggestion is a name to listen to. Its id is not offered: copying it into a channel
        # would be typing a voice id, which CLAUDE.md forbids.
        self.assertIn("Eldrin - Crisp British Baritone", msg)
        self.assertNotIn(vr.DEFAULT_VOICES[GEORGE][2], msg)

    def test_the_audit_reads_the_same_table(self):
        from tools import audit_voices as av
        self.assertIs(av.DEFAULT_VOICES, vr.DEFAULT_VOICES)
        self.assertEqual(av.DEFAULT_EXPIRES, vr.DEFAULT_EXPIRES)

    def test_the_command_center_copy_equals_the_python_table(self):
        """A picker that offers a voice the run refuses makes a person wait for a refusal."""
        ts = (ROOT / "command-center/lib/voiceRetirement.ts").read_text(encoding="utf-8")
        block = re.search(r"DEFAULT_VOICES[^=]*=\s*\{(.*?)\n\};", ts, re.S)
        self.assertIsNotNone(block, "DEFAULT_VOICES not found in voiceRetirement.ts")
        rows = re.findall(r'^\s*([A-Za-z0-9]{20}):\s*\{\s*name:\s*"([^"]+)",\s*suggested:\s*"([^"]+)",'
                          r'\s*suggestedId:\s*"([A-Za-z0-9]{20})"\s*\},', block.group(1), re.M)
        self.assertEqual({vid: (name, sug, sid) for vid, name, sug, sid in rows}, vr.DEFAULT_VOICES)
        self.assertIn(f'DEFAULT_EXPIRES = "{vr.DEFAULT_EXPIRES}"', ts)
        self.assertIn(vr.DEFAULT_VOICES_URL, ts)


@patch("modules.audio_mixer.ELEVENLABS_MODEL_ID", "eleven_multilingual_v2")
@patch("modules.audio_mixer.ELEVENLABS_RUN_VOICE_ID", "")
@patch("modules.audio_mixer.ELEVENLABS_API_KEY", "k")
class ThePreflight(unittest.TestCase):
    @patch("modules.audio_mixer.requests.get")
    def test_a_retired_narrator_stops_the_run_before_any_request(self, get):
        with self.assertRaises(VoiceUnavailable) as caught:
            verify_voice(channel(narrator=GEORGE), today=AFTER)
        msg = str(caught.exception)
        self.assertIn("narrator", msg)
        self.assertIn("No voice is substituted", msg)
        get.assert_not_called()

    @patch("modules.audio_mixer.requests.get")
    def test_a_retired_quote_voice_stops_it_too(self, get):
        with self.assertRaises(VoiceUnavailable) as caught:
            verify_voice(channel(secondary=GEORGE), today=AFTER)
        self.assertIn("quote voice", str(caught.exception))
        get.assert_not_called()

    @patch("modules.audio_mixer.ELEVENLABS_API_KEY", "")
    @patch("modules.audio_mixer.requests.get")
    def test_the_retirement_is_named_before_a_missing_key(self, get):
        """Adding the key would not bring George back; the first fix named must be the one that works."""
        with self.assertRaises(VoiceUnavailable) as caught:
            verify_voice(channel(narrator=GEORGE), today=AFTER)
        self.assertIn("Default voice", str(caught.exception))

    @patch("modules.audio_mixer.requests.get")
    def test_before_the_date_it_runs_in_the_same_voice_and_warns_with_the_days_left(self, get):
        get.return_value = MagicMock(status_code=200, json=lambda: {"voice_id": GEORGE,
                                                                  "subscription": {}})
        with patch("modules.audio_mixer._verify_characters_left"), \
                self.assertLogs("modules.audio_mixer", level=logging.WARNING) as logs:
            verify_voice(channel(narrator=GEORGE), today=BEFORE)
        warned = [r for r in logs.output if "Default voice" in r]
        self.assertEqual(len(warned), 1, logs.output)
        self.assertIn("2 day(s) left", warned[0])
        # The voice asked about is the channel's own, not a replacement.
        self.assertIn(GEORGE, get.call_args.args[0])

    @patch("modules.audio_mixer.requests.get")
    def test_a_quote_voice_that_is_the_narrator_warns_once(self, get):
        get.return_value = MagicMock(status_code=200, json=lambda: {"voice_id": GEORGE, "subscription": {}})
        with patch("modules.audio_mixer._verify_characters_left"), \
                self.assertLogs("modules.audio_mixer", level=logging.WARNING) as logs:
            verify_voice(channel(narrator=GEORGE, secondary=GEORGE), today=BEFORE)
        self.assertEqual(len([r for r in logs.output if "Default voice" in r]), 1, logs.output)

    @patch("modules.audio_mixer.requests.get")
    def test_an_unaffected_voice_neither_warns_nor_stops(self, get):
        get.return_value = MagicMock(status_code=200, json=lambda: {"voice_id": ADAM})
        with patch("modules.audio_mixer._verify_characters_left"), \
                patch("modules.audio_mixer.logger") as log:
            verify_voice(channel(), today=AFTER)
        self.assertFalse(any("Default voice" in str(c) for c in log.warning.call_args_list))


class TheFilmNarrationAdapter(unittest.TestCase):
    def setUp(self):
        from modules import model_registry as reg
        from modules.capabilities import build_adapter

        class NoHttp:
            """Any request at all fails the test: the refusal must come before the vendor."""
            def request(self, *a, **k):
                raise AssertionError("the vendor was called")
            get = post = request

        self.entry = reg.load()["elevenlabs-v3"]
        self.adapter = build_adapter("audio.elevenlabs_tts", env={"ELEVENLABS_API_KEY": "k"}, session=NoHttp())

    def request(self, voice):
        from modules.capabilities.base import CapabilityRequest
        return CapabilityRequest("tts", "Hello", voice_id=voice, text_language="en")

    def wrapped(self):
        from modules.creative_adapters import RegistryAdapter
        return RegistryAdapter(self.entry, self.adapter, sync_store={})

    def job(self, voice, language=None, model="elevenlabs-v3"):
        from modules.creative_worker import GenerationRequest
        params = {"prompt": "Hello", "voice_id": voice}
        if language:
            params["language"] = language
        return GenerationRequest("j1", "o1", "tts", model, params)

    def film_code(self, err, wrapper):
        from modules import creative_worker as cw
        from modules.film_orchestrator import _vendor_code, film_error_code
        return film_error_code(cw.error_code_of(err), vendor_code=_vendor_code(wrapper),
                               http_status=getattr(err, "http_status", None), capability="tts")

    def test_the_worker_path_refuses_it_before_the_vendor_and_the_film_reads_voice_not_found(self):
        """Through RegistryAdapter.submit, as the creative and film workers call it. A retirement listed in problems()
        would be raised there as a plain bad_request, which film_error_code reads as "edit the scene"; it must reach the
        adapter's own refusal, which carries the code for "pick another voice"."""
        from modules.capabilities.base import E_BAD_REQUEST, AdapterError
        ra = self.wrapped()
        with patch("modules.voice_retirement.utc_today", return_value=AFTER), \
                self.assertRaises(AdapterError) as caught:
            ra.submit(self.job(GEORGE))
        e = caught.exception
        self.assertEqual(e.code, E_BAD_REQUEST)
        self.assertTrue(e.not_accepted)
        self.assertIn("George", str(e))
        self.assertIn("No voice is substituted", str(e))
        # A film's speaker is changed in the film's settings; Agents → Voice is the channel's, the wrong place to send them.
        self.assertIn("the film's settings", str(e))
        self.assertNotIn("Agents", str(e))
        self.assertEqual(self.film_code(e, ra), "voice_not_found")

    def test_a_stale_voice_not_found_does_not_leak_into_the_next_jobs_refusal(self):
        """The worker reuses an adapter. Job B refused in problems() (before the adapter's submit resets anything) must
        not read as job A's voice_not_found."""
        from modules.creative_adapters import CreativeAdapterError
        ra = self.wrapped()
        self.adapter.last_vendor_code = "voice_not_found"   # what job A's refusal left behind
        with patch("modules.voice_retirement.utc_today", return_value=AFTER), \
                self.assertRaises(CreativeAdapterError) as caught:
            ra.submit(self.job("not-a-voice"))
        self.assertEqual(caught.exception.code, "bad_request")
        self.assertEqual(self.adapter.last_vendor_code, "")
        self.assertNotEqual(self.film_code(caught.exception, ra), "voice_not_found")

    def test_a_later_refusal_on_the_same_adapter_does_not_inherit_voice_not_found(self):
        """Adapter-level: a language refusal after a retired-voice one reads as itself."""
        from modules.capabilities.base import AdapterError, CapabilityRequest
        with patch("modules.voice_retirement.utc_today", return_value=AFTER):
            with self.assertRaises(AdapterError):
                self.adapter.submit(self.request(GEORGE), "eleven_v3")
            self.assertEqual(self.adapter.last_vendor_code, "voice_not_found")
            uzbek = CapabilityRequest("tts", "Salom", voice_id=ADAM, text_language="uz")
            with self.assertRaises(AdapterError) as caught:
                self.adapter.submit(uzbek, "eleven_multilingual_v2")
        self.assertIn("Uzbek", str(caught.exception))
        self.assertEqual(self.adapter.last_vendor_code, "")

    def test_before_the_date_the_adapter_does_not_refuse_it(self):
        with patch("modules.voice_retirement.utc_today", return_value=BEFORE):
            problems = self.adapter.problems(self.request(GEORGE), self.entry)
        self.assertFalse(any("Default voice" in p for p in problems), problems)


class TheVoiceChanger(unittest.TestCase):
    """The voice changer speaks in the chosen voice too; a retired one is refused the same way, before the upload."""

    def setUp(self):
        import tempfile
        from modules import model_registry as reg
        from modules.capabilities import build_adapter

        class NoHttp:
            def request(self, *a, **k):
                raise AssertionError("the vendor was called")
            get = post = request

        self.entry = reg.load()["elevenlabs-voice-changer"]
        self.adapter = build_adapter("audio.elevenlabs_sts", env={"ELEVENLABS_API_KEY": "k"}, session=NoHttp())
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.source = Path(self.dir.name) / "source.mp3"
        self.source.write_bytes(b"ID3fake")

    def request(self, voice):
        from modules.capabilities.base import CapabilityRequest
        return CapabilityRequest("voice_change", "", voice_id=voice, input_media=[str(self.source)])

    def test_the_worker_path_refuses_a_retired_voice_without_calling_the_vendor(self):
        from modules.capabilities.base import E_BAD_REQUEST, AdapterError
        from modules.creative_adapters import RegistryAdapter
        from modules.creative_worker import GenerationRequest
        ra = RegistryAdapter(self.entry, self.adapter, sync_store={})
        job = GenerationRequest("j1", "o1", "voice_change", "elevenlabs-voice-changer", {"voice_id": GEORGE},
                                input_files=(self.source,), quantity=5)
        with patch("modules.voice_retirement.utc_today", return_value=AFTER), \
                self.assertRaises(AdapterError) as caught:
            ra.submit(job)
        self.assertEqual(caught.exception.code, E_BAD_REQUEST)
        self.assertIn("George", str(caught.exception))
        self.assertEqual(self.adapter.last_vendor_code, "voice_not_found")

    def test_before_the_date_it_is_not_refused(self):
        with patch("modules.voice_retirement.utc_today", return_value=BEFORE):
            problems = self.adapter.problems(self.request(GEORGE), self.entry)
        self.assertFalse(any("Default voice" in p for p in problems), problems)


class TheModelProbe(unittest.TestCase):
    def test_a_voice_tools_probe_refuses_a_retired_voice_before_its_paid_speech(self):
        """The voice changer's probe first buys speech from TTS; with a retired voice that is money spent on a refusal."""
        import tempfile
        from modules import model_registry as reg
        from tools import probe_models

        class NoHttp:
            def request(self, *a, **k):
                raise AssertionError("the vendor was called")
            get = post = request

        entry = reg.load()["elevenlabs-voice-changer"]
        with tempfile.TemporaryDirectory() as d, patch("modules.voice_retirement.utc_today", return_value=AFTER), \
                patch.object(probe_models, "probe_speech", side_effect=AssertionError("paid speech was made")):
            res = probe_models.run_probe(entry, env={"ELEVENLABS_API_KEY": "k"}, voice_id=GEORGE, workdir=Path(d),
                                         session=NoHttp())
        self.assertEqual((res.ok, res.code), (False, "bad_request"))
        self.assertIn("George", res.message)


class SynthesisWithoutPreflight(unittest.TestCase):
    def test_scene_repair_refuses_a_retired_voice_before_the_sdk(self):
        """Scene repair builds a mixer without verify_voice; it must not reach the vendor's 404 either."""
        import sys
        import tempfile
        from modules import audio_mixer
        with tempfile.TemporaryDirectory() as d, patch.object(audio_mixer, "OUTPUT_DIR", Path(d)):
            m = audio_mixer.AudioMixer("t", channel=channel(narrator=GEORGE))
        m.elevenlabs_model = "eleven_v3"
        sdk = MagicMock()
        with patch.dict(sys.modules, {"elevenlabs": sdk}), tempfile.TemporaryDirectory() as d, \
                patch("modules.voice_retirement.utc_today", return_value=AFTER):
            with self.assertRaises(VoiceUnavailable):
                m._tts_elevenlabs("Hello", GEORGE, Path(d) / "seg.mp3")
        sdk.ElevenLabs.assert_not_called()


if __name__ == "__main__":
    unittest.main()
