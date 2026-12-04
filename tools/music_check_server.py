#!/usr/bin/env python3
"""The music-check service (S6): one song in, the numbers of the approved vocal rule out (modules/vocal_check.py).

    python tools/music_check_server.py                 # serve (the later compose service ``music-check``)
    python tools/music_check_server.py --child FILE    # one measurement, one JSON line (what the server runs per song)
    python tools/music_check_server.py --preflight     # load the detectors once from the cache, print one JSON line

Why a service of its own: the detectors need torch and about 360 MB of weights, and one 3-minute song peaked at 3.2 GB measured
whole (docs/MEASUREMENT.md section 10). The creative worker runs four jobs in 2 GB; none of that may land there.

CALLERS. Every request must carry ``Authorization: Bearer <NIGHTSHIFT_MUSIC_CHECK_TOKEN>``; anything else is ``401
{"code": "unauthorized"}`` before a slot is taken, a waiting id is noted or a byte of the body is read (BR-S6V-06/07: without
it, anything on the worker's network could hold the upload slots or fill the waiting book and switch Lyria off). /ready needs it
too: a ready() that passed without the token would let Google be paid for a song that /check then refuses.

START. The service does not listen until it has proven the detectors can run (Lens M2, rule 6): torch, openunmix, numpy and
imageio_ffmpeg are installed (looked up, never imported here), the three pinned weight files are in ``VOCAL_MEASURE_CACHE`` with
their sha256 (hashed once), and one ``--preflight`` child loads the detectors from that cache. Any failure exits 2 with
``not_installed`` and the remedy (run tools/vocal_activity.py --fetch-only). Afterwards /ready answers ``503 not_installed`` if a
pinned file has vanished or changed size or mtime since (a stat, never a rehash), and the per-song child never downloads: a
missing weight is a failed check, never a 360 MB download while a person's song waits.

HOW A CHECK RUNS. ``POST /check`` with the song as the body (MP3 or WAV by its own bytes, at most ``MAX_BYTES``):
  * one check at a time (a lock). A second request does not queue here: it gets ``503 {"code": "busy"}`` at once, and the client
    asks again within its own timeout. The lock is never waited on while holding a connection open for minutes;
  * before each check, the free memory of this process's own cgroup (memory.max minus memory.current, less reclaimable page cache;
    cgroup v2, with a v1 fallback; capped by the host's MemAvailable). Under ``MIN_FREE_BYTES`` the answer is
    ``503 {"code": "insufficient_memory", "remedy": "the music check needs 1.5 GB free on the worker"}``. A cgroup that cannot be
    read is refused the same way (rule 5: an unknown is not "enough");
  * the measurement runs in a SHORT-LIVED CHILD PROCESS per song (``--child``), so every byte torch took is returned when it exits.
    The models are loaded again per song (a few seconds): the price of never keeping 1 GB resident between songs;
  * the child runs tools/vocal_activity.py's own detectors and ``measure()``, with UMX made chunked by
    ``modules.vocal_chunks.chunked_separator`` (30 s windows, 5 s linear crossfade). PANNs is unchanged; Silero is not run (it is
    not part of the rule).
The answer is numbers only: ``{"umx_share_above_minus10_db", "panns_voice_max", "umx_longest_run_above_minus10_db_s", "duration_s", "peak_rss_mb", "timing_s"}``. No
verdict (the adapter applies the rule), no audio, no path, no text. A measurement that failed is ``500 {"code": "check_failed"}``
with a fixed remedy; what the child said goes to this service's own stderr only (BR-S6V-11: it can name a cache path).
An upload must arrive within ``SOCKET_TIMEOUT_S`` plus its length at ``MIN_UPLOAD_RATE`` (BR-S6V-06), else ``408``.

``GET /ready`` answers ``{"ready": true, "busy", "depth"}`` when a check could start memory-wise (busy or not) and the pinned
weights are still the ones found at start, else 503 with the code and the remedy. The creative worker asks it before a Lyria
job is submitted.

ENV (no compose service yet; a later PR adds it, and must put music-check on an ``internal: true`` network shared only with the
creative worker):
    NIGHTSHIFT_MUSIC_CHECK_TOKEN       REQUIRED, at least 32 characters, the same value as the creative worker's. Generate it on the
                                       server (``openssl rand -hex 32``) into the server's env file; never into Supabase, an
                                       event, a log or a workflow's output. The service does not start without it, and its error
                                       names only the variable.
    NIGHTSHIFT_MUSIC_CHECK_BIND        address to listen on (default 127.0.0.1). Loopback or a private address only, or a host
                                       name that resolves only to those (in compose: the service's own name). 0.0.0.0 is refused.
    NIGHTSHIFT_MUSIC_CHECK_PORT        default 8765
    NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S   one song's measurement, model load included (default 600)
    VOCAL_MEASURE_CACHE                where the pinned weights are (tools/vocal_activity.py --fetch-only fills it); a weight
                                       whose sha256 differs is refused, never used
The worker side: NIGHTSHIFT_MUSIC_CHECK_URL, NIGHTSHIFT_MUSIC_CHECK_TOKEN (and NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S),
modules/vocal_check.py.
"""

