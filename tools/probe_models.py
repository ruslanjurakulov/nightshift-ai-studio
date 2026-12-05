"""Probe generative models: one cheapest real call per model, recorded in the DB.

A model is offered to users only after a real call through its adapter has
worked with the owner's key (CLAUDE.md, Definition of Done; migration 0035).
This is the admin-run tool that makes that call and records it:

    # what would be called, which keys are present — no network, no DB, no spend
    python tools/probe_models.py --dry-run --all

    # copy the reviewed registry file into the database (static facts only)
    python tools/probe_models.py --sync

    # probe two models for real and record the result (verified_at on success)
    python tools/probe_models.py --model veo-3.1-lite --model elevenlabs-flash-v2.5

    # the same for a public log (.github/workflows/probe_models.yml): one line
    # per model, "ok <id>", "failed <id> <error code>" or "skipped <id>"
    python tools/probe_models.py --sync --all --brief

``--all`` skips every model whose ``terms_gate`` is open (vendor terms not cleared):
a gated model is probed only when it is named with ``--model``, so the workflow's
empty "model" input never makes a paid call to one. A REGISTRY-ONLY model (one
whose capability the database does not know yet, ``ModelEntry.registry_only``) is
never probed, named or not: its result could not be recorded, and "a probe that
is not recorded is money spent for nothing".

Run it on the worker (the provider keys live in its env; docs/DEPLOY_AX42.md)
with SUPABASE_URL and SUPABASE_SERVICE_KEY set. Each probe is the registry
entry's ``probe`` request — the shortest, lowest-resolution call the model
takes — and it costs real money; the dry run shows what each would be.

Nothing it prints can hold a key: every line goes through a scrubber that
removes the value of every secret-named env var and every token-shaped string,
and adapters only ever report status codes and scrubbed vendor text.
A probe that succeeds does NOT put a model on sale: the owner still chooses
beta/ga, and the database still requires a price and cleared vendor terms.
"""

from __future__ import annotations

import argparse
import logging
import math
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, Iterable, List, Mapping, Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from modules import model_registry  # noqa: E402
from modules.capabilities import build_adapter  # noqa: E402
from modules.capabilities.base import (  # noqa: E402
    E_AUTH,
    E_BAD_REQUEST,
    E_BAD_RESPONSE,
    E_NOT_CONFIGURED,
    E_NOT_FOUND,
    E_POLICY,
    E_QUOTA,
    E_RATE_LIMITED,
    E_UNAVAILABLE,
    E_VENDOR_TOOL_UNSUPPORTED,
    E_PLAN_REQUIRED,
    FAILED,
    MEDIA_INPUT,
    SUCCEEDED,
    TTS,
    AdapterError,
    CapabilityRequest,
    scrub,
)
from tools.queue_worker import secret_values  # noqa: E402

logger = logging.getLogger("probe_models")

