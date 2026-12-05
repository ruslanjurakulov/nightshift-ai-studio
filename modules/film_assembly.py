"""Film Studio P4b: one assembling segment → one finished, registered mp4 (server-side only).

S6's film worker (tools/film_worker.py, its own film-worker container: the worker image, the media volume, a 3 GB
memory limit; the measured assembly peaks at 572 MB in one ffmpeg and 535 MB anonymous, the rest of its 2.9 GB high-water
mark being reclaimable page cache, docs/FILM_ASSEMBLY_MEASUREMENT.md) holds the segment's lease for its whole
life. When every take is terminal it calls ``film_begin_assembly`` (0171: ``assembly_status`` planned →
running) and then :func:`assemble_segment` here, on the same lease and with its heartbeat still running. From
there through recording the result everything is this module's; the worker settles afterwards. The contract is
written out in docs/studio/NIGHTSHIFT_AI.md ("Assembly handoff").

Why it is shaped this way
-------------------------
* **On the holder's lease.** Every 0171 service call is gated on ``film_segments.worker_id`` and there is no
  hand-off function, so the assembly runs inside the lease holder's process. A lease CAN still move under a
  running assembly: ``film_claim_segment`` re-takes a segment whose heartbeat went stale. So each attempt works in
  its own folder, checks the lease again just before it registers anything, and when it learns it lost the
  segment after registering, asks 0200's ``film_discard_unrecorded_assembly`` to remove the file if nobody
  recorded it (Breach BR-P4B-01, -02).
* **The assembly has no hold of its own.** It is a line inside the segment's ``fm-<id>`` hold. "Releasing" it
  means ``film_record_assembly(ok=false)``, which charges 0; the worker's settle then captures only what the
  takes charged and releases the rest. Every path out that is a *decision* (a refusal, a bad output, an
  unexpected exception) records a failure first. What is NOT a decision is not recorded: the database being
  unreachable or answering 5xx (Lens L1: a 503 on the success record must not throw a paid film away), a lost
  lease (the new holder records), an assembly that is not running. Then the assembly stays running, the next
  claim calls this again, and 0171's attempt cap and deadline end it at 0 if it never comes back.
* **Idempotent per cut.** The master's asset id is a uuid5 of the segment and the cut's sha256, and the captions
  that go into the cut are cached per narration file (Whisper at temperature 0, read back on a retry), so a
  retry computes the same cut, finds the file a crashed attempt registered and records it without rendering
  again. A retry after the record is answered by 0171 once only: no double charge.
* **Editable source.** ``film_record_editor_assembly`` records the completed master and its original timeline,
  caption cues, and chosen takes in the same transaction. The original completion RPC supports older schemas.
* **No silent quality fallback (CLAUDE.md rule 4).** A missing or unfinished clip, captions asked for and not
  producible (a word the narration's segments do not place included), too little disk for the fast
  intermediates, a render that used ``render_backend``'s compact (second lossy generation) encode anyway, an
  output whose length, frame or sound is not what the cut says, or a review copy missing or above 50 MB: each one
  fails the assembly by name, at 0 credits, with the remedy in ``detail``. A shorter film is never rendered.
* **The sound is mastered before the picture** (``modules/film_mix.py``, S2): the shots' own sound as one stem,
  the editor's audio graph as a premaster, one two-pass loudness pass, and the final pass muxes that one file.
  Every shown shot's video is probed for a sound track first (the library does not record it), so the cut can
  refuse a shot whose sound the film needs and that has none, before anything renders. The loudness pass's
  result (linear, or loudnorm's dynamic mode when a linear gain cannot meet the target, labelled as such) goes on
  the master's provenance and the outcome, so the person sees it.
* **Server-side and flagged.** Nothing here is reachable from a browser. ``NIGHTSHIFT_FILM_ASSEMBLY=on`` is a
  kill switch (default off). Which organizations is the database's single answer:
  ``film_studio_on_for(org)`` (S6's migration; the global Film Studio switch and the organization's own flag).
  Missing (not applied), refused or not a plain ``true``: not assembled.

The price is never read or computed here. 0171 charges the recorded length of the registered file at the
segment's confirmed ``film_assembly_minute`` rate (quoted through ``quote_film`` / ``creative_price`` when the
film started). This module only decides whether there is a file to charge for.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

from modules import editor_export
from modules import film_editor_snapshot
from modules import film_mix
from modules import film_timeline as ft
from modules import film_whisper as fw
from modules import media_library as ml
from modules import render_backend
from modules import timeline as tl
from modules import timeline_render

logger = logging.getLogger(__name__)

#: The work folder under the media volume: <segment>/<attempt>, one per attempt, removed on every way out.
WORK_DIRNAME = ".film-assembly"
#: Word timings already transcribed, per narration file, so a retry builds the same cut (Lens L5).
CACHE_DIRNAME = ".film-assembly-cache"
#: Namespace of the master's asset id: uuid5(NS, "<segment>:<cut sha256>").
ASSET_NS = uuid.UUID("6f1c7a3e-2b8d-5e44-9a61-0c5e2f8d4b17")

#: How far the rendered file's length may differ from the cut's: two frames at 24 fps, plus the AAC
#: encoder's priming (about 21 ms at 48 kHz). The editor's render pads or trims to the frame, so a bigger
#: difference is a scene or a sound that did not make it, never rounding.
DURATION_TOLERANCE_S = 0.12
#: The review copy (the library's 480p proxy) must fit one object of the Supabase free tier
#: (CLAUDE.md "Known ceilings": 50 MB), so it can be copied to the previews bucket as it is.
REVIEW_COPY_MAX_BYTES = 50 * 1000 * 1000
#: What the review copy is encoded to fit, below REVIEW_COPY_MAX_BYTES: crf 28 alone is constant quality, so its size
#: follows the footage, and real AI clips gave 49.37 MB for a 10-minute 16:9 film (98.7 % of the ceiling; cross-fades
#: about 1.28 times more, so ~63 MB expected), which failed a paid, rendered film over its preview
#: (docs/studio/S4_GAPS.md G2). 5 MB of headroom is for the mp4 container and the VBV's overshoot of its average.
REVIEW_TARGET_BYTES = 45 * 1000 * 1000
#: The review copy's AAC rate (media_library.proxy_command, -b:a 96k), taken off the budget before the video's cap.
REVIEW_AUDIO_KBPS = 96
#: The lowest video cap: a guard only. At film_timeline.MAX_FILM_S (600 s) the cap is 504 kb/s, so no film reaches it;
#: it stops a length the timeline someday allows from asking libx264 for an unwatchable preview.
REVIEW_MIN_VIDEO_KBPS = 150
#: The highest video cap. The length formula alone gives 35,904 kb/s at 10 s, and x264 sizes the H.264 level it tags
#: from the VBV: Lens measured level 4.1 at 10 s and 6.2 at 1 s, which some phones refuse to decode (3.0 without a cap
#: or at 504). 2,500 kb/s is far above what crf 28 spends at 480p, so a short film's copy is still crf's, and the tag
#: stays at 3.0/3.1.
REVIEW_MAX_VIDEO_KBPS = 2500
#: Free space the work folder needs, per second of film, on top of the fast intermediates (the render_backend
#: figure for 1080p scaled by the frame's pixels): the output (measured 4.95 Mb/s at 1080p) and the library's
#: copy of it with its proxy. Measured use was 3.8 MB/s against 9 asked (docs/FILM_ASSEMBLY_MEASUREMENT.md);
#: the headroom is for detailed real footage and for a neighbour writing to the same volume meanwhile.
OUTPUT_MB_PER_S = 1.0
#: The longest dropped caption word kept on the master's provenance (marked with an ellipsis when cut).
DROPPED_WORD_CHARS = 40
#: The sound's intermediates (film_mix: 32-bit float WAV, 48 kHz stereo): film_mix.WAV_MB_PER_S each, as many as exist at once
#: (film_mix.sound_files_on_disk: two, or the stem's chunks and the stem while they are joined).
#: At most this many ids in one PostgREST ``in.(...)`` (a 60-scene film's request line stays far under 8 KB).
ID_CHUNK = 50

ENABLE_ENV = "NIGHTSHIFT_FILM_ASSEMBLY"

#: The machine words this module fails an assembly with (film_timeline's own refusals pass through as
#: they are, so the canvas shows the same word the cut used). ``captions_no_speech`` is its own word, not ``captions_failed``:
#: no word of the narration lands in its speech, which the same file repeats on every attempt, so a paid re-run (0215's
#: rerun_film_assembly retries captions_failed) must not be offered for it. 0171 constrains a settle reason only by its shape
#: (^[a-z][a-z0-9_]{0,63}$), and 0215/0236's film_assembly_retryable answers a word it does not list as not retryable.
REASONS = ("assembly_not_enabled", "not_running", "lease_lost", "film_unavailable", "narration_missing",
           "captions_failed", "captions_no_speech", "captions_unavailable", "disk_low", "asset_unavailable", "render_timed_out", "render_failed",
           "render_degraded", "output_mismatch", "store_failed", "review_copy_missing", "review_copy_too_large",
           "assembly_crashed", "sound_mix_failed", "mix_silent") + ft.REASONS


class AssemblyFailed(Exception):
    """Ends one assembly: ``reason`` is a machine word of REASONS, ``detail`` names the fix."""

    def __init__(self, reason: str, detail: str):
        assert reason in REASONS, reason
        self.reason, self.detail = reason, detail
        super().__init__(f"{reason}: {detail}")


class DbRefused(RuntimeError):
    """A database function refused, by name (a 4xx carrying its machine word: lease_lost, not_running, ...)."""

    def __init__(self, call: str, status: int, word: str):
        self.call, self.status, self.word = call, status, word
        super().__init__(f"{call}: HTTP {status} {word}")


class DbUnavailable(ConnectionError):
    """The database did not answer with a decision (unreachable, timed out, 5xx, a body that is not its own).

    Never recorded as the assembly's failure: nothing was decided, and the next claim asks again."""


class _LeaseLost(Exception):
    pass


class AssemblyDisabled(RuntimeError):
    """This worker's kill switch is off. Not a decision about the film: nothing is recorded, and the assembly stays
    running until a worker with the switch on calls again or 0171's deadline ends it at 0. The film worker does not
    begin an assembly while the switch is off (docs/studio/NIGHTSHIFT_AI.md)."""


@dataclass(frozen=True)
class AssemblyOutcome:
    ok: bool
    asset_id: Optional[str] = None
    reason: Optional[str] = None          # None on success; otherwise a word of REASONS
    detail: Optional[str] = None
    cut_sha256: Optional[str] = None
    captions_asset_id: Optional[str] = None
    rendered: bool = False                # False when a crashed attempt's file was reused
    recorded: bool = False                # whether THIS call recorded the outcome with 0171
    #: Caption words dropped as outside every scene's narration ({word, start_s, end_s}); also on the master's provenance.
    dropped_words: tuple = ()
    segment: Optional[dict] = None        # film_record_assembly's answer, or the segment as read back
    #: The master loudness pass's report (film_mix), also on the master's provenance; None without sound.
    loudness: Optional[dict] = None
    #: Whether the editable cut (0257) was stored with the master: "recorded", or the named reason it was not, which is also
    #: why Studio shows the finished film's download without "Open in editor" (its read answers editor_snapshot_missing):
    #: "snapshot_invalid" (the database refused the cut this worker built), "not_built" (the worker could not build one),
    #: "unsupported" (a database without 0257). None when this call did not complete the film (unknown here, not "recorded").
    editor: Optional[str] = None