from __future__ import annotations

import argparse
import hmac
import importlib.util
import ipaddress
import json
import math
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, List, Mapping, Optional

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from modules import vocal_check  # noqa: E402
from tools import vocal_pins  # noqa: E402  (numpy-free: the pins, never the measurement)

#: "the music check needs 1.5 GB free on the worker" (Atlas). The chunked child's measured peak is below it (the PR's numbers).
MIN_FREE_BYTES = 1536 * 1024 * 1024
LOW_MEMORY_REMEDY = "the music check needs 1.5 GB free on the worker"
#: A 3-minute MP3 is about 4.3 MB and a 3-minute 16-bit stereo WAV about 32 MB; the measurement refuses anything over 10 minutes.
MAX_BYTES = 48 * 1024 * 1024
DEFAULT_PORT = 8765
DEFAULT_CHILD_TIMEOUT_S = 600.0
#: cgroup v1 reports "no limit" as a number near 2**63 rounded to a page.
_V1_UNLIMITED = 1 << 60


class Refused(Exception):
    def __init__(self, status: int, code: str, remedy: str):
        super().__init__(remedy)
        self.status, self.code, self.remedy = status, code, remedy


# ── memory ────────────────────────────────────────────────────────────────────────

def _read_int(path: Path) -> Optional[int]:
    try:
        text = path.read_text().strip()
    except OSError:
        return None
    if text == "max":
        return -1
    try:
        return int(text)
    except ValueError:
        return None


def _stat_value(path: Path, key: str) -> int:
    try:
        for line in path.read_text().splitlines():
            name, _, value = line.partition(" ")
            if name == key:
                return int(value)
    except (OSError, ValueError):
        pass
    return 0


def _mem_available(meminfo: Path) -> Optional[int]:
    try:
        for line in meminfo.read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        return None
    return None


