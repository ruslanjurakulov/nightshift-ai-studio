"""Channel model — the configuration one Nightshift channel runs under.

Nightshift began as a single-channel bot: every generator read its settings from
module-level constants in ``config.py``, which read the process environment
once at import time. That works for exactly one channel. This module adds the
missing noun — a *channel* — without taking those constants away.

The shape
---------
``ChannelContext`` is an immutable bundle of everything a pipeline run needs to
know about *which* channel it is working for: identity (``channel_id``,
``name``, ``niche``), the generator settings (``AgentConfig``), when it runs
(``ScheduleConfig``), and *which* credential to publish with
(``CredentialRef`` — a reference, never a secret; see
``modules/channel_credentials.py``). It is passed down the pipeline as an
argument rather than read from a global, so a worker handling channel A cannot
accidentally pick up channel B's voice, style, or token.

Backward compatibility — the important part
---------------------------------------------
``ChannelRegistry.load()`` resolves configuration from, in order:

1. **Supabase** (``channels`` table) when ``SUPABASE_URL`` /
   ``SUPABASE_SERVICE_KEY`` are set — this is what the Command Center's
   channel management writes to.
2. **``channels.json``** in the repo root (or ``CHRONOS_CHANNELS_FILE``) — a
   checked-in / cached file, useful without Supabase.
3. **The legacy default channel**, built from today's ``config.py`` values.

Step 3 is the guarantee: with nothing configured anywhere, the registry hands
back exactly one channel, id ``"default"``, whose voice / language / duration /
YouTube target are the same constants the single-channel bot already used. So
an unconfigured deployment behaves precisely as it does today.

Any failure to load a remote or file source is logged and falls through to the
next source; the registry never raises into the pipeline. A malformed
``channels.json`` must not be able to stop the production channel from
publishing.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, NewType, Optional

import config as cfg
from modules import ai_disclosure
from modules.playlist import clean_playlist_id

logger = logging.getLogger(__name__)

# A channel id is a slug, not a free-form string: it names token files, env
# vars and DB rows, so it stays in a conservative character set.
ChannelId = NewType("ChannelId", str)

DEFAULT_CHANNEL_ID: ChannelId = ChannelId("default")

#: The organization every pre-SaaS channel belongs to (migration 0018 creates
#: it with this fixed id). The pipeline only ever creates channel rows for the
#: operator's own registry, so this is the org they go into.
DEFAULT_ORG_ID = "00000000-0000-0000-0000-000000000001"

_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,38}$")

# Statuses. Deliberately only two, per the brief — a channel either runs on its
# schedule or it does not.
STATUS_ACTIVE = "ACTIVE"
STATUS_PAUSED = "PAUSED"
_STATUSES = (STATUS_ACTIVE, STATUS_PAUSED)


#: Ids that are pages of the site's own: the first URL segment of /{channel}/{section}, so a channel of one of these
#: ids would have every screen shadowed by the page of the same name (/privacy, /ru). The same words, in three places
#: that agree (CLAUDE.md rule 7's pattern): the wizard (command-center/lib/public-paths.ts RESERVED_ROOT_SEGMENTS,
#: through isValidChannelId), the database (migration 0279, is_reserved_channel_id, a CHECK on public.channels and
#: create_channel's refusal), and here. tests/test_reserved_channel_ids_three_places.py holds the three lists equal:
#: a word added to one needs adding to the other two (and a migration for the database's).
#: "i" and "r" can never pass _ID_RE (2 characters minimum); they are listed so the three lists stay equal as sets.
RESERVED_CHANNEL_IDS: frozenset[str] = frozenset({
    "login", "signup", "forgot-password", "reset-password", "auth", "welcome", "privacy", "terms", "pricing",
    "solutions", "api", "docs", "oauth", "mcp", "i", "invite", "unsubscribe", "r", "fonts", "atelier",
    "agent-builder", "owner", "roadmap", "refund", "data-deletion", "referral", "trust", "en", "ru", "uz",
})


def is_reserved_channel_id(value: str) -> bool:
    """True for an id that is a page of the site's own. Case-insensitive, like the database's function."""
    return isinstance(value, str) and value.lower() in RESERVED_CHANNEL_IDS


def validate_channel_id(value: str) -> ChannelId:
    """Return `value` as a ChannelId, or raise ValueError if it isn't a slug or is a reserved page name."""
    if not isinstance(value, str) or not _ID_RE.fullmatch(value):
        raise ValueError(
            f"Invalid channel id {value!r} — expected a lowercase slug like "
            "'extinct-world' (2-39 chars, a-z 0-9 and dashes, not leading with a dash)"
        )
    if is_reserved_channel_id(value):
        # Same prefix as create_channel's refusal (0279), so a log line reads the same wherever the id was refused.
        raise ValueError(
            f"reserved_channel_id: {value!r} is a page of the site (/{value}), so a channel of that id could never be "
            "opened in the Command Center — choose another id, for example by adding a word to it"
        )
    return ChannelId(value)


def normalize_status(value: str | None) -> str:
    """Coerce a status string to ACTIVE/PAUSED. Unknown values read as PAUSED —
    the safe direction: an unrecognised status must never cause a channel to
    start publishing on its own."""
    upper = (value or "").strip().upper()
    return upper if upper in _STATUSES else STATUS_PAUSED


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _env_competitor_ids() -> list[str]:
    """The process-wide COMPETITOR_CHANNEL_IDS, as the default channel's list.

    Pre-Phase-5 deployments configured competitors through this one env var, so
    it remains the fallback. A channel that names its own competitors overrides
    it entirely — a Finance channel must not inherit a history channel's rivals.
    """
    raw = os.getenv("COMPETITOR_CHANNEL_IDS", "")
    return [c.strip() for c in raw.split(",") if c.strip()]