VOICE_ENV = "ELEVENLABS_VOICE_ID"
DEFAULT_TIMEOUT_S = 900
POLL_EVERY_S = 10
#: File signatures a real output starts with; a 200 with an HTML error page is not an image.
_MAGIC = {".png": (b"\x89PNG",), ".jpg": (b"\xff\xd8",), ".webp": (b"RIFF",),
          ".mp4": (b"ftyp",), ".mp3": (b"ID3", b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"),
          ".flac": (b"fLaC",)}
#: What a voice tool's probe starts from (registry probe.input_audio "speech"):
#: the probe's words spoken by the cheapest TTS model, in the probe's voice.
SPEECH_ADAPTER = "audio.elevenlabs_tts"
SPEECH_MODEL = "eleven_flash_v2_5"


class ScrubFilter(logging.Filter):
    """Rewrites every log record with secrets removed — the last line of
    defence if an exception text ever carries something it should not."""

    def __init__(self, secrets: Sequence[str]):
        super().__init__()
        self._secrets = list(secrets)

    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = scrub(record.getMessage(), self._secrets)
        record.args = None
        return True


#: The only error words --brief prints: the adapters' typed codes and the
#: tool's own. Anything else reads "other" — vendor text never reaches a public log.
BRIEF_CODES = frozenset({
    E_NOT_CONFIGURED, E_AUTH, E_QUOTA, E_RATE_LIMITED, E_BAD_REQUEST, E_POLICY,
    E_NOT_FOUND, E_UNAVAILABLE, E_BAD_RESPONSE, E_VENDOR_TOOL_UNSUPPORTED, E_PLAN_REQUIRED, "timeout"})


def setup_logging(env: Mapping[str, str], stream=None, *, brief: bool = False) -> ScrubFilter:
    handler = logging.StreamHandler(stream or sys.stdout)
    handler.setFormatter(logging.Formatter("%(message)s"))
    if brief:
        # A public log: only this tool's own lines, never a library's.
        handler.addFilter(lambda record: record.name == logger.name)
    filt = ScrubFilter(secret_values(env))
    handler.addFilter(filt)
    root = logging.getLogger()
    for h in list(root.handlers):
        root.removeHandler(h)
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    # urllib3/requests debug lines name hosts and paths; keep them out.
    logging.getLogger("urllib3").setLevel(logging.WARNING)
    return filt


# ── the database (PostgREST RPC with the service key) ──────────────────────
class RegistryDB:
    def __init__(self, url: str, service_key: str, *, session=None, timeout: float = 30.0):
        import requests  # noqa: PLC0415

        self.url = url.rstrip("/")
        self._key = service_key
        self._http = session or requests.Session()
        self._timeout = timeout

    def rpc(self, fn: str, payload: dict):
        headers = {"apikey": self._key, "Authorization": f"Bearer {self._key}",
                   "Content-Type": "application/json"}
        try:
            r = self._http.post(f"{self.url}/rest/v1/rpc/{fn}", json=payload, headers=headers,
                                timeout=self._timeout)
        except Exception as e:  # noqa: BLE001 — only the class name leaves this function
            raise RuntimeError(f"{fn}: could not reach the database ({type(e).__name__})") from None
        if r.status_code >= 300:
            hint = " — is migration 0035 applied?" if r.status_code in (404, 400) else ""
            raise RpcError(f"{fn}: HTTP {r.status_code}{hint}", r.status_code, *_pg_error(r))
        return r.json()

    def sync(self, rows: List[dict]) -> int:
        try:
            return int(self.rpc("sync_model_registry", {"p_rows": rows}) or 0)
        except RpcError as e:
            # One row whose capability the database's check does not list fails the whole sync (every model). On a database
            # without 0228 that is a `music` row: say which migration is missing, not "is 0035 applied?".
            if e.sqlstate == "23514" and e.constraint_hint == "model_registry_capabilities_check":
                if any("music" in row.get("capabilities", []) for row in rows):
                    raise RpcError("sync_model_registry: the database does not know capability music: apply migration 0228 "
                                   "(supabase/migrations/0228_music_per_request_price.sql), then sync again", e.status,
                                   e.sqlstate, e.constraint_hint) from None
                raise RpcError("sync_model_registry: a row names a capability the database's model_registry_capabilities_check "
                               "does not list: a migration that adds it is missing", e.status, e.sqlstate,
                               e.constraint_hint) from None
            raise

    def record(self, *, model: str, adapter: str, vendor_model: str, capability: str, ok: bool,
               error_code: Optional[str], error: Optional[str], latency_ms: int,
               output_bytes: Optional[int], probed_by: str, vendor_credits: Optional[float] = None) -> int:
        payload = {
            "p_model": model, "p_adapter": adapter, "p_vendor_model": vendor_model,
            "p_capability": capability, "p_ok": ok, "p_error_code": error_code, "p_error": error,
            "p_latency_ms": latency_ms, "p_output_bytes": output_bytes, "p_probed_by": probed_by}
        # Outside 0152's rule (0 to 1,000,000) the figure is not a bill anyone could have paid for a probe: the probe is still
        # recorded, without it, instead of the whole row being refused.
        if vendor_credits is None or not 0 <= vendor_credits <= 1_000_000:
            return int(self.rpc("record_model_probe", payload))
        try:
            # 0152's eleven-argument form: the vendor's own bill for this probe is kept with the row, for the Billing page.
            return int(self.rpc("record_model_probe", {**payload, "p_vendor_credits": vendor_credits}))
        except RpcError as e:
            # 404 is PostgREST's "no function with these argument names": 0152 is not applied yet (or the schema cache is stale),
            # and nothing was written. Recording the probe without the figure cannot duplicate a row; any other refusal is real.
            if e.status != 404:
                raise
            logger.warning("record_model_probe: the vendor's credits for %s were not stored (apply migration 0152)", model)
            return int(self.rpc("record_model_probe", payload))


class RpcError(RuntimeError):
    """A database refusal, with its HTTP status (the message carries no URL, key or body). ``sqlstate`` is PostgREST's ``code``
    and ``constraint_hint`` the one constraint name this tool asks about, when the body names it: neither is ever printed raw."""

    def __init__(self, message: str, status: int, sqlstate: Optional[str] = None, constraint_hint: Optional[str] = None):
        super().__init__(message)
        self.status = status
        self.sqlstate = sqlstate
        self.constraint_hint = constraint_hint


#: The constraints a refusal is matched against, by name. Only a name on this list leaves _pg_error: the rest of the body (which
#: for a CHECK violation holds the failing row) is never kept.
_KNOWN_CONSTRAINTS = ("model_registry_capabilities_check",)


def _pg_error(r):
    try:
        body = r.json()
    except Exception:  # noqa: BLE001 — a body that is not JSON says nothing we act on
        return None, None
    if not isinstance(body, dict):
        return None, None
    code = body.get("code")
    code = code if isinstance(code, str) and re.fullmatch(r"[0-9A-Z]{5}", code) else None
    message = body.get("message") if isinstance(body.get("message"), str) else ""
    hint = next((c for c in _KNOWN_CONSTRAINTS if f'"{c}"' in message), None)
    return code, hint


# ── one probe ───────────────────────────────────────────────────────────────
class ProbeResult:
    def __init__(self, model: str, ok: bool, code: Optional[str] = None, message: str = "",
                 latency_ms: int = 0, output_bytes: Optional[int] = None, task_id: Optional[str] = None, note: str = "",
                 credits: Optional[float] = None, estimate: Optional[float] = None, estimates: bool = False):
        self.model, self.ok, self.code, self.message = model, ok, code, message
        self.latency_ms, self.output_bytes, self.task_id = latency_ms, output_bytes, task_id
        #: Something an adapter wants printed beside an OK (Vidu's reported credits). Logged, never recorded as an error.
        self.note = note
        #: The vendor's own cost figure for the task, a bare number. --brief prints free text never, so without this the
        #: workflow log (always --brief) could not show the owner the figure a price is checked against.
        self.credits = credits
        #: The create's own cost estimate (Runway's ``estimatedCost.credits``, the upscale), a bare number; ``estimates``
        #: says the adapter reads one, so its absence is printed as "none" rather than left out. No column holds it
        #: (0152's vendor_credits is the billed figure): the log line is its only record. Ungating the upscale needs a
        #: live run showing it, because the creative seam cancels every task that comes back without one.
        self.estimate = estimate
        self.estimates = estimates


def probe_image(dest: Path, *, end: bool = False) -> Path:
    """A plain generated frame for image-to-video probes: nothing of anyone's.
    ``end`` draws the closing frame of an end-frame probe (0052): the same
    gradients with the channels swapped, so the clip has somewhere to go."""
    from PIL import Image  # noqa: PLC0415

    size = (1280, 720)
    horizontal = Image.linear_gradient("L").rotate(90).resize(size)
    vertical = Image.linear_gradient("L").resize(size)
    channels = (vertical, horizontal) if end else (horizontal, vertical)
    Image.merge("RGB", (*channels, Image.new("L", size, 128))).save(dest, "PNG")
    return dest


#: The source of every probe that starts from a video (registry ``probe.input_video``: the video upscale of 0052, the video
#: ops of 0100, music for a video): two seconds of ffmpeg's test pattern at 24 fps, nothing of anyone's, and the cheapest
#: frame count to bill.
PROBE_VIDEO_ARGS = ("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-t", "2",
                    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-an")


def _ffmpeg() -> Optional[str]:
    """The ffmpeg the rest of the code renders with (``render_backend.resolve_ffmpeg``: the pinned imageio-ffmpeg binary,
    else ``ffmpeg`` on PATH), or None when neither is there. Not ``shutil.which("ffmpeg")`` alone: the GitHub runner that
    runs the Probe models workflow has the pinned binary but no system ffmpeg, so a PATH lookup skipped there every probe
    that starts from a video. (The worker image installs ffmpeg with apt, so a probe run there behaved the same before;
    it now runs the pinned binary, like every render.) Effect on cost: on the next Probe models run with an empty model
    input, runway-video-upscale is probed for real when its key is set (about $0.34, a 2 s 24 fps source)."""
    from modules.render_backend import resolve_ffmpeg  # noqa: PLC0415 - only a video probe needs the render module

    exe = resolve_ffmpeg()
    found = shutil.which(exe) if exe and os.sep not in exe else exe
    return found if found and Path(found).is_file() and os.access(found, os.X_OK) else None


def probe_video(dest: Path, *, runner: Callable[..., "subprocess.CompletedProcess"] = None) -> Path:
    """Draw the probe's source video. No ffmpeg here is our setup, not the
    vendor's answer: the probe is skipped (not_configured), never faked."""
    exe = _ffmpeg()
    if not exe:
        raise AdapterError(E_NOT_CONFIGURED, "a probe that starts from a video needs ffmpeg on this machine (the "
                                             "imageio-ffmpeg package, or ffmpeg on PATH)")
    run = runner or subprocess.run
    try:
        run([exe, "-y", "-v", "error", *PROBE_VIDEO_ARGS, str(dest)], capture_output=True, timeout=120, check=True)
    except (OSError, subprocess.SubprocessError):
        raise AdapterError(E_NOT_CONFIGURED, "ffmpeg could not draw the probe video") from None
    if not dest.is_file() or dest.stat().st_size == 0:
        raise AdapterError(E_NOT_CONFIGURED, "ffmpeg could not draw the probe video")
    return dest


def probe_speech(entry, *, env: Mapping[str, str], voice_id: str, workdir: Path, session=None) -> Path:
    """A few seconds of speech for a voice tool's probe: the registry probe's
    words, spoken by TTS (one more small paid call). Nothing of anyone's."""
    tts = build_adapter(SPEECH_ADAPTER, env=env, session=session)
    task = tts.submit(CapabilityRequest(capability=TTS, prompt=entry.raw["probe"]["prompt"], voice_id=voice_id),
                      SPEECH_MODEL)
    (path,) = tts.fetch(tts.poll(task), workdir, stem="probe_speech")
    return path


def _looks_real(path: Path) -> bool:
    head = path.read_bytes()[:16]
    sigs = _MAGIC.get(path.suffix)
    if not sigs:
        return True
    return any(head.startswith(s) or s in head[:12] for s in sigs)


def run_probe(entry, *, env: Mapping[str, str], voice_id: Optional[str], workdir: Path,
              timeout_s: int = DEFAULT_TIMEOUT_S, poll_every_s: float = POLL_EVERY_S,
              session=None, sleep: Callable[[float], None] = time.sleep,
              clock: Callable[[], float] = time.monotonic) -> ProbeResult:
    """Make the entry's probe call and fetch its output. Never raises for a
    vendor failure: it becomes a typed ProbeResult."""
    # A model past its announced shutdown date is refused by its adapter at submit. select() lets one reach this point only when it was NAMED
    # (never under --all, so the scheduled run cannot spend on it); the probe then says which vendor model its adapter may try.
    adapter = build_adapter(entry.adapter, env=env, session=session)
    if entry.shut_down():
        adapter.probing_past_shutdown = entry.vendor_model
    image = end_image = video = None
    if entry.raw["probe"].get("input_image") == "generated":
        image = str(probe_image(workdir / "probe_frame.png"))
    if entry.raw["probe"].get("end_frame") == "generated":
        end_image = str(probe_image(workdir / "probe_end.png", end=True))
    speech_needed = entry.raw["probe"].get("input_audio") == "speech"
    request = entry.probe_request(voice_id=voice_id, generated_image=image, generated_end_image=end_image)
    started = clock()
    task = None
    try:
        if not adapter.configured():
            # Our own engine (the voice video, 0284) needs more than a key: it says what this machine lacks (the engine, the key).
            missing = getattr(adapter, "missing", None)
            raise AdapterError(E_NOT_CONFIGURED, "; ".join(missing()) if callable(missing) and missing()
                               else f"no key for {entry.adapter} on this machine")
        if entry.raw["probe"].get("input_video") == "generated":
            video = str(probe_video(workdir / "probe_video.mp4"))
            request = entry.probe_request(voice_id=voice_id, generated_image=image,
                                          generated_end_image=end_image, generated_video=video)
        if (request.capability == TTS or speech_needed) and not voice_id:
            # Our setup, not the vendor's answer: never guess a voice (CLAUDE.md ceiling).
            raise AdapterError(E_NOT_CONFIGURED, f"set --voice-id or {VOICE_ENV} to a voice from the account")
        if speech_needed:
            try:
                speech = probe_speech(entry, env=env, voice_id=voice_id, workdir=workdir, session=session)
            except AdapterError as e:
                raise AdapterError(e.code, f"the probe's speech could not be made: {e.message}") from None
            request = entry.probe_request(voice_id=voice_id, generated_image=image, generated_speech=str(speech),
                                          generated_end_image=end_image)
        problems = adapter.problems(request, entry)
        if problems:
            return ProbeResult(entry.id, False, "bad_request", "; ".join(problems))
        task = adapter.submit(request, entry.vendor_model_for(request.capability))
        result = adapter.poll(task)
        while result.state not in (SUCCEEDED, FAILED):
            if clock() - started > timeout_s:
                return ProbeResult(entry.id, False, "timeout", f"no result after {timeout_s}s",
                                   int((clock() - started) * 1000), task_id=task.task_id)
            sleep(poll_every_s)
            result = adapter.poll(task)
        if result.state == FAILED:
            err = result.error or AdapterError(E_BAD_RESPONSE, "failed without a reason")
            return ProbeResult(entry.id, False, err.code, err.message,
                               int((clock() - started) * 1000), task_id=task.task_id)
        files = adapter.fetch(result, workdir, stem=entry.id)
        if not files or not all(_looks_real(f) for f in files):
            raise AdapterError(E_BAD_RESPONSE, "the output is not a media file")
        size = sum(f.stat().st_size for f in files)
        noter = getattr(adapter, "probe_note", None)
        counter = getattr(adapter, "probe_credits", None)
        estimator = getattr(adapter, "probe_estimate", None)
        return ProbeResult(entry.id, True, latency_ms=int((clock() - started) * 1000),
                           output_bytes=size, task_id=task.task_id, note=noter(task) if callable(noter) else "",
                           credits=_bare_number(counter(task)) if callable(counter) else None,
                           estimate=_bare_number(estimator(task)) if callable(estimator) else None,
                           estimates=callable(estimator))
    except AdapterError as e:
        return ProbeResult(entry.id, False, e.code, e.message, int((clock() - started) * 1000),
                           task_id=task.task_id if task else None)


def _bare_number(v) -> Optional[float]:
    """Only a finite, non-negative number reaches the brief log: anything else an adapter returns is dropped, never printed."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        # A 400-digit integer is an int that no float holds: isfinite() raises.
        f = float(v)
    except OverflowError:
        return None
    if not math.isfinite(f) or f < 0:
        return None
    return f


# ── CLI ─────────────────────────────────────────────────────────────────────
def select(entries: Iterable, ids: Sequence[str], capability: Optional[str], everything: bool) -> List:
    entries = list(entries)
    known = {e.id for e in entries}
    unknown = [i for i in ids if i not in known]
    if unknown:
        raise SystemExit(f"unknown model id(s): {', '.join(unknown)}")
    # ``--all`` (and so the workflow's empty "model" input) never makes a paid call to a model whose
    # vendor terms are not cleared: a gated model is probed only when it is NAMED.
    # Likewise a model past its announced shutdown date (registry ``shutdown``): ``--all`` does not spend on it, and only a probe BY NAME
    # (which is how the owner learns whether the id still answers) is let through its adapter's refusal.
    # A registry-only entry is never chosen, even by name: record_model_probe has no model row and no capability to store its
    # result under, so the call would be paid for and lost (``registry_only_left_out`` is how the log says so).
    chosen = [e for e in entries if not e.registry_only
              and (e.id in ids or (everything and not e.terms_gate and not e.shut_down()))]
    return [e for e in chosen if capability is None or capability in e.capabilities]


def registry_only_left_out(entries: Iterable, ids: Sequence[str], capability: Optional[str]) -> List:
    """The registry-only entries that were NAMED and are not probed all the same (so the log can say why). Under ``--all``
    an unnamed one is reported with the gated ones: every registry-only entry is gated (model_registry's cross rule)."""
    return [e for e in entries if e.registry_only and e.id in ids and (capability is None or capability in e.capabilities)]


def gated_left_out(entries: Iterable, ids: Sequence[str], capability: Optional[str], everything: bool) -> List:
    """The entries ``--all`` skipped because their terms gate is open (so the log can say so). A gated entry past its shutdown is
    reported by ``shutdown_left_out`` instead: the shutdown is the reason that does not go away when the terms are cleared."""
    if not everything:
        return []
    return [e for e in entries if e.terms_gate and not e.shut_down() and e.id not in ids
            and (capability is None or capability in e.capabilities)]


def shutdown_left_out(entries: Iterable, ids: Sequence[str], capability: Optional[str], everything: bool) -> List:
    """The entries ``--all`` skipped because their announced shutdown date has come (so the log can say so), gated or not: the Veo
    rows got a terms gate for their country list (docs/GEO_BLOCK.md) and then read "gated", which told the owner to clear terms
    for a model that no longer runs at all."""
    if not everything:
        return []
    return [e for e in entries if e.shut_down() and e.id not in ids
            and (capability is None or capability in e.capabilities)]


def describe(entry, env: Mapping[str, str], voice_id: Optional[str]) -> str:
    adapter = build_adapter(entry.adapter, env=env)
    req = entry.probe_request(voice_id=voice_id, generated_image="<generated frame>")
    ready = "engine+key" if entry.raw["api_documented"]["source"] == "own_engine" else "key"
    parts = [f"{entry.id:32} {entry.adapter:22} {ready}={'yes' if adapter.configured() else 'NO'}",
             f"{req.capability} {entry.vendor_model_for(req.capability)}"]
    for k in ("aspect_ratio", "resolution", "image_size", "quality", "duration_s", "target_language", "upscale_target",
              "look"):
        v = getattr(req, k)
        if v is not None:
            parts.append(f"{k}={v}")
    if req.capability in MEDIA_INPUT:
        # The voice video renders on this machine; its paid calls are the speech and the speech's transcription (Scribe).
        paid = ("two paid calls (the speech, then its transcription), then a local render"
                if entry.raw["api_documented"]["source"] == "own_engine" else "two paid calls")
        parts.append(f"(from speech made by {SPEECH_MODEL}: {paid})")
    if req.end_image:
        parts.append("(ends on a second drawn frame)")
    if entry.raw["probe"].get("input_video") == "generated":
        parts.append("(from a 2 s test pattern drawn by ffmpeg)")
    if entry.terms_gate:
        parts.append(f"terms_gate={entry.terms_gate}")
    if entry.doc_source != "vendor_sdk":
        parts.append(f"docs={entry.doc_source}")
    if (req.capability == TTS or req.capability in MEDIA_INPUT) and not voice_id:
        parts.append(f"(needs --voice-id or {VOICE_ENV})")
    return "  ".join(parts)


def main(argv: Optional[Sequence[str]] = None, *, env: Optional[Mapping[str, str]] = None,
         db: Optional[RegistryDB] = None, stream=None) -> int:
    env = dict(os.environ if env is None else env)
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--model", action="append", default=[], help="model id (repeatable)")
    ap.add_argument("--all", action="store_true",
                    help="every model in the registry whose terms gate is clear (a gated model is probed only when named with --model)")
    ap.add_argument("--capability", help="only models with this capability")
    ap.add_argument("--dry-run", action="store_true", help="show what would be called; no network, no DB")
    ap.add_argument("--sync", action="store_true", help="copy the registry file into the database first")
    ap.add_argument("--voice-id", help=f"ElevenLabs voice for TTS probes (default: {VOICE_ENV})")
    ap.add_argument("--by", default=f"probe_models@{socket.gethostname()[:60]}",
                    help="who ran the probe (stored as verified_by)")
    ap.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT_S, help="seconds to wait per async probe")
    ap.add_argument("--brief", action="store_true",
                    help="for a public log: per model only 'ok/failed/skipped <id>' and a typed error code")
    args = ap.parse_args(argv)
    setup_logging(env, stream, brief=args.brief)

    entries = select(model_registry.registry().values(), args.model, args.capability, args.all)
    for e in registry_only_left_out(model_registry.registry().values(), args.model, args.capability):
        logger.info(f"skipped {e.id}" if args.brief else
                    f"SKIP {e.id}: registry-only ({', '.join(e.capabilities)} is not a capability the database knows yet), so a "
                    f"probe could not be recorded and is not run; a migration must add the capability first")
    if not entries and not args.sync:
        logger.info("nothing selected: pass --model ID, --all, or --sync")
        return 2
    voice = (args.voice_id or env.get(VOICE_ENV) or "").strip() or None
    for e in gated_left_out(model_registry.registry().values(), args.model, args.capability, args.all):
        logger.info(f"gated {e.id}" if args.brief else
                    f"SKIP {e.id}: terms gate {e.terms_gate} is open; name it with --model to probe it")

    for e in shutdown_left_out(model_registry.registry().values(), args.model, args.capability, args.all):
        logger.info(f"shutdown {e.id}" if args.brief else
                    f"SKIP {e.id}: past its announced shutdown date {e.raw['shutdown']['on']}; name it with --model to probe it")

    if args.dry_run:
        for e in entries:
            logger.info(describe(e, env, voice))
        logger.info("dry run: nothing was called, nothing was recorded")
        return 0

    if db is None:
        url, key = env.get("SUPABASE_URL", "").strip(), env.get("SUPABASE_SERVICE_KEY", "").strip()
        if not url or not key:
            logger.error("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set: a probe that is not "
                         "recorded is money spent for nothing")
            return 2
        db = RegistryDB(url, key)

    try:
        if args.sync:
            n = db.sync(model_registry.sync_rows(list(model_registry.registry().values())))
            logger.info(f"synced {n} models into model_registry")
        failures = 0
        with tempfile.TemporaryDirectory(prefix="probe_models_") as tmp:
            for e in entries:
                work = Path(tmp) / e.id
                work.mkdir()
                res = run_probe(e, env=env, voice_id=voice, workdir=work, timeout_s=args.timeout)
                if res.code == E_NOT_CONFIGURED:
                    # Not a vendor answer: nothing was called, nothing to record.
                    logger.info(f"skipped {e.id}" if args.brief else f"SKIP {e.id}: {res.message}")
                    continue
                cap = e.raw["probe"]["capability"]
                db.record(model=e.id, adapter=e.adapter, vendor_model=e.vendor_model_for(cap),
                          capability=cap, ok=res.ok, error_code=res.code,
                          error=res.message or None, latency_ms=res.latency_ms,
                          output_bytes=res.output_bytes, probed_by=args.by[:120], vendor_credits=res.credits)
                if args.brief:
                    code = res.code if res.code in BRIEF_CODES else "other"
                    extra = f" credits={res.credits:g}" if res.ok and res.credits is not None else ""
                    if res.ok and res.estimates:
                        extra += f" estimate={res.estimate:g}" if res.estimate is not None else " estimate=none"
                    # A fixed remedy for the one code whose fix is outside the code and the key (CLAUDE.md #6); never vendor text.
                    hint = " (the vendor API balance is empty: top it up; the key is fine)" if code == E_QUOTA else ""
                    logger.info(f"ok {e.id}{extra}" if res.ok else f"failed {e.id} {code}{hint}")
                    failures += 0 if res.ok else 1
                elif res.ok:
                    est = ("" if not res.estimates else f" - create estimated {res.estimate:g} credits"
                           if res.estimate is not None else " - create gave no cost estimate")
                    logger.info(f"OK   {e.id}: {res.output_bytes} bytes in {res.latency_ms} ms" + (f" - {res.note}" if res.note else "") + est)
                else:
                    failures += 1
                    tail = f" (vendor task {res.task_id} may still finish and bill)" if res.code == "timeout" else ""
                    logger.info(f"FAIL {e.id}: {res.code} — {res.message}{tail}")
        return 1 if failures else 0
    except RuntimeError as e:
        logger.error(str(e))
        return 1
    except Exception as e:  # noqa: BLE001
        if not args.brief:
            raise
        # A traceback could quote a URL or a vendor reply: the class name only.
        logger.error(f"stopped: {type(e).__name__}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