def own_cgroup(self_cgroup: Path = Path("/proc/self/cgroup")) -> Optional[tuple]:
    """(``"v1"`` | ``"v2"``, this process's cgroup path) from /proc/self/cgroup, or None when it says neither. A v1 ``memory``
    controller line wins over the v2 ``0::`` line: on a hybrid host the memory limit lives in v1."""
    try:
        with open(str(self_cgroup), encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        return None
    v2 = None
    for line in text.splitlines():
        hid, _, rest = line.partition(":")
        controllers, _, path = rest.partition(":")
        if "memory" in controllers.split(","):
            return "v1", path or "/"
        if hid == "0" and controllers == "":
            v2 = path or "/"
    return ("v2", v2) if v2 is not None else None


def _levels(base: Path, path: str) -> tuple:
    """(this process's cgroup directory and every ancestor up to the mount, nearest first; whether the own directory was FOUND).
    Outside a cgroup namespace the path is the host's (/docker/<id>/...) while the mount may show only the container's own
    subtree, so the longest suffix of the path that exists under the mount is taken as the own directory. When no suffix exists
    the mount is all that is left, and it is the own cgroup only if the path said "/" (BR-S6V-10)."""
    parts = [p for p in path.strip("/").split("/") if p and p not in (".", "..")]
    for k in range(len(parts)):
        own = base.joinpath(*parts[k:])
        if own.is_dir():
            out, cur = [own], own
            while cur != base:
                cur = cur.parent
                out.append(cur)
            return out, True
    return [base], not parts


def free_memory_bytes(cgroup: Path = Path("/sys/fs/cgroup"), meminfo: Path = Path("/proc/meminfo"),
                      self_cgroup: Path = Path("/proc/self/cgroup")) -> Optional[int]:
    """Bytes THIS process's cgroup can still take, or None when that cannot be read (BR-S6V-03: the hierarchy root says nothing
    about a process in a nested cgroup). Every level from the own cgroup up to the mount that has a limit counts, and the
    smallest free amount wins (a parent slice's MemoryMax binds a child that has none). Inactive page cache (the weights just
    read, the temp file) is subtracted from the usage, as ``docker stats`` does: the kernel reclaims it before it kills
    anything. The host's MemAvailable is used alone only when no level has a limit, and caps the answer otherwise."""
    host = _mem_available(meminfo)
    mine = own_cgroup(self_cgroup)
    if mine is None:
        return None
    kind, path = mine
    if kind == "v1":
        base, lim_f, use_f, stat_f, cache_key = cgroup / "memory", "memory.limit_in_bytes", "memory.usage_in_bytes", \
            "memory.stat", "total_inactive_file"
    else:
        base, lim_f, use_f, stat_f, cache_key = cgroup, "memory.max", "memory.current", "memory.stat", "inactive_file"
    if not base.is_dir():
        return None
    free: Optional[int] = None
    levels, found = _levels(base, path)
    if not found and not (base / lim_f).exists():
        # BR-S6V-10: the own cgroup is not under the mount and the mount says nothing of a limit, so "no level limits" would
        # be a guess, and the host's number an unknown read as "enough" (rule 5).
        return None
    for level in levels:
        if not (level / lim_f).exists():
            continue                        # a v2 root has no memory.max: no limit at this level
        limit, usage = _read_int(level / lim_f), _read_int(level / use_f)
        if limit is None or usage is None or usage < 0:
            return None                     # a level that says it limits, unreadable: unknown is not "enough"
        if limit == -1 or (kind == "v1" and limit >= _V1_UNLIMITED):
            continue
        left = limit - max(0, usage - _stat_value(level / stat_f, cache_key))
        free = left if free is None else min(free, left)
    if free is None:
        return host                         # truly unlimited at every level: the host's own answer is the only one
    return min(free, host) if host is not None else free


def memory_refusal(read: Callable[[], Optional[int]] = free_memory_bytes) -> Optional[Refused]:
    free = read()
    if free is None:
        return Refused(503, "insufficient_memory", LOW_MEMORY_REMEDY + " (its free memory could not be read)")
    if free < MIN_FREE_BYTES:
        return Refused(503, "insufficient_memory", LOW_MEMORY_REMEDY)
    return None


# ── input ─────────────────────────────────────────────────────────────────────────

def sniff(head: bytes) -> Optional[str]:
    """The suffix to store the song under, by its own bytes: MP3 (an ID3 tag or an MPEG audio frame) or WAV (RIFF/WAVE)."""
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return ".wav"
    if head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0 and (head[1] & 0x06) != 0):
        return ".mp3"
    return None


# ── the child ─────────────────────────────────────────────────────────────────────

def measure_file(path: Path, *, detectors=None, decoder=None) -> dict:
    """The numbers of one song, chunked. Imports the measurement tool here, so the server process never loads torch. The
    detectors come from the cache only: a missing weight fails this check, it is never downloaded while it runs (Lens M2)."""
    from modules import vocal_chunks  # noqa: PLC0415  (numpy: only in the child, never at the server's import)
    from tools import vocal_activity as va

    det = detectors if detectors is not None else va.load_detectors(silero=False, download=va.refuse_download)
    kw = {"decoder": decoder} if decoder is not None else {}
    measured = va.measure(path, detectors=det, silero=False,
                          separate=vocal_chunks.chunked_separator(det.separate_vocals, va.UMX_RATE), **kw)
    signals = vocal_check.signals_from_measurement(measured)
    return {vocal_check.UMX_FIELD: signals.umx_share_above, vocal_check.PANNS_FIELD: signals.panns_voice_max,
            vocal_check.UMX_RUN_FIELD: signals.umx_longest_run_s,
            "duration_s": measured["duration_s"], "peak_rss_mb": measured["peak_rss_mb"],
            "timing_s": {k: measured["timing_s"][k] for k in ("decode", "umx", "panns")}}