# ── the flag ─────────────────────────────────────────────────────────────────

def enabled(env: Mapping[str, str]) -> bool:
    """The kill switch. Off unless the worker's environment says exactly ``on``."""
    return str(env.get(ENABLE_ENV, "")).strip().lower() == "on"


# ── captions ─────────────────────────────────────────────────────────────────

#: A cue ends at a sentence's end, after this long, or when the next word would not fit two lines.
CUE_MAX_S = 3.0
_SENTENCE_END = re.compile(r"[.!?…。！？]$")


#: Why a word did not reach the captions (``dropped[].reason``). Every word left out is recorded with one of these,
#: never skipped silently (rule 5; Breach BR-L-208): outside_speech is a Whisper artefact in a silence, the others
#: are words that have no place on a timeline (Whisper does produce zero-length words).
DROP_REASONS = ("outside_speech", "non_finite", "zero_length", "empty", "missing_timing")


def _drop(word: str, a: Optional[float], b: Optional[float], reason: str) -> dict:
    # A non-finite time is recorded as null: NaN is not JSON, and the provenance goes to jsonb.
    def t(x):
        return round(x, 3) if x is not None and math.isfinite(x) else None
    return {"word": word, "start_s": t(a), "end_s": t(b), "reason": reason}


def _clean_words(words: Sequence[Mapping], skipped: Optional[List[dict]] = None) -> List[tuple]:
    clean = []
    for w in words:
        text = str(w.get("word") or w.get("text") or "").strip() if isinstance(w, Mapping) else ""
        try:
            # A bool is not a time (float(True) is 1.0), and a JSON integer too large for a float raises
            # OverflowError: both are untimed words to drop by name, never a crash of the paid film (Probe on #1270).
            if any(isinstance(w[k], bool) for k in ("start", "end")):
                raise TypeError("bool time")
            a, b = float(w["start"]), float(w["end"])
        except (KeyError, TypeError, ValueError, OverflowError):
            if skipped is not None:
                skipped.append(_drop(text, None, None, "missing_timing"))
            continue
        reason = ("non_finite" if not (math.isfinite(a) and math.isfinite(b)) else
                  "empty" if not text else "zero_length" if b <= a else None)
        if reason:
            if skipped is not None:
                skipped.append(_drop(text, a, b, reason))
            continue
        clean.append((a, b, text))
    clean.sort(key=lambda x: (x[0], x[1], x[2]))
    return clean


def cues_from_words(words: Sequence[Mapping], segments: Sequence[Mapping], max_chars: int,
                    dropped: Optional[List[dict]] = None) -> List[dict]:
    """Word timings (the narration file's time) → caption cues, never across a scene's segment.

    Each word belongs to the segment it overlaps most (alignment puts a scene's first word a few ms before its
    segment's start; Lens L3), and a word that overlaps a segment at all is kept as it is. A word whose timings
    fall entirely outside every segment lies in a silence the narration never speaks in: a transcription artefact
    (Whisper invents words in silence), not speech. It is dropped, never failing a paid film for it (Atlas's
    decision for the owner, 21 Nov), and never quietly: each one is appended to ``dropped`` as {word, start_s,
    end_s, reason}, which the assembly records on the film (rule 5). So is every word that cannot be timed at all
    (``DROP_REASONS``). Deterministic: the same words give the same cues. A word too long for a line is refused by
    build_cut later, by name, rather than cut here."""
    spans = sorted((float(s["start_s"]), float(s["end_s"])) for s in segments)
    placed: List[List[tuple]] = [[] for _ in spans]
    skipped: List[dict] = []
    clean = _clean_words(words, skipped)
    if dropped is not None:
        dropped.extend(skipped)
    for a, b, text in clean:
        best, k = 0.0, None
        for i, (sa, sb) in enumerate(spans):
            ov = min(b, sb) - max(a, sa)
            if ov > best:
                best, k = ov, i
        if k is None:
            if dropped is not None:
                dropped.append(_drop(text, a, b, "outside_speech"))
            continue
        placed[k].append((a, b, text))
    budget = max(8, int(max_chars)) * ft.MAX_CAPTION_LINES
    cues: List[dict] = []
    for (sa, sb), mine in zip(spans, placed):
        cur: List[tuple] = []

        def flush():
            if cur:
                # The latest end, not the last word's: a long word started earlier must not vanish early.
                cues.append({"start_s": round(max(cur[0][0], sa), 3), "end_s": round(min(max(x[1] for x in cur), sb), 3),
                             "text": " ".join(t for _a, _b, t in cur)})
                cur.clear()

        for a, b, text in mine:
            length = sum(len(t) + 1 for *_x, t in cur) + len(text)
            if cur and (length > budget or ft.wrap_caption(" ".join([*(t for *_x, t in cur), text]), max_chars) is None
                        or b - cur[0][0] > CUE_MAX_S):
                flush()
            cur.append((a, b, text))
            if _SENTENCE_END.search(text):
                flush()
        flush()
    # Whisper's words can overlap, so a cue can run past the next cue's start; the render would stack both lines.
    # One cue on screen at a time: an earlier cue ends where the next begins.
    cues.sort(key=lambda c: (c["start_s"], c["end_s"]))
    for cur_cue, nxt in zip(cues, cues[1:]):
        if cur_cue["end_s"] > nxt["start_s"]:
            cur_cue["end_s"] = nxt["start_s"]
    return [c for c in cues if c["end_s"] > c["start_s"]]


#: The folder holding Whisper's ``base.pt``, set by the worker image (Dockerfile.worker ENV). Explicit because
#: Whisper's default (``$XDG_CACHE_HOME`` or ``~/.cache``, then ``/whisper``) resolved to the film-worker's empty
#: tmpfs ``/tmp/.cache/whisper`` while the image had baked it under another user's home: every container start's
#: first captioned film downloaded 139 MB into memory, or failed after its takes were paid (S4_GAPS G1).
WHISPER_DIR_ENV = "NIGHTSHIFT_WHISPER_DIR"
WHISPER_MODEL_FILE = "base.pt"
#: The child's command; tests point it at a fake transcriber.
WHISPER_CHILD = (sys.executable, "-m", "modules.film_whisper")
#: The only variables the child inherits. The film-worker's environment holds the provider keys and the service key;
#: a transcription needs none of them, so none of them is handed over (CLAUDE.md rule 1).
_CHILD_ENV_KEYS = ("PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "PYTHONPATH", "PYTHONUNBUFFERED",
                   "PYTHONDONTWRITEBYTECODE", "OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS")
_REPO_ROOT = Path(__file__).resolve().parent.parent
#: How much of the child's stderr reaches the log: enough for Python's last traceback line and whisper's message.
_STDERR_TAIL_BYTES = 600

#: captions_no_speech: no word lands in the narration's speech. Assembling the same narration again hears the same words.
#: A resume carries the made narration take, so only a new narration file (a new project) or captions_mode 'none' (no screen
#: sets it yet: save_film's key, docs/studio/NIGHTSHIFT_AI.md "Film pause reasons and their remedies") changes the outcome.
NO_TIMED_WORDS_REMEDY = ("assembling this narration again hears the same words, so a re-run cannot fix it: listen to the "
                         "narration, then make the film as a new project (a new narration), or with captions_mode none")
CAPTIONS_UNAVAILABLE_REMEDY = ("the captions model is not installed on this worker: rebuild the worker image "
                               "(Dockerfile.worker bakes it), or set captions to none")
#: A failed assembly leaves the film paused (its takes were charged), and start_film refuses a paused film: "start the film
#: again" names a button nobody has (rule 6). What works is 0215's assembly re-run, which a workspace owner or admin starts
#: from the project's recovery panel (#1008); film_assembly_retryable lists captions_failed, so a transient cause is re-run there.
_START_AGAIN_IDLE = ("a workspace owner or admin can assemble it again from the project's recovery panel when the worker is "
                     "idle (or set captions to none)")
_START_AGAIN = "a workspace owner or admin can assemble it again from the project's recovery panel (or set captions to none)"


class CaptionsUnavailable(RuntimeError):
    """The Whisper model is not on this worker: no retry helps, the image does (``captions_unavailable``)."""


class TranscriptionFailed(RuntimeError):
    """The transcription child failed; ``remedy`` is the fix to show (``captions_failed``)."""

    def __init__(self, remedy: str):
        super().__init__(remedy)
        self.remedy = remedy


class NoSpeechHeard(TranscriptionFailed):
    """Whisper heard no word at all: the same file gives the same answer, so a re-run cannot help (``captions_no_speech``)."""


def captions_model_ready(env: Optional[Mapping[str, str]] = None) -> tuple[bool, str]:
    """``(True, folder)`` when this worker can time captions without a download, else ``(False, why and the fix)``.

    Cheap (no torch import, only the path checks), for S2's film worker to call at start (pending: S2 wires it into
    tools/film_worker.py after this change; a worker without the model will then claim nothing). Until then nothing
    calls it before the takes are paid, and a missing model is found at assembly time, as ``captions_unavailable``.
    The assembly runs this same check before it transcribes, and the child verifies the checksum."""
    env = os.environ if env is None else env
    raw = (env.get(WHISPER_DIR_ENV) or "").strip()
    if not raw:
        return False, f"{WHISPER_DIR_ENV} is not set: {CAPTIONS_UNAVAILABLE_REMEDY}"
    folder = Path(raw)
    if not folder.is_absolute():
        return False, f"{WHISPER_DIR_ENV} is not an absolute path: {CAPTIONS_UNAVAILABLE_REMEDY}"
    model = folder / WHISPER_MODEL_FILE
    try:
        if not model.is_file() or model.stat().st_size == 0:
            return False, f"{model} is missing: {CAPTIONS_UNAVAILABLE_REMEDY}"
        # Opened rather than os.access: that answers for the real uid, not for what this process can actually read.
        with open(model, "rb") as f:
            f.read(1)
    except OSError:
        return False, f"{model} cannot be read by this worker: {CAPTIONS_UNAVAILABLE_REMEDY}"
    return True, str(folder)


def valid_words(words: object) -> bool:
    """A non-empty list of ``{"word": str, "start": s, "end": s}`` with finite times, ``0 <= start <= end``: what the
    child writes and the cache keeps. ``end == start`` is valid: Whisper produces zero-length words, and
    cues_from_words records them as dropped (``zero_length``) rather than this refusing the whole transcription."""
    if not isinstance(words, list) or not words:
        return False
    for w in words:
        if not isinstance(w, dict) or not isinstance(w.get("word"), str):
            return False
        a, b = w.get("start"), w.get("end")
        for v in (a, b):
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                return False
            try:
                # A JSON integer has no size limit, and math.isfinite raises OverflowError on one too large for a float:
                # that must read as a damaged entry (dropped and transcribed again), never escape and pin the film.
                if not math.isfinite(v):
                    return False
            except OverflowError:
                return False
        if a < 0 or b < a:
            return False
    return True


