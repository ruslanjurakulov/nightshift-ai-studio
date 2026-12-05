"""Audio adapters: ElevenLabs text-to-speech, sound effects, the voice
changer, dubbing and speech-to-text (captions).

TTS, sound effects and the voice changer are synchronous and answer with the
audio bytes, so ``submit`` finishes the job (paths and fields as in the
vendor's elevenlabs-python SDK and API reference). Dubbing is asynchronous:
``submit`` creates a dubbing project with its one language target and
``poll`` reads that target until it is ``completed`` (migration 0050).

The voice is never guessed: TTS and the voice changer need an explicit
``voice_id`` from the account's own list (CLAUDE.md ceiling — 20
alphanumerics), and a request without one is refused before any call. A dub
is made only in a language the registry entry lists (``languages``); there is
no "nearest language". Captions (0072) are one synchronous speech-to-text
call that answers with the words and their times; the adapter hands back the
words as one ``application/json`` output and the worker cleans and stores them.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict, List, Optional, Sequence

from modules import captions as caption_words
from modules import tts_languages
from modules.capabilities.base import (
    CAPTIONS,
    DUB,
    E_AUTH,
    E_BAD_REQUEST,
    E_BAD_RESPONSE,
    E_PLAN_REQUIRED,
    E_POLICY,
    E_QUOTA,
    E_RATE_LIMITED,
    E_UNAVAILABLE,
    FAILED,
    PENDING,
    SFX,
    SUCCEEDED,
    TTS,
    VOICE_CHANGE,
    AdapterError,
    CapabilityRequest,
    HttpAdapter,
    Output,
    PollResult,
    ProviderTask,
    dig,
    is_url,
    json_body,
)

VOICE_ID = re.compile(r"^[A-Za-z0-9]{20}$")
#: Sound effects: the vendor accepts 0.5–30 s.
SFX_MAX_S = 30


#: ElevenLabs' own error codes (``detail.code``, and the legacy ``detail.status`` it still sends), which decide
#: between answers the HTTP status alone confuses. The case this table exists for: an account out of characters
#: answers **401 quota_exceeded**, the same status as a wrong key, and the two need opposite fixes (top up the
#: account vs replace the key). Codes from elevenlabs.io/docs/developers/resources/errors (read 2026-11-20); the
#: legacy ones are what the voice list already meets (command-center/lib/elevenlabsVoices.ts).
_EL_AUTH = frozenset({
    "invalid_api_key", "missing_api_key", "invalid_authorization_header", "unauthorized", "sign_in_required",
    "forbidden", "insufficient_permissions", "workspace_access_denied",
    "detected_unusual_activity",  # legacy: the free tier blocked for the account, not a request problem
})
_EL_QUOTA = frozenset({"insufficient_credits", "quota_exceeded"})
#: The plan, not the balance: ElevenLabs answers a free account asking for a library voice with
#: 402 ``paid_plan_required`` — the status of an empty balance, the opposite fix (topping up a free plan does not
#: unlock library voices). Matched on the code: a 402 without one stays quota. The same words as the pipeline's
#: own table (modules/audio_mixer.ELEVENLABS_ERROR_REMEDIES).
_EL_PLAN = frozenset({"paid_plan_required", "subscription_required", "feature_not_available", "voice_access_denied"})
PLAN_MESSAGE = ("the ElevenLabs plan does not allow this voice through the API: "
                "pick a premade voice or upgrade the plan")
_EL_RATE = frozenset({"rate_limit_exceeded", "concurrent_limit_exceeded", "system_busy",
                      "too_many_concurrent_requests"})
#: The voice in the request is not one this account can speak in. The fix is the person's (pick another voice),
#: never ours: no other voice is ever tried in its place (rule 4).
_EL_VOICE = frozenset({"voice_not_found", "invalid_voice_id"})


def elevenlabs_error_code(text: str) -> str:
    """ElevenLabs' code from an error body, or "" when the body names none."""
    detail = json_body(text).get("detail")
    if not isinstance(detail, dict):
        return ""
    for field in ("code", "status"):
        value = detail.get(field)
        if isinstance(value, str) and value.strip():
            return value.strip().lower()
    return ""