_ASCII_NUMBER = re.compile(r"[ \t\n\r\f\v]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\f\v]*", re.ASCII)


def _as_optional_float(value) -> Optional[float]:
    """A positive float, or None. Empty / unset / non-numeric / non-positive all
    read as None (no ceiling) — a malformed ceiling must never silently become a
    small number that blocks every run."""
    if value is None or value == "" or isinstance(value, bool):
        return None                      # bool is an int: float(True) would be a $1 ceiling
    # float() also accepts Unicode digits ("٢٥"), underscores ("1_000") and Unicode spaces. The Command Center reads only
    # ASCII (lib/channelRisk.ts), so text outside that is no ceiling here too: both sides then agree on what is enforced.
    if isinstance(value, str) and not _ASCII_NUMBER.fullmatch(value):
        return None
    try:
        f = float(value)
    except (TypeError, ValueError, OverflowError):   # a 400-digit integer literal is valid JSON
        return None
    # inf is "no ceiling" in everything but name, so it reads as none, said plainly.
    return f if math.isfinite(f) and f > 0 else None


def _clean_ids(value) -> tuple:
    """Parse competitor ids from a stored list or a comma-separated string.

    An absent key falls back to the env var (the legacy behaviour); an explicit
    empty list means "watch nobody", which is different and is honoured.
    """
    if value is None:
        return tuple(_env_competitor_ids())
    if isinstance(value, str):
        return tuple(c.strip() for c in value.split(",") if c.strip())
    try:
        return tuple(str(c).strip() for c in value if str(c).strip())
    except TypeError:
        return ()


def _clean_elements(value) -> tuple:
    """Normalise the channel's Character-Bible elements into a tuple of plain
    dicts {kind, name, description, aliases}. A non-list, or an entry without a
    name, is dropped rather than raising — a malformed config never breaks a
    channel's construction. See modules/elements.py."""
    if not isinstance(value, (list, tuple)):
        return ()
    out = []
    for item in value:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        kind = str(item.get("kind") or "character").strip().lower()
        aliases = item.get("aliases")
        aliases = [str(a).strip() for a in aliases if str(a).strip()] if isinstance(aliases, (list, tuple)) else []
        out.append({
            "kind": kind,
            "name": name,
            "description": str(item.get("description") or "").strip(),
            "aliases": aliases,
        })
    return tuple(out)