#: The most a word file may hold. A 10-minute narration is about 1,500 words, some 90 KB as JSON; anything near this is
#: not a transcription, and is refused before it is parsed (Breach BR-L-207).
WORDS_MAX_BYTES = 2 * 1000 * 1000


class _UnreadableWords(ValueError):
    """A word file that is there but cannot be used: a link, not a file, too big, or not plain JSON."""


def _no_constant(name: str):
    raise ValueError(f"{name} is not a number a word time can have")


def _read_words(path: Path) -> object:
    """The parsed content of a word file (the cache entry or the child's ``--out``).

    The cache folder is on the shared media volume, writable by every uid-1000 service, so nothing in it is trusted:
    a symlink or anything but a regular file is refused, so is a file over ``WORDS_MAX_BYTES`` (before it is read), and
    NaN / Infinity are not accepted as JSON. Raises FileNotFoundError when there is no file, ``_UnreadableWords`` for
    anything else that goes wrong, RecursionError included (as disk_guard._read_json): a nested "[[[[…" raises that
    from json, not a ValueError."""
    try:
        st = os.lstat(path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise _UnreadableWords("not a regular file")
        if st.st_size > WORDS_MAX_BYTES:
            raise _UnreadableWords(f"{st.st_size} bytes, over {WORDS_MAX_BYTES}")
        # O_NONBLOCK: a FIFO put in a cache file's place would otherwise block this open with no timeout while the
        # segment's lease is held; the fstat regular-file check below then refuses it.
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
        with os.fdopen(fd, "rb") as f:
            # Swapped for something else between lstat and open: the descriptor is what is read, so check it.
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_size > WORDS_MAX_BYTES:
                raise _UnreadableWords("not a regular file of a sane size")
            raw = f.read(WORDS_MAX_BYTES + 1)
        if len(raw) > WORDS_MAX_BYTES:
            raise _UnreadableWords("grew while it was read")
        return json.loads(raw.decode("utf-8"), parse_constant=_no_constant)
    except FileNotFoundError:
        raise
    except _UnreadableWords:
        raise
    except (OSError, ValueError, RecursionError) as e:
        raise _UnreadableWords(type(e).__name__) from None


def _audio_seconds(path: Path, mime: str) -> Optional[float]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    try:
        # The demuxer is forced, as everywhere a member's file is opened (media_library.DEMUXER): auto-detection is
        # what lets a concat or HLS script pose as audio.
        r = subprocess.run([ffprobe, "-v", "error", "-protocol_whitelist", "file", "-f", ml.DEMUXER[mime],
                            "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True, timeout=60)
        s = float(r.stdout.strip())
        return s if math.isfinite(s) and s > 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def whisper_timeout_s(audio_s: Optional[float]) -> float:
    """The render's own budget for the same length (timeline.render_timeout_s: 3 × length + 120 s, at most 5,400 s).

    Whisper base measured 31 s per 600 s of narration on an idle 4 vCPU and 412 s on one at load 7 (S4_GAPS G4): 1,920 s
    at 600 s is 4.7 times that worst run. An unknown length is budgeted as the longest film (a narration is never
    longer)."""
    return tl.render_timeout_s(audio_s if audio_s is not None else ft.MAX_FILM_S)


def _tail(path: Path) -> str:
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - _STDERR_TAIL_BYTES))
            return f.read().decode("utf-8", "replace").strip()
    except OSError:
        return ""


def whisper_words(path: Path, language: Optional[str], mime: str) -> List[fw.Word]:
    """Word timings of the narration file from Whisper base, read from the image's model folder, in a child process.

    Never downloads: no model folder, no captions (``CaptionsUnavailable``), not a fetch in the middle of a paid film
    (S4_GAPS G1). In a child because Whisper keeps about 810 MB of the 3 GiB container after it returns, and the
    render comes next (G4). The child decodes with the demuxer of ``mime`` (the library row's), never by detection.
    Temperature 0 with no fallback: the same file gives the same words, so a second attempt builds the same cut."""
    if mime not in ml.DEMUXER:
        # _assemble refuses such a row as asset_unavailable first; this is the guard for any other caller.
        raise ValueError(f"no forced demuxer for {mime!r}")
    ready, info = captions_model_ready()
    if not ready:
        raise CaptionsUnavailable(info)
    audio_s = _audio_seconds(Path(path), mime)
    timeout = whisper_timeout_s(audio_s)
    length = (f"a {audio_s:.0f} s narration" if audio_s is not None else
              f"a narration of unknown length (budgeted as the longest film, {ft.MAX_FILM_S:.0f} s)")
    env = {k: os.environ[k] for k in _CHILD_ENV_KEYS if k in os.environ}
    with tempfile.TemporaryDirectory(prefix="film-whisper-") as tmp:
        out, err = Path(tmp) / "words.json", Path(tmp) / "stderr.txt"
        # "--" so a narration path can never be read as an option.
        cmd = [*WHISPER_CHILD, "--model-dir", info, "--language", language or "", "--mime", mime, "--out", str(out),
               "--", str(path)]
        # The child's stderr carries no secret (its argv and environment hold none); it names what went wrong. It goes
        # to a file so a chatty child is never held in this process's memory; only its tail is read.
        try:
            with open(err, "wb") as ef:
                r = subprocess.run(cmd, cwd=str(_REPO_ROOT), env=env, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=ef, timeout=timeout)
        except subprocess.TimeoutExpired:
            logger.warning("film assembly: whisper child stopped after %.0f s: %s", timeout, _tail(err))
            raise TranscriptionFailed(f"the captions transcription did not finish within {timeout:.0f} s for {length} "
                                      f"and was stopped: the worker is overloaded; {_START_AGAIN_IDLE}") from None
        except OSError as e:
            logger.warning("film assembly: whisper child could not start (%s): %s", type(e).__name__, _tail(err))
            raise TranscriptionFailed(f"the captions transcription could not start ({type(e).__name__}): rebuild the "
                                      "worker image, or set captions to none") from None
        if r.returncode != 0:
            logger.warning("film assembly: whisper child exited %s: %s", r.returncode, _tail(err))
            if r.returncode == fw.EXIT_MODEL:
                raise CaptionsUnavailable(f"the captions model on this worker did not load: {CAPTIONS_UNAVAILABLE_REMEDY}")
            if r.returncode == fw.EXIT_AUDIO:
                raise TranscriptionFailed("the narration file could not be decoded for captions: generate the "
                                          "narration again, or set captions to none")
            if r.returncode == fw.EXIT_MEMORY:
                raise TranscriptionFailed(f"the captions transcription ran out of memory: {_START_AGAIN_IDLE}")
            if r.returncode < 0:
                raise TranscriptionFailed(f"the captions transcription was killed (signal {-r.returncode}), most likely "
                                          f"for memory: {_START_AGAIN_IDLE}")
            raise TranscriptionFailed(f"the captions transcription failed (exit {r.returncode}; the worker log has its "
                                      f"message): {_START_AGAIN}")
        try:
            words = _read_words(out)
        except (FileNotFoundError, _UnreadableWords) as e:
            logger.warning("film assembly: whisper child exited 0 without a readable word file (%s): %s",
                           type(e).__name__, _tail(err))
            words = None
        if isinstance(words, list) and not words:
            raise NoSpeechHeard(f"no speech was heard in the narration: {NO_TIMED_WORDS_REMEDY}")
        if not valid_words(words):
            if words is not None:
                logger.warning("film assembly: whisper child exited 0 without readable words: %s", _tail(err))
            raise TranscriptionFailed("the captions transcription returned no readable words: this worker's Whisper "
                                      "install is broken; rebuild the worker image, or set captions to none")
        return words


def cached_words(media_root: Path, narration_id: str, path: Path, language: Optional[str], mime: str,
                 transcribe: Callable[[Path, Optional[str], str], List[dict]],
                 usable: Optional[Callable[[List[dict]], bool]] = None) -> List[dict]:
    """The narration's word timings, transcribed once per file: a second attempt reads the same words back.

    Only a non-empty, well-formed list is kept or read back: an empty or damaged entry would otherwise pin the same
    failure (or a wrong cut) on every attempt for 14 days (Breach BR-L-207, -208). ``usable`` is the caller's own test
    of a well-formed list (the assembly's: at least one word lands inside the narration's spoken segments). A cached
    entry that fails it is dropped and the file transcribed once more, and a fresh list that fails it is returned but
    never cached: every word zero-length, empty or in a silence would otherwise be read back on every attempt for the
    same 14 days, behind a remedy ("start the film again") that could only repeat it (Probe, S4)."""
    cache = Path(media_root) / CACHE_DIRNAME / f"{narration_id}.json"
    try:
        data = _read_words(cache)
        ok = valid_words(data)
    except FileNotFoundError:
        data, ok = None, None
    except _UnreadableWords:
        data, ok = None, False
    if ok and usable is not None and not usable(data):
        logger.warning("film assembly: a cached transcription of %s has no word inside the narration's speech; "
                       "transcribing it again", narration_id)
        ok = False
    if ok:
        return data
    if ok is False:
        logger.warning("film assembly: dropping an unusable cached transcription of %s", narration_id)
        try:
            cache.unlink()
        except OSError:
            pass
    words = transcribe(path, language, mime)
    if not valid_words(words) or (usable is not None and not usable(words)):
        return words
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache.with_name(f".{cache.name}.{uuid.uuid4().hex}")
        tmp.write_text(json.dumps(words, allow_nan=False), encoding="utf-8")
        os.replace(tmp, cache)
    except (OSError, ValueError) as e:
        # Not fatal: the cut is still right, only a second attempt would transcribe again (and could differ: then it
        # renders anew).
        logger.warning("film assembly: could not cache the narration's words (%s)", type(e).__name__)
    return words


CACHE_MAX_AGE_DAYS = 14
PRUNE_EVERY_S = 24 * 3600
_PRUNE_STAMP = ".last-prune"


def prune_word_cache(media_root: Path, *, max_age_days: float = CACHE_MAX_AGE_DAYS, now: Optional[float] = None,
                     force: bool = False) -> int:
    """Delete cached word timings whose narration file is gone, or that are older than ``max_age_days``. Returns how many.

    Housekeeping must never stop a paid film, so this never raises: a failure is logged with its reason and the worker goes on.
    It only ever unlinks regular files directly inside the resolved cache directory; a symlink (entry or directory) is left alone,
    because following one is how a prune would reach a file outside the cache. Runs at most once per 24h (a stamp file in the
    cache), so a restart loop does not rescan.
    """
    removed = 0
    try:
        root = Path(media_root)
        cache = root / CACHE_DIRNAME
        if not cache.exists() and not cache.is_symlink():
            return 0
        if cache.is_symlink() or not cache.is_dir():
            logger.warning("film assembly: word cache not pruned (the cache directory is a symlink or not a directory)")
            return 0
        real = cache.resolve(strict=True)
        if real.parent != root.resolve(strict=True):
            logger.warning("film assembly: word cache not pruned (the cache directory resolves outside the media root)")
            return 0
        t = float(now) if now is not None else time.time()
        stamp = real / _PRUNE_STAMP
        if not force:
            try:
                st = os.lstat(stamp)
                if 0 <= t - st.st_mtime < PRUNE_EVERY_S:
                    return 0
            except OSError:
                pass
        cutoff = t - float(max_age_days) * 86400
        for entry in os.scandir(real):
            try:
                if entry.name == _PRUNE_STAMP or entry.is_symlink() or not entry.is_file(follow_symlinks=False):
                    continue
                target = Path(entry.path)
                if target.parent.resolve(strict=True) != real or ".." in entry.name:
                    continue
                stale = entry.stat(follow_symlinks=False).st_mtime < cutoff
                orphan = False
                if not stale and entry.name.endswith(".json") and not entry.name.startswith("."):
                    try:
                        nid = ml.canonical_id(entry.name[:-len(".json")])
                        orphan = not ml.asset_file(root, nid, "original").is_file()
                    except ValueError:
                        orphan = False  # not a name this cache writes: only age may remove it
                if stale or orphan:
                    os.unlink(entry.path)
                    removed += 1
            except OSError as e:
                logger.warning("film assembly: could not prune one word-cache entry (%s)", type(e).__name__)
        try:
            stamp.write_text(str(int(t)), encoding="utf-8")
            os.utime(stamp, (t, t))
        except OSError as e:
            logger.warning("film assembly: could not record the prune time (%s)", type(e).__name__)
        if removed:
            logger.info("film assembly: pruned %d word-cache entr%s", removed, "y" if removed == 1 else "ies")
    except Exception as e:  # noqa: BLE001 — housekeeping never stops a film
        logger.warning("film assembly: word cache prune failed (%s)", type(e).__name__)
    return removed


def vtt_text(srt: str) -> str:
    """The cut's .srt sidecar as WebVTT: the same cues, the decimal comma as a point."""
    body = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", srt.strip())
    # SRT numbers each cue; VTT allows an identifier line, so the numbers stay as cue ids. Cue text is markup in
    # WebVTT (<b>, <c.x>, &amp;): a transcribed "<" or "&" must reach the viewer as the character, not as a tag or an
    # entity (Breach BR-L-209). Timing lines are the only lines left as they are; srt_text already broke any "-->"
    # inside a word, so no text line can look like one.
    lines = [ln if _VTT_TIMING.match(ln) else ln.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
             for ln in body.split("\n")]
    return "WEBVTT\n\n" + "\n".join(lines) + "\n"


_VTT_TIMING = re.compile(r"^\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}$")


# ── the database ─────────────────────────────────────────────────────────────

class AssemblyStore:
    """The rows one assembly reads and the database calls it makes, over Supabase REST with the service key
    (server-side only). Reads use 0166/0171's service_role SELECT grants; calls are 0171's functions, 0200's
    discard and S6's ``film_studio_on_for``.

    A 4xx that carries the database's machine word is a refusal (:class:`DbRefused`). Anything else (no
    answer, a timeout, a 5xx from the gateway, a body that is not PostgREST's) is :class:`DbUnavailable`."""

    def __init__(self, media: ml.MediaStore):
        self.media = media

    def _send(self, method: str, path: str, **kw):
        try:
            return self.media.http().request(method, f"{self.media.url}/rest/v1/{path}", timeout=self.media._timeout, **kw)
        except Exception as e:  # noqa: BLE001 — requests' errors are not imported here; none of them is a decision
            raise DbUnavailable(f"{path}: {type(e).__name__}") from None

    #: SQLSTATEs a database function refuses with (0036's creative_refuse: NS400/NS402/NS409/NS429; raise exception:
    #: P0001; and 0171's not_found P0002, forbidden 42501, invalid 22023). A gateway's own 4xx (Kong's 429, a JWT 401,
    #: PostgREST's PGRST* codes) is not a decision about this film (Sentinel R2).
    _DB_CODES = ("P0001", "P0002", "42501", "22023")
    _WORD = re.compile(r"^[a-z][a-z0-9_]{0,63}$")

    @classmethod
    def _word(cls, r) -> str:
        """The database's machine word, or "" when the body is not a database function's refusal."""
        try:
            body = r.json()
        except ValueError:
            return ""
        if not isinstance(body, dict):
            return ""
        code, word = str(body.get("code") or ""), str(body.get("message") or "")
        if not (code.startswith("NS") or code in cls._DB_CODES) or not cls._WORD.match(word):
            return ""
        return word

    def _get(self, table: str, params: Mapping[str, str]) -> List[dict]:
        r = self._send("GET", table, params=dict(params), headers=self.media._h())
        if r.status_code >= 300:
            raise DbUnavailable(f"{table}: HTTP {r.status_code}")
        try:
            return list(r.json() or [])
        except ValueError:
            raise DbUnavailable(f"{table}: not JSON") from None

    def _call(self, name: str, payload: dict, *, missing_ok: bool = False):
        r = self._send("POST", f"rpc/{name}", json=payload, headers=self.media._h({"Content-Type": "application/json"}))
        if r.status_code == 404 and missing_ok:
            return None
        if 400 <= r.status_code < 500:
            word = self._word(r)
            if word:
                raise DbRefused(name, r.status_code, word)
        if r.status_code >= 300:
            raise DbUnavailable(f"{name}: HTTP {r.status_code}")
        try:
            return r.json() if r.content else None
        except ValueError:
            raise DbUnavailable(f"{name}: not JSON") from None

    def org_enabled(self, org_id: str) -> bool:
        """S6's ``film_studio_on_for(org)``: True only when it answers exactly true, False only when it answers
        exactly false (the database's decision). Missing (its migration not applied), refused or any other answer is
        no decision: :class:`DbUnavailable`, nothing is assembled and nothing recorded (Sentinel R3)."""
        try:
            answer = self._call("film_studio_on_for", {"p_org": org_id}, missing_ok=True)
        except DbRefused as e:
            raise DbUnavailable(f"film_studio_on_for refused ({e.word})") from None
        if answer is True or answer is False:
            return answer
        raise DbUnavailable("film_studio_on_for did not answer true or false (is its migration applied?)")

    def heartbeat(self, segment_id: str, worker: str) -> bool:
        return self._call("film_heartbeat_segment", {"p_segment": segment_id, "p_worker": worker}) is True

    def segment(self, segment_id: str) -> Optional[dict]:
        rows = self._get("film_segments", {"id": f"eq.{segment_id}", "select": "*"})
        return rows[0] if rows else None

    def film(self, film_id: str) -> Optional[dict]:
        rows = self._get("films", {"id": f"eq.{film_id}", "select": "*"})
        return rows[0] if rows else None

    def scenes(self, film_id: str) -> List[dict]:
        return self._get("film_scenes", {"film_id": f"eq.{film_id}", "select": "*", "order": "position"})

    def takes(self, segment_id: str) -> List[dict]:
        return self._get("film_takes", {"segment_id": f"eq.{segment_id}", "select": "*"})

    def assets(self, org_id: str, ids: Sequence[str]) -> List[dict]:
        ids = sorted(set(ids))
        out: List[dict] = []
        for i in range(0, len(ids), ID_CHUNK):
            out += self._get("media_assets", {"id": f"in.({','.join(ids[i:i + ID_CHUNK])})", "org_id": f"eq.{org_id}",
                                              "deleted_at": "is.null",
                                              "select": "id,org_id,kind,mime,duration_s,width,height,variants,"
                                                        "source,provenance,derived_bytes,deleted_at"})
        return out

    def begin(self, segment_id: str, worker: str) -> dict:
        return self._call("film_begin_assembly", {"p_segment": segment_id, "p_worker": worker}) or {}

    def record(self, segment_id: str, worker: str, ok: bool, asset_id: Optional[str]) -> dict:
        return self._call("film_record_assembly", {"p_segment": segment_id, "p_worker": worker, "p_ok": bool(ok),
                                                   "p_result_asset": asset_id}) or {}

    def record_editor(self, segment_id: str, worker: str, asset_id: str, snapshot: dict) -> Optional[dict]:
        """Complete a master and its editable snapshot in one database transaction."""
        return self._call("film_record_editor_assembly", {"p_segment": segment_id, "p_worker": worker,
                                                          "p_master": asset_id, "p_snapshot": snapshot}, missing_ok=True)

    def assembly_progress(self, segment_id: str, worker: str, pct: Optional[float]) -> bool:
        """0246: the running assembly's measured percent. False when it is not this worker's running assembly."""
        return self._call("film_segment_assembly_progress", {"p_segment": segment_id, "p_worker": worker,
                                                             "p_progress": pct}, missing_ok=True) is True

    def discard_unrecorded(self, segment_id: str, asset_id: str) -> int:
        return int(self._call("film_discard_unrecorded_assembly", {"p_segment": segment_id, "p_asset": asset_id}) or 0)


# ── helpers ──────────────────────────────────────────────────────────────────

#: Bumped when film_mix changes what a master sounds like for the same cut. It is in the master's id and on its provenance, so a
#: master an earlier mix registered (before S2: no loudness pass, no clip stem) is never handed in as this mix's (Lens N1).
MIX_FORMAT = 2


def master_asset_id(segment_id: str, cut_sha256: str) -> str:
    return str(uuid.uuid5(ASSET_NS, f"{ml.canonical_id(segment_id)}:{cut_sha256}:mix{MIX_FORMAT}"))


def captions_asset_id(segment_id: str, cut_sha256: str) -> str:
    return str(uuid.uuid5(ASSET_NS, f"{ml.canonical_id(segment_id)}:{cut_sha256}:vtt"))


def disk_needed_mb(width: int, height: int, length_s: float, stem_shots: int = 0) -> float:
    sound = film_mix.WAV_MB_PER_S * film_mix.sound_files_on_disk(stem_shots)
    return length_s * (render_backend.INTERMEDIATE_MB_PER_S_1080P * (width * height) / (1920 * 1080) + OUTPUT_MB_PER_S
                       + sound)


def free_mb(path: Path) -> Optional[float]:
    try:
        st = os.statvfs(str(path))
        return st.f_bavail * st.f_frsize / 1048576.0
    except OSError:
        return None


@dataclass(frozen=True)
class Probed:
    duration_s: Optional[float]
    width: Optional[int]
    height: Optional[int]
    has_audio: bool


def probe_output(ffprobe: str, path: Path) -> Probed:
    cmd = [ffprobe, "-v", "error", "-protocol_whitelist", "file", "-show_entries",
           "format=duration:stream=codec_type,width,height", "-of", "json", str(path)]
    out = subprocess.run(cmd, capture_output=True, timeout=60, check=False)
    if out.returncode != 0:
        return Probed(None, None, None, False)
    data = json.loads(out.stdout or b"{}")
    streams = data.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), {})
    try:
        dur = float((data.get("format") or {}).get("duration"))
    except (TypeError, ValueError):
        dur = None
    return Probed(dur, v.get("width"), v.get("height"), any(s.get("codec_type") == "audio" for s in streams))


