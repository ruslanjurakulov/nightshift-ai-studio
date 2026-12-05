"""The capability layer's contract: one request shape, one task shape, typed errors.

Why this is separate from the pipeline's clients
------------------------------------------------
``modules/image_providers.py`` and ``modules/video_providers.py`` serve the
autonomous pipeline, where a failed generation must never break a render: they
swallow every error and return ``None`` so the section falls back to stock.
That is the right contract there and the wrong one here. In the Creative OS a
person asked for *this* model and is paying credits for it (docs/CREATIVE_OS_PLAN.md
§3.3), so an adapter must say what went wrong — an invalid key and an empty
balance are both an HTTP error, and they need opposite remedies (CLAUDE.md #6).

Every adapter therefore:

* validates a :class:`CapabilityRequest` against its registry entry before any
  paid call (:meth:`HttpAdapter.problems`);
* ``submit`` starts the (billable) job and returns a :class:`ProviderTask` whose
  ``task_id`` is persisted by the caller BEFORE polling, so a crash polls the
  paid job instead of paying again (the ``provider_tasks.py`` rule);
* ``poll`` never re-submits; ``fetch`` downloads the outputs;
* raises :class:`AdapterError` with a machine-readable ``code`` and never puts a
  key in a message, a log line, or an exception.

Synchronous vendors (the image APIs, TTS) do the work in ``submit`` and hand
back a task that is already finished, so callers treat every vendor alike.
"""

from __future__ import annotations

import base64
import json
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Mapping, Optional, Sequence
from urllib.parse import urljoin, urlparse

import requests
from urllib3 import exceptions as urllib3_exceptions
from urllib3.util import parse_url as urllib3_parse_url

# ── capabilities (the registry schema's enum mirrors this tuple) ────────────
T2I = "t2i"          # text → image
EDIT = "edit"        # image(s) + text → image
T2V = "t2v"          # text → video
I2V = "i2v"          # first-frame image (+ text) → video
TTS = "tts"          # text → speech
SFX = "sfx"          # text → sound effect
UPSCALE = "upscale"  # image → the same image, 2x / 4x the pixels (CapabilityRequest.scale)
REMOVE_BG = "remove_bg"  # image → the subject on a transparent background
VOICE_CHANGE = "voice_change"  # speech (audio / video) → the same performance in another voice
DUB = "dub"          # speech (audio / video) → the dubbed speech in a target language
#: a video → the same video at a higher resolution (0052; CapabilityRequest.upscale_target)
VIDEO_UPSCALE = "video_upscale"
DESCRIBE = "describe"  # image → text: a generation prompt for that picture (0055)
CAPTIONS = "captions"  # speech (audio / video) → the words with their times, for subtitles (0072)
#: The picture ops (0099): one library picture in, one picture out.
EXPAND = "expand"      # image → the same image extended to CapabilityRequest.aspect_ratio
RELIGHT = "relight"    # image → the same image in another light (CapabilityRequest.look, or the prompt)
ERASE = "erase"        # image → the same image without the object the prompt names (no mask)
PICTURE_OPS = (EXPAND, RELIGHT, ERASE)
#: The video ops (0100): one library video in, one video out.
VIDEO_EDIT = "video_edit"            # video + what to change (the prompt) → the changed video
VIDEO_REFRAME = "video_reframe"      # video → the same video in another shape (CapabilityRequest.aspect_ratio), uncropped
VIDEO_REMOVE_BG = "video_remove_bg"  # video → the same video without its background
VIDEO_OPS = (VIDEO_EDIT, VIDEO_REFRAME, VIDEO_REMOVE_BG)
#: Music: a track made from words (0228 put `music` in the database's lists), or scored to a library video (`video_music`: no
#: migration yet, so still registry-only).
MUSIC = "music"              # text → music, CapabilityRequest.duration_s seconds long
VIDEO_MUSIC = "video_music"  # video → music that follows it; the output is the audio alone, the video is not changed
#: Character Studio (0137, docs/CHARACTER_STUDIO.md): a video and 1..N character pictures (CapabilityRequest.input_media and
#: input_images) + words that say who becomes whom → the same scene with those people replaced. Sold through 0137's own tables,
#: never through creative_jobs, so the registry entries that list it are registry-only.
VIDEO_CHARACTER_SWAP = "video_character_swap"
CAPABILITIES = (T2I, EDIT, T2V, I2V, TTS, SFX, UPSCALE, REMOVE_BG, VOICE_CHANGE, DUB, VIDEO_UPSCALE, DESCRIBE,
                CAPTIONS, *PICTURE_OPS, *VIDEO_OPS, MUSIC, VIDEO_MUSIC, VIDEO_CHARACTER_SWAP)