@dataclass(frozen=True)
class AgentConfig:
    """Per-channel generator settings.

    Every field defaults to the corresponding ``config.py`` constant, so a
    channel that specifies nothing generates exactly what the single-channel
    bot generates. Values are resolved at *construction* time from config so
    the defaults follow the environment the process actually runs in.
    """

    language: str = field(default_factory=lambda: cfg.SCRIPT_LANGUAGE)
    target_duration_seconds: int = field(default_factory=lambda: cfg.VIDEO_DURATION_TARGET)
    tts_provider: str = field(default_factory=lambda: cfg.TTS_PROVIDER)
    # True when the channel's own settings named the provider (as opposed to
    # inheriting config.TTS_PROVIDER). Not stored: audio_mixer uses it so a
    # channel that chose Edge on purpose is not stopped by NIGHTSHIFT_EXPECT_TTS.
    tts_provider_explicit: bool = False
    elevenlabs_voice_id: str = field(default_factory=lambda: cfg.ELEVENLABS_VOICE_ID)
    # The voice for the script's [VOICE:secondary] lines (quotes, character
    # speech), picked from the account's voice list like the narrator's — or
    # "narrator" to read them in the narrator's own voice. Empty means not
    # chosen, and an ElevenLabs run refuses to start (audio_mixer.verify_voice)
    # rather than reading them in a voice nobody picked. In the agent_config
    # blob, so no migration.
    elevenlabs_secondary_voice_id: str = field(
        default_factory=lambda: getattr(cfg, "ELEVENLABS_SECONDARY_VOICE_ID", ""))
    edge_tts_voice: str = field(default_factory=lambda: cfg.EDGE_TTS_VOICE)
    # Free-text prompt fragments. Appended to the shared prompts rather than
    # replacing them — the retention rules in script_engine.SCRIPT_SYSTEM_PROMPT
    # apply to every channel; a channel adds its strategy on top.
    system_prompt: str = ""
    niche_rules: str = ""
    visual_style_prompt: str = ""
    # Which YouTube channels THIS channel watches. Strictly speaking a
    # monitoring setting rather than a generator one, but it lives in the same
    # JSON blob so a channel's whole configuration stays in one column and adding
    # it costs no second migration. A tuple because AgentConfig is frozen.
    competitor_channel_ids: tuple = field(
        default_factory=lambda: tuple(_env_competitor_ids())
    )
    # Which pre-publish checks are live for this channel. Empty means every
    # check is on — see modules/publish_gate.GateConfig, where only an explicit
    # `false` turns one off, so a config typo cannot silently disable a safety
    # check.
    publish_gate: dict = field(default_factory=dict)
    # Whether this channel also publishes a vertical Short cut from each video,
    # and how long it runs. Empty (the default) means no Shorts: a short is a
    # second videos.insert, ~1600 more quota units out of 10,000 a day, so it
    # is opted into rather than out of. See modules/shorts.ShortsConfig.
    shorts: dict = field(default_factory=dict)
    # Whether an allowed video actually uploads, or is held on disk for a human
    # to publish. This NEVER weakens the publish gate — the gate still runs and
    # still blocks on its own; auto_publish only decides what happens to a video
    # the gate ALLOWED. Defaults True so existing channels keep publishing exactly
    # as before; a channel sets it False to run fully but stop short of upload.
    # Stored in this same agent_config blob, so turning it off costs no migration.
    auto_publish: bool = True
    # Optional monthly USD spend ceiling for this channel. None (the default)
    # means no ceiling — the channel runs unmetered, exactly as before. When set,
    # a run that would push the channel's KNOWN spend at or past it does not start
    # (see modules/budget.py). It stops spending, never the publish gate, and a
    # data gap (unpriced costs) never blocks. Stored in this blob — no migration.
    spend_ceiling_usd: Optional[float] = None
    # Whether, right after a video publishes, the channel posts an engagement
    # question as its own first comment (the creator pins it in one tap — the
    # Data API can't pin, see modules/pinned_comment.py). A comment thread is the
    # cheapest reliable engagement lever on YouTube. Defaults True; it only ever
    # runs after a real publish, degrades to a no-op without the force-ssl scope,
    # and never turns a published run into a failed one. Stored in this blob — no
    # migration. Set False to stop the channel commenting on its own videos.
    pinned_comment: bool = True
    # Whether the description carries a "▶ WATCH NEXT" link into another of the
    # channel's videos (the closest the Data API allows to an end screen, which
    # it cannot set — see modules/watch_next.py). Pure description text, no cost
    # or privacy impact. Defaults True; stored in this blob — no migration. Set
    # False to ship descriptions without the watch-next link.
    watch_next: bool = True
    # Whether this channel may build Viral Remix videos (re-edit its own catalogue,
    # or transformative commentary over a source with an ASSERTED rights basis —
    # see modules/remix.py). New and legally sensitive, so it is OFF unless a
    # channel explicitly opts in (only an explicit true turns it on). It never
    # weakens the publish gate: a remix is still a video and still faces the gate.
    # Stored in this blob — no migration.
    remix_enabled: bool = False
    # Two-person publish approval (migration 0009). When true, the pipeline must
    # not put a video PUBLIC on its own — a second admin has to sign off first
    # (see modules/publish_approval.py). Uploads are private by default, so this
    # only ever gates a run that would actually go public. OFF unless explicitly
    # turned on (only an explicit true), so existing channels are unaffected.
    # Stored in this same agent_config blob — no migration; the Command Center
    # (Approvals page) writes the same key.
    require_two_person_publish: bool = False
    # Storyboard review (migration 0057, modules/storyboard_review.py). When
    # true, a run stops after the script and scene plan — before the voice,
    # generated footage and render are paid for — and waits for a person to
    # approve the storyboard at one price. A scheduled run waits too; nothing
    # renders on its own. OFF unless explicitly true, so existing channels and
    # autopilot runs are unaffected. Stored in this same agent_config blob.
    storyboard_review: bool = False
    # Character Bible / Elements Library (Nightshift blueprint): reusable
    # characters, locations and props this channel keeps consistent across
    # videos. Each entry is {kind, name, description, aliases:[...]}. Empty (the
    # default) means no elements — generation is exactly as before. Stored in
    # this same agent_config blob, so it costs no migration. A tuple because
    # AgentConfig is frozen; see modules/elements.py for how they are applied.
    elements: tuple = field(default_factory=tuple)
    # The "altered or synthetic content" label (modules/ai_disclosure.py,
    # docs/AI_DISCLOSURE.md): auto | always | never. auto follows the platforms'
    # rule conservatively; a value that is not one of the three words reads as
    # auto, never as never. The voice, line and wording settings are read the
    # same defensive way. Stored in this same agent_config blob — no migration.
    ai_disclosure: str = "auto"
    ai_disclosure_voice: str = "generic"
    ai_disclosure_line: bool = True
    ai_disclosure_text: str = ""
    # Default YouTube playlist for this channel's videos when the run's series has
    # none (modules/playlist.resolve_playlist_id). Empty means none: no call, no
    # quota (playlistItems.insert is 50 units). Anything that is not a playlist id
    # reads as empty. Stored in this blob — no migration.
    playlist_id: str = ""
    # YouTube's "made for kids" default for this channel's videos (modules/made_for_kids.py). On, every video of the
    # channel is kids content and is declared made for kids; off (the default), a video is declared made for kids only
    # when it comes from the kids format, a kids series or a kids look. Only an explicit true turns it on. Stored in this
    # blob, so no migration.
    made_for_kids: bool = False
    # How this channel's thumbnails are made (modules/thumbnail_concept.py).
    # "frame" (the default, and anything that is not exactly "concept") is the
    # darkened video still it has always had. "concept" plans the picture with the
    # script model, generates it clean through the image adapter named in
    # thumbnail_concept.image_provider, and stops the run when that cannot be done
    # — so it adds a cost per video, and both keys are an organization
    # administrator's to change (migration 0158 holds them against editors).
    # thumbnail_concept also holds image_model, overlay_style, allow_faces and
    # allow_baked_text (both off unless an explicit true). Stored in this blob.
    thumbnail_mode: str = "frame"
    thumbnail_concept: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "language": self.language,
            "target_duration_seconds": self.target_duration_seconds,
            "tts_provider": self.tts_provider,
            "elevenlabs_voice_id": self.elevenlabs_voice_id,
            "elevenlabs_secondary_voice_id": self.elevenlabs_secondary_voice_id,
            "edge_tts_voice": self.edge_tts_voice,
            "system_prompt": self.system_prompt,
            "niche_rules": self.niche_rules,
            "visual_style_prompt": self.visual_style_prompt,
            "competitor_channel_ids": list(self.competitor_channel_ids),
            "publish_gate": dict(self.publish_gate),
            "shorts": dict(self.shorts),
            "auto_publish": self.auto_publish,
            "spend_ceiling_usd": self.spend_ceiling_usd,
            "pinned_comment": self.pinned_comment,
            "watch_next": self.watch_next,
            "remix_enabled": self.remix_enabled,
            "require_two_person_publish": self.require_two_person_publish,
            "storyboard_review": self.storyboard_review,
            "elements": [dict(e) for e in self.elements],
            "ai_disclosure": self.ai_disclosure,
            "ai_disclosure_voice": self.ai_disclosure_voice,
            "ai_disclosure_line": self.ai_disclosure_line,
            "ai_disclosure_text": self.ai_disclosure_text,
            "playlist_id": self.playlist_id,
            "made_for_kids": self.made_for_kids,
            "thumbnail_mode": self.thumbnail_mode,
            "thumbnail_concept": dict(self.thumbnail_concept),
        }

    @staticmethod
    def from_dict(d: dict | None) -> "AgentConfig":
        d = d or {}
        base = AgentConfig()
        duration = d.get("target_duration_seconds", base.target_duration_seconds)
        try:
            duration = int(duration)
        except (TypeError, ValueError):
            duration = base.target_duration_seconds
        return replace(
            base,
            language=d.get("language") or base.language,
            target_duration_seconds=duration,
            tts_provider=d.get("tts_provider") or base.tts_provider,
            tts_provider_explicit=bool(d.get("tts_provider")),
            elevenlabs_voice_id=d.get("elevenlabs_voice_id") or base.elevenlabs_voice_id,
            elevenlabs_secondary_voice_id=(str(d.get("elevenlabs_secondary_voice_id") or "").strip()
                                           or base.elevenlabs_secondary_voice_id),
            edge_tts_voice=d.get("edge_tts_voice") or base.edge_tts_voice,
            system_prompt=d.get("system_prompt") or "",
            niche_rules=d.get("niche_rules") or "",
            visual_style_prompt=d.get("visual_style_prompt") or "",
            competitor_channel_ids=_clean_ids(d.get("competitor_channel_ids")),
            publish_gate=dict(d.get("publish_gate") or {}),
            shorts=dict(d.get("shorts") or {}),
            # Absent (an older row, or the column never set) → True: a channel
            # that never opted out keeps publishing, exactly as before. Only an
            # explicit false holds uploads.
            auto_publish=(False if d.get("auto_publish") is False else True),
            spend_ceiling_usd=_as_optional_float(d.get("spend_ceiling_usd")),
            # Like auto_publish: absent → True, and only an explicit false stops
            # the channel from posting its engagement comment.
            pinned_comment=(False if d.get("pinned_comment") is False else True),
            # Same convention: absent → True, only an explicit false drops it.
            watch_next=(False if d.get("watch_next") is False else True),
            # Opposite default to the growth flags: Viral Remix is new and legally
            # sensitive, so absent → False and ONLY an explicit true opts a channel in.
            remix_enabled=(True if d.get("remix_enabled") is True else False),
            # Same opt-in convention: two-person publish is a stricter policy, so
            # absent → False and ONLY an explicit true turns it on.
            require_two_person_publish=(True if d.get("require_two_person_publish") is True else False),
            # Opt-in like two-person publish: only an explicit true pauses runs.
            storyboard_review=(True if d.get("storyboard_review") is True else False),
            elements=_clean_elements(d.get("elements")),
            ai_disclosure=ai_disclosure.normalize_mode(d.get("ai_disclosure")),
            ai_disclosure_voice=ai_disclosure.normalize_voice(d.get("ai_disclosure_voice")),
            ai_disclosure_line=ai_disclosure.normalize_line_flag(d.get("ai_disclosure_line")),
            ai_disclosure_text=ai_disclosure.normalize_text(d.get("ai_disclosure_text")),
            playlist_id=clean_playlist_id(d.get("playlist_id")),
            made_for_kids=(True if d.get("made_for_kids") is True else False),
            thumbnail_mode=("concept" if str(d.get("thumbnail_mode") or "").strip().lower() == "concept"
                            else "frame"),
            thumbnail_concept=(dict(d["thumbnail_concept"]) if isinstance(d.get("thumbnail_concept"), dict)
                               else {}),
        )