def render_strict(norm, resolver, out: str, *, ffmpeg: str, workdir: str, jobs: int, timeout_s: float,
                  timings: render_backend.RenderTimings, audio: Optional[Sequence] = None,
                  progress: Optional[Callable[[float], None]] = None) -> str:
    """The editor's render (timeline_render.render) with its timings kept, so the caller can see which segment
    encode was used: render_backend falls back to the compact one without raising (Lens L2). ``audio``: the
    film's mastered sound (film_mix), muxed in place of the editor's own mix of the document's tracks. ``progress``: the
    render's measured percent (render_backend.RenderProgress)."""
    spec = timeline_render.to_render_spec(norm, resolver, out)
    if audio is not None:
        spec = replace(spec, audio_tracks=list(audio))
    return render_backend.render(spec, ffmpeg=ffmpeg, workdir=workdir, jobs=jobs, timeout_s=timeout_s, timings=timings,
                                 progress=progress)


#: The assembly's percent (0246's film_segment_assembly_progress) is written at most once per this many seconds, and only
#: when it moved by a whole point. Why 10: a render of a few minutes reports a figure every second (ffmpeg -progress), the
#: live view wants a moving bar, and one row update every 10 s is nothing next to the render itself.
ASSEMBLY_PROGRESS_SECONDS = 10.0