#: Capabilities the DATABASE does not list yet. Migration 0100's ``model_registry_capabilities_check`` and
#: ``model_probe_runs_capability_check`` are closed lists, and ``sync_model_registry`` is one statement: a single row with
#: a capability outside them would fail the sync of EVERY model. So an entry that lists one of these is REGISTRY-ONLY: it
#: is left out of the sync (``model_registry.sync_rows``), no probe of it is run (it could not be recorded), and with no
#: row in the database nothing can price, sell or start a job on it. tests/test_sonilo.py compares this set with the
#: migrations, so the migration that teaches the database a capability is also the change that takes it out of here.
#: A character swap is not a creative job at all (0137 prices, holds and runs it in its own tables), so it stays here for good:
#: the creative system must never be able to sell it.
#: ``music`` left this set once 0228 was confirmed live. A synced row starts ``hidden`` (0035's default; the sync never writes
#: availability). The terms gate is NOT a hard barrier: since 0227 the owner clears it in the app (owner_accept_model_terms), and a
#: named probe verifies the row. What the database still enforces after that is the credit price (an unpriced quote is refused),
#: plus, for Lyria, 0142's countries CHECK (it carries blocked_countries) and its models_audio:premium entitlement. The
#: vocal-activity check (Lyria), Sonilo's written answer on its terms and the owner's legal sign-off are process preconditions that
#: no code enforces, so no credit price may be written for a music model before them (tests/security/test_sec_music_synced_dark.py).
REGISTRY_ONLY_CAPABILITIES = frozenset({VIDEO_MUSIC, VIDEO_CHARACTER_SWAP})
OUTPUT_OF = {T2I: "image", EDIT: "image", T2V: "video", I2V: "video", TTS: "audio", SFX: "audio",
             UPSCALE: "image", REMOVE_BG: "image", VOICE_CHANGE: "audio", DUB: "audio",
             VIDEO_UPSCALE: "video", DESCRIBE: "text", CAPTIONS: "text",
             EXPAND: "image", RELIGHT: "image", ERASE: "image",
             VIDEO_EDIT: "video", VIDEO_REFRAME: "video", VIDEO_REMOVE_BG: "video",
             MUSIC: "audio", VIDEO_MUSIC: "audio", VIDEO_CHARACTER_SWAP: "video"}
#: Capabilities whose input is an image (CapabilityRequest.input_images).
#: A character swap takes pictures too (the characters), beside its video.
IMAGE_INPUT = frozenset({EDIT, I2V, UPSCALE, REMOVE_BG, DESCRIBE, *PICTURE_OPS, VIDEO_CHARACTER_SWAP})
#: The lights a relight can be asked for by name (0099's allow-list; a model
#: lists the ones it was proven for in ``relight_looks``).
RELIGHT_LOOKS = ("soft", "warm", "cool", "golden_hour", "dramatic", "studio")
#: The shapes an expand can extend a picture to (0099's allow-list; a model
#: lists the ones it was proven for in ``aspect_ratios_by_capability.expand``).
EXPAND_ASPECTS = ("16:9", "9:16", "1:1", "4:3", "3:4")
#: Capabilities whose output is text kept on the job row, never a file in the
#: library (0055's CHECK refuses assets on such a job).
TEXT_OUTPUT = frozenset({DESCRIBE, CAPTIONS})
#: The languages a description is written in (0055's allow-list).
DESCRIBE_LANGUAGES = ("en", "ru", "uz")
#: The render quality an image model that bills by it is asked for (0060).
#: Without the field OpenAI renders at its own default and bills accordingly —
#: the reason this exists. The worker has NO default of its own: the database
#: writes the tier it priced into the job's params, and exactly that is sent.
IMAGE_QUALITIES = ("low", "medium", "high")
#: The capabilities a quality tier applies to.
QUALITY_CAPABILITIES = frozenset({T2I, EDIT})
#: The capabilities a video's resolution and soundtrack apply to (0070).
VIDEO_VARIANT_CAPABILITIES = frozenset({T2V, I2V})
#: Capabilities whose input is a recording — audio or video with speech
#: (CapabilityRequest.input_media, migration 0050). Never mixed with images.
#: Captions (0072) start from one too: the recording is the whole input.
MEDIA_INPUT = frozenset({VOICE_CHANGE, DUB, CAPTIONS})
#: Capabilities whose input is a video file (0052) — also carried in
#: CapabilityRequest.input_media, never as a picture, never with speech rules.
VIDEO_INPUT = frozenset({VIDEO_UPSCALE, *VIDEO_OPS, VIDEO_MUSIC, VIDEO_CHARACTER_SWAP})
#: Everything that starts from a media file rather than a picture.
FILE_INPUT = MEDIA_INPUT | VIDEO_INPUT
#: Capabilities where the prompt is optional (i2v, upscale) or absent
#: (remove_bg, the voice tools and the video upscale: the file is the whole input).
#: describe sends no prompt of the person's: the adapter writes the request.
#: expand and relight (0099) are asked by a shape / a look: their words are optional.
#: A soundtrack for a video (video_music) is scored to the picture; words only steer it.
PROMPT_OPTIONAL = frozenset({I2V, UPSCALE, REMOVE_BG, VOICE_CHANGE, DUB, VIDEO_UPSCALE, DESCRIBE, CAPTIONS,
                             EXPAND, RELIGHT, VIDEO_REFRAME, VIDEO_REMOVE_BG, VIDEO_MUSIC})

# ── task states ──────────────────────────────────────────────────────────────
PENDING = "pending"
SUCCEEDED = "succeeded"
FAILED = "failed"

