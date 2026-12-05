"""Film Studio P3: the segment worker. Drives one film segment through migration 0171's state machine.

    film_claim_segment            the database hands this worker one segment (and its lease); the first claim starts the hold
    film_heartbeat_segment        on an interval well inside the lease (10 minutes stale), for the segment's WHOLE life: the takes,
                                  the assembly and the settle. There is no handoff: every service call checks the lease's worker id
    for each planned take, in this order:
        key frames                (they are what the clips start from, and a clip may END on the next scene's key frame)
        clips and extends         scene by scene, shot by shot: shot 1 from its first frame, shots 2-3 from the shot before's last frame
        narration                 one film-level take, last
      once a take failed for good (or cannot begin for a failed input) nothing new begins: P4a refuses that film, so it settles
      'takes_failed' before charging for takes no film can use (rule 6)
      film_studio_on_for(org)     the platform and tenant switches (0198), checked before starting new takes or assembly
      running takes              go through film_take_job even while off, so previously submitted work can be reconciled
      film_begin_take             marked running BEFORE the billable call
      film_take_job               the take's creative job (0198): payer 'film', no hold of its own, the inputs decided by the database
      the adapter                 the take's named model and nothing else (CLAUDE.md #4: no fallback model, ever)
      register_asset              every result file through the job (source 'generated', provenance film_take_id), attached to the job
      last frame                  every clip and extend: its last frame extracted (ffmpeg_limits) and registered as a picture
      film_take_succeeded         with the provider's task id; or film_take_failed with the closed code (FILM_ERROR_CODES)
    film_begin_assembly           when every take is completed and at least one clip exists
    modules.film_assembly         the assembly session's code (S11): assemble_segment(...) records the assembly itself
    film_settle_segment           exactly once: 'completed', or the reason it stopped

Money is 0171's, all of it. This module never computes a charge, never captures, never releases, never retries on its own: a failed take
gets 0171's ONE automatic retry (an attempt-2 take that film_take_failed plans), which this loop simply runs in its turn. Concurrency per
organization is 0171's claim. A worker that dies mid-take leaves a running take and a lease that lapses: the next claim resumes it (a
stored task id is polled, never submitted again) or, after the third lease, 0171 fails what is in flight as worker_lost and settles.

Never paying twice: a take's job that recorded 'submitting' but no task id (the worker died during the paid call) is failed as
worker_lost, never submitted again; a synchronous answer held only in memory (task id ``sync:``/``film-tts:``) cannot be fetched again
and fails as no_output. Both are charged 0 (0171), and 0171 plans the retry.

Cost rows (0037, reporting only): every call that reached a vendor (a task id or a synchronous answer came back) gets exactly one
creative_job_costs row, whatever the take's outcome, because the takes that fail are the ones whose vendor spend the platform absorbs.
A delivered answer writes the vendor's usage; a failed one, a timeout, an answer without a file, or a call abandoned with nobody left
to poll it writes the adapter's usage for what was asked (``price_source`` failed_call, usd None, a picture count NULL: an estimate,
never a measurement). A delivered answer's row is written as soon as the poll returns it, before anything that can be refused or
lost (the job's 'processing' step, the storing): a job 0171 then ends as worker_lost still holds the vendor's measured usage, never
an estimate in its place. A take left with its task id stored before its poll answered writes nothing, and the claim that polls it
next writes its row, after asking the database whether the call has one already (cw.resumed_call), so a resumed delivered call is
never written twice. A take 0171 ended as worker_lost with a task id stored and no row gets its failed_call estimate from the claim
that finds it.
A retry is a second call and a second row; each narration scene is one call and one row. Not covered: a submit that raised (nothing
says whether the vendor took it), and a worker that died between storing a ``sync:`` key and polling it. A 'submitted' step that
raised writes the estimate only once the database says no task id was stored (cw.task_may_be_stored, asked twice); unreadable
both times, it writes nothing, and the take reads as a not_recorded unknown line in the spend watch.

The narration is voiced one scene at a time and laid out on the film's clock (docs/FILM_STUDIO.md, P4a): each scene's words start
NARRATION_LEAD_S into the scene. The file's provenance carries the per-scene ``segments`` and the measured ``loudness_lufs`` /
``true_peak_db`` (null when not measured, never a default: CLAUDE.md #5), which the assembly reads.

Nothing here logs a key, a token, a prompt or a provider body: errors are logged by type and machine code, and stored text goes through
the scrubber the CLI provides.
"""

from __future__ import annotations

import importlib
import json
import logging
import os
import re
import shutil
import threading
import time
import unicodedata
import uuid
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from modules import creative_worker as cw
from modules import credits as credit_rules
from modules import film_timeline as ft

logger = logging.getLogger("film_worker")

#: The only words film_take_failed's error code may carry (the live view maps each to a customer line and a remedy:
#: docs/studio/NIGHTSHIFT_AI.md, "Film run status (P3)"). Every code this module emits is one of these.
FILM_ERROR_CODES = frozenset({
    "auth", "quota", "plan_required", "rate_limited", "bad_request", "voice_not_found", "moderated", "provider_error", "timeout",
    "too_short", "no_output", "worker_lost", "film_studio_off",
    # 0273: the vendor behind the take's model is known to be empty or low, so film_take_job refused to make the take's job (nothing
    # was sent, nothing is charged). Its own word, never "provider_error": the remedy is later or another model, not a retry now.
    "provider_unavailable",
})

#: The adapter layer's codes (modules/capabilities/base.py, modules/creative_worker.py, modules/creative_adapters.py) onto the closed
#: list. Anything not named here is provider_error.
_CODE_MAP = {
    "auth": "auth", "not_configured": "auth", "adapter_missing": "auth", "capability_not_supported": "auth",
    "quota": "quota",
    "plan_required": "plan_required",
    "rate_limited": "rate_limited",
    "bad_request": "bad_request", "not_found": "bad_request", "vendor_tool_unsupported": "bad_request",
    "style_unavailable": "bad_request", "source_unavailable": "bad_request", "input_missing": "bad_request",
    "invalid_params": "bad_request",
    "voice_not_found": "voice_not_found", "voice_not_allowed": "voice_not_found",
    "policy": "moderated", "moderated": "moderated",
    "provider_timeout": "timeout", "timeout": "timeout",
    "bad_response": "no_output", "output_lost": "no_output", "no_output": "no_output",
    "too_short": "too_short", "output_too_short": "too_short",
    "worker_lost": "worker_lost", "submit_interrupted": "worker_lost",
    "provider_unavailable": "provider_unavailable",
}
#: ElevenLabs' own words for a voice that is not the account's (modules/capabilities/audio.py, _EL_VOICE).
_VOICE_VENDOR_CODES = frozenset({"voice_not_found", "invalid_voice_id"})

#: The assembly session's own switch (modules/film_assembly.py): only `on` begins an assembly.
ASSEMBLY_FLAG = "NIGHTSHIFT_FILM_ASSEMBLY"


def switch_on(env: Mapping[str, str], name: str) -> bool:
    """A worker switch is on when it says exactly ``on`` (surrounding whitespace aside, as an env file may leave it). The one reading
    of every switch here: the CLI's "may I claim" and the driver's "may I assemble" must never disagree (Lens L7: with ``"on "`` one
    claimed and spent every take, and the other refused the assembly)."""
    return str(env.get(name, "") or "").strip() == "on"

#: The order takes run in: a clip needs its key frame (and may end on the next scene's), the narration comes last.
PHASE = {"keyframe": 0, "clip": 1, "extend": 1, "narration": 2}
#: What each take's file is.
OUTPUT_KIND = {"keyframe": "image", "clip": "video", "extend": "video", "narration": "audio"}
#: Each scene's narration starts this far into the scene (modules/film_timeline.NARRATION_LEAD_S), and ends at least this far before it.
NARRATION_LEAD_S = 0.25
NARRATION_TAIL_S = 0.25
_NARRATION_DECODE = "aresample=48000,asetpts=N/SR/TB"
#: Asset ids of a take's files come from its job id, so a retried store reuses the same rows.
ASSET_NS = uuid.UUID("5b0c1d1e-0198-4f11-9c3e-f11a5e6e0a01")
#: The segment's lease goes stale after 0171's 10 minutes; the heartbeat runs every minute, through the assembly too.
STALE_MINUTES = 10
DEFAULT_HEARTBEAT_SECONDS = 60.0
DEFAULT_POLL_SECONDS = 5.0
DEFAULT_MAX_POLL_SECONDS = 45 * 60
MAX_POLL_ERRORS = 10
#: A running take's vendor percent and status word (0246) are written at most once per this many seconds, and only when one
#: of them changed; a new status word is written at once. Why 15: the vendors are polled every 5 s (DEFAULT_POLL_SECONDS), so
#: every poll would be three writes a take-minute, each a row update the live view (and 0247's broadcast) fans out; a video
#: take runs one to several minutes, and a percent that moves every 15 s reads as live. The heartbeat (60 s) is too slow.
TAKE_PROGRESS_SECONDS = 15.0
MAX_ERROR_CHARS = 2000
_WORD = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


def film_error_code(code: Optional[str], *, vendor_code: str = "", http_status: Optional[int] = None,
                    capability: Optional[str] = None) -> str:
    """An adapter's (or the worker's) failure as one of FILM_ERROR_CODES. The ElevenLabs adapter reports an unknown voice as a
    bad_request whose vendor code names the voice (or a 404 on the voice's own URL): that is voice_not_found, whose remedy is the
    person's (pick another voice), never ours."""
    c = str(code or "")
    if capability == "tts" and c == "bad_request" and (vendor_code in _VOICE_VENDOR_CODES or http_status == 404):
        return "voice_not_found"
    return _CODE_MAP.get(c, "provider_error")


def failure_kind(code: str) -> str:
    """film_take_failed's p_failure: 'moderated' for a moderation refusal (0171 records what the vendor bills for it), else
    'provider_error'."""
    return "moderated" if code == "moderated" else "provider_error"