class AssemblyProgress:
    """Throttles the render's percent into film_segment_assembly_progress. Reporting only: a failed write is logged by its
    type and the render goes on; a database without 0246 (the function missing: None from a missing_ok call) is fine."""

    def __init__(self, store: "AssemblyStore", segment_id: str, worker: str, *, clock: Callable[[], float] = time.monotonic,
                 every: float = ASSEMBLY_PROGRESS_SECONDS):
        self._store, self._seg, self._worker, self._clock, self._every = store, segment_id, worker, clock, float(every)
        self._last: Optional[float] = None
        self._at: Optional[float] = None
        self._lock = threading.Lock()

    def __call__(self, pct: float) -> None:
        with self._lock:
            now = self._clock()
            if self._last is not None and (abs(pct - self._last) < 1.0 and pct < 100.0):
                return
            if self._at is not None and now - self._at < self._every and pct < 100.0:
                return
            self._at, self._last = now, pct
        try:
            self._store.assembly_progress(self._seg, self._worker, pct)
        except Exception as e:  # noqa: BLE001 — reporting only
            logger.warning("segment %s: assembly progress not recorded (%s)", self._seg, type(e).__name__)


class AssemblyMeter:
    """The assembly's percent, measured in media seconds, never estimated from wall time. Every ffmpeg pass of the sound
    (film_mix: each stem chunk, the join, the premaster, the loudness measure and the loudness pass) runs over the film's L
    seconds once, and the render over them twice (render_backend.RenderProgress), so the work is (S + 2) x L seconds for the
    S sound passes film_mix plans, and the percent is the share done. A pass that reports no out_time adds nothing until it
    has finished (no share is guessed); before film_mix has said how many passes it runs, there is no percent at all; and
    100 is said only when the render has said it, which it does only after its last ffmpeg exited 0."""

    def __init__(self, report: Callable[[float], None], length_s: float):
        self._report, self._len = report, float(length_s)
        self._steps: Optional[int] = None
        self._mix: dict = {}
        self._render = 0.0
        self._lock = threading.Lock()

    # film_mix's side
    def plan(self, steps: int) -> None:
        with self._lock:
            self._steps = max(0, int(steps))
        self._emit()

    def at(self, step: int, seconds: float) -> None:
        with self._lock:
            if 0 <= seconds <= self._len:
                self._mix[step] = max(self._mix.get(step, 0.0), float(seconds))
        self._emit()

    def step_done(self, step: int) -> None:
        with self._lock:
            self._mix[step] = self._len
        self._emit()

    def mix_finished(self) -> None:
        """The sound is ready: every planned pass is behind it (a silent mix skips the loudness pass, which is then no work)."""
        with self._lock:
            if self._steps is None:
                self._steps = 0
            for k in range(self._steps):
                self._mix[k] = self._len
        self._emit()

    # the render's side (render_backend.RenderProgress's percent)
    def render(self, pct: float) -> None:
        with self._lock:
            self._render = float(pct)
        self._emit()

    def percent(self) -> Optional[float]:
        with self._lock:
            if self._steps is None or not self._len > 0:
                return None
            total = (self._steps + 2) * self._len
            done = sum(self._mix.values()) + self._render / 100.0 * 2 * self._len
            render_said_100 = self._render >= 100.0
        pct = round(100.0 * done / total, 2)
        if pct >= 100.0:
            return 100.0 if render_said_100 else None
        return pct if pct >= 0 else None

    def _emit(self) -> None:
        pct = self.percent()
        if pct is None:
            return
        try:
            self._report(pct)
        except Exception as e:  # noqa: BLE001 — reporting only
            logger.warning("assembly progress not reported (%s)", type(e).__name__)


def _latest_completed(takes: Sequence[Mapping], kind: str) -> Optional[Mapping]:
    done = [t for t in takes if t.get("kind") == kind and t.get("status") == "completed" and t.get("result_asset_id")]
    return max(done, key=lambda t: (int(t.get("version") or 0), int(t.get("attempt") or 0))) if done else None


def _as_dict(v) -> dict:
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return {}
    return v if isinstance(v, dict) else {}


def _with_versions(scenes: Sequence[Mapping], takes: Sequence[Mapping]) -> List[dict]:
    """The scenes with the version this segment shot where none was chosen yet.

    Nothing in 0166/0171 sets ``film_scenes.current_version``: choosing among versions is P7's (re-shoot).
    On a first shoot every take of a scene in this segment is one version, and that is the one to cut. A
    version a person chose is kept as it is; a scene this segment shot in two versions with none chosen is
    left unchosen, so build_cut refuses it by name (``scene_not_shot``) instead of this guessing which."""
    out = []
    for sc in scenes:
        sc = dict(sc)
        if sc.get("current_version") is None:
            sid = ml.canonical_id(sc.get("id"))
            vs = {int(t["version"]) for t in takes if t.get("scene_id") and ml.canonical_id(t["scene_id"]) == sid
                  and t.get("kind") in ("clip", "extend") and t.get("version") is not None}
            if len(vs) == 1:
                sc["current_version"] = vs.pop()
        out.append(sc)
    return out


def _probe_shot_sound(takes: Sequence[Mapping], by_id: Dict[str, dict], media_root: Path,
                      probe: Callable[[Path, str], bool]) -> None:
    """``has_audio`` on the video of every finished shot, for build_cut: the library does not record whether a file
    carries a sound track, and a shot whose sound the film needs must be refused by name before the render rather
    than rendered silent; the plan also says "no sound in the file" from it. A probe that cannot say, or a file not
    on the volume, leaves it unknown and marks ``file_missing``: build_cut refuses a shown shot whose sound it needs by that
    (asset_unavailable, re-shoot; never "unprobed", which a retry could not cure: Lens M1), and the resolver check below catches any
    other missing file by the same name."""
    for t in takes:
        if t.get("kind") not in ("clip", "extend") or t.get("status") != "completed" or not t.get("result_asset_id"):
            continue
        aid = ml.canonical_id(t["result_asset_id"])
        row = by_id.get(aid)
        if row is None or row.get("kind") != "video" or "has_audio" in row:
            continue
        path = ml.asset_file(media_root, aid, "original")
        if not editor_export._plain_file(path):
            row["file_missing"] = True
            continue
        try:
            row["has_audio"] = bool(probe(path, str(row.get("mime") or "")))
        except editor_export.ExportFailed:
            row.pop("has_audio", None)


def store_caption(path: Path, *, asset_id: str, org_id: str, store: ml.MediaStore, media_root: Path,
                  provenance: Mapping) -> dict:
    """The sidecar as a library caption file (kind caption, text/vtt, source generated). The library's own
    store_generated takes no caption (a provider never sends one), so this is its caption twin: the same
    check an uploaded caption gets, the same layout and permissions, the same register_asset."""
    ml.check_caption(path)
    final = ml.asset_dir(media_root, asset_id)
    work = final.with_name(f".{asset_id}.{uuid.uuid4().hex[:8]}.part")
    work.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(work.parent, 0o755)  # the web container reads these as another user
    work.mkdir(mode=0o755)
    try:
        nbytes, digest = ml.copy_and_hash(path, work / ml.VARIANT_FILES["original"], ml.CAPTION_MAX_BYTES)
        os.chmod(work / ml.VARIANT_FILES["original"], 0o644)
        if final.exists() and not final.is_symlink():
            shutil.rmtree(final)
        os.replace(work, final)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    out = store.register(asset_id=asset_id, org=org_id, kind="caption", mime="text/vtt", bytes=nbytes, sha256=digest,
                         source="generated", width=None, height=None, duration_s=None, provenance=dict(provenance),
                         derived_bytes=0, variants=[], parent_asset_id=None, original_name="captions.vtt")
    if not out or out.get("id") != asset_id:
        raise ml.StoreUnavailable("register_asset did not record the captions")
    return out


_HTTP_5XX = re.compile(r"HTTP 5\d\d")


def _transient_store_error(e: BaseException) -> bool:
    """media_library's REST layer raises RuntimeError("<call>: HTTP <status>"): a 5xx or no answer is not a
    decision about this film (a quota refusal or a bad row is, and fails the assembly)."""
    if isinstance(e, (ConnectionError, TimeoutError)):
        return True
    try:
        import requests  # noqa: PLC0415 — media_library's REST layer lets requests' own errors through (Sentinel R1)
        if isinstance(e, requests.exceptions.RequestException):
            return True
    except ImportError:
        pass
    return isinstance(e, RuntimeError) and bool(_HTTP_5XX.search(str(e)))


# ── one assembly ─────────────────────────────────────────────────────────────

@dataclass
class Deps:
    """What the assembly touches outside itself; tests replace any of it."""
    render: Callable[..., str] = render_strict
    store_file: Callable[..., dict] = ml.store_generated
    store_captions: Callable[..., dict] = store_caption
    transcribe: Callable[[Path, Optional[str], str], List[dict]] = whisper_words
    probe: Optional[Callable[[Path], Probed]] = None
    has_audio: Optional[Callable[[Path, str], bool]] = None
    mix: Callable[..., film_mix.Mixed] = film_mix.master
    free_mb: Callable[[Path], Optional[float]] = free_mb
    env: Mapping[str, str] = field(default_factory=lambda: os.environ)


def clients_from(db) -> tuple:
    """The assembly's own REST clients from the film worker's (modules/film_orchestrator.FilmRest): the same Supabase
    URL and service key, server-side, never logged. The assembly keeps its own clients because its refusal rules (only
    the database's code and word are a refusal; Sentinel R2) and its library calls are its own."""
    url, key = getattr(db, "url", None), getattr(db, "_key", None)
    if not url or not key:
        raise TypeError("assemble_segment needs db with the Supabase url and service key (FilmRest), or store and media")
    media = ml.MediaStore(url, key)
    return AssemblyStore(media), media