# ── error codes (stable: they reach job rows, probe rows and the UI's remedy) ─
# The five a person acts on differently are auth / quota / policy /
# unavailable / bad_request; the rest sharpen the remedy for an operator.
E_NOT_CONFIGURED = "not_configured"   # no key on this worker        → operator adds the key
E_AUTH = "auth"                       # key rejected                  → operator replaces the key
E_QUOTA = "quota"                     # vendor balance / plan empty   → operator tops up the vendor
E_RATE_LIMITED = "rate_limited"       # slow down                     → retry later, same task
E_BAD_REQUEST = "bad_request"         # the request itself is wrong   → user changes the input
E_POLICY = "policy"                   # vendor safety refusal         → user changes the prompt
E_NOT_FOUND = "not_found"             # model / task id unknown       → registry entry is stale
E_UNAVAILABLE = "unavailable"         # vendor 5xx, outage, network   → retry later, same task
E_BAD_RESPONSE = "bad_response"       # 2xx we do not understand      → adapter needs a fix
#: The vendor account's PLAN does not allow this (a library voice on a free ElevenLabs plan): not an empty balance —
#: topping up the same plan changes nothing — and not a wrong key. The person picks what the plan allows, or the
#: operator changes the plan. Never retried, never failed over. Migration 0190 lets the probe log record it.
E_PLAN_REQUIRED = "plan_required"
#: The vendor refused an option the adapter sends through one of its tools (a 400 naming ``param: "tools"``): the
#: request is a bad request for THIS model, but the fix is the adapter's or the option's, not the prompt's. Never retried
#: without the tool (that would quietly deliver something other than what was asked). Migration 0143.
E_VENDOR_TOOL_UNSUPPORTED = "vendor_tool_unsupported"
ERROR_CODES = (E_NOT_CONFIGURED, E_AUTH, E_QUOTA, E_RATE_LIMITED, E_BAD_REQUEST, E_POLICY,
               E_NOT_FOUND, E_UNAVAILABLE, E_BAD_RESPONSE, E_VENDOR_TOOL_UNSUPPORTED, E_PLAN_REQUIRED)
#: Codes worth retrying later with the SAME task / request. Never auth, quota,
#: policy or a bad request — retrying those only spends or fails again.
RETRYABLE = frozenset({E_RATE_LIMITED, E_UNAVAILABLE})

#: LAST RESORT, for a vendor answer that carries no structured safety verdict (each adapter maps its vendor's own codes, statuses
#: and finish reasons first). Conservative on purpose, because since 0280 a 'policy' pauses an organization: a safety word only
#: NEXT TO what it is about ("sensitive content", "content policy", "safety system"), whole words, so a validation message about an
#: "inappropriate value", a "prohibited parameter", an "unsafe URL", a field named moderation or safety_identifier, a "privacy
#: policy" or a "firewall policy" is not one. No cancel words: a real refusal that also says "no credits were charged" or "your
#: account may be suspended" is still one. A vendor that words its refusal otherwise is not counted (the safe direction).
_SAFETY_WORDS = re.compile(
    r"\b(?:(?:sensitive|unsafe|inappropriate|prohibited|harmful|explicit|adult|nsfw) content"
    # Joined by a space or a hyphen only: content_filter / content_moderation are field names, not a refusal (round 4).
    r"|content[ -]?(?:polic(?:y|ies)|moderation|filter|safety|violation)(?! (?:levels?|settings?|thresholds?|parameters?)\b)"
    r"|safety (?:systems?|filters?|reviews?|checks?|polic(?:y|ies)|guidelines?)(?! (?:levels?|settings?|thresholds?|parameters?)\b)"
    r"|moderation (?:systems?|filters?)|flagged by (?:our |the )?moderation|blocked by (?:our |the )?moderation"
    r"|(?:usage|acceptable use) polic(?:y|ies) violation"
    # nsfw only with what it is about: a parameter called nsfw is not a refusal.
    r"|flagged as nsfw|nsfw (?:images?|outputs?|videos?|material|moderation|filters?|checks?|classifier))\b")
#: The safety machinery itself failing, or a setting of it refused: an outage or a request shape, never the vendor's verdict on the
#: content ("safety check service unavailable", "content filter error: upstream timeout", "invalid content filter parameter").
_FILTER_FAULT = re.compile(
    r"\b(?:time[ -]?outs?|timed out|unavailable|upstream|internal error|service error"
    r"|(?:filter|check|detection|moderation|classifier|service) (?:error|failure|crashed)"
    r"|invalid (?:\w+ ){0,3}(?:parameters?|values?|settings?|fields?))\b")
#: A vendor's structured code for a safety refusal (OpenAI's moderation_blocked / content_policy_violation, and the like).
_SAFETY_CODES = frozenset({"moderation_blocked", "content_policy_violation", "content_filter", "content_filtered",
                           "content_moderated", "content_moderation", "safety_violation", "policy_violation", "prohibited_content",
                           "nsfw_content"})
_QUOTA_WORDS = ("insufficient", "balance", "quota", "credit", "billing", "exceeded your", "payment",
                "arrear")
#: An empty vendor balance some vendors answer with a plain 400 (Recraft: {"code": "not_enough_credits"}, probe run of
#: 2026-11-20). Narrower than _QUOTA_WORDS on purpose: on a 400, "credit" or "balance" alone can be a parameter's name, and
#: an input error read as "top up the vendor" would send the operator to the wrong fix (CLAUDE.md #6).
_EMPTY_BALANCE_PHRASES = ("not_enough_credits", "not enough credits", "insufficient_credits", "insufficient credits",
                          "insufficient credit", "insufficient_balance", "insufficient balance", "insufficient funds",
                          "insufficient_quota", "out of credits", "no credits left", "credit balance is too low",
                          "balance is not enough", "please top up", "payment required", "account is in arrears")