class _ElevenLabs(HttpAdapter):
    key_env = ("ELEVENLABS_API_KEY",)
    base_url_env = "ELEVENLABS_BASE_URL"
    default_base_url = "https://api.elevenlabs.io"
    timeout = 180
    #: ElevenLabs' code from the last refused call ("" = none named).
    last_vendor_code = ""

    def auth_headers(self) -> Dict[str, str]:
        return {"xi-api-key": self.api_key()}

    def vendor_error_code(self, status: int, text: str) -> Optional[str]:
        code = elevenlabs_error_code(text)
        # Kept for the voice tools, which name the voice in their refusal (``_voice_refused``).
        self.last_vendor_code = code
        if code in _EL_AUTH:
            return E_AUTH
        if code in _EL_PLAN:
            return E_PLAN_REQUIRED
        if code in _EL_QUOTA:
            return E_QUOTA
        if code in _EL_RATE:
            return E_RATE_LIMITED
        if code in _EL_VOICE:
            return E_BAD_REQUEST
        return None

    def _call(self, *args, **kwargs):
        self.last_vendor_code = ""
        try:
            return super()._call(*args, **kwargs)
        except AdapterError as e:
            if e.code != E_PLAN_REQUIRED:
                raise
            # The remedy, not ElevenLabs' sentence: the person can act on "pick a premade voice".
            raise AdapterError(E_PLAN_REQUIRED, PLAN_MESSAGE, http_status=e.http_status,
                               not_accepted=e.not_accepted) from None

    def _voice_refused(self, err: AdapterError, voice_id: str) -> AdapterError:
        """``err`` again, unless ElevenLabs said the voice is unknown or not allowed: then a refusal that names the
        voice and says what to do. Only a 404 proves the call was refused outright (nothing billed); a 400
        keeps the base rule, which does not trust those."""
        code = getattr(self, "last_vendor_code", "")
        if code not in _EL_VOICE and not (err.http_status == 404 and code == ""):
            return err
        return AdapterError(
            E_BAD_REQUEST,
            f"the voice {voice_id} is not available on this ElevenLabs account ({code or 'HTTP 404'}): "
            f"pick another voice from the account's voice list",
            http_status=err.http_status,
            not_accepted=err.http_status == 404,
        )

    def _audio(self, url: str, body: dict) -> Output:
        resp = self._call("POST", url, json_body=body, params={"output_format": "mp3_44100_128"},
                          headers={"Accept": "audio/mpeg"}, what="generate", raw=True)
        data = getattr(resp, "content", b"") or b""
        if not data:
            raise AdapterError(E_BAD_RESPONSE, "empty audio in the response")
        return Output("audio/mpeg", data=data)


class ElevenLabsTTSAdapter(_ElevenLabs):
    """``POST /v1/text-to-speech/{voice_id}`` with ``model_id``."""

    key = "audio.elevenlabs_tts"
    capabilities = (TTS,)

    def problems(self, request: CapabilityRequest, entry) -> List[str]:
        out = super().problems(request, entry)
        if not VOICE_ID.fullmatch(request.voice_id or ""):
            out.append("a voice_id from the account's voice list is required")
        # Uzbek text on a model that does not speak Uzbek: refused before the vendor call,
        # never answered with another model (rule 4). This runs after the credit hold (the
        # quote is SQL), and today no job stores a language, so it only bites once the
        # film studio passes one. The refusal before the hold is
        # public.voice_language_problem (migration 0214), read from the registry's
        # tts languages; it bites once quote_film calls it (S2 owns that function).
        # Text with no language named is not judged.
        reason = tts_languages.refusal(entry.vendor_model_for(TTS), request.text_language)
        if reason:
            out.append(reason)
        return out

    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:
        self.require_key()
        if not VOICE_ID.fullmatch(request.voice_id or ""):
            raise AdapterError(E_BAD_REQUEST, "a voice_id from the account's voice list is required")
        reason = tts_languages.refusal(vendor_model, request.text_language)
        if reason:
            raise AdapterError(E_BAD_REQUEST, reason)
        try:
            out = self._audio(f"{self.base_url}/v1/text-to-speech/{request.voice_id}",
                              {"text": request.prompt, "model_id": vendor_model})
        except AdapterError as e:
            # One voice, one call: an unknown voice is the person's to replace, and no default voice is
            # ever asked for instead (rule 4, modules/audio_mixer.verify_voice).
            raise self._voice_refused(e, request.voice_id) from None
        return ProviderTask(self.key, vendor_model, None, outputs=[out])