@dataclass(frozen=True)
class ScheduleConfig:
    """When this channel's daily run fires.

    `publish_hour_utc` is the hour the scheduler *intends* to run at. The
    actual trigger is still GitHub Actions cron (see .github/workflows), which
    cannot be written per-row from a database; the scheduler workflow decides
    which channels a given firing covers by comparing this value. `enabled`
    off means "never scheduled", independent of channel status.
    """

    publish_hour_utc: Optional[int] = None
    enabled: bool = True

    def to_dict(self) -> dict:
        return {"publish_hour_utc": self.publish_hour_utc, "enabled": self.enabled}

    @staticmethod
    def from_dict(d: dict | None) -> "ScheduleConfig":
        d = d or {}
        hour = d.get("publish_hour_utc")
        try:
            hour = int(hour) if hour is not None else None
        except (TypeError, ValueError):
            hour = None
        if hour is not None and not (0 <= hour <= 23):
            hour = None
        return ScheduleConfig(publish_hour_utc=hour, enabled=bool(d.get("enabled", True)))


@dataclass(frozen=True)
class CredentialRef:
    """*Reference* to a channel's publishing credential — never the credential.

    `ref` names where the secret lives (an env var / GitHub secret suffix), and
    `youtube_channel_id` is the public channel id the upload targets. Resolving
    a ref to an actual token happens server-side only, in
    ``modules/channel_credentials.py``. Nothing in this dataclass is a secret,
    which is why it is safe to mirror to Supabase and render in the Command
    Center.
    """

    provider: str = "youtube"
    ref: str = ""
    youtube_channel_id: str = ""
    # Proof that this channel is real, written by the Command Center when
    # channels.list answered for the id or handle the operator typed. Until
    # `verified_at` is set, the row is a draft: a name, a niche and a guess.
    # Everything here is public — it is what a viewer sees on the channel page.
    verified_at: str = ""
    youtube_title: str = ""
    youtube_thumbnail: str = ""
    youtube_custom_url: str = ""
    subscriber_count: str = ""
    video_count: str = ""

    @property
    def is_verified(self) -> bool:
        """Did a real YouTube channel answer for this row?

        Both halves are required. `verified_at` alone could be written by hand;
        a channel id alone could be a typo that never resolved. Together they
        say a lookup happened and returned something.
        """
        return bool(self.verified_at and self.youtube_channel_id)

    def to_dict(self) -> dict:
        return {
            "provider": self.provider,
            "ref": self.ref,
            "youtube_channel_id": self.youtube_channel_id,
            "verified_at": self.verified_at,
            "youtube_title": self.youtube_title,
            "youtube_thumbnail": self.youtube_thumbnail,
            "youtube_custom_url": self.youtube_custom_url,
            "subscriber_count": self.subscriber_count,
            "video_count": self.video_count,
        }

    @staticmethod
    def from_dict(d: dict | None) -> "CredentialRef":
        d = d or {}

        def text(key: str) -> str:
            value = d.get(key)
            return "" if value is None else str(value)

        return CredentialRef(
            provider=d.get("provider") or "youtube",
            ref=d.get("ref") or "",
            youtube_channel_id=d.get("youtube_channel_id") or "",
            verified_at=text("verified_at"),
            youtube_title=text("youtube_title"),
            youtube_thumbnail=text("youtube_thumbnail"),
            youtube_custom_url=text("youtube_custom_url"),
            subscriber_count=text("subscriber_count"),
            video_count=text("video_count"),
        )