def child_main(path: str) -> int:
    try:
        out = measure_file(Path(path))
    except Exception as e:
        # Only the measurement's own messages (they name no file and carry no audio) are passed on; any other exception's text
        # could quote a path or a library's internals, so only its type goes out.
        from tools.vocal_activity import MeasurementError  # noqa: PLC0415

        detail = str(e)[:300] if isinstance(e, (MeasurementError, vocal_check.CheckDidNotRun)) else type(e).__name__
        print(json.dumps({"error": type(e).__name__, "detail": detail}), file=sys.stderr)
        return 1
    print(json.dumps(out))
    return 0


def preflight_main() -> int:
    """``--preflight``: the detectors load from the cache, as every song's child will load them. Nothing is downloaded."""
    try:
        from tools import vocal_activity as va  # noqa: PLC0415

        va.load_detectors(silero=False, download=va.refuse_download)
    except Exception as e:
        from tools.vocal_activity import MeasurementError  # noqa: PLC0415

        detail = str(e)[:300] if isinstance(e, MeasurementError) else type(e).__name__
        print(json.dumps({"error": type(e).__name__, "detail": detail}), file=sys.stderr)
        return 1
    print(json.dumps({"preflight": "ok"}))
    return 0


def child_command(path: Path) -> List[str]:
    return [sys.executable, str(Path(__file__).resolve()), "--child", str(path)]


class _WriteFailed(Exception):
    """Writing the uploaded song to the temp file failed (disk full, I/O error)."""


#: BR-S6V-11: what a failed measurement says to the caller. The child's own words (which can name the weights cache, a path on
#: this server) go to this service's stderr only.
CHECK_FAILED_REMEDY = "the measurement failed on the music-check service"


def _child_detail(stderr: bytes) -> str:
    try:
        return str(json.loads(stderr.decode("utf-8", "replace").strip().splitlines()[-1]).get("detail", ""))[:300]
    except (ValueError, IndexError, AttributeError):
        return ""


def _log(event: str, **fields) -> None:
    print(json.dumps({"music_check": event, **fields}), file=sys.stderr, flush=True)