#: HTTP answers that PROVE the vendor refused the call outright (it did not
#: take the request, so nothing is billed): a rejected key, an empty balance,
#: an unknown model, slow down. Never a 5xx (a 502 / 504 from a gateway can
#: stand in front of a vendor that already accepted and is billing the task).
REFUSED_OUTRIGHT = frozenset({401, 402, 403, 404, 429})
_REFUSED_CODES = frozenset({E_AUTH, E_QUOTA, E_RATE_LIMITED, E_NOT_FOUND, E_PLAN_REQUIRED})


class AdapterError(Exception):
    """A typed failure. ``message`` is safe to store and show: adapters build it
    from status codes and scrubbed vendor text only.

    ``not_accepted`` is True only when the failure PROVES the vendor did not
    take the request: it never left this process (no key, no connection could
    be opened) or the vendor refused it outright (``REFUSED_OUTRIGHT``). Every
    other failure — a read timeout, a connection dropped after the request was
    sent, any 5xx, an answer we could not read — leaves it False: the vendor
    may have accepted, and be billing, a task we never heard of (BR-L-019)."""

    def __init__(self, code: str, message: str = "", *, http_status: Optional[int] = None,
                 not_accepted: bool = False):
        self.code = code if code in ERROR_CODES else E_UNAVAILABLE
        self.message = (message or self.code)[:500]
        self.http_status = http_status
        self.not_accepted = bool(not_accepted)
        super().__init__(f"{self.code}: {self.message}")

    @property
    def retryable(self) -> bool:
        return self.code in RETRYABLE


def never_sent(exc: BaseException) -> bool:
    """True only when ``requests`` failed before the request could leave this
    process: the connection was never opened (a connect timeout, a refused
    connection, a name that does not resolve). A read timeout, a reset after
    sending, a TLS or proxy failure and anything else is False: the request may
    have reached the vendor."""
    if isinstance(exc, (requests.exceptions.SSLError, requests.exceptions.ProxyError)):
        return False
    if isinstance(exc, requests.exceptions.ConnectTimeout):
        return True
    if type(exc) is requests.exceptions.ConnectionError:
        inner = exc.args[0] if exc.args else None
        if isinstance(inner, urllib3_exceptions.MaxRetryError):
            inner = inner.reason
        return isinstance(inner, urllib3_exceptions.NewConnectionError)
    return False


def refused_outright(status: int, code: str) -> bool:
    """A vendor answer that proves the call was refused, not taken. Only the statuses in REFUSED_OUTRIGHT: a 400 that reads as
    an empty balance gets the right remedy (quota) but does not, by its text alone, prove no task exists (BR-L-019)."""
    return status in REFUSED_OUTRIGHT and code in _REFUSED_CODES


#: Google's generateContent reasons that ARE its safety filter (promptFeedback.blockReason, candidates[].finishReason). Every other
#: reason (MAX_TOKENS, OTHER, IMAGE_OTHER, NO_IMAGE, RECITATION, MALFORMED_FUNCTION_CALL, ...) is Google not finishing, never the
#: customer's prompt refused, and since 0280 a 'policy' pauses an organization: it is bad_response.
GOOGLE_SAFETY_REASONS = frozenset({"SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT"})


def google_no_output_error(reason: object, what: str, message) -> "AdapterError":
    """The error for a generateContent answer that carried no output: 'policy' for a safety reason, bad_response otherwise."""
    r = str(reason or "").strip().upper()
    if r in GOOGLE_SAFETY_REASONS:
        return AdapterError(E_POLICY, f"no {what}: {message(reason)}")
    if r and r != "STOP":
        return AdapterError(E_BAD_RESPONSE, f"no {what}: Google stopped with {message(reason)}, not a safety refusal")
    return AdapterError(E_BAD_RESPONSE, f"no {what} in the response")


def safety_refusal_text(message: object) -> bool:
    """Whether a vendor's MESSAGE (not its whole body) reads as its safety filter refusing the content: the last-resort rule above,
    for an adapter whose vendor gives no structured verdict for that failure."""
    low = str(message or "").lower()
    return bool(_SAFETY_WORDS.search(low)) and not _FILTER_FAULT.search(low)


def _error_code_and_message(text: str):
    """A 4xx body's structured codes and the vendor's own message, or (empty, the text) when it is not JSON. The message only:
    a parameter name (``param``), a validation location (``loc``) and an echo of our request (``input``) are never read."""
    data = json_body(text)
    if not data:
        return frozenset(), text or ""
    err = data.get("error") if isinstance(data.get("error"), dict) else data
    codes = {str(err.get(k) or "").lower() for k in ("code", "type") if isinstance(err.get(k), str)}
    message = err.get("message") if isinstance(err.get("message"), str) else ""
    if not message and isinstance(data.get("error"), str):
        message = data["error"]
    detail = data.get("detail")
    if not message and isinstance(detail, str):
        message = detail
    elif not message and isinstance(detail, list):
        message = " ".join(str(d.get("msg") or "") for d in detail if isinstance(d, dict))
    return frozenset(c for c in codes if c), message