#: Channel DNA (migration 0056) — the shapes the database's check constraints allow.
DNA_FORMATS = ("long", "shorts")
DNA_ASPECTS = ("16:9", "9:16", "1:1")
DNA_TONE_MAX = 200
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")


@dataclass(frozen=True)
class ChannelDNA:
    """The parts of a channel's DNA (migration 0056) that are not already
    AgentConfig fields. Its narrator voice and language ARE AgentConfig's
    (``elevenlabs_voice_id``, ``language``) — the Command Center writes the
    same keys, so a scheduled run, a Run now and the Studio all start from one
    value.

    Read from the ``channels`` row's own columns, never from agent_config, and
    never written back by the pipeline (not in ``to_dict``: the mirror must
    not send columns a database without 0056 does not have).

    What a run does with it: the tone goes into the script prompt
    (script_engine); the format and aspect pick the frame and the default
    target length, and the style kit and the DNA characters reach each
    generated picture's prompt (modules/dna_render.py). A Shorts format here
    never starts a second upload (that stays agent_config.shorts, opted into
    separately, because it spends YouTube quota), and nothing here is read by
    auto publish, approvals or the publish gate.
    """

    tone: str = ""
    format: str = ""
    aspect: str = ""
    style_kit_id: str = ""
    #: The @names of the channel's DNA characters, once a run has read them
    #: from channel_dna_characters (dna_render.load_look) — never from the
    #: channels row, so empty in a freshly loaded context.
    character_names: tuple = ()

    @staticmethod
    def from_row(d: dict | None) -> "ChannelDNA":
        d = d or {}

        def pick(key: str, allowed: tuple) -> str:
            v = d.get(key)
            return v if isinstance(v, str) and v in allowed else ""

        tone = d.get("dna_tone")
        # The database already holds it to one clean line; a channels.json row
        # is not held by anything, so the same rule is applied here — a line
        # break would let a tone open a new instruction in the prompt.
        tone = _CONTROL_RE.sub("", tone).strip()[:DNA_TONE_MAX] if isinstance(tone, str) else ""
        kit = d.get("default_style_kit_id")
        kit = kit.lower() if isinstance(kit, str) and _UUID_RE.match(kit.lower()) else ""
        return ChannelDNA(
            tone=tone,
            format=pick("dna_format", DNA_FORMATS),
            aspect=pick("dna_aspect", DNA_ASPECTS),
            style_kit_id=kit,
        )