def _record_completed(store: AssemblyStore, segment: str, worker: str, result: Mapping) -> Tuple[dict, str]:
    """Record the completed master, with its editable cut when the database takes it. Answers (record, editor state).

    A refused or missing editable cut does not fail the film, on evidence: film_record_assembly (0171) charges the
    assembly by the length of the master file, and that file was rendered, probed and registered before this point;
    snapshot_invalid (0257) is about the timeline the worker describes (its takes, clip ids, caption cues), never about
    the MP4. Failing here would refund and discard a film that plays, to protect an extra the price does not include.
    What the person gets is the film and its download; Studio's read of the cut answers editor_snapshot_missing, so it
    shows that note and never offers "Open in editor" (FilmEditorHandoff). What must not happen is that nobody learns
    why: the refusal is a disagreement between this worker and the database, so it is logged as an error with the
    segment, and carried on the outcome by name; the orchestrator logs it again with the segment's outcome (the settle word stays
    "completed"). The worker's log is the only signal until a durable film_events record exists."""
    snapshot = result.get("editor_snapshot")
    record_editor = getattr(store, "record_editor", None)
    if snapshot is None:
        state = "not_built"
    elif record_editor is None:
        state = "unsupported"
    else:
        try:
            recorded = record_editor(segment, worker, result["asset_id"], snapshot)
        except DbRefused as e:
            if e.word != "snapshot_invalid":
                raise
            state = "snapshot_invalid"
        else:
            if recorded is not None:
                return recorded, "recorded"
            # An older database can record the master without the new snapshot RPC.
            state = "unsupported"
    if state == "unsupported":
        logger.warning("film assembly %s: this database has no film_record_editor_assembly (0257); the film completes "
                       "without an editable cut", segment)
    else:
        why = ("refused by the database (snapshot_invalid): this worker and the database disagree about the cut"
               if state == "snapshot_invalid" else
               "not built (the cut could not be described, or a reused master no longer matches its saved sidecar)")
        logger.error("film assembly %s: editable cut %s. The film completes and Studio offers its download, not "
                     "'Open in editor'; report this segment so the cause is fixed", segment, why)
    return store.record(segment, worker, True, result["asset_id"]), state


def assemble_segment(segment: Mapping, *, worker_id: str, media_root: Path, tools: ml.Tools,
                     db=None, store: Optional[AssemblyStore] = None, media: Optional[ml.MediaStore] = None,
                     deps: Optional[Deps] = None) -> AssemblyOutcome:
    """Assemble one running segment and record its outcome on the current lease.

    The film worker calls it as ``assemble_segment(segment, worker_id=..., db=<FilmRest>, media_root=..., tools=...)``
    (modules/film_orchestrator.py); tests pass ``store`` and ``media`` instead. Returns the outcome. A decision is always
    recorded (``outcome.recorded``); a database that does not answer raises :class:`DbUnavailable` and leaves the
    assembly running for the next claim (see the module docstring)."""
    deps = deps or Deps()
    if store is None or media is None:
        store, media = clients_from(db)
    seg_id = ml.canonical_id(segment.get("id"))
    org = ml.canonical_id(segment.get("org_id"))
    work = Path(media_root) / WORK_DIRNAME / seg_id / f"{uuid.uuid4().hex}"
    sha: Optional[str] = None
    registered: List[str] = []
    try:
        # Before any row is read or anything rendered: switched off, or a workspace the database does not enable.
        if not enabled(deps.env):
            raise AssemblyDisabled(f"film assembly is switched off on this worker ({ENABLE_ENV})")
        if not store.org_enabled(org):
            raise AssemblyFailed("assembly_not_enabled", "Film Studio is not switched on for this workspace")
        try:
            store.begin(seg_id, worker_id)
        except DbRefused as e:
            # Nothing is running for this call to record: a lost lease is the new holder's, anything else ended already
            # (0171's begin answers as it is only while running) or never began.
            if e.word == "lease_lost":
                return AssemblyOutcome(False, reason="lease_lost", detail="another worker holds this segment")
            row = store.segment(seg_id) or {}
            if row.get("assembly_status") == "completed" and row.get("assembly_asset_id"):
                return AssemblyOutcome(True, asset_id=str(row["assembly_asset_id"]), segment=row)
            return AssemblyOutcome(False, reason="not_running", segment=row,
                                   detail=f"film_begin_assembly refused ({e.word}): the segment is {row.get('status')} "
                                          f"and its assembly {row.get('assembly_status')}")
        result = _assemble(segment, seg_id, org, worker_id, work, store=store, media=media,
                           media_root=Path(media_root), tools=tools, deps=deps, registered=registered)
        sha = result["sha"]
        try:
            rec, editor = _record_completed(store, seg_id, worker_id, result)
        except DbRefused as e:
            if e.word == "lease_lost":
                raise _LeaseLost() from None
            raise AssemblyFailed("store_failed", f"the database refused the film ({e.word}): retry the assembly") from None
        logger.info("film assembly %s: completed (%s, %s s, %s)", seg_id, result["asset_id"], result["length_s"],
                    f"review copy video capped at {result.get('review_maxrate_kbps')} kb/s" if result["rendered"]
                    else "an earlier attempt's file, reused")
        dw = result.get("dropped_words") or []
        notes = []
        if dw:
            notes.append(_dropped_detail(dw))
        loud = result.get("loudness")
        if loud and loud.get("mode") != "linear":
            notes.append(loudness_note(loud))
        if editor != "recorded":
            notes.append(f"no editable cut ({editor}): Studio offers the film's download, not Open in editor")
        return AssemblyOutcome(True, asset_id=result["asset_id"], cut_sha256=sha, recorded=True,
                               detail="; ".join(notes) or None,
                               captions_asset_id=result.get("captions_asset_id"), rendered=result["rendered"],
                               dropped_words=tuple(dw), segment=rec, loudness=loud, editor=editor)
    except _LeaseLost:
        return _lost(store, seg_id, registered)
    except AssemblyDisabled:
        logger.warning("film assembly %s: switched off on this worker (%s); nothing recorded", seg_id, ENABLE_ENV)
        raise
    except AssemblyFailed as e:
        return _fail(store, seg_id, worker_id, e.reason, e.detail, sha, registered)
    except DbUnavailable:
        # No decision was made: the assembly stays running, a file this attempt registered is found by its id next time.
        logger.warning("film assembly %s: the database did not answer; leaving the assembly running", seg_id)
        raise
    except DbRefused as e:
        if e.word == "lease_lost":
            return _lost(store, seg_id, registered)
        return _fail(store, seg_id, worker_id, "assembly_crashed", f"{e.call} refused ({e.word}): retry the assembly",
                     sha, registered)
    except Exception as e:  # noqa: BLE001 — every unexpected failure is still recorded at 0 before it propagates
        logger.exception("film assembly %s: unexpected failure", seg_id)
        _fail(store, seg_id, worker_id, "assembly_crashed", f"the assembly stopped unexpectedly ({type(e).__name__})",
              sha, registered)
        raise
    finally:
        shutil.rmtree(work, ignore_errors=True)
        try:
            work.parent.rmdir()  # only when no other attempt is working in it
        except OSError:
            pass


def _dropped_detail(dw: Sequence[Mapping]) -> str:
    counts: dict = {}
    for w in dw:
        r = w.get("reason") or "outside_speech"
        counts[r] = counts.get(r, 0) + 1

    def at(w):
        a, b = w.get("start_s"), w.get("end_s")
        return f"{a:.2f}-{b:.2f} s" if a is not None and b is not None else "no time"
    why = ", ".join(f"{r.replace('_', ' ')}: {n}" for r, n in sorted(counts.items()))
    return (f"{len(dw)} word(s) dropped from the captions ({why}): "
            + ", ".join(at(w) for w in dw[:10]) + ("…" if len(dw) > 10 else ""))


def _lost(store: AssemblyStore, seg_id: str, registered: Sequence[str]) -> AssemblyOutcome:
    """Another worker holds the segment. A file this attempt registered goes, unless the segment's assembly is
    still running (the holder records the same file by its id) or recorded it (0200 decides, in the database)."""
    removed = 0
    for aid in registered[-1:]:   # the master; its provenance names the captions file
        try:
            removed = store.discard_unrecorded(seg_id, aid)
        except (DbRefused, DbUnavailable) as e:
            logger.warning("film assembly %s: could not ask to discard %s (%s)", seg_id, aid, e)
    logger.warning("film assembly %s: the lease is another worker's now; stopping (%d file(s) discarded)", seg_id, removed)
    return AssemblyOutcome(False, reason="lease_lost", detail="another worker holds this segment")


def _fail(store: AssemblyStore, seg_id: str, worker: str, reason: str, detail: str, sha: Optional[str],
          registered: Sequence[str]) -> AssemblyOutcome:
    # No discard here: 0171 film_record_assembly(false) soft-deletes every file whose provenance names the segment
    # (film_discard_assets), the master and its captions included, in the same transaction.
    logger.warning("film assembly %s: failed (%s): %s", seg_id, reason, detail)
    try:
        rec = store.record(seg_id, worker, False, None)
    except DbRefused as e:
        if e.word == "lease_lost":
            return _lost(store, seg_id, registered)
        if e.word in ("not_running", "idempotency_conflict"):
            # Ended meanwhile (the sweep, a cancel): nothing for this call to record.
            return AssemblyOutcome(False, reason=reason, detail=detail, cut_sha256=sha)
        raise
    return AssemblyOutcome(False, reason=reason, detail=detail, cut_sha256=sha, recorded=True, segment=rec)


def _editor_snapshot(
    cut: ft.Cut, segment_id: str, vtt_id: Optional[str], narration_take: Optional[Mapping],
) -> Optional[dict]:
    try:
        return film_editor_snapshot.build_snapshot(
            cut, mix_format=MIX_FORMAT, vtt_asset_id=vtt_id,
            narration_take_id=(narration_take or {}).get("id"),
        )
    except (KeyError, TypeError, ValueError) as e:
        logger.warning("film assembly %s: editable cut could not be built (%s)", segment_id, type(e).__name__)
        return None


def _same_registered_cut(previous: Mapping, expected: Mapping, srt: Optional[str], vtt_id: Optional[str], media_root: Path) -> bool:
    if any(previous.get(key) != value for key, value in expected.items()) or previous.get("captions_asset_id") != vtt_id:
        return False
    if vtt_id is None:
        return True
    if not srt:
        return False
    # The sidecar text is outside the picture/sound hash. Confirm that these
    # re-derived cues describe the VTT the original attempt actually stored.
    try:
        with ml.asset_file(media_root, vtt_id, "original").open("rb") as f:
            return f.read(ml.CAPTION_MAX_BYTES + 1) == vtt_text(srt).encode("utf-8")
    except OSError:
        return False