def _vendor_code(adapter: Any) -> str:
    inner = getattr(adapter, "adapter", None)
    v = getattr(inner, "last_vendor_code", "") if inner is not None else ""
    return v if isinstance(v, str) else ""


def _parse_ts(v: Any) -> Optional[float]:
    if not isinstance(v, str) or not v:
        return None
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()


def _assembly_raised(exc: BaseException, mod: Any, name: str) -> bool:
    """One of modules.film_assembly's own exceptions (DbUnavailable, AssemblyDisabled), matched by the module's class when it is loaded
    and by its name otherwise, so this module imports whether or not the assembly is installed."""
    cls = getattr(mod, name, ()) if mod is not None else ()
    if isinstance(cls, type) and isinstance(exc, cls):
        return True
    return any(c.__name__ == name for c in type(exc).__mro__)


class FilmUnavailable(RuntimeError):
    """The database could not be reached. Never carries a key or a body."""


class FilmFunctionMissing(FilmUnavailable):
    """PostgREST answered 404 for a service function: its migration is not applied here. A FilmUnavailable like any other to every
    caller that does not ask; the sweep asks, because 0212's film_sweep missing means "call 0171's function directly", not "down"."""


class FilmRefused(RuntimeError):
    """A service function refused (its machine word: lease_lost, not_running, take_not_running, not_complete, ...)."""

    def __init__(self, word: str, detail: str = ""):
        super().__init__(word)
        self.word = word
        self.detail = detail


class _TakeFailed(Exception):
    """The take ends now without a result; ``code`` is one of FILM_ERROR_CODES."""

    def __init__(self, code: str, message: str, units_done: Optional[int] = None, job_ended: bool = False):
        super().__init__(message)
        self.code = code if code in FILM_ERROR_CODES else "provider_error"
        #: The database already ended the take's job (0273's last gate): it is not finished a second time.
        self.job_ended = job_ended
        self.message = message
        self.units_done = units_done


class _Stop(Exception):
    """This worker must stop driving the segment now (the lease is gone, or the process is stopping); nothing is settled."""

    def __init__(self, why: str):
        super().__init__(why)
        self.why = why


@dataclass(frozen=True)
class AssemblyOutcome:
    """What modules.film_assembly.assemble_segment answers (the assembly session's contract)."""
    ok: bool
    asset_id: Optional[str] = None
    reason: Optional[str] = None
    detail: Optional[str] = None
    #: Whether film_record_assembly took the outcome (S11). Read for the log only: the settle follows any returned outcome.
    recorded: Optional[bool] = None
    #: Whether the editable cut (0257) was stored with the master: "recorded", or why not ("snapshot_invalid", "not_built",
    #: "unsupported"). None when the assembly did not say (an older module, or a failed assembly): unknown, not "recorded".
    editor: Optional[str] = None


@dataclass(frozen=True)
class DriveOutcome:
    segment_id: str
    #: settled (film_settle_segment answered settled) | draining (it answered not yet) | settled_by_db (0171 settled it itself:
    #: the hold was lost, a refund waits) | left (the lease is gone or the worker is stopping; nothing settled here)
    result: str
    reason: Optional[str] = None
    #: A completed film's editable cut, as AssemblyOutcome.editor says it: set only after an assembly that completed the film.
    editor: Optional[str] = None


# ── the lease ───────────────────────────────────────────────────────────────

class TakeProgress:
    """What a running take reports of its vendor (0246's film_take_progress), throttled (TAKE_PROGRESS_SECONDS). Reporting
    only: a write that fails is logged by its type and never changes the take; a database without 0246 (the function is
    missing) switches this reporter off for the take. Nothing is written until the vendor said something (both unknown is
    the column's own null); after that a None is written as it is, because "not known now" must not leave an old figure."""

    def __init__(self, write: Callable[[Optional[float], Optional[str]], Any], *, clock: Callable[[], float],
                 every: float = TAKE_PROGRESS_SECONDS, what: str = "take"):
        self._write, self._clock, self._every, self._what = write, clock, float(every), what
        self._last: Optional[Tuple[Optional[float], Optional[str]]] = None
        self._at: Optional[float] = None
        self.off = False

    def report(self, progress: Optional[float], state: Optional[str]) -> bool:
        """True when a write was made. ``progress`` and ``state`` are already checked (cw.vendor_percent, cw.vendor_word)."""
        if self.off:
            return False
        key = (progress, state)
        if self._last is None and key == (None, None):
            return False
        if key == self._last:
            return False
        now = self._clock()
        new_word = self._last is None or state != self._last[1]
        if self._at is not None and not new_word and now - self._at < self._every:
            return False
        self._at = now
        try:
            self._write(progress, state)
        except FilmFunctionMissing:
            self.off = True
            logger.warning("%s progress is not recorded: film_take_progress is missing (is 0246 applied?)", self._what)
            return False
        except Exception as e:  # noqa: BLE001 — reporting only; the next change tries again after the interval
            logger.warning("%s progress not recorded (%s)", self._what, type(e).__name__)
            return False
        self._last = key
        return True


class _Lease:
    """Keeps the segment's lease (and the running take's creative job) alive while this worker drives it. ``lost`` is set the moment
    the database says the segment is no longer this worker's."""

    def __init__(self, db, segment_id: str, worker_id: str, every: float):
        self.db = db
        self.segment_id = segment_id
        self.worker_id = worker_id
        self.every = every
        self.lost = threading.Event()
        self.job_id: Optional[str] = None
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def __enter__(self):
        if self.every > 0:
            self._thread = threading.Thread(target=self._run, daemon=True, name="film-lease")
            self._thread.start()
        return self

    def beat(self) -> None:
        try:
            if self.db.heartbeat(self.segment_id, self.worker_id) is False:
                self.lost.set()
                return
            job = self.job_id
            if job:
                self.db.heartbeat_job(job, self.worker_id)
        except Exception as e:  # a missed beat is not a lost lease
            logger.warning("segment %s: heartbeat failed (%s)", self.segment_id, type(e).__name__)

    def _run(self):
        while not self._stop.wait(self.every):
            self.beat()
            if self.lost.is_set():
                return

    def __exit__(self, *exc):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        return False


# ── the media side (ffmpeg_limits, the library) ─────────────────────────────