def ui_auto_publish_from_row(d: dict | None) -> Optional[bool]:
    """The Command Center's auto-publish switch (``channels.auto_publish``
    column) as read from a stored row.

    * key absent -> None: the source has no such switch (a database from before
      migration 0004, a context built in code). Unrestricted, as before.
    * key present and exactly True -> True.
    * key present and anything else (False, a NULL the NOT NULL column cannot
      hold, the string "true", 1) -> False. Fail closed: a switch that is there
      but not plainly on is off.
    """
    if not isinstance(d, dict) or "auto_publish" not in d:
        return None
    return d["auto_publish"] is True


def effective_privacy(requested: str | None, ui_auto_publish: Optional[bool]) -> str | None:
    """The privacy a run may upload with: only a plainly ON switch lets the
    request through.

    The switch limits privacy, never the upload itself. ON (``True``) returns
    ``requested`` unchanged, so the existing publish gate and approvals still
    decide. Anything else clamps to "private", whatever was asked for
    (``--privacy public``, ``YOUTUBE_PRIVACY=public``, unlisted, an unknown
    value, nothing): the switch is off, or present but not plainly true, or --
    ``None`` -- it could not be read at all (a registry outage synthesizes the
    legacy default with no switch; channels.json and a database from before
    migration 0004 carry none). An unknown is not a yes: before this, ``None``
    meant "unrestricted", so a Supabase blip would have let ``--privacy public``
    through. Fail closed (CLAUDE.md rule 2).
    """
    if ui_auto_publish is True:
        return requested
    return "private"


@dataclass(frozen=True)
class ChannelContext:
    """One channel, fully resolved. Flows through the pipeline as an argument.

    Frozen on purpose: a pipeline stage must not be able to mutate the context
    a later stage will read, and two channels running in the same process (or
    in the same test) must not be able to reach each other's settings.
    """

    channel_id: ChannelId
    name: str
    niche: str
    status: str = STATUS_ACTIVE
    agent: AgentConfig = field(default_factory=AgentConfig)
    schedule: ScheduleConfig = field(default_factory=ScheduleConfig)
    credential: CredentialRef = field(default_factory=CredentialRef)
    created_at: str = ""
    updated_at: str = ""
    # The organization that owns this channel (migration 0018). A row with no
    # org — channels.json, a database from before 0018 — is the operator's
    # own, which is what every channel was then. Not in to_dict(): the writers
    # that mirror a channel set org_id themselves (supabase_sync).
    org_id: str = DEFAULT_ORG_ID
    # Channel DNA (migration 0056): tone, format, aspect, default style kit.
    # Not in to_dict(), for the same reason as org_id.
    dna: ChannelDNA = field(default_factory=ChannelDNA)
    # The Command Center's "auto publish" switch: the ``channels.auto_publish``
    # COLUMN (migration 0004, default false), distinct from the
    # ``agent_config.auto_publish`` key. None = the source carried no such
    # switch (channels.json, the legacy default channel, a database from before
    # 0004, a context built in code). It only ever limits the privacy a run may
    # ask for (``effective_privacy``); it does not decide whether a video
    # uploads. Not in to_dict(): the mirror must not write it into agent_config.
    ui_auto_publish: Optional[bool] = None

    @property
    def is_operators(self) -> bool:
        """Does the operator's own organization own this channel? Only these
        run on the operator's schedule: a customer's run is paid from a credit
        hold, and a scheduled run carries none."""
        return self.org_id == DEFAULT_ORG_ID

    @property
    def is_active(self) -> bool:
        return self.status == STATUS_ACTIVE

    @property
    def auto_publish(self) -> bool:
        """Does an allowed video upload automatically, or wait for a human?
        A convenience read-through to the agent config; the publish gate is
        consulted regardless of this — it only governs an ALLOWED video."""
        return self.agent.auto_publish

    @property
    def is_default(self) -> bool:
        return self.channel_id == DEFAULT_CHANNEL_ID

    @property
    def is_verified(self) -> bool:
        """Has a real YouTube channel answered for this row?

        The default channel is exempt: it is the single channel this bot has
        always published as, it predates the registry, and its identity comes
        from config.py rather than from a form. Every channel created since
        arrives through the Command Center, which cannot create one without a
        successful channels.list lookup.
        """
        return self.is_default or self.credential.is_verified

    @property
    def is_runnable(self) -> bool:
        """May the scheduler spend money on this channel?

        Three separate gates, all of which must be open: someone set it ACTIVE,
        someone left its schedule enabled, and YouTube confirmed it exists. A
        row that fails the third is a draft — the operator typed a name and a
        niche and stopped. It stays in the registry, visible and editable, but
        it never runs. That is the difference between an account and an idea.
        """
        return self.is_active and self.schedule.enabled and self.is_verified

    def to_dict(self) -> dict:
        return {
            "channel_id": str(self.channel_id),
            "name": self.name,
            "niche": self.niche,
            "status": self.status,
            "agent_config": self.agent.to_dict(),
            "schedule_config": self.schedule.to_dict(),
            "credential_ref": self.credential.to_dict(),
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }

    @staticmethod
    def from_dict(d: dict) -> "ChannelContext":
        """Build a context from a stored row/JSON object. Raises ValueError for
        a missing or malformed channel id — the one field with no sane
        fallback."""
        channel_id = validate_channel_id(str(d.get("channel_id") or ""))
        return ChannelContext(
            channel_id=channel_id,
            name=d.get("name") or str(channel_id),
            niche=d.get("niche") or "",
            status=normalize_status(d.get("status")),
            agent=AgentConfig.from_dict(d.get("agent_config")),
            schedule=ScheduleConfig.from_dict(d.get("schedule_config")),
            credential=CredentialRef.from_dict(d.get("credential_ref")),
            created_at=d.get("created_at") or "",
            updated_at=d.get("updated_at") or "",
            org_id=str(d.get("org_id") or DEFAULT_ORG_ID),
            dna=ChannelDNA.from_row(d),
            ui_auto_publish=ui_auto_publish_from_row(d),
        )