def classify_http(status: int, text: str = "") -> str:
    """The error code for a non-2xx vendor answer. The body decides between
    look-alikes: 429 is an empty balance on some vendors and rate limiting on
    others, 403 is sometimes billing, and 400 is sometimes a safety refusal."""
    low = (text or "").lower()
    if status in (401, 403):
        return E_QUOTA if status == 403 and any(w in low for w in _QUOTA_WORDS) else E_AUTH
    if status == 402:
        return E_QUOTA
    if status == 429:
        return E_QUOTA if any(w in low for w in _QUOTA_WORDS) else E_RATE_LIMITED
    if status == 404:
        return E_NOT_FOUND
    # 408 Request Timeout and 425 Too Early describe the transport (a slow upload of ours, an early replay), never the customer's
    # prompt or input: worth another try, and never bad_request, which a refusal count would hold against the customer (0280).
    if status in (408, 425):
        return E_UNAVAILABLE
    if 400 <= status < 500:
        if any(p in low for p in _EMPTY_BALANCE_PHRASES):
            return E_QUOTA
        # The vendor's own code first; then its MESSAGE, word by word (0280 counts 'policy' against the customer).
        codes, message = _error_code_and_message(text)
        if codes & _SAFETY_CODES or safety_refusal_text(message):
            return E_POLICY
        return E_BAD_REQUEST
    return E_UNAVAILABLE


#: A refused download's body that names OUR key (Google: API_KEY_INVALID, "API key not valid", "API key expired").
_KEY_REFUSED = re.compile(r"api[ _-]?key|unauthenticated|invalid[ _-]credentials", re.IGNORECASE)


def download_code(status: int, authenticated: bool = False, text: str = "") -> str:
    """The code for a refused DOWNLOAD of a result. A result link is a signed URL: its 4xx means the link expired or is gone (an
    expired signature answers 400 on some stores), never that our key is wrong or that the customer's request was bad. The vendor
    already made the file, so this is our fetch failing: never ``auth``, ``bad_request`` or ``policy``. Overload and server errors
    are worth another try with the same task. safe_fetch's downloader reads the same rule.

    ``authenticated``: OUR key went with the request (a vendor whose file endpoint takes the API key, e.g. a Google file URI). Then
    a 401, or a 400 / 403 whose body names the key (Google: API_KEY_INVALID), is that key refused: ``auth``, whose remedy is the
    operator's (replace the key). A bare 400 / 403 there is still the file gone or expired, ``not_found``."""
    # Google answers an invalid key with HTTP 400 INVALID_ARGUMENT / API_KEY_INVALID ("API key not valid"): 400 too (round 4).
    if authenticated and (status == 401 or (status in (400, 403) and _KEY_REFUSED.search(text or ""))):
        return E_AUTH
    if status in (408, 425, 429) or status >= 500:
        return E_UNAVAILABLE
    return E_NOT_FOUND


def _body_text(resp) -> str:
    """At most 2 KB of a refused download's body, for download_code; never raises (a body that cannot be read is no body)."""
    try:
        return str(getattr(resp, "text", "") or "")[:2048]
    except Exception:  # noqa: BLE001 - a broken stream is read as no body, the status still decides
        return ""


# Token shapes that must never survive into stored text even when we do not
# know the value (the same shapes tools/queue_worker.py scrubs; duplicated
# because a module must not import the worker's CLI).
_TOKEN_PATTERNS = (
    re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),  # JWT
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}"),
    # A vendor that MASKS a rejected key ("Incorrect API key provided: sk-proj-****...ZQ7w", OpenAI's 401) still shows a fragment of it:
    # fewer than 12 key characters in a row, so the pattern above misses it, and it would land on a job row members can read (BR-LLM-001).
    re.compile(r"\bsk-[A-Za-z0-9_-]*\*{3,}[A-Za-z0-9_.*-]*"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"),                                      # Google API key
)
REDACTED = "[redacted]"
_SECRET_NAME = re.compile(r"(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE|DSN)", re.IGNORECASE)


def env_secrets(env: Mapping[str, str]) -> List[str]:
    """Every value of a secret-named env var (8+ characters). An adapter
    scrubs all of them, not only its own key: the worker env holds every
    vendor's key, and a message must not carry any of them."""
    return [v.strip() for k, v in env.items()
            if v and _SECRET_NAME.search(k) and len(str(v).strip()) >= 8]


def scrub(text: str, secrets: Iterable[str]) -> str:
    """``text`` with every known secret value and every token-shaped string
    removed. A vendor can echo a key back in an error body."""
    out = text or ""
    for s in sorted((s for s in secrets if s and len(s) >= 4), key=len, reverse=True):
        out = out.replace(s, REDACTED)
    for pat in _TOKEN_PATTERNS:
        out = pat.sub(REDACTED, out)
    return out