class Media:
    """The files of a take: copied from the media volume by id, registered into the library, a clip's last frame extracted, the
    narration laid out on the film's clock and measured. Every ffmpeg runs under ffmpeg_limits."""

    def __init__(self, store, media_root: Path, tools):
        self.store = store
        self.media_root = Path(media_root)
        self.tools = tools

    def copy_input(self, item: Mapping[str, Any], dest: Path, name: str) -> Path:
        from modules import media_library as ml  # noqa: PLC0415

        return ml.copy_source(self.media_root, str(item["asset_id"]), str(item.get("mime") or ""), list(item.get("variants") or ()),
                              dest, name=name)

    def store_file(self, path: Path, *, asset_id: str, org_id: str, provenance: Mapping[str, Any], expect_kind: str,
                   parent_asset_id: Optional[str] = None) -> dict:
        from modules import media_library as ml  # noqa: PLC0415

        return ml.store_generated(path, asset_id=asset_id, org_id=org_id, store=self.store, media_root=self.media_root,
                                  tools=self.tools, provenance=provenance, expect_kind=expect_kind, parent_asset_id=parent_asset_id)

    def _ffmpeg(self, argv: Sequence[str], timeout_s: float):
        from modules import ffmpeg_limits  # noqa: PLC0415

        return ffmpeg_limits.run(argv, timeout_s=timeout_s)

    def last_frame(self, video: Path, out: Path) -> Path:
        """The clip's last decoded frame as a PNG: seek to the last second and keep overwriting one image."""
        from modules import ffmpeg_limits  # noqa: PLC0415

        out.unlink(missing_ok=True)
        argv = [self.tools.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", *ffmpeg_limits.decode_thread_options(),
                "-sseof", "-1", "-i", str(video), *ffmpeg_limits.thread_options(), "-an", "-update", "1", "-y", str(out)]
        res = self._ffmpeg(argv, 120)
        if not res.ok or not out.is_file() or out.stat().st_size == 0:
            raise RuntimeError("last frame not extracted")
        return out

    def duration(self, path: Path) -> Optional[float]:
        from modules import media_library as ml  # noqa: PLC0415

        with open(path, "rb") as f:
            sniffed = ml.sniff(f.read(4096))
        if not sniffed:
            return None
        info = ml.run_probe(self.tools.ffprobe, Path(path), sniffed)
        d = info.duration
        return float(d) if d and d > 0 else None

    def narration_duration(self, path: Path, scene_seconds: float) -> Optional[float]:
        """Measure decoded audio on the same sample clock as the narration mix."""
        from modules import ffmpeg_limits  # noqa: PLC0415

        # Provider MP3 duration headers include codec padding. Measure the samples that
        # the mix will actually use, capped at the scene length so an oversized response
        # still fails the lead/tail check without decoding its whole file.
        argv = [self.tools.ffmpeg, "-v", "error", "-nostdin", "-nostats", "-protocol_whitelist", "file",
                *ffmpeg_limits.decode_thread_options(), "-i", str(path), "-map", "0:a:0", "-af", _NARRATION_DECODE,
                "-t", str(scene_seconds), "-progress", "pipe:2", "-f", "null", "-"]
        res = self._ffmpeg(argv, 120)
        positions = re.findall(r"^out_time_us=(\d+)$", res.tail, re.MULTILINE) if res.ok else []
        if not positions:
            return None
        # Round down to Film's millisecond clock so the last cut cannot extend past the mixed file.
        measured_ms = int(positions[-1]) // 1000
        return measured_ms / 1000 if measured_ms else None

    def narration_mix(self, clips: Sequence[Tuple[Path, float]], out: Path) -> Path:
        """One audio file on the film's clock: each scene's clip delayed to its start, mixed without normalisation (amix would
        otherwise lower every clip by the number of inputs)."""
        from modules import ffmpeg_limits  # noqa: PLC0415

        argv: List[str] = [self.tools.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin"]
        for path, _ in clips:
            argv += ["-protocol_whitelist", "file", *ffmpeg_limits.decode_thread_options(), "-i", str(path)]
        parts = [f"[{i}:a:0]{_NARRATION_DECODE},adelay={int(round(start * 1000))}:all=1[a{i}]"
                 for i, (_, start) in enumerate(clips)]
        graph = ";".join(parts) + ";" + "".join(f"[a{i}]" for i in range(len(clips))) + \
            f"amix=inputs={len(clips)}:normalize=0:duration=longest[out]"
        argv += [*ffmpeg_limits.thread_options(), "-filter_complex", graph, "-map", "[out]", "-c:a", "aac", "-b:a", "192k",
                 "-y", str(out)]
        res = self._ffmpeg(argv, 600)
        if not res.ok or not out.is_file() or out.stat().st_size == 0:
            raise RuntimeError("narration not mixed")
        return out

    def loudness(self, path: Path) -> Tuple[Optional[float], Optional[float]]:
        """(integrated LUFS, true peak dBTP) as ffmpeg's ebur128 measured them, or None for what it did not report."""
        from modules import ffmpeg_limits  # noqa: PLC0415

        argv = [self.tools.ffmpeg, "-hide_banner", "-nostdin", "-loglevel", "info", *ffmpeg_limits.decode_thread_options(),
                "-i", str(path), "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-"]
        res = self._ffmpeg(argv, 300)
        if not res.ok:
            return None, None
        return parse_ebur128(res.tail)


def _bool_switch(adapter: Any, capability: str) -> bool:
    """A single-price model that makes sound and whose adapter has a sound switch for this capability (LTX, Grok Imagine, Vidu,
    Seedance 2.x send ``generate_audio``/``audio``; Gemini Omni and MiniMax H3 have none). A silent model may refuse the field
    outright, and a model priced by its sound (kling-v3, seedance-1.5-pro) carries the sound the quote priced in ``params.audio``."""
    entry, inner = getattr(adapter, "entry", None), getattr(adapter, "adapter", None)
    if entry is None or getattr(entry, "priced_by_audio", True) is not False or getattr(entry, "audio_out", False) is not True:
        return False
    return capability in tuple(getattr(inner, "audio_capabilities", ()) or ())


def without_unused_sound(request: cw.GenerationRequest, adapter: Any,
                         scene: Optional[Mapping[str, Any]]) -> cw.GenerationRequest:
    """A clip on a single-price model asks the vendor for its sound exactly when its scene has lines (Atlas, 28 Nov).

    The film plays such a clip's sound only in a ``dialogue`` scene (modules/film_timeline.py, "A shot's own sound"), and a model
    that speaks may put unasked words into a scene that has none, so outside a dialogue scene the sound is not asked for at all where
    the adapter has a switch for it (``_bool_switch``), and in a dialogue scene it is asked for explicitly, never left to the vendor's
    default. It is never a price: these models' one price does not depend on it (schemas/model_registry.json), and ``params.audio``
    already set (a model priced by its sound: the option the quote priced) is never touched here.

    The role is the scene's saved ``sound_role`` (migration 0264), which ``FilmRest.scenes`` must select, or a dialogue scene's clip
    would be made silent and without its lines (tests/test_film_clip_sound.py RolesAreDefaultsToday and the lab's
    test_a_scene_sound_role_column_never_lands_without_the_worker_reading_it pin the read)."""
    if request.capability not in ("t2v", "i2v") or "audio" in request.params:
        return request
    if not _bool_switch(adapter, request.capability):
        return request
    speaks = (scene or {}).get("sound_role") == "dialogue"
    return replace(request, params={**request.params, "audio": speaks})


#: How a clip prompt names a line's language (0264's film_dialogue_prompt says the same words).
DIALOGUE_LANGS = {"uz": "Uzbek", "ru": "Russian", "en": "English"}


def _lines(scene: Optional[Mapping[str, Any]]) -> List[Mapping[str, Any]]:
    raw = (scene or {}).get("dialogue")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            raw = None
    return [x for x in raw if isinstance(x, Mapping)] if isinstance(raw, list) else []


#: What 0166's film_clean_text strips beyond the control and format categories (fillers and selectors that render as nothing).
_HIDDEN = frozenset("\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0") | frozenset(chr(c) for c in range(0x180b, 0x1810)) \
    | frozenset(chr(c) for c in range(0xfe00, 0xfe10)) | frozenset(chr(c) for c in range(0xfff0, 0xfffc))
#: A speaker is a name (0264, BR-0241-02): letters, combining marks U+0300-U+036F, digits, spaces, hyphens, periods and these apostrophes.
_NAME_EXTRA = frozenset(" .-\u02bb\u02bc\u2019")
_SAYS_IN = re.compile(r"says\s+in", re.I)


def _hidden(text: str) -> bool:
    if text != text.strip(" ") or "  " in text:
        return True
    for c in text:
        cat = unicodedata.category(c)
        if c in _HIDDEN or cat in ("Cc", "Cf", "Co", "Cs", "Cn", "Zl", "Zp") or (cat == "Zs" and c != " "):
            return True
    return False


def line_problem(line: Mapping[str, Any]) -> Optional[str]:
    """Why a saved line cannot go into a clip prompt, or None: 0264's film_dialogue rule, applied again before the paid call so the
    worker never sends what the database would refuse. Every check reads the text as written AND its NFKC form (BR-0241-01: U+FF02
    is a double quote after NFKC); the speaker must be a name (BR-0241-02)."""
    for field in ("speaker", "line"):
        raw = line.get(field)
        if not isinstance(raw, str):
            return f"{field} is not text"
        nf = unicodedata.normalize("NFKC", raw)
        if _hidden(raw) or _hidden(nf):
            return f"{field} holds a hidden character, a line break or a repeated space"
        if not raw.strip(" "):
            return f"{field} is empty"
        if '"' in nf:
            return f"{field} holds a double quote"
        if field == "speaker":
            if ":" in nf or _SAYS_IN.search(nf):
                return "speaker reads like part of the clip prompt"
            if any(not (c.isalpha() or c in "0123456789" or c in _NAME_EXTRA or 0x300 <= ord(c) <= 0x36f) for c in nf):
                return "speaker holds a character a name does not"
    if line.get("lang") not in DIALOGUE_LANGS:
        return "lang is not uz, ru or en"
    return None


def dialogue_prompt(lines: Sequence[Mapping[str, Any]]) -> str:
    """The lines as a clip prompt says them, one quoted line with its speaker and language each, joined by a space: the same text as
    0264's ``film_dialogue_prompt``, which the quote counts against the model's prompt limit (the lab pins the two equal). One form for
    every model family: each i2v adapter sends the prompt as written (stripped), and a quoted line with the speaker is how the vendors'
    own prompt guides show speech; nothing vendor-specific is guessed here."""
    return " ".join(f'{x["speaker"]} says in {DIALOGUE_LANGS[x["lang"]]}: "{x["line"]}"' for x in lines)


def clip_prompt(visual: str, lines: Sequence[Mapping[str, Any]]) -> str:
    """A spoken scene's clip prompt: the visual prompt, a line break, the lines (0264's ``film_clip_prompt``)."""
    if not lines:
        return visual
    if not (visual or "").strip(" "):
        return dialogue_prompt(lines)
    return f"{visual}\n{dialogue_prompt(lines)}"


def with_dialogue(request: cw.GenerationRequest, kind: str, scene: Optional[Mapping[str, Any]]) -> cw.GenerationRequest:
    """A dialogue scene's lines in its CLIP's prompt, and nowhere else.

    film_take_job (0198) sends the scene's one visual prompt to the key frame and the clip alike; the lines live in their own column
    (0264) so that an image model is never told 'says: "..."' (it draws the words). A key frame, a narration and a scene without lines
    are returned as they are. A dialogue scene is one shot (0264's film_save_scenes): an extend there, or a dialogue scene whose lines
    did not arrive, fails the take before the paid call rather than making the clip without its lines (rule 4)."""
    if (scene or {}).get("sound_role") != "dialogue" or request.capability not in ("t2v", "i2v"):
        return request
    lines = _lines(scene)
    if kind != "clip":
        raise _TakeFailed("bad_request", "a spoken scene is one shot, and this one has more: set the scene to one shot and start again")
    if any(line_problem(x) for x in lines):
        lines = []
    try:
        prompt = clip_prompt(str(request.params.get("prompt") or ""), lines)
    except (KeyError, TypeError):
        lines = []
    if not lines:
        raise _TakeFailed("bad_request", "the scene is spoken, but its lines could not be read: save the scene's lines again and "
                                         "start again")
    return replace(request, params={**request.params, "prompt": prompt})


def parse_ebur128(text: str) -> Tuple[Optional[float], Optional[float]]:
    """The Summary block of ffmpeg's ebur128 filter: ``I: -16.2 LUFS`` and, under True peak, ``Peak: -1.4 dBFS``."""
    summary = text[text.rfind("Summary:"):] if "Summary:" in text else ""
    if not summary:
        return None, None
    i = re.search(r"\bI:\s+(-?\d+(?:\.\d+)?)\s+LUFS", summary)
    p = re.search(r"True peak:\s+Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS", summary)
    lufs = float(i.group(1)) if i else None
    peak = float(p.group(1)) if p else None
    if lufs is not None and not -70 <= lufs <= 0:
        lufs = None
    return lufs, peak


# ── the driver ──────────────────────────────────────────────────────────────

class FilmOrchestrator:
    """Drives claimed segments. ``db`` is the service client (FilmRest, or a fake in tests); ``resolve_adapter`` is the creative
    worker's resolver (``model_id -> adapter | None``); ``media`` is :class:`Media` (or a fake)."""

    def __init__(self, db, resolve_adapter: cw.AdapterResolver, *, worker_id: str, media, out_dir: Path,
                 media_root: Optional[Path] = None, tools=None,
                 scrub: Callable[[str], str] = lambda s: s,
                 assemble: Optional[Callable[..., Any]] = None,
                 heartbeat_seconds: float = DEFAULT_HEARTBEAT_SECONDS,
                 poll_seconds: float = DEFAULT_POLL_SECONDS,
                 max_poll_seconds: float = DEFAULT_MAX_POLL_SECONDS,
                 stop: Optional[threading.Event] = None,
                 sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic,
                 now: Callable[[], float] = time.time,
                 env: Optional[Mapping[str, str]] = None):
        self.db = db
        self.resolve_adapter = resolve_adapter
        self.worker_id = worker_id
        self.media = media
        self.out_dir = Path(out_dir)
        self.media_root = media_root
        self.tools = tools
        self.scrub = scrub
        self._assemble = assemble
        self.heartbeat_seconds = heartbeat_seconds
        self.poll_seconds = poll_seconds
        self.max_poll_seconds = max_poll_seconds
        self.stop = stop or threading.Event()
        self.sleep = sleep
        self.clock = clock
        self.now = now
        self.env = os.environ if env is None else env
        self._lease: Optional[_Lease] = None

    # -- one claim -------------------------------------------------------------

    def run_once(self) -> Optional[DriveOutcome]:
        seg = self.db.claim(self.worker_id, STALE_MINUTES)
        if not seg:
            return None
        return self.drive(seg)

    def drive(self, seg: Mapping[str, Any]) -> DriveOutcome:
        sid = str(seg["id"])
        with _Lease(self.db, sid, self.worker_id, self.heartbeat_seconds) as lease:
            self._lease = lease
            try:
                return self._drive(seg, lease)
            except _Stop as s:
                logger.info("segment %s: stopped driving (%s); nothing settled here", sid, s.why)
                return DriveOutcome(sid, "left", s.why)
            except FilmRefused as r:
                if r.word == "lease_lost":
                    return DriveOutcome(sid, "left", "lease_lost")
                logger.warning("segment %s: refused (%s); left for the sweep", sid, r.word)
                return DriveOutcome(sid, "left", r.word)
            except (FilmUnavailable, cw.CreativeUnavailable) as e:
                # Nothing can be recorded now (0171's calls or 0036's job calls out of reach): the lease lapses and the next claim
                # resumes (a stored task id is polled). CreativeFunctionMissing is a CreativeUnavailable.
                logger.warning("segment %s: %s; left for the next claim", sid, type(e).__name__)
                return DriveOutcome(sid, "left", "db_unavailable")
            finally:
                self._lease = None
                shutil.rmtree(self.out_dir / sid, ignore_errors=True)

    def _check(self, lease: _Lease) -> None:
        if lease.lost.is_set():
            raise _Stop("lease_lost")
        if self.stop.is_set():
            raise _Stop("stopping")

    def _drive(self, seg: Mapping[str, Any], lease: _Lease) -> DriveOutcome:
        sid, org, film = str(seg["id"]), str(seg["org_id"]), str(seg["film_id"])
        asm = (seg.get("assembly") or {}).get("status")
        if asm == "running":
            # A worker died during the assembly: it is run again, under this lease (S11's contract).
            return self._assembly(seg, sid)
        if asm in ("completed", "failed"):
            return self._settle(sid, "completed" if asm == "completed" else "assembly_failed")
        deadline = _parse_ts(seg.get("deadline_at"))
        scenes = {str(s["id"]): s for s in self.db.scenes(film)}
        output_problem = self._output_problem(film, scenes)
        stopped = output_problem
        attempted: set = set()
        while True:
            self._check(lease)
            takes = self.db.takes(sid)
            nxt = self._next_take(takes, scenes, attempted)
            if nxt is None:
                break
            take, ready = nxt
            if stopped == "film_studio_off" and take["status"] == "planned":
                break
            if take["status"] == "planned":
                if output_problem:
                    break
                if deadline is not None and self.now() >= deadline:
                    stopped = "deadline"
                    break
                if seg.get("status") == "draining":
                    break
                if not ready or self._unassemblable(takes):
                    # A take failed for good, or this one can never begin because its input did: P4a refuses a film with any
                    # missing take (docs/FILM_STUDIO.md, Assembly), so every take begun from here on would be charged to the
                    # customer for a film that cannot come out (S2_GAPS G5: the narration was voiced and captured). Nothing new
                    # begins (rule 6); what is planned is skipped at 0 by the settle. A superseded attempt 1 is not "failed": its
                    # planned attempt 2 still runs. Takes already running were driven first (_next_take) and are unaffected.
                    stopped = "takes_failed"
                    break
                if not self.db.studio_on_for(org):
                    stopped = "film_studio_off"
                    break
            # film_begin_take is idempotent for a running take. film_take_job
            # checks the switch and only hands back an already-submitted job while off.
            attempted.add(str(take["id"]))
            try:
                began = self.db.begin_take(str(take["id"]), self.worker_id)
            except FilmRefused as r:
                if r.word == "not_running":  # drained, or past its deadline: nothing new begins
                    stopped = stopped or "deadline"
                    break
                if r.word == "film_studio_disabled":  # switched off since the last look: nothing new begins (0198)
                    stopped = "film_studio_off"
                    break
                if r.word == "take_not_planned":
                    continue
                raise
            if began.get("began") is False:
                # 0171 settled the segment itself (the hold is gone, or a refund waits on it): nothing more to do here.
                return DriveOutcome(sid, "settled_by_db", str(began.get("reason") or ""))
            if self._run_take(seg, take, lease, scenes.get(str(take.get("scene_id"))), output_problem) == "film_studio_off":
                stopped = "film_studio_off"
                # Another running take may still have a task to reconcile.
        return self._finish(sid, org, stopped)

    def _output_problem(self, film: str, scenes: Mapping[str, Mapping[str, Any]]) -> Optional[str]:
        # Segments queued before the quote gate may still be leased. Resume work
        # already sent to a provider, but don't submit new takes for an impossible cut.
        output = self.db.film_output(film)
        try:
            ft.frame_for(output["aspect"], output.get("resolution"))
        except ft.FilmTimelineRefused:
            return "film_output_format"
        try:
            ft.check_film_duration(sum(s["planned_seconds"] for s in scenes.values()))
        except ft.FilmTimelineRefused as e:
            return e.reason
        return None

    def _next_take(self, takes: Sequence[Mapping[str, Any]], scenes: Mapping[str, Mapping[str, Any]],
                   attempted: set) -> Optional[Tuple[Mapping[str, Any], bool]]:
        """The next take to run (a running one first: a worker before this one left it), and whether its inputs are there."""
        def pos(t):
            sc = scenes.get(str(t.get("scene_id"))) if t.get("scene_id") else None
            return int(sc["position"]) if sc else 10 ** 6

        todo = [t for t in takes if t["status"] in ("planned", "running") and str(t["id"]) not in attempted]
        if not todo:
            return None
        todo.sort(key=lambda t: (0 if t["status"] == "running" else 1, PHASE.get(t["kind"], 9), pos(t), int(t["shot_index"]),
                                 int(t["attempt"])))
        t = todo[0]
        return t, t["status"] == "running" or self._inputs_ready(t, takes, scenes)

    @staticmethod
    def _unassemblable(takes: Sequence[Mapping[str, Any]]) -> bool:
        """A take of this segment ended for good without a result. 0171 marks a failure 'failed' only when no retry is left (one
        with its retry left is 'superseded', and its attempt 2 is planned), and 'skipped' only at the settle."""
        return any(t["status"] in ("failed", "skipped") for t in takes)

    @staticmethod
    def _slot(takes, kind_ok: Callable[[str], bool], scene_id: str, shot: Optional[int]) -> Optional[str]:
        """The status of the newest attempt of a slot of this segment, or None when there is none."""
        rows = [t for t in takes if kind_ok(t["kind"]) and str(t.get("scene_id")) == scene_id
                and (shot is None or int(t["shot_index"]) == shot)]
        if not rows:
            return None
        return max(rows, key=lambda t: int(t["attempt"]))["status"]

    def _inputs_ready(self, t, takes, scenes) -> bool:
        """Every take this one starts (or ends) from is completed. The order guarantees each was tried before; one that did not
        complete failed for good."""
        if t["kind"] in ("keyframe", "narration"):
            return True
        sc = scenes.get(str(t.get("scene_id")))
        if sc is None:
            return False
        need: List[Optional[str]] = []
        clipish = lambda k: k in ("clip", "extend")  # noqa: E731
        if t["kind"] == "extend":
            need.append(self._slot(takes, clipish, str(sc["id"]), int(t["shot_index"]) - 1))
        elif sc.get("first_frame") == "keyframe":
            need.append(self._slot(takes, lambda k: k == "keyframe", str(sc["id"]), None))
        elif sc.get("first_frame") == "previous":
            prev = max((s for s in scenes.values() if int(s["position"]) < int(sc["position"])),
                       key=lambda s: int(s["position"]), default=None)
            need.append(self._slot(takes, clipish, str(prev["id"]), int(prev.get("shot_count") or 1)) if prev else None)
        if (t.get("params") or {}).get("end_frame") and sc.get("last_frame") == "next_keyframe":
            nxt = min((s for s in scenes.values() if int(s["position"]) > int(sc["position"])),
                      key=lambda s: int(s["position"]), default=None)
            need.append(self._slot(takes, lambda k: k == "keyframe", str(nxt["id"]), None) if nxt else None)
        return all(n == "completed" for n in need)

    # -- the end of the takes ----------------------------------------------------

    def _finish(self, sid: str, org: str, stopped: Optional[str]) -> DriveOutcome:
        takes = self.db.takes(sid)
        live = [t for t in takes if t["status"] != "superseded"]
        clips = any(t["kind"] in ("clip", "extend") and t["status"] == "completed" for t in live)
        if stopped is None and live and clips and all(t["status"] == "completed" for t in live):
            if not self.db.studio_on_for(org):
                return self._settle(sid, "film_studio_off")
            installed = self._assemble is not None or self._assembly_module() is not None
            if installed and not switch_on(self.env, ASSEMBLY_FLAG):
                # The assembly is installed but switched off: it is not begun, and the segment is left as it is (its takes are
                # made). 0171 settles it: the claim after its last lease, or the sweep at the deadline plus the grace.
                logger.warning("segment %s: every take is made, but %s is not 'on': the assembly is not begun", sid, ASSEMBLY_FLAG)
                return DriveOutcome(sid, "left", "assembly_switched_off")
            try:
                seg = self.db.begin_assembly(sid, self.worker_id)
            except FilmRefused as r:
                if r.word == "lease_lost":
                    raise
                logger.warning("segment %s: the assembly did not begin (%s)", sid, r.word)
                return self._settle(sid, "assembly_failed")
            if (seg.get("assembly") or {}).get("status") == "running":
                return self._assembly(seg, sid)
            return self._settle(sid, "assembly_failed")
        if stopped:
            return self._settle(sid, stopped)
        if any(t["status"] == "planned" for t in live) and not self.db.studio_on_for(org):
            # Takes were left unbegun because Film Studio is off (a running take reconciled while off can end the loop without
            # setting `stopped`): "takes_failed" would tell the person their takes failed when they were never tried (rule 5).
            return self._settle(sid, "film_studio_off")
        return self._settle(sid, "takes_failed" if any(t["status"] in ("failed", "planned", "skipped") for t in live)
                            else "incomplete")

    def _assembly(self, seg: Mapping[str, Any], sid: str) -> DriveOutcome:
        outcome = self._run_assembly(seg, sid)
        reason = "completed" if outcome.ok else (outcome.reason if isinstance(outcome.reason, str) and _WORD.match(outcome.reason)
                                                  else "assembly_failed")
        editor = outcome.editor if outcome.ok and isinstance(outcome.editor, str) else None
        if editor is not None and editor != "recorded":
            # The film completes and is charged for its master (film_assembly._record_completed says why), but the person gets no
            # "Open in editor". The settle word stays "completed", so this line and the outcome's `editor` are what name it: a
            # refused cut is a disagreement between this worker and the database, and must not read as a plain success. No
            # durable record yet (a film_events row needs a service-role function that does not exist).
            logger.error("segment %s: completed WITHOUT an editable cut (editor=%s): %s", sid,
                         editor if _WORD.match(editor) else "unrecognised", outcome.detail or "no detail")
        out = self._settle(sid, reason)
        return replace(out, editor=editor) if editor is not None else out

    @staticmethod
    def _assembly_module():
        """modules.film_assembly, or None when it is not installed on this worker (another module it fails to import is an error)."""
        try:
            return importlib.import_module("modules.film_assembly")
        except ModuleNotFoundError as e:
            if e.name != "modules.film_assembly":
                raise
            return None

    def _run_assembly(self, seg: Mapping[str, Any], sid: str) -> AssemblyOutcome:
        assemble = self._assemble
        mod = None
        if assemble is None:
            mod = self._assembly_module()
            assemble = getattr(mod, "assemble_segment", None) if mod is not None else None
            if assemble is None:
                # The assembly session's module is not deployed here: say so in the record, never guess an assembly.
                logger.error("segment %s: assembly_unavailable (modules.film_assembly is not installed)", sid)
                self._record_assembly_failed(sid)
                return AssemblyOutcome(False, None, "assembly_unavailable", "the assembly is not installed on this worker")
        try:
            out = assemble(dict(seg), worker_id=self.worker_id, db=self.db, media_root=self.media_root, tools=self.tools)
        except Exception as e:
            if isinstance(e, FilmRefused) and e.word == "lease_lost":
                raise  # not the assembly's failure: this worker no longer holds the segment
            if isinstance(e, (FilmUnavailable, cw.CreativeUnavailable)) or _assembly_raised(e, mod, "DbUnavailable"):
                # The database gave no decision: nothing was recorded and the assembly is still running. Nothing is settled here;
                # a later claim runs the assembly again (S11's contract).
                logger.warning("segment %s: the assembly could not reach the database; left for the next claim", sid)
                raise _Stop("assembly_db_unavailable") from None
            if _assembly_raised(e, mod, "AssemblyDisabled"):
                # Its own switch (NIGHTSHIFT_FILM_ASSEMBLY) is off: nothing recorded, nothing settled; 0171's expiry ends it.
                logger.warning("segment %s: the assembly is switched off (%s); left as it is", sid, ASSEMBLY_FLAG)
                raise _Stop("assembly_switched_off") from None
            # Its failure path is its own; one that raised otherwise may not have recorded, so the record says failed.
            logger.error("segment %s: the assembly raised %s", sid, type(e).__name__)
            self._record_assembly_failed(sid)
            return AssemblyOutcome(False, None, "assembly_failed", None)
        ok = bool(getattr(out, "ok", False))
        recorded = getattr(out, "recorded", None)
        if recorded is False:
            logger.warning("segment %s: the assembly says its outcome was not recorded", sid)
        return AssemblyOutcome(ok, getattr(out, "asset_id", None), getattr(out, "reason", None), getattr(out, "detail", None), recorded,
                               getattr(out, "editor", None))

    def _record_assembly_failed(self, sid: str) -> None:
        try:
            self.db.record_assembly(sid, self.worker_id, False, None)
        except FilmRefused as r:
            # Already ended (the assembly recorded its own outcome): 0171 answers that as it is, or as a conflict.
            logger.warning("segment %s: the failed assembly was not recorded here (%s)", sid, r.word)

    def _settle(self, sid: str, reason: str) -> DriveOutcome:
        out = self.db.settle(sid, self.worker_id, reason)
        settled = isinstance(out, Mapping) and (out.get("settled") is True or out.get("status") in ("settled", "released"))
        logger.info("segment %s: settle %s -> %s", sid, reason, "settled" if settled else "draining")
        return DriveOutcome(sid, "settled" if settled else "draining", reason)

    # -- one take ----------------------------------------------------------------

    def _run_take(self, seg: Mapping[str, Any], take: Mapping[str, Any], lease: _Lease,
                  scene: Optional[Mapping[str, Any]] = None, output_problem: Optional[str] = None) -> str:
        tid = str(take["id"])
        try:
            tj = self.db.take_job(tid, self.worker_id)
        except FilmRefused as r:
            if r.word == "lease_lost":
                raise
            if r.word == "film_studio_disabled":
                # 0198 refuses a running take without a submission while off.
                # End it with the switch's own word and leave its retry unstarted.
                self._fail(tid, None, "film_studio_off", "Film Studio was switched off before this take was sent")
                return "film_studio_off"
            return self._fail(tid, None, film_error_code(r.word), f"the take's job could not be made ({r.word})")
        if tj.get("ok") is not True:
            reason = str(tj.get("reason") or "bad_request")
            return self._fail(tid, None, film_error_code(reason), str(tj.get("detail") or reason))
        job = str(tj["job_id"])
        lease.job_id = job
        try:
            if output_problem and not (tj.get("provider_task_id") or tj.get("submit_started")):
                raise _TakeFailed("bad_request", f"film assembly cannot produce this output ({output_problem})")
            return self._make(seg, take, tj, job, lease, scene)
        except _TakeFailed as f:
            out = self._fail(tid, None if f.job_ended else job, f.code, f.message, f.units_done)
            # Switched off before the send: its retry is left unstarted, as when film_take_job refuses.
            return "film_studio_off" if f.code == "film_studio_off" else out
        finally:
            lease.job_id = None
            shutil.rmtree(self.out_dir / str(seg["id"]) / tid, ignore_errors=True)

    def _submitting(self, job: str) -> bool:
        """0036's 'submitting' step, the last database call before the paid one. 0287 refuses it with film_studio_disabled (the
        word film_take_job uses) when the organization's Film Studio went off after this worker's own check: the take ends now
        with the switch's word, its retry is left unstarted and its hold returned (0171), not left for the next claim."""
        try:
            return bool(self.db.advance_job(job, self.worker_id, "submitting"))
        except FilmRefused as r:
            if r.word == "film_studio_disabled":
                raise _TakeFailed("film_studio_off", "Film Studio was switched off before this take was sent") from None
            raise

    def _refused_at_the_last_gate(self, job: str) -> None:
        """advance 'submitting' answered False. When 0273's last gate is why (the model's vendor turned empty or low after the job
        was made: the database ended the job with provider_unavailable), the take ends with that word, not provider_error, and the
        job, already ended, is not finished again. Any other reason leaves the caller's provider_error (model_temporarily_off is a
        follow-up). A job whose end reason cannot be read is not passed off as a plain provider fault (silent-failure review): the take
        still fails, and its stored text says the reason is unknown (rule 5)."""
        try:
            code = self.db.job_error_code(job)
        except Exception as e:  # noqa: BLE001 - the take fails either way; what is lost is only the word, and the text says so
            logger.warning("job %s: 'submitting' was refused and its end reason could not be read (%s)", job, type(e).__name__)
            raise _TakeFailed("provider_error", "the take's job could not be sent, and why is unknown: its end reason could not be "
                                                "read (if its provider was unavailable, nothing was sent and nothing is charged)") from None
        if code == "provider_unavailable":
            raise _TakeFailed("provider_unavailable",
                              "the model was temporarily unavailable from its provider; nothing was sent and nothing is charged",
                              job_ended=True)

    def _fail(self, take_id: str, job_id: Optional[str], code: str, message: str, units_done: Optional[int] = None) -> str:
        code = code if code in FILM_ERROR_CODES else "provider_error"
        text = self.scrub(message or code)[:MAX_ERROR_CHARS]
        out = self.db.take_failed(take_id, self.worker_id, failure_kind(code), code, text, units_done)
        if job_id:
            try:
                self.db.finish_job(job_id, self.worker_id, False, error_code=code, error=text)
            except Exception as e:  # the job is a record; the take's money is 0171's and is already settled above
                logger.warning("take %s: its job's failure was not recorded (%s)", take_id, type(e).__name__)
        return "retried" if isinstance(out, Mapping) and out.get("retry_take_id") else "failed"

    def _make(self, seg, take, tj: Mapping[str, Any], job: str, lease: _Lease,
              scene: Optional[Mapping[str, Any]] = None) -> str:
        tid, kind = str(take["id"]), str(take["kind"])
        status, task = str(tj.get("job_status") or ""), tj.get("provider_task_id")
        if status in ("completed", "failed", "cancelled", "expired"):
            self._abandoned_call(seg, take, tj, job)
            raise _TakeFailed("worker_lost", "the take's job ended while no worker held it")
        if tj.get("job_worker") != self.worker_id:
            # film_take_job hands a live job to the lease holder; one it could not is lost (since 0198 no credit worker claims a
            # film job, so nobody else polls its task either).
            self._abandoned_call(seg, take, tj, job)
            raise _TakeFailed("worker_lost", "the take's job is no longer this worker's")
        model = str(take.get("model") or "")
        adapter = self.resolve_adapter(model)
        if adapter is None:
            raise _TakeFailed("auth", f"this worker has no adapter for {model}")
        work = self.out_dir / str(seg["id"]) / tid
        request = self._request(seg, take, tj, job)
        if task:
            if str(task).startswith(("sync:", "film-tts:")):
                # No row here: the worker that made the call polled a synchronous answer (and each narration scene) right after it,
                # and wrote its row then; what was lost is the storing (module doc, "Cost rows", for the one window not covered).
                raise _TakeFailed("no_output", "the worker stopped after the provider answered and before the result was stored")
            # The worker that submitted this task left it stored for this claim to poll. One whose poll answered (delivered or
            # failed) wrote the call's row before it left: the database is asked (resumed_call), so the call never gets two.
            call = cw.resumed_call(self.db, job)
            try:
                files = self._poll(adapter, str(task), request, work / "out", lease, call, self._take_progress(tid))
                return self._deliver(seg, take, tj, job, request, files, str(task), work, None, processing=status == "processing")
            except _TakeFailed:
                cw.record_unfinished_call(self.db, adapter, request, call)
                raise
        if tj.get("submit_started"):
            # The paid call may have reached the vendor: it is never made again (0171 plans the retry, charged once).
            raise _TakeFailed("worker_lost", "the worker stopped during the provider call; it is never submitted twice")
        # film_take_job checked the switch when it made the job, but 0124's advance_creative_job('submitting') checks only the
        # model switch: an org switched off in between would still be sent (Probe on #1013). Asked again right before the paid
        # call; the window left between this read and 'submitting' is closed by 0287, where 'submitting' itself refuses
        # film_studio_disabled (BR-0198-01): _submitting ends the take with the switch's word, as take_job's refusal does.
        if not self.db.studio_on_for(str(seg["org_id"])):
            raise _TakeFailed("film_studio_off", "Film Studio was switched off before this take was sent")
        if kind == "narration":
            return self._narration(seg, take, tj, job, request, adapter, work, lease)
        request = without_unused_sound(request, adapter, scene)
        request = with_dialogue(request, kind, scene)
        request = self._inputs(request, tj, adapter, work)
        self._still_on_sale(request)
        if not self._submitting(job):
            self._refused_at_the_last_gate(job)
            raise _TakeFailed("provider_error", "the take's job could not be sent (the model may be switched off)")
        try:
            task = adapter.submit(request)
        except Exception as e:
            raise _TakeFailed(film_error_code(cw.error_code_of(e), vendor_code=_vendor_code(adapter),
                                              http_status=getattr(e, "http_status", None), capability=request.capability),
                              cw.error_text_of(e)) from None
        # The vendor answered: from here the call has exactly one cost row, whatever the take's outcome (module doc, "Cost rows").
        call, stored = cw.VendorCall(), False
        try:
            if not task or not isinstance(task, str):
                raise _TakeFailed("no_output", "the provider accepted the take without a task id")
            try:
                ok = self.db.advance_job(job, self.worker_id, "submitted", task, {"model": model})
            except BaseException:
                # The database may have stored the task id and lost only its answer; then a claim polls the task and writes
                # its delivered row, which an estimate written here would hide. Written only once it says none was stored.
                stored = cw.task_may_be_stored(self.db, job, self.sleep)
                raise
            if not ok:
                raise _Stop("job_lost")
            stored = True
            files = self._poll(adapter, task, request, work / "out", lease, call, self._take_progress(tid))
            return self._deliver(seg, take, tj, job, request, files, task, work, None)
        except _TakeFailed:
            cw.record_unfinished_call(self.db, adapter, request, call)
            raise
        except BaseException:
            # Left without an outcome. With its task id stored (or maybe stored), the next claim polls the same task and writes
            # the row; without it, no claim ever will (submit_started with no task fails as worker_lost), so it is written here.
            if not stored:
                cw.record_unfinished_call(self.db, adapter, request, call)
            raise

    @staticmethod
    def _request(seg, take, tj: Mapping[str, Any], job: str) -> cw.GenerationRequest:
        return cw.GenerationRequest(job_id=job, org_id=str(seg["org_id"]), capability=str(tj["capability"]),
                                    model=str(take.get("model") or ""), params=dict(tj.get("params") or {}),
                                    quantity=float(take["quantity"]) if take.get("quantity") is not None else None)

    def _abandoned_call(self, seg, take, tj: Mapping[str, Any], job: str) -> None:
        """A take that ends as worker_lost with a task id stored: its call reached the vendor, and the worker that left it wrote no
        row (it left the task for a claim to poll, and none will now: 0171 failed the job after its last lease, or the job cannot
        be handed to this worker). Its failed_call estimate is written here, unless the database already holds the call's row.
        A completed job delivered, and its row is the delivered one's; a ``sync:``/``film-tts:`` key was polled, and its row
        written, by the worker that made the call. Reporting only: never raises, never changes the take's outcome."""
        task = tj.get("provider_task_id")
        if not task or not isinstance(task, str) or task.startswith(("sync:", "film-tts:")) or tj.get("job_status") == "completed":
            return
        try:
            call = cw.resumed_call(self.db, job)
            if call.recorded:
                return
            request = self._request(seg, take, tj, job)
            cw.record_unfinished_call(self.db, self.resolve_adapter(request.model), request, call)
        except Exception as e:  # noqa: BLE001 — reporting only
            logger.warning("job %s: the abandoned call's cost was not recorded (%s)", job, type(e).__name__)

    def _still_on_sale(self, request: cw.GenerationRequest) -> None:
        """The take's model must still be on sale for the take's capability right before the paid call (the creative worker's rule,
        modules/creative_worker.py "Still on sale"): a film is priced at start, and its takes run for hours after. Not on sale fails the
        take as ``bad_request`` (the closest word the live view has copy for: the person picks another model and starts again), charged
        0 by 0171; its one retry meets the same answer and fails for good, and the segment settles as takes_failed. Never another model.
        An answer that cannot be read raises CreativeUnavailable: nothing is sent, and the drive is left for the next claim.

        An operator preview (0139's hidden, ``operator_preview`` row) passes only for the operator's own credits-exempt organization,
        whose films only a platform admin can start (start_film), and only while the row is still runnable for the take's capability
        (cw.operator_preview_runnable: hidden, verified, listed, not past its shutdown date; and not switched off). Since 0235 the
        quote and the start let such a film through for the operator; a customer's film never reaches here with a hidden model, and
        its takes are still asked with previews off, so a model hidden after its start fails the take as before."""
        gone = cw.not_on_sale(self.db, request.model, request.capability, request.org_id,
                              previews=credit_rules.is_exempt(request.org_id))
        if gone is not None:
            code, _ = gone
            raise _TakeFailed("bad_request", f"{request.model} is no longer on sale for {request.capability} ({code}); "
                                             "nothing was sent and this take is not charged. Choose another model and start again")

    def _inputs(self, request: cw.GenerationRequest, tj: Mapping[str, Any], adapter, work: Path) -> cw.GenerationRequest:
        """The take's pictures, as the database named them (film_take_job: since 0264 the film's references as they were at Start),
        copied by id; the style kit and @characters through the creative worker's own path (creative_job_style, which asks the rights
        acknowledgement again), held to the pictures the film was started with."""
        first, end, refs = None, None, []
        try:
            for i, item in enumerate(tj.get("inputs") or []):
                role = item.get("role")
                if role == "first":
                    first = self.media.copy_input(item, work / "input", "source")
                elif role == "end":
                    end = self.media.copy_input(item, work / "input", "end")
                elif role == "reference":
                    refs.append(self.media.copy_input(item, work / "input", f"film_ref_{i}"))
        except Exception as e:
            raise _TakeFailed("bad_request", f"an input picture could not be read ({type(e).__name__})") from None
        # film_price allowed the take's references against the model's limit, but a character can be given more pictures after Start
        # (0239, B5): such a take is failed here, by name and with the remedy, before the style is read or anything is sent.
        limit = getattr(getattr(adapter, "entry", None), "image_refs_max", None)
        if refs and isinstance(limit, int) and len(refs) > limit:
            raise _TakeFailed("bad_request", f"this scene now has {len(refs)} reference pictures and {request.model} takes {limit} "
                                             "(a character was given more pictures after the price was set); remove some pictures, "
                                             "or choose a key-frame model that takes them all, then start again")
        if request.capability == "i2v" and first is None:
            raise _TakeFailed("bad_request", "the picture this shot starts from is not there")
        if request.params.get("end_asset_id") and end is None:
            raise _TakeFailed("bad_request", "the picture this shot must end on is not there")
        request = replace(request, input_files=(first,) if first else (), end_file=end)
        if cw.cs.wants_style(request.capability, request.params):
            helper = cw.CreativeWorker(self.db.creative, self.resolve_adapter, worker_id=self.worker_id, out_dir=work,
                                       media_root=self.media_root)
            try:
                # The film's own references go in front of the style pictures (below), so the kit and the @characters get only the
                # slots they leave: counted the way film_price counts them (0239), never more than the adapter takes.
                # A film queued since 0264 sends the kit's and the @characters' pictures it was started with (film_take_job's
                # style_refs, films.ref_snapshot): a picture added after Start does not change a running film. A film queued before
                # 0264 has none (style_refs null, or no key from a database without 0264) and reads them live, as it always did: that
                # fallback is about the film's history, not a quieter way to send something else. The @names are the visual
                # prompt's (film_take_job's params), never a spoken clip's lines, as creative_job_style and the snapshot read them:
                # without that prompt the take fails here, never checked against the request's prompt that carries the lines.
                stored = (tj.get("params") or {}).get("prompt") if isinstance(tj.get("params") or {}, Mapping) else None
                if tj.get("style_refs") is not None and not isinstance(stored, str):
                    raise _TakeFailed("bad_request", "the take's prompt as the database stored it could not be read, so its @names "
                                                     "cannot be checked against the pictures the film was started with; nothing "
                                                     "was sent and this take is not charged")
                request = helper._style(replace(request, job_id=request.job_id), adapter, reserved_slots=len(refs),
                                        snapshot=tj.get("style_refs"), stored_prompt=stored)
            except cw._Refused as r:
                raise _TakeFailed("bad_request", r.message) from None
        if refs:
            request = replace(request, reference_files=tuple(refs) + tuple(request.reference_files))
        return request

    def _take_progress(self, take_id: str) -> Optional[TakeProgress]:
        write = getattr(self.db, "take_progress", None)
        if not callable(write):
            return None
        return TakeProgress(lambda p, w: write(take_id, self.worker_id, p, w), clock=self.clock)

    def _poll(self, adapter, task: str, request: cw.GenerationRequest, out: Path, lease: _Lease, call: cw.VendorCall,
              progress: Optional[TakeProgress] = None) -> List[Path]:
        deadline = self.clock() + self.max_poll_seconds
        errors = 0
        while True:
            self._check(lease)
            try:
                res = adapter.poll(task, request, out)
                errors = 0
            except Exception as e:
                code = cw.error_code_of(e)
                errors += 1
                if code not in cw.RETRYABLE_POLL_CODES or errors >= MAX_POLL_ERRORS:
                    raise _TakeFailed(film_error_code(code, capability=request.capability), cw.error_text_of(e)) from None
                res = cw.ProviderPoll(cw.PENDING)
            else:
                if progress is not None and res.state == cw.PENDING:
                    # Only a real answer: a poll that failed says nothing about the vendor, and must not wipe what it said.
                    progress.report(getattr(res, "progress", None), getattr(res, "vendor_state", None))
            if res.state == cw.SUCCEEDED:
                files = [Path(f) for f in res.files if Path(f).is_file() and Path(f).stat().st_size > 0]
                if not files:
                    cw.record_unfinished_call(self.db, adapter, request, call, res.usage)
                    raise _TakeFailed("no_output", "the provider reported success without an output file")
                # Written now, before 'processing' or the storing can be refused or lost: a job ended after this (0171's
                # worker_lost, the sweep) finds this measured row, where a deferred write left _abandoned_call to estimate a call
                # the vendor delivered and billed. A claim that resumes the task polls again and finds it (cw.resumed_call).
                call.deliver(res.usage)
                cw.record_call_cost(self.db, request.job_id, res.usage, call)
                return files
            if res.state == cw.FAILED:
                cw.record_unfinished_call(self.db, adapter, request, call, res.usage)
                raise _TakeFailed(film_error_code(res.error_code, capability=request.capability),
                                  res.error or "the provider failed the task")
            if self.clock() >= deadline:
                raise _TakeFailed("timeout", f"the provider did not finish within {int(self.max_poll_seconds)} s")
            self.sleep(self.poll_seconds)

    def _narration(self, seg, take, tj, job: str, request: cw.GenerationRequest, adapter, work: Path, lease: _Lease) -> str:
        """One scene at a time, on the film's clock (module doc). The whole narration or nothing: a scene that fails, or a voice that
        does not fit its scene, fails the take (0171: a narration that voiced part of its text is thrown away and charged 0)."""
        scenes = sorted(tj.get("narration") or [], key=lambda s: int(s["position"]))
        start, plan = 0.0, []
        for s in scenes:
            text = str(s.get("narration") or "")
            if text.strip():
                plan.append((s, text, start))
            start += float(s["planned_seconds"])
        if not plan:
            raise _TakeFailed("bad_request", "the film has no narration text")
        self._still_on_sale(request)
        if not self._submitting(job):
            self._refused_at_the_last_gate(job)
            raise _TakeFailed("provider_error", "the narration's job could not be sent (the model may be switched off)")
        voiced, clips, segments, first_task = 0, [], [], None
        for n, (s, text, scene_start) in enumerate(plan):
            self._check(lease)
            req = replace(request, params={**request.params, "prompt": text})
            try:
                task = adapter.submit(req)
            except Exception as e:
                raise _TakeFailed(film_error_code(cw.error_code_of(e), vendor_code=_vendor_code(adapter),
                                                  http_status=getattr(e, "http_status", None), capability="tts"),
                                  cw.error_text_of(e), voiced or None) from None
            first_task = first_task or task
            # Each scene is its own paid call and its own row. None of them is stored as a task id until every scene is voiced,
            # so a narration left here for any reason is never polled again: every scene's row is written here.
            call = cw.VendorCall()
            try:
                files = self._poll(adapter, str(task), req, work / f"scene_{n}", lease, call)
            except BaseException:
                cw.record_unfinished_call(self.db, adapter, req, call)
                raise
            scene_seconds = float(s["planned_seconds"])
            seconds = self.media.narration_duration(files[0], scene_seconds)
            if seconds is None:
                raise _TakeFailed("no_output", "a scene's narration could not be measured", voiced + len(text))
            if NARRATION_LEAD_S + seconds + NARRATION_TAIL_S > scene_seconds:
                raise _TakeFailed("bad_request", f"scene {int(s['position']) + 1} narrates {seconds:.1f} s in a "
                                                 f"{s['planned_seconds']} s scene: shorten its narration or lengthen the scene",
                                  voiced + len(text))
            voiced += len(text)
            at = round(scene_start + NARRATION_LEAD_S, 3)
            clips.append((files[0], at))
            segments.append({"scene_id": str(s["scene_id"]), "start_s": at, "end_s": round(at + seconds, 3)})
        task_id = f"film-tts:{len(plan)}:{first_task}"[:512]
        if not self.db.advance_job(job, self.worker_id, "submitted", task_id, {"model": request.model}):
            raise _Stop("job_lost")
        try:
            mixed = self.media.narration_mix(clips, work / "narration.m4a")
        except Exception as e:
            raise _TakeFailed("no_output", f"the narration could not be laid out ({type(e).__name__})", voiced) from None
        lufs, peak = self.media.loudness(mixed)
        extra = {"segments": segments, "loudness_lufs": lufs, "true_peak_db": peak}
        return self._deliver(seg, take, tj, job, request, [mixed], task_id, work, extra)

    def _deliver(self, seg, take, tj, job: str, request: cw.GenerationRequest, files: Sequence[Path], task: str, work: Path,
                 narration: Optional[Mapping[str, Any]], *, processing: bool = False) -> str:
        """Register the result (and a clip's last frame) through the job, then hand it to film_take_succeeded. ``processing``: a
        resumed job that was already storing (0036 moves it there once); the same asset ids make a second store the same rows."""
        tid, kind, org = str(take["id"]), str(take["kind"]), str(seg["org_id"])
        if not processing and not self.db.advance_job(job, self.worker_id, "processing"):
            raise _Stop("job_lost")
        provenance = narration_provenance(job, tid, narration) if kind == "narration" else {
            "job_id": job, "film_take_id": tid, "capability": request.capability, "model": request.model,
            "rights": "generated_for_org"}
        if kind != "narration" and isinstance(request.params.get("audio"), bool):
            # What the vendor was asked for, beside what the file turns out to carry (the assembly probes that).
            provenance["audio_requested"] = request.params["audio"]
        aid = str(uuid.uuid5(ASSET_NS, f"{job}:0"))
        try:
            self.media.store_file(files[0], asset_id=aid, org_id=org, provenance=provenance, expect_kind=OUTPUT_KIND[kind])
        except Exception as e:
            raise _TakeFailed("no_output", f"the result could not be stored ({type(e).__name__})") from None
        if not self.db.attach_job_assets(job, self.worker_id, [aid]):
            raise _Stop("job_lost")
        last = None
        if kind in ("clip", "extend"):
            last = str(uuid.uuid5(ASSET_NS, f"{job}:last_frame"))
            try:
                png = self.media.last_frame(files[0], work / "last_frame.png")
                self.media.store_file(png, asset_id=last, org_id=org, expect_kind="image", parent_asset_id=aid,
                                      provenance={"job_id": job, "film_take_id": tid, "role": "last_frame", "source_asset_id": aid})
            except Exception as e:
                # The next shot starts from this frame: without it the chain is broken, so the take fails (rule 4).
                raise _TakeFailed("no_output", f"the clip's last frame could not be extracted ({type(e).__name__})") from None
            if not self.db.attach_job_assets(job, self.worker_id, [aid, last]):
                raise _Stop("job_lost")
        # What this worker measured, for 0171's record only: 0171 charges by the length register_asset recorded, never by this.
        seconds = None
        if kind != "keyframe":
            try:
                seconds = self.media.duration(files[0])
            except Exception:  # noqa: BLE001 — a reported number is optional; the recorded one decides
                seconds = None
            seconds = round(float(seconds), 2) if seconds is not None and 0.01 <= float(seconds) <= 600 else None
        try:
            out = self.db.take_succeeded(tid, self.worker_id, seconds, aid, last, task)
        except FilmRefused as r:
            if r.word in ("lease_lost", "take_not_running"):
                raise
            # 0171 refused the result itself (not a live file of the right kind): the take delivered nothing.
            raise _TakeFailed("no_output", f"the result was refused ({r.word})") from None
        accepted = isinstance(out, Mapping) and out.get("accepted") is True
        if accepted:
            result = {"asset_ids": [aid] + ([last] if last else []), "storage": "library"}
            self.db.finish_job(job, self.worker_id, True, result=result)
            return "completed"
        self.db.finish_job(job, self.worker_id, False, error_code="too_short", error="the clip is shorter than it was confirmed for")
        return "retried" if isinstance(out, Mapping) and out.get("retry_take_id") else "failed"


def narration_provenance(job: str, take: str, narration: Optional[Mapping[str, Any]]) -> dict:
    """The narration file's provenance, the assembly's contract (S11): film_take_id, the per-scene segments in the file's time on the
    film's clock, and the measured loudness (null when not measured, never a default). No word timings: 0038 caps a provenance at
    16 KB and a film's words do not fit (the captions come from the assembly's own transcription). Plus the job id, which is not the
    contract's but 0046's: attach_creative_job_assets refuses a file whose provenance does not name the job that made it."""
    n = dict(narration or {})
    return {"job_id": job, "film_take_id": take, "segments": list(n.get("segments") or []),
            "loudness_lufs": n.get("loudness_lufs"), "true_peak_db": n.get("true_peak_db")}


# ── the database (PostgREST, service key) ───────────────────────────────────

class FilmRest:
    """0171's and 0198's service functions over Supabase REST with the service key, plus the reads the driver needs and the creative
    job calls (0036/0046) through the creative worker's own client."""

    def __init__(self, url: str, service_key: str, *, timeout: float = 30.0, session=None):
        import requests  # noqa: PLC0415

        self.url = url.rstrip("/")
        self._key = service_key
        self._timeout = timeout
        self._http = session or requests.Session()
        self._lock = threading.Lock()
        self.creative = cw.CreativeRest(url, service_key, timeout=timeout)

    def _headers(self) -> dict:
        return {"apikey": self._key, "Authorization": f"Bearer {self._key}", "Content-Type": "application/json"}

    def rpc(self, name: str, body: dict):
        try:
            with self._lock:
                r = self._http.post(f"{self.url}/rest/v1/rpc/{name}", json=body, timeout=self._timeout, headers=self._headers())
        except Exception as e:
            raise FilmUnavailable(f"{name}: {type(e).__name__}") from None
        if r.status_code == 404:
            raise FilmFunctionMissing(f"{name}: HTTP 404 (is its migration applied?)")
        if 400 <= r.status_code < 500:
            word, detail = "", ""
            try:
                j = r.json()
                word, detail = str(j.get("message") or ""), str(j.get("details") or "")[:300]
            except ValueError:
                pass
            if re.match(r"^[a-z][a-z0-9_]{0,63}$", word):
                raise FilmRefused(word, detail)
            raise FilmUnavailable(f"{name}: HTTP {r.status_code}")
        if r.status_code >= 300:
            raise FilmUnavailable(f"{name}: HTTP {r.status_code}")
        try:
            return r.json()
        except ValueError:
            return None

    def _select(self, table: str, params: dict) -> list:
        try:
            with self._lock:
                r = self._http.get(f"{self.url}/rest/v1/{table}", params=params, timeout=self._timeout, headers=self._headers())
        except Exception as e:
            raise FilmUnavailable(f"{table}: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise FilmUnavailable(f"{table}: HTTP {r.status_code}")
        out = r.json()
        return out if isinstance(out, list) else []

    # 0171 / 0198
    def claim(self, worker_id: str, stale_minutes: int = STALE_MINUTES) -> Optional[dict]:
        out = self.rpc("film_claim_segment", {"p_worker": worker_id, "p_stale_after": f"{int(stale_minutes)} minutes"})
        return out if isinstance(out, dict) else None

    def heartbeat(self, segment: str, worker_id: str) -> bool:
        return bool(self.rpc("film_heartbeat_segment", {"p_segment": segment, "p_worker": worker_id}))

    def take_progress(self, take: str, worker_id: str, progress: Optional[float], vendor_state: Optional[str]) -> bool:
        """0246: a running take's vendor percent and status word. False when the take is not this worker's running take."""
        return bool(self.rpc("film_take_progress", {"p_take": take, "p_worker": worker_id, "p_progress": progress,
                                                     "p_vendor_state": vendor_state}))

    def studio_on_for(self, org: str) -> bool:
        return self.rpc("film_studio_on_for", {"p_org": org}) is True

    def begin_take(self, take: str, worker_id: str) -> dict:
        return self.rpc("film_begin_take", {"p_take": take, "p_worker": worker_id}) or {}

    def take_job(self, take: str, worker_id: str) -> dict:
        return self.rpc("film_take_job", {"p_take": take, "p_worker": worker_id}) or {}

    def take_succeeded(self, take, worker_id, seconds, result, last_frame, task) -> dict:
        return self.rpc("film_take_succeeded", {"p_take": take, "p_worker": worker_id, "p_output_seconds": seconds,
                                                "p_result_asset": result, "p_last_frame_asset": last_frame,
                                                "p_provider_task_id": task}) or {}

    def take_failed(self, take, worker_id, failure, code, error=None, units_done=None) -> dict:
        return self.rpc("film_take_failed", {"p_take": take, "p_worker": worker_id, "p_failure": failure, "p_error_code": code,
                                             "p_error": error, "p_units_done": units_done}) or {}

    def begin_assembly(self, segment: str, worker_id: str) -> dict:
        return self.rpc("film_begin_assembly", {"p_segment": segment, "p_worker": worker_id}) or {}

    def record_assembly(self, segment: str, worker_id: str, ok: bool, result: Optional[str]) -> dict:
        return self.rpc("film_record_assembly", {"p_segment": segment, "p_worker": worker_id, "p_ok": ok,
                                                 "p_result_asset": result}) or {}

    def settle(self, segment: str, worker_id: str, reason: str) -> dict:
        return self.rpc("film_settle_segment", {"p_segment": segment, "p_worker": worker_id, "p_reason": reason}) or {}

    def expire(self) -> int:
        out = self.rpc("film_expire_segments", {})
        return int(out) if isinstance(out, int) else 0

    # 0212
    def sweep(self, runner: str) -> int:
        """film_expire_segments through 0212's film_sweep, which records that this runner swept (G2: "it ran" is a measurement). How
        many segments it moved. A sweep that failed in the database is recorded there and raised here, by its SQLSTATE only."""
        try:
            out = self.rpc("film_sweep", {"p_runner": runner})
        except FilmFunctionMissing:
            raise FilmFunctionMissing("film_sweep: HTTP 404 (migration 0212_film_sweep.sql is not applied)") from None
        if not isinstance(out, dict) or out.get("ok") is not True:
            code = str(out.get("error") or "") if isinstance(out, dict) else ""
            raise FilmUnavailable(f"film_sweep: the sweep failed ({code if re.match(r'^[0-9A-Z]{5}$', code) else 'no answer'})")
        n = out.get("settled")
        return int(n) if isinstance(n, int) and not isinstance(n, bool) else 0

    def sweep_status(self) -> Optional[dict]:
        """0212's film_sweep_status(): counts and times, read only. None when the answer is not an object."""
        try:
            out = self.rpc("film_sweep_status", {})
        except FilmFunctionMissing:
            raise FilmFunctionMissing("film_sweep_status: HTTP 404 (migration 0212_film_sweep.sql is not applied)") from None
        return out if isinstance(out, dict) else None

    def takes(self, segment: str) -> list:
        return self._select("film_takes", {"segment_id": f"eq.{segment}",
                                           "select": "id,kind,scene_id,shot_index,attempt,status,model,params,quantity"})

    def film_output(self, film: str) -> dict:
        rows = self._select("films", {"id": f"eq.{film}", "select": "aspect,resolution"})
        if not rows or not isinstance(rows[0], dict) or "aspect" not in rows[0]:
            raise FilmUnavailable("films: output settings unavailable")
        return rows[0]

    def scenes(self, film: str) -> list:
        return self._select("film_scenes", {"film_id": f"eq.{film}",
                                            "select": "id,position,first_frame,last_frame,shot_count,planned_seconds,"
                                                      "sound_role,dialogue"})

    # the take's creative job (0036, 0046, 0037)
    def heartbeat_job(self, job: str, worker_id: str):
        return self.creative.heartbeat(job, worker_id)

    def advance_job(self, job, worker_id, step, task=None, route=None) -> bool:
        if step == "submitting":
            # Through this client's rpc, which reads a refusal's word (FilmRefused): 0287 refuses a film take's 'submitting' with
            # film_studio_disabled, which CreativeRest would report only as the database out of reach. Same function, same body.
            return bool(self.rpc("advance_creative_job", {"p_job": job, "p_worker": worker_id, "p_step": step,
                                                          "p_provider_task_id": task, "p_route": route}))
        return self.creative.advance(job, worker_id, step, task, route)

    def job_error_code(self, job) -> Optional[str]:
        """Why the take's job ended, when it did (0273's last gate writes provider_unavailable). The service key reads the row."""
        rows = self._select("creative_jobs", {"select": "error_code", "id": f"eq.{job}", "limit": "1"})
        code = rows[0].get("error_code") if rows and isinstance(rows[0], dict) else None
        return code if isinstance(code, str) else None

    def attach_job_assets(self, job, worker_id, assets) -> bool:
        return self.creative.attach_assets(job, worker_id, assets)

    def finish_job(self, job, worker_id, ok, *, result=None, error_code=None, error=None):
        return self.creative.finish(job, worker_id, ok, result=result, error_code=error_code, error=error)

    def record_cost(self, job, usage):
        return self.creative.record_cost(job, usage)

    def has_cost(self, job) -> bool:
        return self.creative.has_cost(job)

    def job_task(self, job) -> Optional[str]:
        return self.creative.job_task(job)

    # still on sale, right before a take's paid call (cw.not_on_sale)
    def on_sale(self, capability):
        return self.creative.on_sale(capability)

    def model_switched_on(self, model):
        return self.creative.model_switched_on(model)

    def registry_row(self, model):
        return self.creative.registry_row(model)


__all__ = ["AssemblyOutcome", "DriveOutcome", "FILM_ERROR_CODES", "FilmOrchestrator", "FilmRefused", "FilmRest", "FilmUnavailable",
           "Media", "NARRATION_LEAD_S", "film_error_code", "failure_kind", "narration_provenance", "parse_ebur128"]