def legacy_default_channel() -> ChannelContext:
    """The single channel this bot has always run as, expressed as a context.

    Everything comes from ``config.py``, so with no channels configured the
    pipeline resolves this and behaves exactly as the single-channel bot did.
    Its status is ACTIVE — the production channel must not silently stop
    publishing because a multi-channel registry was introduced.
    """
    return ChannelContext(
        channel_id=DEFAULT_CHANNEL_ID,
        name=os.getenv("CHRONOS_DEFAULT_CHANNEL_NAME", "Nightshift"),
        niche=os.getenv("CHRONOS_DEFAULT_CHANNEL_NICHE", "history mysteries"),
        status=STATUS_ACTIVE,
        agent=AgentConfig(),
        schedule=ScheduleConfig(publish_hour_utc=15, enabled=True),
        credential=CredentialRef(
            provider="youtube",
            ref="",  # empty ref = the legacy token file / YOUTUBE_TOKEN_JSON secret
            youtube_channel_id=cfg.YOUTUBE_CHANNEL_ID,
        ),
    )


class ChannelRegistry:
    """Loads channel configuration and hands out ``ChannelContext`` objects.

    Also known, in the brief's terms, as the *Channel Agent Manager*: the one
    place that knows how to turn a channel id into the configuration every
    agent (script, voice, visuals, publishing, analytics, learning) should run
    under. There is one reusable pipeline; this supplies its context.

    Loading is lazy and cached per instance. Construct a fresh registry (or
    call ``reload()``) to pick up changes.
    """

    def __init__(
        self,
        channels: Optional[Iterable[ChannelContext]] = None,
        *,
        file_path: Optional[Path | str] = None,
        sync=None,
    ):
        # An explicit `channels` list short-circuits every source — this is how
        # tests inject a fixed set without touching Supabase or the filesystem.
        self._explicit = list(channels) if channels is not None else None
        self._file_path = Path(file_path) if file_path is not None else _default_file_path()
        self._sync = sync
        self._cache: Optional[dict[ChannelId, ChannelContext]] = None

    # -- loading -----------------------------------------------------------

    def reload(self) -> "ChannelRegistry":
        self._cache = None
        return self

    def _load(self) -> dict[ChannelId, ChannelContext]:
        if self._cache is not None:
            return self._cache

        contexts: list[ChannelContext] = []
        if self._explicit is not None:
            contexts = list(self._explicit)
        else:
            contexts = self._load_from_supabase()
            if not contexts:
                contexts = self._load_from_file()

        by_id: dict[ChannelId, ChannelContext] = {}
        for ctx in contexts:
            # from_dict already refuses a reserved id (validate_channel_id) and _parse_rows logs the skip; a context
            # built directly (an explicit list) never went through it, so it is checked here too, never silently.
            if is_reserved_channel_id(str(ctx.channel_id)):
                logger.warning(
                    "Skipping channel %r: reserved_channel_id — it is a page of the site (/%s), so it could never be "
                    "opened in the Command Center and the database refuses it (migration 0279). Give it another id.",
                    str(ctx.channel_id), str(ctx.channel_id),
                )
                continue
            by_id[ctx.channel_id] = ctx

        # The default channel always exists. If a source defined it, that
        # definition wins; otherwise the legacy one is synthesized so callers
        # can always resolve DEFAULT_CHANNEL_ID.
        if DEFAULT_CHANNEL_ID not in by_id:
            by_id[DEFAULT_CHANNEL_ID] = legacy_default_channel()

        self._cache = by_id
        return by_id

    def _load_from_supabase(self) -> list[ChannelContext]:
        """Read the `channels` table. Returns [] when Supabase isn't configured
        or the read fails — never raises."""
        try:
            sync = self._sync
            if sync is None:
                from modules.supabase_sync import SupabaseSync

                sync = SupabaseSync()
            if not getattr(sync, "enabled", False):
                return []
            rows = sync.select("channels")
        except Exception as e:
            logger.warning(
                "Failed loading channels from Supabase (%s: %s) — falling back to local config",
                type(e).__name__, e,
            )
            return []
        return _parse_rows(rows, source="supabase")

    def _load_from_file(self) -> list[ChannelContext]:
        path = self._file_path
        try:
            if not path or not path.exists():
                return []
            raw = path.read_text(encoding="utf-8").strip()
            if not raw:
                return []
            data = json.loads(raw)
        except Exception as e:
            logger.warning(
                "Failed reading channels file %s (%s: %s) — falling back to the default channel",
                path, type(e).__name__, e,
            )
            return []
        rows = data.get("channels") if isinstance(data, dict) else data
        rows = rows if isinstance(rows, list) else []
        # A channels.json row has no Command Center switch. A stray top-level
        # `auto_publish` there would otherwise be read as the `channels` column
        # (from_dict reads both sources the same way), so drop it and say so.
        cleaned = []
        for row in rows:
            if isinstance(row, dict) and "auto_publish" in row:
                logger.warning(
                    "Ignoring top-level 'auto_publish' in %s (channel %r): the Command Center "
                    "switch lives in the database, not in this file; use agent_config.auto_publish",
                    path, row.get("channel_id"),
                )
                row = {k: v for k, v in row.items() if k != "auto_publish"}
            cleaned.append(row)
        return _parse_rows(cleaned, source=str(path))

    # -- public API --------------------------------------------------------

    def get(self, channel_id: str | None = None) -> ChannelContext:
        """Resolve one channel. `None` means the default channel.

        Raises KeyError for an unknown id — a typo'd channel must fail loudly
        rather than silently publishing to whichever channel happens to be
        first.
        """
        wanted = DEFAULT_CHANNEL_ID if channel_id is None else validate_channel_id(str(channel_id))
        channels = self._load()
        if wanted not in channels:
            known = ", ".join(sorted(str(c) for c in channels))
            raise KeyError(f"Unknown channel {wanted!r}. Known channels: {known}")
        return channels[wanted]

    def list(self, status: str | None = None) -> list[ChannelContext]:
        """All channels, optionally filtered by status, default channel first
        then alphabetical — a stable order for logs and matrices."""
        channels = list(self._load().values())
        if status is not None:
            wanted = normalize_status(status)
            channels = [c for c in channels if c.status == wanted]
        channels.sort(key=lambda c: (not c.is_default, str(c.channel_id)))
        return channels

    def active(self) -> list[ChannelContext]:
        """Channels the scheduler may run: ACTIVE, schedule-enabled *and* verified.

        The third condition is what keeps a half-filled form from becoming a
        production channel. Skipped rows are named in the log rather than
        silently dropped: a channel that stops appearing in runs must say why.
        """
        runnable, unverified = [], []
        for c in self.list(status=STATUS_ACTIVE):
            if not c.schedule.enabled:
                continue
            (runnable if c.is_verified else unverified).append(c)
        if unverified:
            logger.warning(
                "Skipping %d unverified channel(s): %s — created but never confirmed "
                "against YouTube, so they stay dormant. Confirm them in the Command "
                "Center to bring them into the schedule.",
                len(unverified),
                ", ".join(str(c.channel_id) for c in unverified),
            )
        return runnable

    def voice_collisions(self) -> dict[str, list[str]]:
        """ElevenLabs voices used by more than one channel, voice id -> channels.

        Two channels narrated by the same voice sound like one channel with two
        names, which is the opposite of why there is more than one. Creation in
        the Command Center refuses a taken voice; this catches rows edited
        anywhere else.
        """
        used: dict[str, list[str]] = {}
        for c in self.list():
            if c.agent.tts_provider != "elevenlabs":
                continue
            voice = (c.agent.elevenlabs_voice_id or "").strip()
            if voice:
                used.setdefault(voice, []).append(str(c.channel_id))
        return {voice: ids for voice, ids in used.items() if len(ids) > 1}

    def ids(self) -> list[ChannelId]:
        return [c.channel_id for c in self.list()]