class ElevenLabsSFXAdapter(_ElevenLabs):
    """``POST /v1/sound-generation`` with ``model_id`` and ``duration_seconds``."""

    key = "audio.elevenlabs_sfx"
    capabilities = (SFX,)

    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:
        self.require_key()
        body: dict = {"text": request.prompt.strip(), "model_id": vendor_model}
        if request.duration_s:
            if not 1 <= int(request.duration_s) <= SFX_MAX_S:
                raise AdapterError(E_BAD_REQUEST, f"duration must be 1–{SFX_MAX_S} s")
            body["duration_seconds"] = float(request.duration_s)
        out = self._audio(f"{self.base_url}/v1/sound-generation", body)
        return ProviderTask(self.key, vendor_model, None, outputs=[out])


# ── the voice tools (migration 0050) ────────────────────────────────────────

#: The recording types each tool is documented to take (the vendor's help
#: centre: "Which formats can be used as the input audio for Voice Changer?",
#: "Which file formats are supported by Dubbing?"), by the suffix the worker
#: gives its copy (modules/media_library.MEDIA_SOURCE_SUFFIX). 0050's source
#: check refuses the rest before anything is held; this is the second line.
MEDIA_MIME = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg",
    ".flac": "audio/flac", ".aac": "audio/aac", ".weba": "audio/webm",
    ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska",
}
VOICE_CHANGE_SUFFIXES = frozenset({".mp3", ".m4a", ".wav", ".ogg", ".flac", ".mp4", ".mov", ".webm", ".mkv"})
DUB_SUFFIXES = frozenset(MEDIA_MIME)
#: The largest recording sent (0050 refuses bigger sources at the price): the
#: multipart body is built in memory, so this bounds the worker's footprint.
MEDIA_MAX_BYTES = 512 * 1024 * 1024
#: Ids the vendor hands back and we put into URL paths.
VENDOR_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
#: Words in a failed dub's reason that mean "this recording", not "the service".
_INPUT_WORDS = ("transcri", "no speech", "speech", "silent", "unsupported", "language", "duration", "too long",
                "format", "decode")


def _one_recording(request: CapabilityRequest, suffixes: Sequence[str]) -> List[str]:
    out: List[str] = []
    if len(request.input_media) != 1:
        out.append("exactly one recording (audio or video) is required")
    elif Path(str(request.input_media[0])).suffix.lower() not in suffixes:
        out.append("this recording type is not accepted for this tool")
    if request.input_images:
        out.append("pictures do not apply to this tool")
    if (request.prompt or "").strip():
        out.append("a description does not apply to this tool")
    return out


def _recording(path: str):
    """(name, mime) of a recording for a multipart upload, or a typed refusal
    before any call. The name sent is the worker's copy name (``source.mp4``)
    — never the uploader's file name."""
    p = Path(str(path))
    mime = MEDIA_MIME.get(p.suffix.lower())
    if mime is None:
        raise AdapterError(E_BAD_REQUEST, "this recording type is not accepted")
    try:
        size = p.stat().st_size
    except OSError:
        raise AdapterError(E_BAD_REQUEST, "the recording could not be read") from None
    if size <= 0:
        raise AdapterError(E_BAD_REQUEST, "the recording is empty")
    if size > MEDIA_MAX_BYTES:
        raise AdapterError(E_BAD_REQUEST, "the recording is too large")
    return p.name, mime


