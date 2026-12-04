"""Stage 3: TTS & Audio Mixer — Multi-voice narration + SFX + Dynamic music."""

import asyncio
import hashlib
import logging
import os
import re
import shutil
import time
from pathlib import Path

import edge_tts
import requests
from pydub import AudioSegment
from pydub.exceptions import CouldntDecodeError
from pydub.effects import normalize

from config import (
    EDGE_TTS_VOICE,
    EXPECT_TTS_PROVIDER,
    ELEVENLABS_API_KEY,
    ELEVENLABS_MODEL_ID,
    ELEVENLABS_MODEL_ID_REQUESTED,
    ELEVENLABS_RUN_VOICE_ID,
    ELEVENLABS_SECONDARY_VOICE_ID,
    ELEVENLABS_VOICE_ID,
    MUSIC_DIR,
    NARRATOR_VOLUME,
    OUTPUT_DIR,
    SCRIPT_LANGUAGE,
    SFX_DIR,
    SFX_VOLUME,
    TTS_PROVIDER,
    TTS_PROVIDER_EXPLICIT,
    VIDEO_DURATION_TARGET,
)
from modules import tts_languages, voice_retirement
from modules.script_engine import Script

logger = logging.getLogger(__name__)

# Secondary (mysterious/deep) voice for quotes
EDGE_TTS_SECONDARY_VOICE = "en-US-GuyNeural"

# Music cue → volume dB mapping (applied as volume reduction from 0 dB base)
MUSIC_VOLUME_MAP = {
    "intro_high": -8,   # loud, energetic
    "story_low": -22,   # quiet background
    "climax_high": -6,  # loudest
    "outro": -14,
}

# Pattern-interrupt interval: add a subtle audio trigger every N seconds
PATTERN_INTERRUPT_INTERVAL = 35  # seconds

ELEVENLABS_API = "https://api.elevenlabs.io/v1"


#: A sound or music cue is a bare name from the script the model wrote. It is looked up as a file
#: under one folder and nowhere else: a name with a slash or dots ("../../output/<run>/audio/x")
#: would otherwise open another run's audio and mix it into this one's video.
_CUE_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")


def _cue_file(root: Path, name: str, ext: str) -> Path | None:
    """``root/name.ext``, or None when ``name`` is not a plain cue name."""
    if not _CUE_NAME.fullmatch(name or ""):
        logger.warning("Cue name refused (not a plain name): %r", (name or "")[:80])
        return None
    return root / f"{name}.{ext}"


class VoiceUnavailable(RuntimeError):
    """This channel's narrator cannot speak, and no substitute will be used."""