def run_child(path: Path, *, timeout_s: float, command: Callable[[Path], List[str]] = child_command,
              env: Optional[Mapping[str, str]] = None) -> dict:
    """One child per song. Its numbers, or ``Refused`` (``check_failed``) with what went wrong: a non-zero exit, a timeout (the
    child is killed), or an answer that is not the three numbers."""
    try:
        proc = subprocess.run(command(path), capture_output=True, timeout=timeout_s, env=dict(env) if env is not None else None,
                              stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise Refused(500, "check_failed", f"the measurement did not finish within {timeout_s:g} s") from None
    if proc.returncode != 0:
        _log("check_failed", exit=proc.returncode, detail=_child_detail(proc.stderr))
        raise Refused(500, "check_failed", CHECK_FAILED_REMEDY)
    try:
        out = json.loads(proc.stdout.decode("utf-8").strip().splitlines()[-1])
        vocal_check.parse_signals(out)
    except (ValueError, IndexError, UnicodeDecodeError, vocal_check.CheckDidNotRun):
        raise Refused(500, "check_failed", "the measurement answered something that is not the three numbers") from None
    return out


# ── start: can the detectors run? (Lens M2) ──────────────────────────────────────────

#: What the per-song child imports. Looked up with find_spec, never imported into this process.
DETECTOR_MODULES = ("torch", "openunmix", "numpy", "imageio_ffmpeg")
NOT_INSTALLED_REMEDY = "run tools/vocal_activity.py --fetch-only (and install requirements-measure.txt) on the music-check service"
PREFLIGHT_TIMEOUT_S = 300.0


def _not_installed(what: str) -> Refused:
    return Refused(503, "not_installed", f"{what}: {NOT_INSTALLED_REMEDY}")


class Installed:
    """The pinned files as the start found them (size, mtime). ``refusal()`` is a stat per file, never a rehash: a file that
    vanished or changed since start is ``not_installed``, so /ready never says ready for a check that could only fail."""

    def __init__(self, stamps: Mapping[Path, tuple]):
        self._stamps = dict(stamps)

    def refusal(self) -> Optional[Refused]:
        for path, stamp in self._stamps.items():
            try:
                st = path.stat()
            except OSError:
                return _not_installed(f"the pinned file {path.name} has gone from the weights cache")
            if (st.st_size, st.st_mtime_ns) != stamp:
                return _not_installed(f"the pinned file {path.name} changed since the service started")
        return None


def run_preflight_child(env: Optional[Mapping[str, str]] = None, *, timeout_s: float = PREFLIGHT_TIMEOUT_S) -> None:
    """One ``--preflight`` child, or ``Refused`` (``not_installed``). What it said goes to this service's stderr only."""
    try:
        proc = subprocess.run([sys.executable, str(Path(__file__).resolve()), "--preflight"], capture_output=True,
                              timeout=timeout_s, env=dict(env) if env is not None else None, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise _not_installed(f"the detectors did not load within {timeout_s:g} s") from None
    if proc.returncode != 0:
        _log("preflight_failed", exit=proc.returncode, detail=_child_detail(proc.stderr))
        raise _not_installed("the detectors did not load from the weights cache")


def preflight(env: Mapping[str, str], *, find_spec: Callable = importlib.util.find_spec,
              child: Optional[Callable[[Mapping[str, str]], None]] = None) -> Installed:
    """``Installed`` when a check could run, else ``Refused`` (``not_installed``) naming what is missing and the remedy."""
    missing = []
    for name in DETECTOR_MODULES:
        try:
            found = find_spec(name)
        except (ImportError, ValueError):
            found = None
        if found is None:
            missing.append(name)
    if missing:
        raise _not_installed(f"{', '.join(missing)} not installed")
    cache = vocal_pins.cache_dir(env)
    stamps = {}
    for pin in vocal_pins.RULE_PINS:
        path = cache / pin.name
        try:
            if not path.is_file() or path.stat().st_size != pin.size or vocal_pins.sha256_file(path) != pin.sha256:
                raise _not_installed(f"the pinned file {pin.name} is missing from the weights cache or is not the pinned one")
            st = path.stat()
        except OSError:
            raise _not_installed(f"the pinned file {pin.name} could not be read") from None
        stamps[path] = (st.st_size, st.st_mtime_ns)
    (child or run_preflight_child)(env)
    return Installed(stamps)


# ── the service ───────────────────────────────────────────────────────────────────

#: BR-S6V-02: no single socket read (headers or body) waits longer than this. It does NOT bound an upload that keeps dripping a
#: byte inside it (BR-S6V-06): MIN_UPLOAD_RATE does.
SOCKET_TIMEOUT_S = 30.0
#: BR-S6V-06: one wall-clock deadline per upload, SOCKET_TIMEOUT_S plus its Content-Length at this rate (48 MB: about 220 s).
#: The worker sends from the same host network at many MB/s; a peer dripping bytes loses its slot at the deadline.
MIN_UPLOAD_RATE = 256 * 1024
#: BR-S6V-02: at most this many requests are past their headers at once (uploading, or being checked). One is checked at a time;
#: the second may upload meanwhile. A third is answered busy before a byte of its body is read.
MAX_UPLOADS = 2
#: L1: a song asked to wait is counted as waiting for this long after its last "busy", so /ready can report the queue.
WAITING_TTL_S = 10.0
#: BR-S6V-07: the most ids the waiting book keeps (the oldest goes first). The worker runs 4 jobs at once; anything past that is
#: not the worker's, and must not grow memory or the depth /ready reports without bound.
WAITING_MAX = 16
_ID_OK = frozenset("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")


class Checker:
    """The lock, the queue bookkeeping, the memory pre-check and the child, without HTTP, so a test can drive it directly."""

    def __init__(self, *, run: Callable[[Path], dict], memory: Callable[[], Optional[Refused]] = memory_refusal,
                 clock: Callable[[], float] = time.monotonic, installed: Callable[[], Optional[Refused]] = lambda: None):
        self._lock = threading.Lock()
        self._book = threading.Lock()
        self._run = run
        self._memory = memory
        self._installed = installed
        self._clock = clock
        self._active: dict = {}
        self._waiting: dict = {}

    @property
    def busy(self) -> bool:
        return self._lock.locked()

    def depth(self) -> int:
        """Songs in flight (uploading or being checked) plus songs told to wait in the last ``WAITING_TTL_S``, each counted once."""
        with self._book:
            self._prune(self._clock())
            return len(set(self._active) | set(self._waiting))

    def _prune(self, now: float) -> None:
        for k in [k for k, t in self._waiting.items() if now - t > WAITING_TTL_S]:
            del self._waiting[k]

    def _note(self, rid: str) -> None:
        """Under ``_book``: ``rid`` is waiting as of now. Pruned by TTL on every insert and capped (BR-S6V-07)."""
        now = self._clock()
        self._prune(now)
        self._waiting.pop(rid, None)        # re-inserted, so it is the newest
        self._waiting[rid] = now
        while len(self._waiting) > WAITING_MAX:
            del self._waiting[next(iter(self._waiting))]

    def begin(self, rid: str) -> None:
        with self._book:
            self._active[rid] = self._active.get(rid, 0) + 1

    def end(self, rid: str, *, waiting: bool) -> None:
        with self._book:
            n = self._active.get(rid, 0) - 1
            if n > 0:
                self._active[rid] = n
            else:
                self._active.pop(rid, None)
            if waiting:
                self._note(rid)
            else:
                self._waiting.pop(rid, None)

    def note_waiting(self, rid: str) -> None:
        with self._book:
            self._note(rid)

    def ready(self) -> Optional[Refused]:
        # While a song is being checked its child holds the memory, so the free memory now says nothing about the next song's
        # turn: a busy service is ready memory-wise (the song waits for the lock; the queue depth is the client's to judge),
        # and memory is read again under the lock. Weights that changed since start are refused either way (Lens M2).
        gone = self._installed()
        if gone is not None:
            return gone
        if self.busy:
            return None
        return self._memory()

    def check(self, body: bytes) -> dict:
        """``body`` as a file, then ``check_path``. For callers that already hold the bytes (tests); HTTP streams to a file."""
        if not body:
            raise Refused(400, "empty", "send the song as the request body")
        if len(body) > MAX_BYTES:
            raise Refused(413, "too_large", f"the song is over {MAX_BYTES} bytes")
        tmp = Path(tempfile.mkdtemp(prefix="music-check-"))
        try:
            song = tmp / "song.bin"
            song.write_bytes(body)
            return self.check_path(song)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def check_path(self, song: Path) -> dict:
        size = song.stat().st_size
        if size == 0:
            raise Refused(400, "empty", "send the song as the request body")
        if size > MAX_BYTES:
            raise Refused(413, "too_large", f"the song is over {MAX_BYTES} bytes")
        with open(song, "rb") as fh:
            suffix = sniff(fh.read(16))
        if suffix is None:
            raise Refused(415, "not_audio", "only MP3 or WAV is checked, by its own bytes")
        if not self._lock.acquire(blocking=False):
            raise Refused(503, "busy", "another song is being checked; ask again")
        try:
            low = self._installed() or self._memory()
            if low is not None:
                raise low
            # The child's decoder is told the format the bytes are (vocal_activity.decode sniffs again); the name only helps a reader.
            named = song.with_name("song" + suffix)
            os.replace(song, named)
            return self._run(named)
        finally:
            self._lock.release()


def make_handler(checker: Checker, uploads: Optional[threading.BoundedSemaphore] = None, *, token: str):
    """The HTTP side. ``token`` is the caller's shared secret (vocal_check.checked_token): required, there is no open mode."""
    slots = uploads or threading.BoundedSemaphore(MAX_UPLOADS)
    expected = vocal_check.auth_header(vocal_check.checked_token(token)).encode("utf-8")
    sock_timeout = SOCKET_TIMEOUT_S

    class Handler(BaseHTTPRequestHandler):
        server_version = "music-check"
        sys_version = ""
        # StreamRequestHandler puts this on the socket: no read (headers or body) waits longer.
        timeout = sock_timeout

        def log_message(self, fmt, *args):  # the default writes the client address and path for every request; nothing is needed
            pass

        def _send(self, status: int, obj: dict, headers: Optional[Mapping[str, str]] = None) -> None:
            data = json.dumps(obj).encode()
            try:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)
            except OSError:
                self.close_connection = True

        def _refused(self, r: Refused) -> None:
            self._send(r.status, {"code": r.code, "remedy": r.remedy}, {"Retry-After": "3"} if r.code == "busy" else None)

        def _authorized(self) -> bool:
            # Constant-time, as modules/operator_bot/webhook.py: the comparison says nothing of how much of a guess was right.
            got = (self.headers.get("Authorization") or "").encode("utf-8", "replace")
            if hmac.compare_digest(got, expected):
                return True
            # No detail: not which part was wrong, not what was expected. The body (if any) is never read.
            self.close_connection = True
            self._send(401, {"code": "unauthorized"})
            return False

        def do_GET(self):
            if not self._authorized():
                return None
            if self.path != "/ready":
                return self._send(404, {"code": "not_found"})
            low = checker.ready()
            depth = checker.depth()
            if low is not None:
                return self._send(503, {"ready": False, "code": low.code, "remedy": low.remedy, "depth": depth})
            self._send(200, {"ready": True, "busy": checker.busy, "depth": depth})

        def _request_id(self) -> str:
            raw = (self.headers.get(vocal_check.REQUEST_ID_HEADER) or "").strip()
            if raw and len(raw) <= 64 and set(raw) <= _ID_OK:
                return raw
            return "anon-" + os.urandom(8).hex()

        def do_POST(self):
            # First, before a slot, a waiting id or a byte of the body (BR-S6V-06/07).
            if not self._authorized():
                return None
            if self.path != "/check":
                return self._send(404, {"code": "not_found"})
            raw_length = (self.headers.get("Content-Length") or "")
            try:
                # Digits only: int() would also take "1_03" or " 103 ", which no HTTP client sends.
                if not (raw_length.isascii() and raw_length.isdigit()):
                    raise ValueError(raw_length)
                length = int(raw_length)
            except ValueError:
                self.close_connection = True
                return self._send(411, {"code": "length_required", "remedy": "send a Content-Length"})
            if length <= 0 or length > MAX_BYTES:
                # The body is not read: the connection is closed instead.
                self.close_connection = True
                return self._refused(Refused(413 if length > 0 else 400, "too_large" if length > 0 else "empty",
                                             f"the song must be 1 to {MAX_BYTES} bytes"))
            rid = self._request_id()
            if not slots.acquire(blocking=False):
                # BR-S6V-02: over the cap, nothing of the body is read; the connection is closed after the answer.
                checker.note_waiting(rid)
                self.close_connection = True
                return self._refused(Refused(503, "busy", "the music check is busy; ask again"))
            waiting = False
            checker.begin(rid)
            tmp = Path(tempfile.mkdtemp(prefix="music-check-"))
            try:
                song = tmp / "song.bin"
                # BR-S6V-06: one wall-clock deadline for the whole body. Each read waits at most what is left of it, and read1
                # returns what one recv gave (rfile.read(n) would loop recv until n bytes, so a check between reads never ran).
                deadline = time.monotonic() + sock_timeout + length / MIN_UPLOAD_RATE
                try:
                    # Streamed to disk, never held in memory: at most MAX_UPLOADS bodies exist at once, each capped.
                    with open(song, "wb") as fh:
                        left = length
                        while left > 0:
                            remaining = deadline - time.monotonic()
                            if remaining <= 0:
                                raise socket.timeout()
                            self.connection.settimeout(max(0.1, min(sock_timeout, remaining)))
                            chunk = self.rfile.read1(min(left, 1 << 20))
                            if not chunk:
                                break
                            try:
                                fh.write(chunk)
                            except OSError as e:
                                # A full or failing disk is the service's fault, not a slow upload: "send it again" is the
                                # wrong remedy (rule 6).
                                raise _WriteFailed() from e
                            left -= len(chunk)
                    self.connection.settimeout(sock_timeout)
                except _WriteFailed as e:
                    self.close_connection = True
                    _log("check_failed", error=type(e.__cause__).__name__)
                    return self._send(500, {"code": "check_failed", "remedy": CHECK_FAILED_REMEDY})
                except (OSError, socket.timeout):
                    self.close_connection = True
                    return self._send(408, {"code": "upload_timeout",
                                            "remedy": "the upload stalled or was too slow; send the song again"})
                if left > 0:
                    self.close_connection = True
                    return self._send(400, {"code": "short_body"})
                try:
                    out = checker.check_path(song)
                except Refused as r:
                    waiting = r.code == "busy"
                    return self._refused(r)
                except Exception as e:
                    _log("check_failed", error=type(e).__name__)
                    return self._send(500, {"code": "check_failed", "remedy": CHECK_FAILED_REMEDY})
                self._send(200, out)
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
                checker.end(rid, waiting=waiting)
                slots.release()

    return Handler


def internal_bind(host: str) -> str:
    """``host`` when every address it names is loopback or private (never unspecified, link-local or public), else ValueError.
    The service answers anyone who reaches it, so it must not be reachable from outside the worker's network."""
    try:
        infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise ValueError(f"the bind address {host!r} does not resolve") from None
    addrs = {ipaddress.ip_address(info[4][0].split("%", 1)[0]) for info in infos}
    for a in addrs:
        if a.is_unspecified or a.is_link_local or a.is_multicast or not (a.is_loopback or a.is_private):
            raise ValueError(f"the bind address {host!r} is not internal ({a}); use 127.0.0.1 or the service's own name")
    return host


#: BR-S6V-04: the child's timeout must be a real, finite bound: "inf" would let a hung child hold the lock for ever, "nan" fails
#: every check, and 0 or less times every child out.
CHILD_TIMEOUT_RANGE_S = (30.0, 3600.0)


def config_from(env: Mapping[str, str]) -> tuple:
    """(host, port, child timeout) or ValueError naming the variable and the fix. The service does not start on a bad value
    (rule 6), so /ready never answers from a misconfigured one."""
    host = (env.get("NIGHTSHIFT_MUSIC_CHECK_BIND") or "127.0.0.1").strip()
    internal_bind(host)
    raw = (env.get("NIGHTSHIFT_MUSIC_CHECK_PORT") or str(DEFAULT_PORT)).strip()
    if not raw.isdigit() or not 1 <= int(raw) <= 65535:
        raise ValueError("NIGHTSHIFT_MUSIC_CHECK_PORT must be a port number from 1 to 65535")
    raw_t = (env.get("NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S") or str(DEFAULT_CHILD_TIMEOUT_S)).strip()
    lo, hi = CHILD_TIMEOUT_RANGE_S
    try:
        timeout_s = float(raw_t)
    except ValueError:
        timeout_s = float("nan")
    if not math.isfinite(timeout_s) or not lo <= timeout_s <= hi:
        raise ValueError(f"NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S must be a number of seconds from {lo:g} to {hi:g}")
    return host, int(raw), timeout_s


def serve(env: Mapping[str, str] = os.environ, *, find_spec: Callable = importlib.util.find_spec,
          preflight_child: Optional[Callable[[Mapping[str, str]], None]] = None) -> int:
    try:
        host, port, timeout_s = config_from(env)
        # The error names the variable only, never the value, its length or any part of it (CLAUDE.md rule 1).
        token = vocal_check.checked_token(env.get(vocal_check.TOKEN_ENV))
    except ValueError as e:
        print(json.dumps({"error": "bad_config", "detail": str(e)[:300]}), file=sys.stderr)
        return 2
    # The children measure; they never need the token, so it is not in their environment.
    child_env = {k: v for k, v in env.items() if k != vocal_check.TOKEN_ENV}
    try:
        installed = preflight(child_env, find_spec=find_spec, child=preflight_child or run_preflight_child)
    except Refused as r:
        print(json.dumps({"error": r.code, "detail": r.remedy[:300]}), file=sys.stderr)
        return 2
    checker = Checker(run=lambda p: run_child(p, timeout_s=timeout_s, env=child_env), installed=installed.refusal)
    httpd = ThreadingHTTPServer((host, port), make_handler(checker, token=token))
    httpd.daemon_threads = True
    print(json.dumps({"music_check": "listening", "port": port, "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}),
          flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--child", metavar="FILE", help="measure one file and print one JSON line (what the server runs per song)")
    ap.add_argument("--preflight", action="store_true", help="load the detectors from the cache once (what the server runs at start)")
    args = ap.parse_args(argv)
    if args.child:
        return child_main(args.child)
    if args.preflight:
        return preflight_main()
    return serve()


if __name__ == "__main__":
    sys.exit(main())