class ElevenLabsVoiceChangerAdapter(_ElevenLabs):
    """``POST /v1/speech-to-speech/{voice_id}`` (multipart ``audio`` +
    ``model_id``; ``output_format`` in the query) — the "voice changer".
    Synchronous: the answer is the re-voiced audio."""

    key = "audio.elevenlabs_sts"
    capabilities = (VOICE_CHANGE,)

    def problems(self, request: CapabilityRequest, entry) -> List[str]:
        out = super().problems(request, entry)
        if not VOICE_ID.fullmatch(request.voice_id or ""):
            out.append("a voice_id from the account's voice list is required")
        out.extend(_one_recording(request, VOICE_CHANGE_SUFFIXES))
        return out

    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:
        self.require_key()
        if not VOICE_ID.fullmatch(request.voice_id or ""):
            raise AdapterError(E_BAD_REQUEST, "a voice_id from the account's voice list is required")
        bad = _one_recording(request, VOICE_CHANGE_SUFFIXES)
        if bad:
            raise AdapterError(E_BAD_REQUEST, "; ".join(bad))
        name, mime = _recording(request.input_media[0])
        with open(request.input_media[0], "rb") as fh:
            resp = self._call(
                "POST", f"{self.base_url}/v1/speech-to-speech/{request.voice_id}", what="generate",
                params={"output_format": "mp3_44100_128"}, headers={"Accept": "audio/mpeg"},
                files={"audio": (name, fh, mime)}, data={"model_id": vendor_model}, raw=True)
        data = getattr(resp, "content", b"") or b""
        if not data:
            raise AdapterError(E_BAD_RESPONSE, "empty audio in the response")
        return ProviderTask(self.key, vendor_model, None, outputs=[Output("audio/mpeg", data=data)])


class ElevenLabsDubbingAdapter(_ElevenLabs):
    """Dubbing projects (the current API, not the legacy ``/v1/dubbing``):

    * ``POST /v1/dubbing/project`` (multipart ``file``, ``model_id``,
      ``target_language``) — one project with its first language target. The
      vendor charges one language's dub here, which the first target consumes;
    * ``GET /v1/dubbing/project/{project_id}/language/{language_id}`` until
      ``completed``, when ``outputs.lossless_audio`` is a signed FLAC URL
      (valid one hour; it is fetched straight away and re-read on each poll).

    The task id is ``<project_id>/<language_id>``. The source language is
    left to the vendor's detection; the dub is the audio track only.
    """

    key = "audio.elevenlabs_dub"
    capabilities = (DUB,)

    def problems(self, request: CapabilityRequest, entry) -> List[str]:
        out = super().problems(request, entry)
        out.extend(_one_recording(request, DUB_SUFFIXES))
        langs = tuple(entry.raw.get("languages") or ())
        if request.target_language not in langs:
            out.append(f"{entry.id} does not dub into {request.target_language or '(no language)'}")
        if request.voice_id:
            out.append("a voice does not apply to a dub: the speakers keep their own")
        return out

    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:
        self.require_key()
        bad = _one_recording(request, DUB_SUFFIXES)
        lang = request.target_language or ""
        if not re.fullmatch(r"[a-z]{2,3}", lang):
            bad.append("a target language is required")
        if bad:
            raise AdapterError(E_BAD_REQUEST, "; ".join(bad))
        name, mime = _recording(request.input_media[0])
        with open(request.input_media[0], "rb") as fh:
            body = self._call(
                "POST", f"{self.base_url}/v1/dubbing/project", what="submit",
                files={"file": (name, fh, mime)},
                data={"model_id": vendor_model, "target_language": lang})
        project = body.get("project_id") if isinstance(body, dict) else None
        if not isinstance(project, str) or not VENDOR_ID.fullmatch(project):
            raise AdapterError(E_BAD_RESPONSE, "the dubbing project has no usable id")
        ids = body.get("language_ids") if isinstance(body.get("language_ids"), list) else []
        language = ids[0] if len(ids) == 1 else None
        if not isinstance(language, str) or not VENDOR_ID.fullmatch(language):
            # The project exists (and is charged); without the target's id the
            # result could never be read back. Fail now — the hold is released.
            raise AdapterError(E_BAD_RESPONSE, "the dubbing project did not name its language target")
        return ProviderTask(self.key, vendor_model, f"{project}/{language}")

    @staticmethod
    def _ids(task_id: Optional[str]):
        project, sep, language = str(task_id or "").partition("/")
        if not sep or not VENDOR_ID.fullmatch(project) or not VENDOR_ID.fullmatch(language):
            raise AdapterError(E_BAD_REQUEST, "not a dubbing task id")
        return project, language

    def poll(self, task: ProviderTask) -> PollResult:
        project, language = self._ids(task.task_id)
        body = self.get(f"{self.base_url}/v1/dubbing/project/{project}/language/{language}")
        if not isinstance(body, dict):
            raise AdapterError(E_BAD_RESPONSE, "poll: not an object")
        status = body.get("status")
        if status in ("queued", "processing"):
            return PollResult(PENDING, vendor_state=status)
        if status == "completed":
            url = dig(body, "outputs", "lossless_audio")
            if not isinstance(url, str) or not is_url(url):
                return PollResult(FAILED, error=AdapterError(E_BAD_RESPONSE, "the dub finished without its audio"))
            # The signed URL is fetched as is: no key goes with it.
            return PollResult(SUCCEEDED, [Output("audio/flac", url=url)])
        if status == "failed":
            reason = self.message(dig(body, "error", "error") or "the dub failed without a reason")
            low = reason.lower()
            code = (E_POLICY if any(w in low for w in ("policy", "moderat", "safety")) else
                    E_BAD_REQUEST if any(w in low for w in _INPUT_WORDS) else E_UNAVAILABLE)
            return PollResult(FAILED, error=AdapterError(code, f"dub failed: {reason}"))
        if status == "stale":
            # Only an edit makes a target stale, and nothing here edits one:
            # an output that may not match the source is not handed out.
            return PollResult(FAILED, error=AdapterError(E_BAD_RESPONSE, "the dub changed after it was made"))
        raise AdapterError(E_BAD_RESPONSE, f"poll: unknown dub status {str(status)[:40]!r}")


