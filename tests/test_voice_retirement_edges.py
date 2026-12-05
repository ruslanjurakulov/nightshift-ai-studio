"""Probe's edges for the ElevenLabs Default voice retirement (PR #924), beyond tests/test_voice_retirement.py.

What would break without these:
- the cut-off read through each entry point's own clock rather than a passed-in day: the preflight, synthesis, the
  creative adapter, the doctor and the preview tool must all accept 2026-12-31T23:59:59Z, refuse 2027-01-01T00:00:00Z,
  and treat 03:00 on 1 Jan in Tashkent (+05:00) as still 31 Dec;
- a run that passes the preflight at 23:59:59Z and reaches synthesis after midnight must stop there, before the SDK;
- no path ever speaks in ElevenLabs' suggested replacement, before or after the date;
- a look-alike id (case, Cyrillic homoglyph, padding, very long, non-string) is judged as what it is.
"""

import logging
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock, patch

from modules import voice_retirement as vr
from modules.audio_mixer import VoiceUnavailable, verify_voice

GEORGE = "JBFqnCBsd6RMkjVDRZzb"
ELDRIN = vr.DEFAULT_VOICES[GEORGE][2]   # ElevenLabs' suggested replacement: never spoken in
ADAM = "pNInz6obpgDQGcFmaJgB"