def _assemble(segment: Mapping, seg_id: str, org: str, worker: str, work: Path, *, store: AssemblyStore,
              media: ml.MediaStore, media_root: Path, tools: ml.Tools, deps: Deps, registered: List[str]) -> dict:
    film_id = ml.canonical_id(segment.get("film_id"))
    film = store.film(film_id)
    if not film or ml.canonical_id(film.get("org_id")) != org:
        raise AssemblyFailed("film_unavailable", "the film is no longer there")
    scenes = store.scenes(film_id)
    takes = store.takes(seg_id)
    narr_take = _latest_completed(takes, "narration")
    # Only what the cut can use: clips, extends, the narration and the music (no key frames: a 60-scene film's
    # request stays small; Lens L7).
    ids = [t["result_asset_id"] for t in takes if t.get("result_asset_id") and t.get("status") == "completed"
           and t.get("kind") in ("clip", "extend", "narration")]
    if film.get("music_asset_id"):
        ids.append(film["music_asset_id"])
    rows = store.assets(org, [ml.canonical_id(i) for i in ids])
    by_id = {ml.canonical_id(r["id"]): dict(r) for r in rows}
    probe_once = deps.has_audio or (lambda path, mime: editor_export.probe_has_audio(tools.ffprobe, path, mime))
    probed: Dict[str, bool] = {}

    def probe_audio(path: Path, mime: str) -> bool:
        # Each file once (Lens N2): the cut's probe and the resolver's ask the same question of the same file.
        key = str(path)
        if key not in probed:
            probed[key] = probe_once(path, mime)
        return probed[key]
    _probe_shot_sound(takes, by_id, media_root, probe_audio)

    narration = None
    words: List[dict] = []
    if any((s.get("narration") or "").strip() for s in scenes):
        if narr_take is None:
            raise AssemblyFailed("narration_missing", "the scenes have narration but no narration take completed: "
                                 "generate the narration again")
        # The take's params, or (where P3 writes them: no service function sets a take's params) the narration file's
        # own provenance, registered with it: {"segments": [...], "loudness_lufs", "true_peak_db"}.
        p = _as_dict(narr_take.get("params"))
        if not p.get("segments"):
            p = _as_dict((by_id.get(ml.canonical_id(narr_take["result_asset_id"])) or {}).get("provenance"))
        narration = {"asset_id": narr_take["result_asset_id"], "segments": p.get("segments") or [],
                     "loudness_lufs": p.get("loudness_lufs"), "true_peak_db": p.get("true_peak_db")}
        words = list(p.get("words") or [])

    # Captions are part of the assembly (0171): from the vendor's word timings when the take carries them, otherwise
    # from Whisper on the file itself (cached per file). Asked for and not producible: the assembly fails, by name.
    # Without segments there is nothing to time them against: build_cut refuses that by its own name.
    captions = None
    dropped_words: List[dict] = []
    mode = film.get("captions_mode") or "sidecar"
    if narration is not None and mode != "none" and narration["segments"]:
        aspect = film.get("aspect") or "16:9"
        w, h = ft.frame_for(aspect, film.get("resolution"))
        layout = ft.caption_layout(aspect, w, h)
        if not words:
            nid = ml.canonical_id(narration["asset_id"])
            path = ml.asset_file(media_root, nid, "original")
            if nid not in by_id or not path.is_file():
                raise AssemblyFailed("asset_unavailable", "the narration file is no longer in the library: generate "
                                     "the narration again")
            row = by_id[nid]
            mime = row.get("mime")
            if row.get("kind") != "audio" or mime not in ml.DEMUXER:
                # Whisper's child opens the file with the demuxer of its library mime and nothing else (BR-L-210): a
                # row with no such pair is not a narration this worker will decode.
                raise AssemblyFailed("asset_unavailable", "the narration is not an audio file of a known type: generate "
                                     "the narration again")
            spoken = narration["segments"]

            def lands(ws: List[dict]) -> bool:
                return bool(cues_from_words(ws, spoken, layout["max_chars"]))
            try:
                words = cached_words(media_root, nid, path, film.get("language"), mime, deps.transcribe, usable=lands)
            except CaptionsUnavailable as e:
                # Not "retry": a retry finds the same image without the model (S4_GAPS G1, rule 6).
                logger.warning("film assembly %s: %s", seg_id, e)
                raise AssemblyFailed("captions_unavailable", CAPTIONS_UNAVAILABLE_REMEDY) from None
            except TranscriptionFailed as e:
                logger.warning("film assembly %s: %s", seg_id, e.remedy)
                raise AssemblyFailed("captions_no_speech" if isinstance(e, NoSpeechHeard) else "captions_failed",
                                     e.remedy) from None
            except Exception as e:  # noqa: BLE001
                raise AssemblyFailed("captions_failed", f"the captions could not be transcribed ({type(e).__name__}): "
                                     f"{_START_AGAIN}") from None
        captions = cues_from_words(words, narration["segments"], layout["max_chars"], dropped=dropped_words)
        if dropped_words:
            logger.warning("film assembly %s: %s", seg_id, _dropped_detail(dropped_words))
        if not captions:
            # Not "start the film again": Whisper runs at temperature 0, so the same narration file gives the same words,
            # and the vendor's words are the take's own. Only another narration file, or no captions, changes the outcome.
            why = _dropped_detail(dropped_words) if dropped_words else "no word was transcribed"
            raise AssemblyFailed("captions_no_speech", f"no word of the narration falls inside its spoken segments ({why}): "
                                 f"{NO_TIMED_WORDS_REMEDY}")

    try:
        cut = ft.build_cut(film, _with_versions(scenes, takes), takes, by_id, narration, captions)
    except ft.FilmTimelineRefused as e:
        raise AssemblyFailed(e.reason, e.detail) from None
    sha = cut.sha256
    norm = tl.load(cut.doc)
    width, height = norm["width"], norm["height"]
    aid = master_asset_id(seg_id, sha)
    vtt_id = captions_asset_id(seg_id, sha) if cut.srt else None
    prov = {"film_segment_id": seg_id, "film_id": film_id, "film_version": segment.get("film_version"),
            "cut_sha256": sha, "cut_format": ft.FORMAT_VERSION, "mix_format": MIX_FORMAT, "tool": "film_assembly"}

    # Idempotent per cut: a crashed attempt that registered this very file hands it in instead of a new render.
    prev = {ml.canonical_id(r["id"]): r for r in store.assets(org, [aid])}.get(aid)
    prev_prov = _as_dict((prev or {}).get("provenance"))
    if prev is not None and prev.get("kind") == "video" and prev_prov.get("mix_format") == MIX_FORMAT:
        _check_master(prev, media_root, aid, cut.length_s)
        # The loudness it was recorded with goes on the outcome, as on a fresh render (never "not measured" for a measured file).
        loud = _as_dict(prev_prov.get("sound")).get("master_loudness")
        snapshot = (_editor_snapshot(cut, seg_id, vtt_id, narr_take)
                    if _same_registered_cut(prev_prov, prov, cut.srt, vtt_id, media_root) else None)
        return {"asset_id": aid, "sha": sha, "length_s": cut.length_s, "rendered": False, "captions_asset_id": vtt_id,
                "loudness": loud if isinstance(loud, dict) else None, "editor_snapshot": snapshot}
    # A master an earlier mix registered under this id is not this mix's: it is rendered again, never handed in.

    need = disk_needed_mb(width, height, cut.length_s, len((cut.sound or {}).get("stem") or []))
    have = deps.free_mb(Path(media_root))
    if have is None or have < need:
        have_txt = "unknown" if have is None else f"{have:.0f} MB"
        raise AssemblyFailed("disk_low", f"the media volume has {have_txt} free and this film needs {need:.0f} MB to "
                             "render at full quality: free space on the media volume and retry the assembly")

    resolver = editor_export.build_resolver(rows, media_root, has_audio=probe_audio)
    missing = [a for a in tl.asset_ids(norm) if resolver(a) is None]
    if missing:
        raise AssemblyFailed("asset_unavailable", f"{len(missing)} of the film's files are not on the media volume: "
                             "re-shoot the scenes whose clips are gone")
    work.mkdir(parents=True, mode=0o700)
    out = work / "film.mp4"
    timings = render_backend.RenderTimings()
    budget = tl.render_timeout_s(cut.length_s)
    started = time.monotonic()
    # The sound first, audio only, on the same budget: a premix or loudness failure costs seconds, not a render.
    try:
        meter = AssemblyMeter(AssemblyProgress(store, seg_id, worker), cut.length_s)
        mixed = deps.mix(norm, cut, resolver, ffmpeg=tools.ffmpeg, workdir=str(work), timeout_s=budget, progress=meter)
    except film_mix.MixFailed as e:
        raise AssemblyFailed(e.reason, e.detail) from None
    meter.mix_finished()
    if mixed.loudness:
        logger.info("film assembly %s: sound mastered (%s, %d stem shot(s), %s)", seg_id, mixed.loudness["status"],
                    mixed.stem_shots, mixed.timings)
    try:
        deps.render(norm, resolver, str(out), ffmpeg=tools.ffmpeg, workdir=str(work), jobs=1,
                    timeout_s=max(1.0, budget - (time.monotonic() - started)), timings=timings,
                    audio=mixed.tracks, progress=meter.render)
    except render_backend.RenderTimeout:
        raise AssemblyFailed("render_timed_out", f"the render ran past its {budget:.0f} s limit: retry when the "
                             "server is less busy") from None
    except Exception as e:  # noqa: BLE001
        raise AssemblyFailed("render_failed", f"the render failed ({type(e).__name__}): retry the assembly") from None
    if timings.mode == "fallback" or timings.intermediate != "fast":
        # render_backend redid the segments with the compact encode (a second lossy generation) instead of failing.
        raise AssemblyFailed("render_degraded", "the render could only finish with the lower-quality segment encode "
                             "(the disk filled up, or an encode failed): free space on the media volume and retry the "
                             "assembly")
    if not out.is_file() or out.stat().st_size <= 0:
        raise AssemblyFailed("render_failed", "the render produced no file: retry the assembly")

    got = (deps.probe or (lambda p: probe_output(tools.ffprobe, p)))(out)
    # A film whose only sound is its shots' own (no narration, no music) must still come out with sound.
    wants_sound = any(t.get("kind") == "A" and t.get("clips") for t in cut.doc["tracks"]) or cut.sound is not None
    if got.duration_s is None or abs(got.duration_s - cut.length_s) > DURATION_TOLERANCE_S:
        raise AssemblyFailed("output_mismatch", f"the film rendered {got.duration_s} s of the {cut.length_s} s its "
                             "scenes add up to: retry the assembly")
    if (got.width, got.height) != (width, height):
        raise AssemblyFailed("output_mismatch", f"the film rendered {got.width}x{got.height}, not the {width}x{height} "
                             "of its aspect: retry the assembly")
    if wants_sound and not got.has_audio:
        raise AssemblyFailed("output_mismatch", "the film rendered without its sound: retry the assembly")

    # Still this worker's segment? Checked right before anything is registered (Breach BR-P4B-01): a render that
    # outlived its lease registers nothing.
    if not store.heartbeat(seg_id, worker):
        raise _LeaseLost()

    if dropped_words:
        # Recorded on the film itself (its library row), so "we dropped these" survives into what a person reads. At most
        # 50 listed, each word's text at most DROPPED_WORD_CHARS: 0038 caps provenance at 16 KB, and a hallucinated
        # "word" has no length limit, so 50 long ones would fail the store of a paid film. The count is always the
        # whole number, and each word carries its own reason.
        listed = [{**w, "word": _clip_word(w.get("word"))} for w in dropped_words[:50]]
        prov["captions_dropped_words"] = {"count": len(dropped_words), "words": listed,
                                          "reason": "each word's own reason: outside_speech (outside every scene's "
                                                    "narration: a transcription artefact), non_finite, zero_length, "
                                                    "empty or missing_timing (no place on the timeline)"}
    # The film's QC record a person reads (its library row, shown on the finished film), as the dropped caption words are.
    prov["sound"] = sound_record(cut, mixed)
    if vtt_id:
        vtt = work / "captions.vtt"
        vtt.write_text(vtt_text(cut.srt), encoding="utf-8")
        _store(lambda: deps.store_captions(vtt, asset_id=vtt_id, org_id=org, store=media, media_root=media_root,
                                           provenance={**prov, "role": "captions"}), "captions")
        cap = {ml.canonical_id(r["id"]): r for r in store.assets(org, [vtt_id])}.get(vtt_id)
        if cap is None or cap.get("kind") != "caption":
            raise AssemblyFailed("store_failed", "the captions are not this workspace's file after storing them: retry "
                                 "the assembly")
        prov["captions_asset_id"] = vtt_id
    # The review copy is capped for the 50 MB object ceiling (S4_GAPS.md G2), and the row says so: a preview encoded
    # below crf 28's choice is recorded, not silent (rule 5). The master itself is untouched.
    cap = review_maxrate_kbps(cut.length_s)
    prov["review_copy"] = {"video_maxrate_kbps": cap, "target_bytes": REVIEW_TARGET_BYTES}
    stored = _store(lambda: deps.store_file(out, asset_id=aid, org_id=org, store=media, media_root=media_root,
                                            tools=tools, expect_kind="video", source="generated",
                                            original_name="film.mp4", provenance=prov,
                                            proxy_maxrate_kbps=cap), "film")
    registered.append(aid)
    if ml.canonical_id(stored.get("id")) != aid:
        raise AssemblyFailed("store_failed", "the library recorded another file: retry the assembly")
    # register_asset answers with the id, not the row: read it back (this workspace's, live) for the checks.
    row = {ml.canonical_id(r["id"]): r for r in store.assets(org, [aid])}.get(aid)
    if row is None:
        raise AssemblyFailed("store_failed", "the film's file is not live in this workspace's library after storing it "
                             "(deleted meanwhile?): retry the assembly")
    _check_master(row, media_root, aid, cut.length_s)
    return {"asset_id": aid, "sha": sha, "length_s": cut.length_s, "rendered": True, "captions_asset_id": vtt_id,
            "dropped_words": dropped_words, "review_maxrate_kbps": cap, "loudness": mixed.loudness,
            "editor_snapshot": _editor_snapshot(cut, seg_id, vtt_id, narr_take)}