# ── speech-to-text, shared by captions (0072) and the voice video (0284) ─────

#: The vendor's speech-to-text endpoint (POST, multipart ``file``).
SCRIBE_PATH = "/v1/speech-to-text"


def scribe_form(vendor_model: str, language: Optional[str] = None) -> Dict[str, str]:
    """The form both Scribe callers send: word timestamps only. Speaker labels and audio-event tags are not asked for
    (only words become captions or scenes); the spoken language only when someone named one, else the vendor detects it."""
    form = {"model_id": vendor_model, "timestamps_granularity": "word", "diarize": "false", "tag_audio_events": "false"}
    if language:
        form["language_code"] = language
    return form


_VENDOR_WORD = re.compile(r"^[a-z_]{1,60}$")

#: ElevenLabs' own words for a refusal -> ours. The HTTP status alone cannot tell them apart (CLAUDE.md rule 6): a 429 is
#: "slow down" (rate / concurrency: retry) or "busy" (retry), a 401 is a wrong key or, in the legacy shape, an account out of
#: characters (``quota_exceeded``), and the two need opposite fixes.
ELEVENLABS_CODES = {
    "invalid_api_key": E_AUTH,
    "missing_api_key": E_AUTH,
    "payment_required": E_QUOTA,
    "insufficient_credits": E_QUOTA,
    "quota_exceeded": E_QUOTA,
    "paid_plan_required": E_QUOTA,
    "rate_limit_exceeded": E_RATE_LIMITED,
    "concurrent_limit_exceeded": E_RATE_LIMITED,
    "too_many_concurrent_requests": E_RATE_LIMITED,
    "system_busy": E_UNAVAILABLE,
    # Malformed requests. Whose fix that is depends on who made the file: a person's upload (captions) or the worker's own
    # copy (the voice video, which reads every bad_request as its own failure: modules/capabilities/voice_video.py).
    "invalid_audio_format": E_BAD_REQUEST,
    "request_too_large": E_BAD_REQUEST,
}


