"""Media library ingest worker — migration 0038, ``modules/media_library.py``.

Claims upload tickets the Command Center has received into the staging volume,
checks what the file really is, stores it under ``media/<aa>/<uuid>/`` with a
thumbnail / proxy, and registers the asset; also removes the files of assets a
member deleted. Runs as its own compose service (``media-worker``, profile
``worker``) from the worker image, so an upload is never stuck behind a
30-minute render in ``tools/queue_worker.py``.

Environment (the worker's env file plus the compose service's own values):
  SUPABASE_URL, SUPABASE_SERVICE_KEY   the queue lives in Supabase (service key)
  NIGHTSHIFT_MEDIA_DIR                 absolute; the `media` volume (rw here)
  NIGHTSHIFT_MEDIA_STAGING_DIR         absolute; the `media_staging` volume
  NIGHTSHIFT_WORKER_ID                 optional; defaults to host-pid
  NIGHTSHIFT_WORKER_VERSION            optional; a build label shown next to the status

Editor exports (migration 0054, ``modules/editor_export.py``): a second
thread renders saved editor projects with the ffmpeg engine, one at a time,
and puts each video in the organization's library. It is free (no credits,
no provider) and never publishes. It has its own Supabase session and never
blocks upload checking; before 0054 is applied it simply finds nothing.

Exits 2 with the remedy when something it needs is missing, rather than
claiming tickets it could only reject. The one exception is pillow-heif (HEIC
photos, migration 0044): without it the worker logs a warning at startup and
keeps serving everything else; a HEIC upload is rejected with a clear reason.

Status (migration 0045, ``modules/worker_status.py``): once the Supabase URL
and key are known, the worker reports itself to ``worker_status`` — 'starting'
on boot, 'running' as a heartbeat every ~30 s (also while idle or busy with a
long ticket), 'stopped' on a clean SIGTERM, and 'failed' WITH THE REMEDY just
before every ``return 2`` — so Command Center shows why uploads are waiting,
without anyone reading container logs. The remedy names variables, never their
values, and passes through the pipeline worker's secret scrubber. If the URL or
key themselves are missing there is nowhere to report, so it only logs. A
report that cannot be sent is logged and ignored; it never stops the worker.
``--once`` is a diagnostic run and reports nothing (it may share a worker id
with the running service).
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Callable, List, Optional

REPO_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_DIR))

from modules import editor_export, media_library  # noqa: E402
from modules.worker_status import WorkerStatusReporter  # noqa: E402

logger = logging.getLogger("media_worker")

DEFAULT_POLL_SECONDS = 5.0
PROBE_NOT_READY = 2
PROBE_RETRY_SECONDS = 2.0


def _abs_dir(name: str) -> Optional[Path]:
    raw = os.environ.get(name, "").strip()
    if not raw or not os.path.isabs(raw):
        return None
    return Path(raw)


def make_scrubber(env) -> Optional[Callable[[str], str]]:
    """The pipeline worker's scrubber over this process's environment, or None
    when it cannot be loaded (the reporter then withholds the detail rather
    than send text nobody scrubbed)."""
    try:
        from tools.queue_worker import scrub, secret_values  # noqa: PLC0415

        secrets = secret_values(env)
        return lambda text: scrub(text, secrets)
    except Exception:
        return None


def _withheld(_text: str) -> str:
    raise RuntimeError("no scrubber")


def _dir_state(name: str) -> str:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return "unset"
    if not os.path.isabs(raw):
        return "relative"
    d = Path(raw)
    if not d.is_dir():
        return "missing"
    return "writable" if os.access(d, os.W_OK | os.X_OK) else "not_writable"


def probe() -> int:
    """One line for the deploy log: what this worker would find at start.

    Run in the worker's own configuration (same uid, env file and volumes) so
    it answers the question the container's exit code cannot: why it stops.
    Only words and numbers go out, never a value, a path or a message: the
    deploy log is public. Writes one row for kind 'other' (worker id
    'deploy-probe') to prove the status report reaches the database.
    """
    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    report = "skipped"
    accepted = False
    if url and key:
        reporter = WorkerStatusReporter(url, key, worker_id="deploy-probe", kind="other",
                                        scrub=make_scrubber(os.environ) or _withheld)
        accepted = reporter.report("stopped", "deploy probe")
        if not accepted:
            # By now the deploy has switched everything over; one network blip
            # must not be what fails it. A second refusal is an answer.
            time.sleep(PROBE_RETRY_SECONDS)
            accepted = reporter.report("stopped", "deploy probe")
        report = reporter.last_status or "unknown"
    fields = {
        "uid": os.getuid(),
        "url_set": str(bool(url)).lower(),
        "key_set": str(bool(key)).lower(),
        "media_dir": _dir_state("NIGHTSHIFT_MEDIA_DIR"),
        "staging_dir": _dir_state("NIGHTSHIFT_MEDIA_STAGING_DIR"),
        "ffmpeg": str(media_library.find_tools() is not None).lower(),
        "heic": str(bool(media_library.heic_available())).lower(),
        "report": report,
    }
    print("probe: " + " ".join(f"{k}={v}" for k, v in fields.items()), flush=True)
    ready = accepted and fields["media_dir"] == "writable" and fields["staging_dir"] == "writable" and fields["ffmpeg"] == "true"
    return 0 if ready else PROBE_NOT_READY


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Ingest media uploads (migration 0038)")
    parser.add_argument("--probe", action="store_true",
                        help="Check deployment readiness and exit 2 when a required check fails")
    parser.add_argument("--once", action="store_true", help="Handle at most one ticket and exit")
    parser.add_argument("--worker-id", default=os.environ.get("NIGHTSHIFT_WORKER_ID")
                        or f"{socket.gethostname()}-{os.getpid()}")
    parser.add_argument("--poll-seconds", type=float, default=DEFAULT_POLL_SECONDS)
    args = parser.parse_args(argv)
    if args.probe:
        try:
            return probe()
        except Exception as exc:  # the class name only: the deploy log is public
            print(f"probe: failed error={type(exc).__name__}", flush=True)
            return PROBE_NOT_READY

    logging.basicConfig(level=logging.INFO, stream=sys.stdout,
                        format="%(asctime)s media_worker %(levelname)s %(message)s")

    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    if not url or not key:
        # Nowhere to report to: this one can only be logged.
        logger.error("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in the worker's env file "
                     "(docs/WORKER_VPS.md) — the upload queue lives in Supabase.")
        return 2

    reporter: Optional[WorkerStatusReporter] = None
    if not args.once:
        reporter = WorkerStatusReporter(url, key, worker_id=args.worker_id, kind="media",
                                        version=os.environ.get("NIGHTSHIFT_WORKER_VERSION"),
                                        scrub=make_scrubber(os.environ) or _withheld)
        reporter.report("starting")

    def fail(message: str) -> int:
        """Log the remedy, tell Command Center the same words, exit code 2."""
        logger.error("%s", message)
        if reporter is not None:
            reporter.close("failed", message)
        return 2

    media_root = _abs_dir("NIGHTSHIFT_MEDIA_DIR")
    staging_root = _abs_dir("NIGHTSHIFT_MEDIA_STAGING_DIR")
    if media_root is None or staging_root is None:
        return fail("NIGHTSHIFT_MEDIA_DIR and NIGHTSHIFT_MEDIA_STAGING_DIR must be absolute paths of the "
                    "`media` and `media_staging` volumes (deploy/docker-compose.yml, media-worker).")
    for name, d in (("NIGHTSHIFT_MEDIA_DIR", media_root), ("NIGHTSHIFT_MEDIA_STAGING_DIR", staging_root)):
        if not d.is_dir() or not os.access(d, os.W_OK | os.X_OK):
            return fail(f"{name} is not a writable directory: mount the volume and make it writable by uid "
                        f"{os.getuid()} (docker run --rm -v <volume>:/v alpine chown {os.getuid()} /v)")
    tools = media_library.find_tools()
    if tools is None:
        return fail("ffmpeg and ffprobe are required to check uploads; install the ffmpeg package "
                    "(Dockerfile.worker does).")

    if not media_library.heic_available():
        logger.warning("pillow-heif is not installed: HEIC / HEIF uploads will be rejected with 'heic decoding is "
                       "not available on this server'; everything else is served. Rebuild the worker image "
                       "(requirements.txt lists pillow-heif).")

    service = media_library.MediaService(url, key, staging_root=staging_root, media_root=media_root,
                                         worker_id=args.worker_id, tools=tools)
    stop = threading.Event()

    def request_stop(signum, _frame=None):
        # The ticket in hand is finished; a killed one is re-claimed by the
        # database after its heartbeat goes stale.
        logger.info("stop requested (signal %s)", signum)
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    logger.info("media worker %s started (poll %ss)", args.worker_id, args.poll_seconds)
    exports: Optional[threading.Thread] = None
    if not args.once:
        # Its own MediaStore (and so its own HTTP session): requests' Session
        # is not shared across threads.
        export_service = editor_export.ExportService(
            media_library.MediaStore(url, key), media_root=media_root, worker_id=args.worker_id, tools=tools)
        exports = threading.Thread(target=editor_export.serve, args=(export_service, stop, args.poll_seconds),
                                   name="editor-exports", daemon=True)
        exports.start()
    if reporter is not None:
        reporter.start_heartbeat()
    try:
        while not stop.is_set():
            handled = service.run_once()
            if args.once:
                return 0
            if not handled:
                stop.wait(args.poll_seconds)
    except BaseException as e:
        # Not a clean stop: say so (the type only — never the message), and let
        # the traceback and the container's restart policy do the rest.
        if reporter is not None:
            reporter.close("failed", f"The media worker crashed ({type(e).__name__}) and will be restarted; "
                                     "the reason is in the server's container logs.")
        raise
    if exports is not None:
        # An export in progress is left to its heartbeat: the database hands it
        # out again once it goes stale, so a stop never loses it.
        exports.join(timeout=5)
    if reporter is not None:
        reporter.close("stopped")
    logger.info("media worker stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