def sound_record(cut: ft.Cut, mixed: film_mix.Mixed) -> dict:
    """What the master's provenance says about its sound: the loudness pass's report, and per scene the role and, per shot, what
    happened to its own sound (used / muted / lip-synced / no sound in the file), whether the priced sound option was bought for it
    (``sound_paid``: "already paid for" when it is not used) and what the probe found in the file (``file_sound``: a single-price
    model's sound left out by default reads muted with file_sound true). Compact: 0038 caps provenance at 16 KB, and a 60-scene film
    of 3 shots stays under 8 KB here."""
    scenes = []
    for p in cut.plan.get("scenes") or []:
        shots = p.get("shots") or []
        scenes.append({"scene": p.get("number"), "role": p.get("sound_role"), "source": p.get("sound_role_source"),
                       "clip_sound": [s.get("clip_sound") for s in shots], "sound_paid": [bool(s.get("sound_paid")) for s in shots],
                       "file_sound": [s.get("file_sound") for s in shots]})
    return {"mix_format": MIX_FORMAT, "status": "mastered" if mixed.loudness else "no sound",
            "master_loudness": mixed.loudness, "clip_stem_shots": mixed.stem_shots, "scenes": scenes}


def loudness_note(report: Mapping) -> str:
    """The loudness pass's result in one line for the person: what was measured, and how it was normalised."""
    m = report.get("measured") or {}

    def f(v, unit):
        return "unknown" if v is None else f"{v:g} {unit}"
    return (f"loudness: {report.get('status')} (measured {f(m.get('I'), 'LUFS')}, true peak {f(m.get('TP'), 'dBTP')}, "
            f"range {f(m.get('LRA'), 'LU')})")


def _store(fn: Callable[[], dict], what: str) -> dict:
    try:
        return fn()
    except ml.IngestReject as e:
        raise AssemblyFailed("store_failed", f"the library refused the {what} ({e.reason}): retry the assembly") from None
    except ml.MediaStoreUnavailable as e:
        # Ahead of the StoreUnavailable branch (it is one too): register_asset may have written the master and only its
        # answer was lost. Nothing is recorded, and the next claim reuses that master instead of failing it (Sentinel R1).
        raise DbUnavailable(f"storing the {what}: {e.code}") from None
    except ml.StoreUnavailable as e:
        raise AssemblyFailed("store_failed", f"the {what} could not be stored ({type(e).__name__}): retry the "
                             "assembly") from None
    except Exception as e:  # noqa: BLE001
        if _transient_store_error(e):
            raise DbUnavailable(f"storing the {what}: {e}") from None
        raise


def _clip_word(text) -> str:
    text = str(text or "")
    return text if len(text) <= DROPPED_WORD_CHARS else text[:DROPPED_WORD_CHARS - 1] + "\u2026"


def review_maxrate_kbps(length_s: float) -> int:
    """The review copy's video cap (kb/s) for a film of ``length_s``: what fits REVIEW_TARGET_BYTES with the sound,
    never below REVIEW_MIN_VIDEO_KBPS nor above REVIEW_MAX_VIDEO_KBPS. Only the preview is capped; the master is
    encoded as it always was. crf still governs below the cap, so a short film's review copy is in practice what it was
    before (S4_GAPS.md G2)."""
    # As strict as proxy_command's cap: a number, never a bool or a string ("600" would hide a caller passing a raw
    # row value where the cut's own length belongs).
    if isinstance(length_s, bool) or not isinstance(length_s, (int, float)):
        raise ValueError(f"a review copy's length is a number of seconds, not {length_s!r}")
    secs = float(length_s)
    if not math.isfinite(secs) or secs <= 0:
        raise ValueError(f"a review copy needs a positive, finite length, not {length_s!r}")
    # The bound this buys (VBV): video <= cap x T + bufsize (2 x cap, spent at most once), plus AAC 96k x T, plus the
    # container. At 600 s: (504 x 600 + 1008) kb + 96 x 600 kb = 361.0 Mb = 45.13 MB, plus the mp4 boxes, which grow
    # with the frame count (measured 86 KB for 110 s of a 480p copy, so about 0.47 MB at 600 s): about 45.6 MB, under
    # the 50 MB REVIEW_COPY_MAX_BYTES. So no re-encode loop: a copy above 50 MB is a fault to report.
    rate = REVIEW_TARGET_BYTES * 8 / secs / 1000
    if not math.isfinite(rate):  # a subnormal length: the division is inf, and math.floor(inf) is an OverflowError
        raise ValueError(f"a review copy needs a length a film can have, not {length_s!r}")
    return min(REVIEW_MAX_VIDEO_KBPS, max(REVIEW_MIN_VIDEO_KBPS, math.floor(rate) - REVIEW_AUDIO_KBPS))


def _check_master(row: Mapping, media_root: Path, aid: str, length_s: float) -> None:
    """What 0171 charges by and the review copy, checked before the record so a refusal names its remedy."""
    if row.get("source") not in (None, "generated"):
        raise AssemblyFailed("store_failed", "the film's file is not a generated file: retry the assembly")
    try:
        secs = float(row.get("duration_s"))
    except (TypeError, ValueError):
        secs = None
    if secs is None or not math.isfinite(secs) or abs(secs - length_s) > max(DURATION_TOLERANCE_S, 0.5):
        raise AssemblyFailed("store_failed", f"the library recorded {secs} s for a {length_s} s film: retry the "
                             "assembly")
    variants = row.get("variants") or []
    proxy = ml.asset_file(media_root, aid, "proxy")
    # Neither refusal says "retry": a recorded failure is terminal (0171 film_begin_assembly takes only a planned
    # assembly, and nothing resets a failed one), and x264 is deterministic, so the same cut gives the same copy.
    if "proxy" not in variants or not proxy.is_file():
        raise AssemblyFailed("review_copy_missing", "the film rendered, but its 480p review copy could not be made (the "
                             "worker's log names the encoder's exit): report it (re-assembling the same cut gives the "
                             "same result)")
    size = proxy.stat().st_size
    if size > REVIEW_COPY_MAX_BYTES:
        # The last guard: the copy is capped to fit (bound in review_maxrate_kbps), so reaching this is a fault, not the
        # film being too long. The film is fine; shortening it is the wrong remedy (S4_GAPS.md G2). The cap is named only
        # when this row records one: a master stored before the cap, picked up again after a crash, was not capped.
        # Only a positive int is named: provenance is jsonb, and anything else (a string, a float, a nested object)
        # is not a cap this code wrote.
        prov = row.get("provenance")
        rc = prov.get("review_copy") if isinstance(prov, Mapping) else None
        cap = rc.get("video_maxrate_kbps") if isinstance(rc, Mapping) else None
        at = f" at the {cap} kb/s cap" if type(cap) is int and cap > 0 else ""
        # Rounded up, so a copy one byte over never reads "50.00 MB, above the 50 MB".
        raise AssemblyFailed("review_copy_too_large", f"the film rendered, but its 480p review copy came out "
                             f"{math.ceil(size / 1e4) / 100:.2f} MB{at}, above the 50 MB a review object may be: report "
                             "it (re-assembling the same cut gives the same copy)")


__all__ = ["AssemblyDisabled", "AssemblyFailed", "CaptionsUnavailable", "TranscriptionFailed", "NoSpeechHeard", "captions_model_ready",
           "valid_words", "whisper_timeout_s", "AssemblyOutcome", "AssemblyStore", "clients_from", "DbRefused",
           "DbUnavailable", "Deps", "REASONS", "assemble_segment", "cached_words", "loudness_note", "sound_record",
           "MIX_FORMAT", "prune_word_cache", "captions_asset_id", "cues_from_words", "disk_needed_mb", "enabled",
           "master_asset_id", "render_strict", "review_maxrate_kbps", "store_caption", "vtt_text", "whisper_words"]