@dataclass(frozen=True)
class CapabilityRequest:
    """What a caller wants, in registry terms (never vendor field names)."""
    capability: str
    prompt: str = ""
    negative_prompt: str = ""
    aspect_ratio: Optional[str] = None      # "16:9"
    resolution: Optional[str] = None        # "720p" / "4k" (video)
    image_size: Optional[str] = None        # "512" / "1K" / "2K" / "4K" (Gemini image)
    #: Render quality of an image model that bills by it (t2i / edit; 0060):
    #: one of IMAGE_QUALITIES, which the model's ``qualities`` must list. None
    #: = not sent (a model without tiers takes no such field).
    quality: Optional[str] = None
    duration_s: Optional[int] = None
    #: An opaque, stable per-end-user id (a hash, never an email) that vendors
    #: ask aggregators to send so abuse is traced to one user, not our account.
    end_user: Optional[str] = None
    voice_id: Optional[str] = None          # TTS
    #: The language the text is written in (``tts`` only): a name or a tag
    #: ("Uzbek", "uz"). None = not said, and nothing is refused for it. A model
    #: whose docs do not list that language is refused (modules/tts_languages.py).
    text_language: Optional[str] = None
    #: Ask a video model for a soundtrack; None = do not send the vendor flag
    #: at all (a model without audio may reject the field).
    audio: Optional[bool] = None
    #: First-frame / reference images: local paths (sent inline where the
    #: vendor accepts data) or https URLs (for vendors that only fetch URLs).
    input_images: Sequence[str] = ()
    #: Upscale factor (2 or 4); only for ``upscale``.
    scale: Optional[int] = None
    #: The recording a voice tool starts from (0050): local paths the worker
    #: copied from the media library, never a URL from a job row.
    input_media: Sequence[str] = ()
    #: The language a dub is made in (``dub`` only): a base BCP-47 tag the
    #: registry entry lists in ``languages``.
    target_language: Optional[str] = None
    #: The picture the clip must END on (``i2v`` only, 0052): a local path
    #: the worker copied from the library, never a URL from a job row. Only
    #: for a registry entry with ``end_frame``; the first frame stays
    #: ``input_images[0]``.
    end_image: Optional[str] = None
    #: The output resolution of a ``video_upscale`` (0052): one of the
    #: entry's ``upscale_targets`` — the vendor takes a target, not a factor.
    upscale_target: Optional[str] = None
    #: The language a description is written in (``describe`` only, 0055):
    #: one of DESCRIBE_LANGUAGES; None = English.
    output_language: Optional[str] = None
    #: The language spoken in the recording (``captions`` only, 0072): one of
    #: the entry's ``languages``; None = the provider detects it.
    spoken_language: Optional[str] = None
    #: The light a ``relight`` is asked for by name (0099): one of RELIGHT_LOOKS,
    #: which the entry's ``relight_looks`` must list. None = the prompt names it.
    look: Optional[str] = None


@dataclass
class Output:
    """One produced file: bytes already in hand, or a URL to fetch now (vendor
    URLs expire in minutes, so ``fetch`` runs straight after success)."""
    mime: str
    data: Optional[bytes] = field(default=None, repr=False)
    url: Optional[str] = None
    #: Extra headers the download needs (Google's file URIs need the key).
    #: Held in memory only; never serialised, never repr'd, and dropped on any
    #: redirect (see :meth:`HttpAdapter._download`).
    url_headers: Dict[str, str] = field(default_factory=dict, repr=False)


@dataclass
class ProviderTask:
    """A submitted job. ``to_dict`` is what a job row stores: no key, no prompt."""
    adapter: str
    vendor_model: str
    task_id: Optional[str]
    submitted_at: float = field(default_factory=time.time)
    #: Set by synchronous adapters: the job finished inside submit().
    outputs: List[Output] = field(default_factory=list, repr=False)

    def to_dict(self) -> dict:
        return {"adapter": self.adapter, "vendor_model": self.vendor_model,
                "task_id": self.task_id, "submitted_at": self.submitted_at}


@dataclass
class PollResult:
    state: str                                # PENDING | SUCCEEDED | FAILED
    outputs: List[Output] = field(default_factory=list)
    error: Optional[AdapterError] = None
    progress: Optional[float] = None          # a PERCENT (0-100), only when the vendor reports one; None = not known
    #: The vendor's own status word for a task still in flight ("queued", "running", ...), as it sent it: the worker keeps
    #: it only when it is one short lowercase word (modules/creative_worker.vendor_word), so no free text travels.
    vendor_state: Optional[str] = None


_EXT = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp",
        "video/mp4": ".mp4", "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/flac": ".flac",
        "text/plain": ".txt", "application/json": ".json"}


def image_mime(path: str) -> str:
    suffix = Path(str(path)).suffix.lower()
    return {".png": "image/png", ".webp": "image/webp"}.get(suffix, "image/jpeg")


def image_b64(path: str) -> str:
    return base64.b64encode(Path(path).read_bytes()).decode("ascii")


def image_data_uri(path: str) -> str:
    """A local image as a data URI (vendors that accept inline images)."""
    return f"data:{image_mime(path)};base64,{image_b64(path)}"


def is_url(value: str) -> bool:
    return str(value).startswith("https://")


def host_of(url: str) -> str:
    try:
        return (urlparse(str(url)).hostname or "").lower()
    except ValueError:
        return ""


def host_is(url: str, domain: str) -> bool:
    """``url`` is https and the host a client will CONNECT to is ``domain`` or a subdomain of it. A substring test would accept
    ``https://evil.example/x.bfl.ai/``; ``urlparse`` reads ``https://evil.example\\@api.host/x`` as host ``api.host`` while ``requests``
    (urllib3) connects to ``evil.example``, so the host is read the way urllib3 reads it, and a URL with a backslash, an ``@``, white
    space or control characters, credentials, or a port other than 443 is refused outright: a key must never be sent on its say-so."""
    s = str(url)
    if not s.startswith("https://") or any(c in s for c in "\\@") or any(c.isspace() or ord(c) < 0x21 or ord(c) > 0x7e for c in s):
        return False
    try:
        parts = urllib3_parse_url(s)
    except Exception:    # LocationParseError and friends: not a URL we can vouch for
        return False
    host = (parts.host or "").lower()
    if parts.auth or parts.port not in (None, 443) or not host:
        return False
    return host == domain or host.endswith("." + domain)