class _Busy(Exception):
    """ElevenLabs answered 429 (rate, concurrency or system busy): ask again, same voice.
    ``reason`` is the refusal's head only, never a remedy, so it can end either message."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


#: The explicit "read the [VOICE:secondary] lines in the narrator's voice"
#: choice — distinct from "not chosen", which stops the run.
NARRATOR = "narrator"
_VOICE_ID = re.compile(r"[A-Za-z0-9]{20}")


def verify_voice(channel=None, today=None) -> None:
    """Check the narrator before the run spends anything. Raise if it cannot speak.

    Why this refuses to fall back
    -----------------------------
    The obvious repair for a dead ElevenLabs key is to narrate with edge
    instead: it is free, needs no credentials, and the run would finish. That
    repair is wrong here. A channel is set to ElevenLabs *for the voice*, and
    with auto publish on nobody hears the result before the audience does. A
    video that goes out in the wrong voice is worse than one that never goes
    out — it is the moment a viewer notices the channel is a machine. No video
    is the better failure.

    Why it runs this early
    ----------------------
    By the time the audio stage is reached, the run has already paid for topic
    selection, research, a script and a fact-check pass — four Gemini calls and
    several minutes of runner time. Run #20 died exactly there, on a key that
    was never going to work. Checking costs one request that synthesizes no
    characters.

    A network failure is deliberately NOT fatal: the same call will be made for
    real a few stages later, and a transient blip must not be the thing that
    stops a run.
    """
    agent = channel.agent if channel is not None else None
    provider = agent.tts_provider if agent else TTS_PROVIDER
    if provider != "elevenlabs":
        _refuse_default_edge(explicit=getattr(agent, "tts_provider_explicit", False) is True)
        return

    # First, before any request: it needs no key and no network, and a key fix
    # would not help an Uzbek channel whose model does not speak Uzbek.
    _verify_model_speaks(agent, ELEVENLABS_MODEL_ID)

    voice_id = narrator_voice(agent)
    # Also before any request: from 1 Jan 2027 ElevenLabs answers a Default voice with
    # a bare 404, which names neither the voice's fate nor the fix.
    _verify_voice_not_retired(voice_id, secondary_voice(agent), today)
    if not ELEVENLABS_API_KEY:
        raise VoiceUnavailable(
            "This channel narrates with ElevenLabs, but ELEVENLABS_API_KEY is empty. "
            "Add it to the repository secrets, or set the channel's tts_provider to "
            "'edge'. Refusing to narrate in a different voice than the channel's."
        )
    if not voice_id:
        raise VoiceUnavailable(
            "This channel narrates with ElevenLabs, but no voice id is set. "
            "Set elevenlabs_voice_id for the channel, or switch it to 'edge'."
        )
    # The script format puts quotes and character speech in [VOICE:secondary]
    # lines, so an ElevenLabs run needs a second voice too. It used to be a
    # voice id typed into this file — a library voice that a free-plan account
    # may not use through the API; runs #147 and #159 died on it (HTTP 402,
    # paid_plan_required) after paying for topic, research and script.
    secondary = secondary_voice(agent)
    if not secondary:
        raise VoiceUnavailable(
            "This channel narrates with ElevenLabs, but no second voice is chosen for the "
            "script's quoted lines ([VOICE:secondary]). Pick one from the account's voices in "
            "the Command Center (Agents → Voice → Quote voice), or choose 'quotes in the "
            "narrator's voice' there; for the default channel the ELEVENLABS_SECONDARY_VOICE_ID "
            "variable does the same. No voice is picked for you."
        )

    if secondary != NARRATOR and not _VOICE_ID.fullmatch(secondary):
        # It goes into a request path; and a voice id is 20 letters and digits
        # (CLAUDE.md known ceilings), so anything else was typed, not picked.
        raise VoiceUnavailable(
            f"The quote voice {secondary!r} is not an ElevenLabs voice id (20 letters and "
            "digits). Pick it from the account's voice list in the Command Center."
        )

    _verify_voice_exists(voice_id)
    if secondary != NARRATOR and secondary != voice_id:
        _verify_voice_exists(secondary)
    _verify_characters_left(agent)


def script_language(agent) -> str:
    """The language this run's script is written in, which the narrator must speak: the
    channel's (a per-run --language already overrides it in main.py), else the deployment's."""
    language = getattr(agent, "language", None) if agent is not None else None
    return language if isinstance(language, str) and language.strip() else SCRIPT_LANGUAGE


def _verify_voice_not_retired(narrator: str, secondary: str, today=None) -> None:
    """Refuse a narrator or quote voice ElevenLabs has retired; before that, say how long it has.

    The vendor's suggested replacement is only named in the message. It is not
    picked: it may not be in this account's list, and a voice the audience has not
    heard on this channel is the wrong voice (rule 4).

    A run that passes this on 31 Dec shortly before midnight UTC can reach synthesis
    on 1 Jan. Synthesis asks again (``_tts_elevenlabs``) and stops there, after the
    script was paid for; that window is one night, and the alternative, refusing a
    voice that still works, would stop runs on its last day."""
    for slot, vid in (("narrator", narrator), ("quote voice", secondary)):
        # The quote voice set to the narrator's own id is one voice: one warning, not two.
        if not vid or vid == NARRATOR or (slot == "quote voice" and vid == narrator):
            continue
        reason = voice_retirement.refusal(vid, today)
        if reason:
            raise VoiceUnavailable(f"This channel's {slot}: {reason}")
        left = voice_retirement.days_left(vid, today)
        if left is not None:
            # Ids and names only, never the key. One line per run is enough to be seen in the log.
            logger.warning(
                "This channel's %s %s is an ElevenLabs Default voice that stops working after %s "
                "(%d day(s) left). Pick another from the account's list in the Command Center "
                "(Agents → Voice) before then; no voice will be substituted.",
                slot, vid, voice_retirement.DEFAULT_EXPIRES, left)


def _verify_model_speaks(agent, model: str) -> None:
    """Refuse a model that the vendor's own docs say does not speak the script's language.

    No other model is picked for the person. eleven_v3 sounds different and takes at
    most 5,000 characters a request (docs/overview/models), so switching would be a
    change they did not choose (rule 4)."""
    reason = tts_languages.refusal(model, script_language(agent))
    if reason:
        if ELEVENLABS_MODEL_ID_REQUESTED and ELEVENLABS_MODEL_ID_REQUESTED != model:
            # config replaced an id it does not accept with the default; say so, or the
            # person who set it is told about a model they never chose.
            reason += (f" (ELEVENLABS_MODEL_ID is {ELEVENLABS_MODEL_ID_REQUESTED[:40]!r}, which this "
                       f"pipeline does not accept, so the default {model} was used.)")
        raise VoiceUnavailable(reason)


def _refuse_default_edge(*, explicit: bool = False) -> None:
    """The run resolved to the free Edge voice, but ElevenLabs was expected.

    ``config.TTS_PROVIDER`` is "edge" whenever the key is empty and nothing set
    ``TTS_PROVIDER`` — which is also what a deployment looks like when its
    ElevenLabs secret never reached the worker. When the deployment says it
    expects ElevenLabs (``NIGHTSHIFT_EXPECT_TTS=elevenlabs``), or this run was
    given an ElevenLabs voice on the Create page, a missing key stops the run
    at its start rather than narrating in the robot voice (CLAUDE.md #4).
    Edge chosen on purpose is respected: a global ``TTS_PROVIDER`` or the
    channel's own saved provider (``explicit``)."""
    if ELEVENLABS_API_KEY or TTS_PROVIDER_EXPLICIT or explicit:
        return
    if EXPECT_TTS_PROVIDER == "elevenlabs" or ELEVENLABS_RUN_VOICE_ID:
        raise VoiceUnavailable(
            "This run expects ElevenLabs narration (NIGHTSHIFT_EXPECT_TTS or a voice chosen for "
            "this run), but ELEVENLABS_API_KEY is empty, so it would fall back to the free Edge "
            "voice. Add the key to the worker's environment (and redeploy). If this channel should "
            "narrate with Edge, set that in the channel's own voice settings; only if the whole "
            "deployment should, unset NIGHTSHIFT_EXPECT_TTS and set TTS_PROVIDER=edge. "
            "Refusing to narrate in a different voice than expected."
        )


#: Narration speed the estimate assumes: roughly 15 characters a second.
CHARS_PER_SECOND = 15
#: The fastest a segment can plausibly be spoken. A cached segment shorter than
#: its text divided by this is a cut one (about half the normal pace): it is
#: rendered again, not reused. Generous on purpose: a false alarm costs one
#: re-render, a miss ships narration that stops mid-sentence.
MAX_CHARS_PER_SECOND = 30


def _estimated_characters(agent) -> int:
    """About how many characters this run will send to ElevenLabs."""
    seconds = getattr(agent, "target_duration_seconds", None) if agent is not None else None
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or seconds <= 0:
        seconds = VIDEO_DURATION_TARGET
    return int(seconds * CHARS_PER_SECOND)


def _verify_characters_left(agent) -> None:
    """Does the account have the characters this run will need?

    ``GET /v1/voices/{id}`` answers 200 on an empty account, so without this
    the shortage surfaces at synthesis, after topic, research, script and
    fact-check were paid. An unreadable answer (network, shape) is not fatal;
    an account that may extend its limit (pay-as-you-go overage) is not short."""
    try:
        resp = requests.get(f"{ELEVENLABS_API}/user/subscription",
                            headers={"xi-api-key": ELEVENLABS_API_KEY}, timeout=15)
        if resp.status_code != 200:
            return
        data = resp.json()
        limit, used = float(data["character_limit"]), float(data["character_count"])
    except Exception:
        return
    if data.get("allowed_to_extend_character_limit"):
        return   # usage-based billing past the limit is switched on
    left = max(0.0, limit - used)
    need = _estimated_characters(agent)
    if left < need:
        raise VoiceUnavailable(
            f"ElevenLabs has about {int(left)} characters left on this account and this run needs "
            f"about {need} (roughly {need // CHARS_PER_SECOND} s of narration). Top up the "
            "ElevenLabs plan or wait for the monthly reset; no other voice is substituted."
        )


def secondary_voice(agent) -> str:
    """The voice this run reads [VOICE:secondary] lines in: the channel's
    choice, else the deployment default, else "" (not chosen). ``NARRATOR`` is
    returned as is — the caller decides what the narrator's voice is."""
    chosen = getattr(agent, "elevenlabs_secondary_voice_id", "") if agent is not None else ""
    if not isinstance(chosen, str):
        chosen = ""
    return chosen.strip() or ELEVENLABS_SECONDARY_VOICE_ID


def _verify_voice_exists(voice_id: str) -> None:
    """One request that synthesizes nothing: does this account have the voice?"""
    try:
        resp = requests.get(
            f"{ELEVENLABS_API}/voices/{voice_id}",
            headers={"xi-api-key": ELEVENLABS_API_KEY},
            timeout=15,
        )
    except Exception as e:
        logger.warning(
            "Could not reach ElevenLabs to verify the voice (%s: %s) — continuing; "
            "the narration stage will surface it if it is real",
            type(e).__name__, e,
        )
        return

    if resp.status_code == 200:
        return

    code, message = elevenlabs_error(_json_or_none(resp))
    if resp.status_code == 429:
        # Busy right now: this request synthesizes nothing, and the narration stage
        # makes the same call for real and asks again on a 429 (BUSY_WAITS).
        logger.warning("ElevenLabs is busy and could not answer the voice check (HTTP 429%s) — "
                       "continuing; the narration stage asks again %d times and stops if it stays busy",
                       f", {code}" if code else "", len(BUSY_WAITS))
        return
    if resp.status_code >= 500:
        # Not passed on: nothing retries a 5xx, so letting it through would pay for topic,
        # research, script and fact-check and then die at the audio stage (rule 6).
        raise VoiceUnavailable(
            f"ElevenLabs is down (HTTP {resp.status_code}{', ' + code if code else ''}) and could not "
            "check the voice. Nothing was spent; re-run later. No other voice is substituted.")
    if resp.status_code == 404 and code in ("", "voice_not_found"):
        raise VoiceUnavailable(
            f"ElevenLabs has no voice with id {voice_id!r} for this account. "
            "Pick a voice from the account's list in the Command Center (Agents → Voice); ids look "
            "like 'pNInz6obpgDQGcFmaJgB', not a plain number."
        )
    head = _refusal_head(f"ElevenLabs refused the voice check for {voice_id!r}", resp.status_code, code, message)
    raise VoiceUnavailable(f"{head}. {elevenlabs_remedy(resp.status_code, code)}")


def _json_or_none(resp):
    try:
        return resp.json()
    except Exception:
        return None


#: What each ElevenLabs error code means for this run, and what fixes it. The code is
#: ``detail.code``. ``detail.status`` is the legacy field, still read when ``code`` is
#: absent. Source: https://elevenlabs.io/docs/eleven-api/resources/errors, read
#: 2026-11-14. The status alone is not enough: 401 used to carry both
#: ``invalid_api_key`` and ``quota_exceeded``, which need opposite fixes, and a 401
#: reader must not be told they may be out of characters.
_KEY = ("The ElevenLabs key is wrong or missing; nothing was spent. Replace ELEVENLABS_API_KEY in "
        "the repository secrets with a key from the account's API keys page.")
#: At the narration stage the run has already paid for its script, so "nothing was spent"
#: would be false; only the refused request itself was free.
_KEY_AT_SYNTHESIS = _KEY.replace("nothing was spent", "this request was not charged")
_CREDIT = ("The ElevenLabs account is out of credit; top up the plan or wait for the monthly reset. "
           "No other voice is used.")
_PLAN = ("This ElevenLabs plan cannot use this voice or feature. Pick a voice the plan can use from "
         "the account's voice list in the Command Center (Agents → Voice), or change the plan.")
_PICK = "Pick a voice from the account's list in the Command Center (Agents → Voice)."
_BUSY = "ElevenLabs is busy; the narration stage will retry, in the same voice."
ELEVENLABS_ERROR_REMEDIES = {
    "invalid_api_key": _KEY,
    "missing_api_key": _KEY,
    "insufficient_credits": _CREDIT,
    "quota_exceeded": _CREDIT,          # legacy detail.status for the same thing
    "subscription_required": _PLAN,
    "feature_not_available": _PLAN,
    "voice_access_denied": _PLAN,
    "paid_plan_required": _PLAN,        # what runs #147 and #159 met: a library voice on a free plan
    "voice_not_found": _PICK,
    "rate_limit_exceeded": _BUSY,
    "concurrent_limit_exceeded": _BUSY,
    "system_busy": _BUSY,
}
#: When no code came back, the status says which family it was (the same table, by status).
_STATUS_REMEDIES = {401: _KEY, 402: _CREDIT, 403: _PLAN, 404: _PICK, 429: _BUSY}
#: Codes the narration stage waits on and asks again. Each is a refusal before any
#: character was synthesized, so asking again spends nothing extra.
RETRYABLE_CODES = ("rate_limit_exceeded", "concurrent_limit_exceeded", "system_busy")


def elevenlabs_error(body) -> tuple[str, str]:
    """``(code, message)`` from an ElevenLabs error body: ``detail.code``, else the legacy
    ``detail.status``. The message is trimmed to one line. Never the key, never the request."""
    detail = body.get("detail") if isinstance(body, dict) else None
    if not isinstance(detail, dict):
        return "", ""
    code = detail.get("code") or detail.get("status") or ""
    code = code if isinstance(code, str) and re.fullmatch(r"[a-z0-9_]{1,64}", code) else ""
    message = " ".join(str(detail.get("message") or "").split())[:200]
    return code, message


def elevenlabs_remedy(status, code: str, *, at_synthesis: bool = False) -> str:
    """The fix for one refusal: by its code first, then by its status, else a plain "fix the cause"."""
    remedy = (ELEVENLABS_ERROR_REMEDIES.get(code or "") or _STATUS_REMEDIES.get(status)
              or "No other voice is substituted; fix the cause and re-run.")
    return _KEY_AT_SYNTHESIS if at_synthesis and remedy is _KEY else remedy


def _refusal_head(lead: str, status, code: str, message: str) -> str:
    head = f"{lead} (HTTP {status}" + (f", {code})" if code else ")")
    return head + (f": {message}" if message else "")


def _tts_refusal(voice_id: str, status, body) -> str:
    """ElevenLabs' own reason for refusing a synthesis, and what to do about it.
    Only the voice id, the status and ElevenLabs' code/message are quoted —
    never the key or the request."""
    return f"{_tts_head(voice_id, status, body)}. {elevenlabs_remedy(status, elevenlabs_error(body)[0], at_synthesis=True)}"


def _tts_head(voice_id: str, status, body) -> str:
    code, message = elevenlabs_error(body)
    return _refusal_head(f"ElevenLabs refused to read with voice {voice_id!r}", status, code, message)


def _is_busy(status, body) -> bool:
    """Any 429, whatever its code (the legacy too_many_concurrent_requests included), and the
    busy codes under any status."""
    return status == 429 or elevenlabs_error(body)[0] in RETRYABLE_CODES


#: How long the narration stage waits before asking a busy ElevenLabs again (seconds).
#: Three tries in all; then the run stops and says so, rather than reading in another voice.
BUSY_WAITS = (5, 20)


def narrator_voice(agent) -> str:
    """The ElevenLabs voice this run narrates with: the run's own choice
    (ELEVENLABS_RUN_VOICE_ID, set from the Create page) when there is one, else
    the channel's voice, else the repo default. verify_voice checks this same
    id, so the voice that is verified is the voice that speaks."""
    if ELEVENLABS_RUN_VOICE_ID:
        return ELEVENLABS_RUN_VOICE_ID
    return (agent.elevenlabs_voice_id if agent else ELEVENLABS_VOICE_ID) or ""


class AudioMixer:
    """Builds one video's audio.

    An optional ``channel`` supplies that channel's TTS provider and narrator
    voice, so Extinct World and Nightshift Finance can sound different without two
    mixers existing. Without one, the values come from ``config.py`` exactly as
    before. The secondary voice is a fixed contrast voice in both cases — it is
    a dramatic device inside the script format, not a channel identity.
    """

    def __init__(self, topic_slug: str, channel=None):
        self.slug = topic_slug
        self.channel = channel
        agent = channel.agent if channel is not None else None
        self.tts_provider = agent.tts_provider if agent else TTS_PROVIDER
        self.main_elevenlabs_voice = narrator_voice(agent)
        self.secondary_elevenlabs_voice = secondary_voice(agent)
        self.main_edge_voice = agent.edge_tts_voice if agent else EDGE_TTS_VOICE
        self.elevenlabs_model = ELEVENLABS_MODEL_ID
        self.work_dir = OUTPUT_DIR / topic_slug / "audio"
        self.work_dir.mkdir(parents=True, exist_ok=True)
        # Characters actually sent to the TTS vendor this run. Cache hits are
        # deliberately excluded: a re-used segment was already paid for, and
        # counting it again would overstate the run's cost.
        self.characters_synthesized = 0

    # ------------------------------------------------------------------ TTS

    async def _tts_edge(self, text: str, voice: str, out_path: Path):
        communicate = edge_tts.Communicate(text, voice)
        part = out_path.with_name(f"{out_path.name}.{os.getpid()}.part")
        try:
            await communicate.save(str(part))
            if part.stat().st_size == 0:
                raise RuntimeError("Edge TTS returned an empty audio stream")
            os.replace(part, out_path)
        finally:
            part.unlink(missing_ok=True)

    def _tts_elevenlabs(self, text: str, voice_id: str, out_path: Path):
        # verify_voice refuses this at preflight. Repeated here because scene
        # repair and other entry points build a mixer without that preflight.
        channel = getattr(self, "channel", None)
        _verify_model_speaks(channel.agent if channel is not None else None, self.elevenlabs_model)
        retired = voice_retirement.refusal(voice_id)
        if retired:
            raise VoiceUnavailable(retired)
        for wait in (*BUSY_WAITS, None):
            try:
                return self._tts_elevenlabs_once(text, voice_id, out_path)
            except _Busy as busy:
                if wait is None:
                    # busy.reason is the head only: "will retry" would be false here.
                    raise VoiceUnavailable(
                        f"{busy.reason}. ElevenLabs was still busy after {len(BUSY_WAITS) + 1} tries; "
                        "no other voice is substituted. Re-run later.") from None
                logger.warning("%s. ElevenLabs is busy; asking again in %ss in the same voice.", busy.reason, wait)
                time.sleep(wait)

    def _tts_elevenlabs_once(self, text: str, voice_id: str, out_path: Path):
        from elevenlabs import ElevenLabs, VoiceSettings  # lazy import

        client = ElevenLabs(api_key=ELEVENLABS_API_KEY)
        part = out_path.with_name(f"{out_path.name}.{os.getpid()}.part")
        # eleven_v3 accepts only the stability presets 0.0 / 0.5 / 1.0
        # (creative / natural / robust); the others take any value. eleven_v4's
        # accepted values were not found in its docs, so it gets none and reads
        # with the model's own defaults rather than a guess that may be refused
        # after the script was paid for.
        settings = {}
        if self.elevenlabs_model != "eleven_v4":
            stability = 0.5 if self.elevenlabs_model == "eleven_v3" else 0.45
            settings["voice_settings"] = VoiceSettings(stability=stability, similarity_boost=0.82)
        try:
            audio = client.text_to_speech.convert(
                voice_id=voice_id,
                text=text,
                model_id=self.elevenlabs_model,
                **settings,
            )
            # Written beside the cache name and moved into place only once it is
            # complete: a kill mid-write leaves a .part file, never a short
            # segment a resume would reuse as the narration.
            with open(part, "wb") as f:
                for chunk in audio:
                    f.write(chunk)
            if part.stat().st_size == 0:
                raise VoiceUnavailable(
                    f"ElevenLabs returned an empty audio stream for voice {voice_id!r}. No segment is "
                    "cached and no other voice is substituted; re-run, and check the account's status "
                    "if it repeats.")
            os.replace(part, out_path)
        except Exception as e:
            part.unlink(missing_ok=True)
            status = getattr(e, "status_code", None)
            if status is None:
                raise
            out_path.unlink(missing_ok=True)   # never leave half a segment in the cache
            body = getattr(e, "body", None)
            if _is_busy(status, body):
                raise _Busy(_tts_head(voice_id, status, body)) from None
            raise VoiceUnavailable(_tts_refusal(voice_id, status, body)) from None

    def _elevenlabs_voice_for(self, voice_role: str) -> str:
        """The voice id a segment of ``voice_role`` is read in. Never a
        built-in id: an unset secondary voice raises (verify_voice stops such a
        run before it spends anything; this guards every other entry point)."""
        if voice_role == "main":
            return self.main_elevenlabs_voice
        secondary = self.secondary_elevenlabs_voice
        if secondary == NARRATOR:
            return self.main_elevenlabs_voice
        if not secondary:
            raise VoiceUnavailable(
                "The script has a [VOICE:secondary] line but this channel has no second "
                "ElevenLabs voice chosen. Pick one in the Command Center (Agents → Voice → "
                "Quote voice), or choose 'quotes in the narrator's voice'."
            )
        return secondary

    def describe_voice(self) -> dict:
        """What this run's voice was and how it came to be, for the run's record
        (the voice event). ``source`` separates a voice somebody chose (``run``:
        the Create page; ``channel``: the channel's saved provider; ``deployment``:
        TTS_PROVIDER) from the one the environment resolved to (``default``: an
        ElevenLabs key present, or absent and so the free Edge voice). Rule 5: a
        default is never recorded as a choice. Carries no key and no voice id."""
        agent = self.channel.agent if self.channel is not None else None
        if self.tts_provider == "elevenlabs" and ELEVENLABS_RUN_VOICE_ID:
            source = "run"
        elif getattr(agent, "tts_provider_explicit", False) is True:
            source = "channel"
        elif TTS_PROVIDER_EXPLICIT:
            source = "deployment"
        else:
            source = "default"
        return {"provider": self.tts_provider, "source": source}

    @staticmethod
    def _segment_seconds(path: Path):
        """Length of a cached segment in seconds: 0.0 when ffmpeg says the file is
        not audio, ``None`` when the check could not run at all (no ffmpeg). The
        render decodes this same file next, so an unknown is left to fail there."""
        try:
            return len(AudioSegment.from_file(path)) / 1000
        except CouldntDecodeError:
            return 0.0
        except Exception:
            return None

    def _cached_segment_ok(self, path: Path, text: str) -> bool:
        """May a segment already on disk be reused? It must not be empty, must
        decode, and must not be shorter than the text can be spoken in. The write
        is atomic now, but a file written by an older build, a full disk or a
        half-restored volume is still in the cache, and a resume would narrate it."""
        if path.stat().st_size <= 0:
            return False
        seconds = self._segment_seconds(path)
        if seconds is None:
            return True
        return seconds > 0 and seconds >= len(text) / MAX_CHARS_PER_SECOND

    def _render_segment(self, text: str, voice_role: str) -> Path:
        """Render a single TTS segment, return path to .mp3.

        Keyed by content, not by position. A positional index silently served
        stale audio whenever a re-run produced a different script: the narration
        would then contradict its own subtitles and SFX placement, with nothing
        in the log to say so.
        """
        # The voice is part of the cache key: two channels narrating the same
        # sentence must not share one rendered segment.
        # So is the ElevenLabs model: switching models must re-render, not
        # reuse the old model's audio.
        voice_key = f"{self.tts_provider}:{self.main_elevenlabs_voice}:{self.main_edge_voice}"
        if self.tts_provider == "elevenlabs" and voice_role != "main":
            # Which second voice read it is part of what the segment sounds like.
            voice_key += f":{self._elevenlabs_voice_for(voice_role)}"
        if self.tts_provider == "elevenlabs" and self.elevenlabs_model != "eleven_multilingual_v2":
            voice_key += f":{self.elevenlabs_model}"
        digest = hashlib.sha1(f"{voice_key}:{voice_role}:{text}".encode("utf-8")).hexdigest()[:12]
        out = self.work_dir / f"seg_{digest}_{voice_role}.mp3"
        if out.exists():
            if self._cached_segment_ok(out, text):
                return out
            # Empty, undecodable or cut short: a write that never finished, not a segment.
            logger.warning("Cached voice segment %s is unusable (empty, unreadable or shorter than "
                           "its text) — rendering it again", out.name)
            out.unlink()
        self.characters_synthesized += len(text)
        if self.tts_provider == "elevenlabs":
            self._tts_elevenlabs(text, self._elevenlabs_voice_for(voice_role), out)
        else:
            voice = self.main_edge_voice if voice_role == "main" else EDGE_TTS_SECONDARY_VOICE
            asyncio.run(self._tts_edge(text, voice, out))
        return out

    def synthesize_text(self, text: str, out_path: Path, voice_role: str = "main") -> Path:
        """Render one narration segment for `text` to `out_path`, using this
        channel's configured voice — the same per-segment TTS path build() uses.

        Narration only: no SFX or music bed (that is build()'s job). This is the
        clean public seam modules/providers.VoiceProvider wraps, so a caller can
        synthesize a line without reaching into _render_segment or reconstructing
        the mixer's cache layout."""
        src = self._render_segment(text, voice_role)
        out_path = Path(out_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        if Path(src).resolve() != out_path.resolve():
            shutil.copyfile(src, out_path)
        return out_path

    def render_narration(self, script: Script) -> tuple[AudioSegment, list[dict]]:
        """
        Returns (full_narration_audio, word_timestamps_list).
        word_timestamps are approximate — exact ones come from Whisper later.
        Inserts [PAUSE] silences between segments.
        """
        combined = AudioSegment.empty()
        timeline = []  # [{start_ms, end_ms, section_name}]

        for section in script.sections:
            section_audio = AudioSegment.empty()

            # Walk speech and pauses in written order so each [PAUSE:n] lands
            # where the script put it, not lumped at the end of the section.
            for event in section.tts_timeline():
                if event["kind"] == "pause":
                    section_audio += AudioSegment.silent(
                        duration=int(event["duration"] * 1000), frame_rate=44100
                    )
                    continue
                path = self._render_segment(event["text"], event["voice"])
                part = AudioSegment.from_file(path)
                part = normalize(part) + (20 * (NARRATOR_VOLUME - 1))
                section_audio += part

            start_ms = len(combined)
            combined += section_audio
            timeline.append({
                "section": section.name,
                "start_ms": start_ms,
                "end_ms": len(combined),
            })
            logger.debug("Section '%s': %.1fs", section.name, len(section_audio) / 1000)

        narration_path = self.work_dir / "narration.mp3"
        combined.export(narration_path, format="mp3", bitrate="192k")
        logger.info("Narration rendered: %.1fs", len(combined) / 1000)
        return combined, timeline

    # ------------------------------------------------------------------ SFX

    def _load_sfx(self, name: str) -> AudioSegment | None:
        for ext in ("mp3", "wav", "ogg"):
            path = _cue_file(SFX_DIR, name, ext)
            if path is not None and path.exists():
                return AudioSegment.from_file(path)
        logger.warning("SFX not found: %s", name)
        return None

    def mix_sfx(self, base: AudioSegment, timeline: list[dict], script: Script) -> AudioSegment:
        """Overlay SFX cues onto base audio at approximate positions."""
        result = base
        total_ms = len(base)

        # Collect all sfx with absolute time estimates
        all_cues = []
        for i, section in enumerate(script.sections):
            if i >= len(timeline):
                break
            sec_start = timeline[i]["start_ms"]
            sec_end = timeline[i]["end_ms"]
            sec_dur = sec_end - sec_start
            narration_len = max(len(section.narration), 1)

            for cue in section.sfx_cues:
                rel = cue["char_pos"] / narration_len
                abs_ms = int(sec_start + rel * sec_dur)
                all_cues.append({"name": cue["name"], "ms": abs_ms})

        for cue in all_cues:
            sfx = self._load_sfx(cue["name"])
            if sfx is None:
                continue
            sfx = sfx + (20 * (SFX_VOLUME - 1))
            pos = min(cue["ms"], total_ms - 100)
            result = result.overlay(sfx, position=pos)
            logger.debug("SFX '%s' at %.1fs", cue["name"], pos / 1000)

        return result

    # ------------------------------------------------------------------ Music

    def _load_music(self, cue: str) -> AudioSegment | None:
        for ext in ("mp3", "wav"):
            path = _cue_file(MUSIC_DIR, cue, ext)
            if path is not None and path.exists():
                return AudioSegment.from_file(path)
        # fallback: any music file
        files = list(MUSIC_DIR.glob("*.mp3")) + list(MUSIC_DIR.glob("*.wav"))
        if files:
            return AudioSegment.from_file(files[0])
        logger.warning("No music file found for cue: %s", cue)
        return None

    def mix_music(self, base: AudioSegment, timeline: list[dict], script: Script) -> AudioSegment:
        """Build a dynamic music layer that changes volume per cue, overlay onto base."""
        total_ms = len(base)

        # Resolve music cue times
        cue_times = []
        for i, section in enumerate(script.sections):
            if i >= len(timeline):
                break
            sec_start = timeline[i]["start_ms"]
            sec_dur = timeline[i]["end_ms"] - sec_start
            narration_len = max(len(section.narration), 1)
            for mc in section.music_cues:
                rel = mc["char_pos"] / narration_len
                abs_ms = int(sec_start + rel * sec_dur)
                cue_times.append({"cue": mc["cue"], "ms": abs_ms})

        # Default: intro_high → story_low if no explicit cues
        if not cue_times:
            cue_times = [
                {"cue": "intro_high", "ms": 0},
                {"cue": "story_low", "ms": 8000},
            ]

        cue_times.sort(key=lambda x: x["ms"])

        # Build one continuous bed per cue interval, so climax_high and outro
        # are actually heard rather than only contributing a volume number.
        result_music = AudioSegment.empty()
        prev_ms = 0
        prev_cue = cue_times[0]["cue"]

        def bed(cue: str, length_ms: int) -> AudioSegment | None:
            """Track for `cue`, tiled to `length_ms`, at that cue's volume."""
            if length_ms <= 0:
                return AudioSegment.empty()
            track = self._load_music(cue)
            if not track:  # missing file, or a truncated one — len() would be 0
                return None
            tiled = track * ((length_ms // len(track)) + 2)
            return tiled[:length_ms] + MUSIC_VOLUME_MAP.get(cue, -18)

        # Each interval takes the volume of the cue that OPENED it — the cue
        # being iterated closes it. Reading this cue's volume instead shifts
        # every level one interval late and drops the first cue entirely.
        for ct in cue_times:
            piece = bed(prev_cue, ct["ms"] - prev_ms)
            if piece is None:
                return base
            result_music += piece
            prev_ms, prev_cue = ct["ms"], ct["cue"]

        piece = bed(prev_cue, total_ms - prev_ms)
        if piece is None:
            return base
        result_music += piece

        return base.overlay(result_music[:total_ms])

    # ------------------------------------------------------------------ Pattern Interrupt

    def add_pattern_interrupts(self, audio: AudioSegment) -> AudioSegment:
        """Every ~35s inject a subtle whoosh to keep subconscious attention."""
        whoosh = self._load_sfx("whoosh")
        if whoosh is None:
            return audio
        whoosh_soft = whoosh - 8  # quieter
        result = audio
        pos = PATTERN_INTERRUPT_INTERVAL * 1000
        while pos < len(audio) - 2000:
            result = result.overlay(whoosh_soft, position=int(pos))
            pos += PATTERN_INTERRUPT_INTERVAL * 1000
        return result

    # ------------------------------------------------------------------ Master

    def build(self, script: Script) -> tuple[Path, list[dict]]:
        """Full pipeline: render → mix sfx → mix music → pattern interrupts → export."""
        logger.info("Building audio for topic: %s", self.slug)

        narration, timeline = self.render_narration(script)
        mixed = self.mix_sfx(narration, timeline, script)
        mixed = self.mix_music(mixed, timeline, script)
        mixed = self.add_pattern_interrupts(mixed)

        out = self.work_dir / "final_audio.mp3"
        mixed.export(out, format="mp3", bitrate="192k")
        logger.info("Final audio: %s (%.1fs)", out, len(mixed) / 1000)
        return out, timeline