def elevenlabs_error_word(text: str) -> Optional[str]:
    """The vendor's word for a refusal: ``detail.code`` (the current shape), else the legacy ``detail.status``, else
    ``detail.type``, preferring one this module knows. Only a lower-case word is ever read: ``detail.message`` is vendor
    text and is never quoted from here."""
    try:
        body = json.loads(text or "")
    except (TypeError, ValueError):
        return None
    detail = body.get("detail") if isinstance(body, dict) else None
    if not isinstance(detail, dict):
        return None
    words = [v.strip().lower() for v in (detail.get(k) for k in ("code", "status", "type")) if isinstance(v, str)]
    words = [w for w in words if _VENDOR_WORD.match(w)]
    return next((w for w in words if w in ELEVENLABS_CODES), words[0] if words else None)


def scribe_error_code(status: int, text: str) -> Optional[str]:
    """Our error code for an ElevenLabs speech-to-text refusal by its own word, or None (then the HTTP status decides). Not
    :func:`elevenlabs_error_code`, which hands back the vendor's own word for the voice tools."""
    word = elevenlabs_error_word(text)
    return ELEVENLABS_CODES.get(word) if word else None


# ── captions (migration 0072) ───────────────────────────────────────────────

class ElevenLabsScribeAdapter(_ElevenLabs):
    """``POST /v1/speech-to-text`` (multipart ``file`` + ``model_id``, with
    ``timestamps_granularity=word``) — the vendor's speech-to-text. Synchronous:
    the answer is ``{language_code, text, words: [{text, start, end, type}]}``.

    Only words come back to the caller: no speaker labels and no audio-event
    tags are asked for (``diarize`` and ``tag_audio_events`` are sent false),
    and ``type`` other than ``word`` is dropped by
    :func:`modules.captions.words_from_vendor`. The spoken language is sent
    only when the person named one (``language_code``, an ISO 639-1 tag the
    registry entry lists); otherwise the vendor detects it and the detected
    language is stored with the track."""

    key = "audio.elevenlabs_scribe"
    capabilities = (CAPTIONS,)
    #: A 30-minute recording is transcribed in one request.
    timeout = 900

    def problems(self, request: CapabilityRequest, entry) -> List[str]:
        out = super().problems(request, entry)
        out.extend(_one_recording(request, DUB_SUFFIXES))
        if request.voice_id:
            out.append("a voice does not apply to captions")
        return out

    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:
        self.require_key()
        bad = _one_recording(request, DUB_SUFFIXES)
        lang = request.spoken_language
        if lang is not None and not re.fullmatch(r"[a-z]{2}", lang):
            bad.append("the spoken language must be a two-letter tag")
        if bad:
            raise AdapterError(E_BAD_REQUEST, "; ".join(bad))
        name, mime = _recording(request.input_media[0])
        with open(request.input_media[0], "rb") as fh:
            body = self._call("POST", f"{self.base_url}{SCRIBE_PATH}", what="transcribe",
                              files={"file": (name, fh, mime)}, data=scribe_form(vendor_model, lang))
        try:
            language, words = caption_words.words_from_vendor(body)
        except caption_words.CaptionsError as e:
            raise AdapterError(E_BAD_RESPONSE, e.message) from None
        # A recording with no speech answers with no words: the worker turns
        # that into its own "no_speech" failure (and releases the hold) — it is
        # neither a vendor fault nor a bad request.
        payload = json.dumps(caption_words.track_json(lang or language, [
            {"t": w.get("text"), "s": w.get("start"), "e": w.get("end")} for w in words]),
            ensure_ascii=False).encode("utf-8")
        return ProviderTask(self.key, vendor_model, None, outputs=[Output("application/json", data=payload)])


ADAPTERS = (ElevenLabsTTSAdapter, ElevenLabsSFXAdapter, ElevenLabsVoiceChangerAdapter, ElevenLabsDubbingAdapter,
            ElevenLabsScribeAdapter)