class HttpAdapter:
    """Shared plumbing: keys from env, JSON calls that raise typed errors, and
    downloads. Subclasses set ``key``, ``key_env`` and ``default_base_url``."""

    key = ""                               # registry "adapter" value
    key_env: Sequence[str] = ()            # first non-empty env var wins
    base_url_env = ""
    default_base_url = ""
    #: Registry capabilities this adapter can serve at all.
    capabilities: Sequence[str] = ()
    #: Capabilities for which pictures beyond the job's own source are sent
    #: to the vendor as style / subject references (0048: a style kit's and
    #: @characters' pictures). Off unless the vendor call is documented to
    #: take several images for that capability: an adapter that would drop
    #: them, or read them as a first frame, must never receive them.
    reference_capabilities: Sequence[str] = ()
    #: Capabilities for which this adapter sends ``CapabilityRequest.end_image``
    #: as the clip's last frame (0052). An adapter that would drop it — and
    #: so deliver a clip that does not end where the person asked — never
    #: receives one: the registry refuses ``end_frame`` on any other adapter.
    end_frame_capabilities: Sequence[str] = ()
    #: Capabilities for which this adapter sends ``CapabilityRequest.quality``
    #: (0060). An adapter that would drop it would bill the vendor's own
    #: default tier under a price quoted for another: the registry refuses
    #: ``qualities`` on any other adapter, and a request naming one is refused.
    quality_capabilities: Sequence[str] = ()
    #: Capabilities for which this adapter sends ``CapabilityRequest.audio``
    #: as the vendor's own sound flag (0070). Left unsent the vendor decides
    #: (and bills) for itself: the registry refuses a model priced by audio on
    #: any other adapter, and a request naming audio is refused.
    audio_capabilities: Sequence[str] = ()
    #: Capabilities for which this adapter always sends a resolution — the
    #: request's, else the one the registry pins (``default_resolution``, 0070).
    resolution_capabilities: Sequence[str] = ()
    #: True only when ``submit`` puts ``CapabilityRequest.negative_prompt`` in the vendor's request. A registry entry says the same in
    #: ``takes_negative_prompt`` (the registry refuses any other pairing), and migration 0218 refuses a negative prompt, before any hold,
    #: for every model that does not: one an adapter dropped was paid for and never used (CLAUDE.md #4).
    TAKES_NEGATIVE_PROMPT = False
    timeout = 60
    #: False = a 3xx from the API host is an error, never followed: the request carries the key in a header,
    #: and a redirect would send it to wherever the answer points (requests drops only ``Authorization``).
    follow_redirects = True

    def __init__(self, *, env: Optional[Mapping[str, str]] = None, session=None):
        self._env = env if env is not None else os.environ
        self.session = session if session is not None else requests.Session()
        #: Calls that may have reached the vendor (``_call``); the creative bridge
        #: resets it before a submit.
        self.calls_sent = 0
        override = (self._env.get(self.base_url_env, "") if self.base_url_env else "").strip()
        # An override that is not https would send the key in clear text.
        self.base_url = (override if override.startswith("https://") else self.default_base_url).rstrip("/")

    # -- configuration --------------------------------------------------------
    def api_key(self) -> str:
        for name in self.key_env:
            v = (self._env.get(name) or "").strip()
            if v:
                return v
        return ""

    def configured(self) -> bool:
        return bool(self.api_key())

    def secrets(self) -> List[str]:
        """Every value this adapter must never let into a message: its own
        key(s), however short, and every secret-named value in the env."""
        own = [v for v in ((self._env.get(n) or "").strip() for n in self.key_env) if v]
        return own + env_secrets(self._env)

    def auth_headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {self.api_key()}"}

    def require_key(self) -> None:
        if not self.configured():
            # Before any call: nothing reached the vendor.
            raise AdapterError(E_NOT_CONFIGURED,
                               f"no API key on this worker (set {' or '.join(self.key_env)})",
                               not_accepted=True)

    # -- request validation ---------------------------------------------------
    def problems(self, request: CapabilityRequest, entry) -> List[str]:
        """Why this request cannot be served by ``entry`` — empty when it can.
        Pure: reads the registry entry, calls nothing."""
        out: List[str] = []
        if request.capability not in self.capabilities:
            out.append(f"adapter {self.key} cannot do {request.capability}")
        if request.end_image and request.capability not in self.end_frame_capabilities:
            out.append(f"adapter {self.key} cannot end a clip on a chosen frame")
        if request.quality and request.capability not in self.quality_capabilities:
            out.append(f"adapter {self.key} does not send a quality")
        if request.audio is not None and request.capability not in self.audio_capabilities:
            out.append(f"adapter {self.key} does not send an audio flag")
        out.extend(entry.problems(request))
        return out

    # -- HTTP -------------------------------------------------------------------
    def _call(self, method: str, url: str, *, what: str, json_body=None, params=None,
              headers=None, files=None, data=None, timeout: Optional[int] = None,
              raw: bool = False, ok_statuses: Sequence[int] = (), billable: bool = True):
        h = dict(self.auth_headers())
        if headers:
            h.update(headers)
        # Every call that may reach the vendor is counted (``calls_sent``): the
        # creative bridge trusts a failure's proof only for a submit's first call.
        # ``billable=False`` is an adapter's statement that THIS call cannot start anything that bills (Pika's picture upload and
        # its delete, both documented as never charged): it is not counted, so the paid call that follows is still a first call.
        if billable:
            self.calls_sent = getattr(self, "calls_sent", 0) + 1
        extra = {} if self.follow_redirects else {"allow_redirects": False}
        try:
            resp = self.session.request(method, url, json=json_body, params=params, headers=h,
                                        files=files, data=data, timeout=timeout or self.timeout, **extra)
        except requests.RequestException as e:
            # Only the exception's class: its text can carry the request.
            raise AdapterError(E_UNAVAILABLE, f"{what}: {type(e).__name__}", not_accepted=never_sent(e)) from None
        status = getattr(resp, "status_code", 200)
        # ``ok_statuses``: statuses the CALLER reads itself (BFL answers a failed task as HTTP 503 with a
        # normal JSON body). The caller must then look at the body and raise for a real outage itself.
        if status >= 300 and status not in ok_statuses:
            text = scrub(getattr(resp, "text", "") or "", self.secrets())
            code = self.vendor_error_code(status, text) or classify_http(status, text)
            raise AdapterError(code, f"{what}: HTTP {status} {text[:300]}", http_status=status,
                               not_accepted=refused_outright(status, code))
        if raw:
            return resp
        try:
            return resp.json()
        except (ValueError, json.JSONDecodeError):
            raise AdapterError(E_BAD_RESPONSE, f"{what}: response is not JSON") from None

    def vendor_error_code(self, status: int, text: str) -> Optional[str]:
        """A vendor's own error vocabulary, when it has one that is sharper
        than the HTTP status (override per adapter). None = use the status."""
        return None

    def message(self, text) -> str:
        """Vendor text made safe to store."""
        return scrub(str(text or ""), self.secrets())[:300]

    def post(self, url: str, body: dict, *, what: str = "submit", **kw):
        return self._call("POST", url, json_body=body, what=what, **kw)

    def get(self, url: str, *, what: str = "poll", **kw):
        return self._call("GET", url, what=what, **kw)

    # -- the adapter protocol -----------------------------------------------------
    def submit(self, request: CapabilityRequest, vendor_model: str) -> ProviderTask:  # pragma: no cover
        raise NotImplementedError

    def poll(self, task: ProviderTask) -> PollResult:
        """Default for synchronous adapters: submit already produced the outputs."""
        if task.outputs:
            return PollResult(SUCCEEDED, list(task.outputs))
        raise AdapterError(E_NOT_FOUND, "a synchronous task has nothing to poll")

    def fetch(self, result: PollResult, out_dir, stem: str = "output") -> List[Path]:
        """Write every output under ``out_dir``; returns the files. Raises on a
        failed download (the job stays resumable: the vendor already has it)."""
        out_dir = Path(out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        paths: List[Path] = []
        for i, item in enumerate(result.outputs):
            dest = out_dir / f"{stem}_{i}{_EXT.get(item.mime, '.bin')}"
            if item.data is not None:
                dest.write_bytes(item.data)
            elif item.url:
                if not is_url(item.url):
                    raise AdapterError(E_BAD_RESPONSE, "output URL is not https")
                self._download(item.url, dest, item.url_headers)
            else:
                raise AdapterError(E_BAD_RESPONSE, "output has neither data nor url")
            if not dest.exists() or dest.stat().st_size == 0:
                raise AdapterError(E_BAD_RESPONSE, "downloaded file is empty")
            paths.append(dest)
        return paths

    def _download(self, url: str, dest: Path, headers: Optional[Dict[str, str]] = None,
                  _hops: int = 0) -> None:
        # Redirects are followed by hand: requests drops only ``Authorization``
        # on a cross-host redirect, so a key in any other header (Google's
        # x-goog-api-key) would ride along to wherever the vendor points us.
        # The key goes to the first URL only; every hop after it gets none.
        try:
            with self.session.get(url, stream=True, timeout=max(self.timeout, 120),
                                  headers=headers or None, allow_redirects=False) as resp:
                status = getattr(resp, "status_code", 200)
                if status in (301, 302, 303, 307, 308):
                    location = (getattr(resp, "headers", {}) or {}).get("Location") or ""
                    nxt = urljoin(url, location)
                    if not is_url(nxt) or _hops >= 5:
                        raise AdapterError(E_BAD_RESPONSE, "download: unsafe or looping redirect")
                    self._download(nxt, dest, None, _hops + 1)
                    return
                if status >= 300:
                    raise AdapterError(download_code(status, authenticated=bool(headers), text=_body_text(resp)),
                                       f"download: HTTP {status}",
                                       http_status=status)
                with open(dest, "wb") as fh:
                    for chunk in resp.iter_content(chunk_size=1 << 16):
                        if chunk:
                            fh.write(chunk)
        except requests.RequestException as e:
            raise AdapterError(E_UNAVAILABLE, f"download: {type(e).__name__}") from None


def b64_output(data: str, mime: str) -> Output:
    try:
        raw = base64.b64decode(data, validate=False)
    except (ValueError, TypeError):
        raise AdapterError(E_BAD_RESPONSE, "output is not valid base64") from None
    if not raw:
        raise AdapterError(E_BAD_RESPONSE, "output is empty")
    return Output(mime=mime, data=raw)


def dig(obj, *path):
    """``obj[path[0]][path[1]]…`` or None — vendor JSON is nested and optional."""
    cur = obj
    for key in path:
        if isinstance(key, int):
            if not isinstance(cur, list) or len(cur) <= key:
                return None
            cur = cur[key]
        else:
            if not isinstance(cur, dict):
                return None
            cur = cur.get(key)
    return cur


def json_body(text: str) -> dict:
    """An error body as a dict, or {} when it is not JSON."""
    try:
        data = json.loads(text or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}