LAST_SECOND = datetime(2026, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
FIRST_SECOND = datetime(2027, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
TASHKENT_NEW_YEAR = datetime(2027, 1, 1, 3, 0, 0, tzinfo=timezone(timedelta(hours=5)))   # 22:00Z on 31 Dec


def at(instant):
    """The real clock (voice_retirement.utc_today -> datetime.now) frozen at an aware instant."""
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)
    return patch.object(vr, "datetime", Clock)


def channel(narrator=ADAM, secondary="narrator"):
    ctx = MagicMock()
    ctx.agent.tts_provider = "elevenlabs"
    ctx.agent.language = "English"
    ctx.agent.elevenlabs_voice_id = narrator
    ctx.agent.elevenlabs_secondary_voice_id = secondary
    return ctx


class LookAlikeIds(unittest.TestCase):
    def test_only_the_exact_id_is_retired_whatever_it_resembles(self):
        self.assertIsNotNone(vr.refusal(f"  {GEORGE}\n", date(2027, 1, 1)))   # padding is the same voice, as the run strips
        for other in (GEORGE.lower(), GEORGE.upper(), "JBFqnCBsd6RMkjVDRZzб",   # Cyrillic be in place of b
                      GEORGE + "x", GEORGE * 500, "", None, 12345, ["JBFqnCBsd6RMkjVDRZzb"], "\u0000" + GEORGE):
            with self.subTest(other=repr(other)[:40]):
                self.assertIsNone(vr.refusal(other, date(2027, 1, 1)))
                self.assertIsNone(vr.days_left(other, date(2026, 12, 1)))

    def test_the_refusal_names_the_canonical_id_never_the_callers_raw_text(self):
        msg = vr.refusal(f"\t{GEORGE}  ", date(2027, 1, 1))
        self.assertIn(f"({GEORGE})", msg)
        self.assertNotIn("\t", msg)

    def test_the_suggestion_is_named_but_its_id_never_appears(self):
        """Naming the id would invite copying it into the channel unheard; the name is what the person looks for."""
        for vid, (_, suggested, suggested_id) in vr.DEFAULT_VOICES.items():
            msg = vr.refusal(vid, date(2027, 1, 1))
            self.assertIn(suggested, msg)
            self.assertNotIn(suggested_id, msg)


@patch("modules.audio_mixer.ELEVENLABS_MODEL_ID", "eleven_multilingual_v2")
@patch("modules.audio_mixer.ELEVENLABS_RUN_VOICE_ID", "")
@patch("modules.audio_mixer.ELEVENLABS_API_KEY", "k")
class ThePreflightOnTheRealClock(unittest.TestCase):
    """verify_voice as main.py calls it: no day passed, so the cut-off is read from utc_today()."""

    def ok(self):
        return MagicMock(status_code=200, json=lambda: {"voice_id": GEORGE, "subscription": {}})

    @patch("modules.audio_mixer.requests.get")
    def test_the_last_second_of_2026_runs_with_a_warning(self, get):
        get.return_value = self.ok()
        with at(LAST_SECOND), patch("modules.audio_mixer._verify_characters_left"), \
                self.assertLogs("modules.audio_mixer", level=logging.WARNING) as logs:
            verify_voice(channel(narrator=GEORGE))
        self.assertTrue(any("1 day(s) left" in r for r in logs.output), logs.output)

    @patch("modules.audio_mixer.requests.get")
    def test_the_first_second_of_2027_refuses_before_any_request(self, get):
        with at(FIRST_SECOND), self.assertRaises(VoiceUnavailable):
            verify_voice(channel(narrator=GEORGE))
        get.assert_not_called()

    @patch("modules.audio_mixer.requests.get")
    def test_a_runner_in_tashkent_after_its_local_midnight_still_runs(self, get):
        get.return_value = self.ok()
        with at(TASHKENT_NEW_YEAR), patch("modules.audio_mixer._verify_characters_left"), \
                self.assertLogs("modules.audio_mixer", level=logging.WARNING) as logs:
            verify_voice(channel(narrator=GEORGE))   # no raise: it is 22:00Z on 31 Dec
        self.assertTrue(any("1 day(s) left" in r for r in logs.output), logs.output)

    @patch("modules.audio_mixer.requests.get")
    def test_a_retired_quote_voice_refuses_even_when_the_run_picked_another_narrator(self, get):
        """The Create page's pick replaces the narrator only; the channel's quote voice still speaks."""
        with patch("modules.audio_mixer.ELEVENLABS_RUN_VOICE_ID", ADAM), at(FIRST_SECOND), \
                self.assertRaises(VoiceUnavailable) as caught:
            verify_voice(channel(narrator=GEORGE, secondary=GEORGE))
        self.assertIn("quote voice", str(caught.exception))
        get.assert_not_called()

    @patch("modules.audio_mixer.requests.get")
    def test_a_run_pick_replaces_a_retired_narrator_and_the_run_goes_on(self, get):
        get.return_value = MagicMock(status_code=200, json=lambda: {"voice_id": ADAM, "subscription": {}})
        with patch("modules.audio_mixer.ELEVENLABS_RUN_VOICE_ID", ADAM), at(FIRST_SECOND), \
                patch("modules.audio_mixer._verify_characters_left"):
            verify_voice(channel(narrator=GEORGE))
        self.assertIn(ADAM, get.call_args.args[0])
        self.assertNotIn(ELDRIN, get.call_args.args[0])


class ARunCrossingMidnight(unittest.TestCase):
    """Preflight passes on 31 Dec; the segments are synthesized after 00:00:00Z. Synthesis must stop the run itself."""

    def mixer(self, narrator=GEORGE):
        from modules import audio_mixer
        with tempfile.TemporaryDirectory() as d, patch.object(audio_mixer, "OUTPUT_DIR", Path(d)):
            m = audio_mixer.AudioMixer("t", channel=channel(narrator=narrator))
        m.elevenlabs_model = "eleven_multilingual_v2"
        return m

    @patch("modules.audio_mixer.ELEVENLABS_MODEL_ID", "eleven_multilingual_v2")
    @patch("modules.audio_mixer.ELEVENLABS_RUN_VOICE_ID", "")
    @patch("modules.audio_mixer.ELEVENLABS_API_KEY", "k")
    @patch("modules.audio_mixer.requests.get")
    def test_the_preflight_passes_at_2359_and_synthesis_refuses_at_0000_without_the_sdk(self, get):
        get.return_value = MagicMock(status_code=200, json=lambda: {"voice_id": GEORGE, "subscription": {}})
        ch = channel(narrator=GEORGE)
        with at(LAST_SECOND), patch("modules.audio_mixer._verify_characters_left"), \
                self.assertLogs("modules.audio_mixer", level=logging.WARNING):
            verify_voice(ch)
        m = self.mixer()
        sdk = MagicMock()
        with patch.dict(sys.modules, {"elevenlabs": sdk}), tempfile.TemporaryDirectory() as d, at(FIRST_SECOND):
            with self.assertRaises(VoiceUnavailable) as caught:
                m._tts_elevenlabs("Hello", GEORGE, Path(d) / "seg.mp3")
            self.assertFalse(list(Path(d).iterdir()), "no segment or .part may be left for a resume to reuse")
        self.assertIn("No voice is substituted", str(caught.exception))
        sdk.ElevenLabs.assert_not_called()

    def test_before_midnight_synthesis_speaks_in_the_channels_own_voice_never_the_suggestion(self):
        m = self.mixer()
        sdk = MagicMock()
        sdk.ElevenLabs.return_value.text_to_speech.convert.return_value = [b"ID3audio"]
        with patch.dict(sys.modules, {"elevenlabs": sdk}), tempfile.TemporaryDirectory() as d, at(LAST_SECOND):
            m._tts_elevenlabs("Hello", GEORGE, Path(d) / "seg.mp3")
        kwargs = sdk.ElevenLabs.return_value.text_to_speech.convert.call_args.kwargs
        self.assertEqual(kwargs["voice_id"], GEORGE)

    def test_tashkent_new_year_is_still_31_dec_for_synthesis(self):
        m = self.mixer()
        sdk = MagicMock()
        sdk.ElevenLabs.return_value.text_to_speech.convert.return_value = [b"ID3audio"]
        with patch.dict(sys.modules, {"elevenlabs": sdk}), tempfile.TemporaryDirectory() as d, at(TASHKENT_NEW_YEAR):
            m._tts_elevenlabs("Hello", GEORGE, Path(d) / "seg.mp3")
        self.assertEqual(sdk.ElevenLabs.return_value.text_to_speech.convert.call_args.kwargs["voice_id"], GEORGE)

    def test_a_retired_quote_voice_segment_refuses_too(self):
        """Synthesis judges the id it is about to speak, whichever slot it came from."""
        m = self.mixer(narrator=ADAM)
        sdk = MagicMock()
        with patch.dict(sys.modules, {"elevenlabs": sdk}), tempfile.TemporaryDirectory() as d, at(FIRST_SECOND):
            with self.assertRaises(VoiceUnavailable):
                m._tts_elevenlabs("A quote.", GEORGE, Path(d) / "q.mp3")
        sdk.ElevenLabs.assert_not_called()


class Recorder:
    """Records the one vendor request and fails it, so a test can see which voice would have spoken."""
    def __init__(self):
        self.calls = []

    def request(self, method, url, *a, **k):
        self.calls.append(url)
        raise ConnectionError("recorded, not sent")
    get = post = request


class TheCreativeAdapterOnTheRealClock(unittest.TestCase):
    def setUp(self):
        from modules import model_registry as reg
        from modules.capabilities import build_adapter
        self.reg = reg
        self.session = Recorder()
        self.tts = build_adapter("audio.elevenlabs_tts", env={"ELEVENLABS_API_KEY": "k"}, session=self.session)

    def submit(self, voice):
        from modules.capabilities.base import CapabilityRequest
        return self.tts.submit(CapabilityRequest("tts", "Hello", voice_id=voice, text_language="en"), "eleven_multilingual_v2")

    def test_the_first_second_of_2027_is_refused_before_the_vendor(self):
        from modules.capabilities.base import AdapterError
        with at(FIRST_SECOND), self.assertRaises(AdapterError) as caught:
            self.submit(GEORGE)
        self.assertEqual(self.session.calls, [])
        self.assertEqual(self.tts.last_vendor_code, "voice_not_found")
        self.assertNotIn(ELDRIN, str(caught.exception))

    def test_the_last_second_of_2026_and_tashkent_new_year_reach_the_vendor_in_the_same_voice(self):
        for instant in (LAST_SECOND, TASHKENT_NEW_YEAR):
            with self.subTest(instant=instant.isoformat()):
                self.session.calls.clear()
                with at(instant):
                    try:
                        self.submit(GEORGE)
                    except Exception:   # the recorder fails the request; only which voice was asked for matters
                        pass
                self.assertTrue(self.session.calls, "the vendor was never asked")
                self.assertTrue(all(GEORGE in u and ELDRIN not in u for u in self.session.calls), self.session.calls)
                self.assertNotEqual(self.tts.last_vendor_code, "voice_not_found")

    def test_the_voice_changer_turns_at_the_same_second(self):
        from modules.capabilities import build_adapter
        from modules.capabilities.base import AdapterError, CapabilityRequest
        session = Recorder()
        sts = build_adapter("audio.elevenlabs_sts", env={"ELEVENLABS_API_KEY": "k"}, session=session)
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "source.mp3"
            src.write_bytes(b"ID3fake")
            req = CapabilityRequest("voice_change", "", voice_id=GEORGE, input_media=[str(src)])
            with at(FIRST_SECOND), self.assertRaises(AdapterError):
                sts.submit(req, "eleven_multilingual_sts_v2")
            self.assertEqual(session.calls, [])
            with at(LAST_SECOND):
                try:
                    sts.submit(req, "eleven_multilingual_sts_v2")
                except Exception:
                    pass
            self.assertTrue(session.calls and all(GEORGE in u and ELDRIN not in u for u in session.calls), session.calls)


class TheDoctorAndThePreviewTool(unittest.TestCase):
    def test_the_doctor_reads_a_tashkent_clock_as_utc_and_never_echoes_the_id(self):
        from tests.test_doctor import Resp, make_ctx, one
        from tools import doctor as d
        routes = [("GET", "/user/subscription", Resp(200, {"character_count": 0, "character_limit": 100000})),
                  ("GET", "/voices/", Resp(200, {}))]
        local = make_ctx({"ELEVENLABS_SECONDARY_VOICE_ID": GEORGE}, routes)
        local.now = TASHKENT_NEW_YEAR
        self.assertEqual(one(d.check_elevenlabs(local), "secondary voice").status, d.WARN)
        after = make_ctx({"ELEVENLABS_SECONDARY_VOICE_ID": GEORGE}, routes)
        after.now = FIRST_SECOND.astimezone(timezone(timedelta(hours=5)))
        failed = one(d.check_elevenlabs(after), "secondary voice")
        self.assertEqual(failed.status, d.FAIL)
        # The doctor's output is pasted into issues; it names the variable, not its value.
        self.assertNotIn(GEORGE, failed.detail + failed.fix)
        self.assertNotIn(ELDRIN, failed.detail + failed.fix)

    def test_the_preview_tool_refuses_one_retired_voice_without_preparing_anything(self):
        from tools import voice_previews as vp
        env = {"ELEVENLABS_API_KEY": "k", "SUPABASE_URL": "https://x.supabase.co", "SUPABASE_SERVICE_KEY": "s"}
        with patch.dict("os.environ", env), patch.object(vp, "run") as run, at(FIRST_SECOND), \
                self.assertLogs("voice_previews", level=logging.ERROR) as logs:
            self.assertEqual(vp.main(["--voice-id", f" {GEORGE} "]), 2)
        run.assert_not_called()
        self.assertTrue(any("George" in r for r in logs.output))

    def test_the_preview_tool_still_prepares_it_on_the_last_second(self):
        from tools import voice_previews as vp
        env = {"ELEVENLABS_API_KEY": "k", "SUPABASE_URL": "https://x.supabase.co", "SUPABASE_SERVICE_KEY": "s"}
        with patch.dict("os.environ", env), patch.object(vp, "run", return_value=0) as run, at(LAST_SECOND):
            self.assertEqual(vp.main(["--voice-id", GEORGE]), 0)
        self.assertEqual(run.call_args.args[0], [GEORGE])

    def test_the_catalogue_on_the_real_clock_turns_at_midnight_utc(self):
        from tools import voice_previews as vp
        with at(LAST_SECOND):
            before = vp.listed_voice_ids()
        with at(TASHKENT_NEW_YEAR):
            tashkent = vp.listed_voice_ids()
        with at(FIRST_SECOND):
            after = vp.listed_voice_ids()
        self.assertEqual(before, tashkent)
        self.assertTrue(set(before) & set(vr.DEFAULT_VOICES))
        self.assertFalse(set(after) & set(vr.DEFAULT_VOICES))


if __name__ == "__main__":
    unittest.main()