def _parse_rows(rows, *, source: str) -> list[ChannelContext]:
    """Parse stored rows into contexts, skipping (and logging) bad ones.

    One malformed row must not hide every other channel — a broken Finance row
    should not stop History from running.
    """
    out: list[ChannelContext] = []
    for row in rows or []:
        try:
            out.append(ChannelContext.from_dict(dict(row)))
        except Exception as e:
            # A reserved id is a well-formed row the site cannot serve (migration 0279), not a malformed one: say so.
            what = "reserved" if str(e).startswith("reserved_channel_id") else "malformed"
            logger.warning(
                "Skipping %s channel row from %s (%s: %s)", what, source, type(e).__name__, e
            )
    return out


def _default_file_path() -> Path:
    override = os.getenv("CHRONOS_CHANNELS_FILE")
    return Path(override) if override else (cfg.BASE_DIR / "channels.json")


# A module-level registry for callers that just want "the channels", plus an
# explicit reset for tests.
_registry: Optional[ChannelRegistry] = None


def get_registry() -> ChannelRegistry:
    global _registry
    if _registry is None:
        _registry = ChannelRegistry()
    return _registry


def reset_registry() -> None:
    """Drop the cached module-level registry (tests, and after a config write)."""
    global _registry
    _registry = None


def resolve_channel(channel_id: str | None = None) -> ChannelContext:
    """Convenience: resolve one channel through the shared registry."""
    return get_registry().get(channel_id)


def new_channel(
    channel_id: str,
    name: str,
    niche: str,
    *,
    agent: AgentConfig | None = None,
    schedule: ScheduleConfig | None = None,
    credential: CredentialRef | None = None,
) -> ChannelContext:
    """Build a brand-new channel context.

    Deliberately PAUSED: per the brief, creating a channel must never start
    publishing. A human activates it explicitly.
    """
    now = _now_iso()
    return ChannelContext(
        channel_id=validate_channel_id(channel_id),
        name=name,
        niche=niche,
        status=STATUS_PAUSED,
        agent=agent or AgentConfig(),
        schedule=schedule or ScheduleConfig(),
        credential=credential or CredentialRef(),
        created_at=now,
        updated_at=now,
    )
