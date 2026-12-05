#!/usr/bin/env python3
"""Creative worker: run ``creative_jobs`` (migration 0036) — image, video,
speech and sound generations started from the Command Center.

    python tools/creative_worker.py              # loop forever (the compose command)
    python tools/creative_worker.py --once       # claim at most one job, then exit

A separate process (compose service ``creative-worker``) from the pipeline
worker, so a generation never waits behind a 30-minute render. Several jobs
run at once (``CREATIVE_WORKER_CONCURRENCY``, default 4): a provider job is
mostly waiting on the provider.

What each job does is ``modules/creative_worker.py``. This file wires it up:

* the queue and the settlement are the 0036 functions, called with the
  service key (``SUPABASE_URL`` / ``SUPABASE_SERVICE_KEY``, the worker's env
  file) — the Command Center never holds that key;
* credit holds are checked under ``NIGHTSHIFT_CREDITS_ENFORCE`` exactly as the
  pipeline worker checks them;
* the provider adapters come from ``NIGHTSHIFT_CREATIVE_ADAPTERS``
  (``module:function``, a resolver ``model_id -> adapter | None`` from the
  capability layer). Without it the worker claims NOTHING — a job it cannot
  run must not be claimed and failed — and only returns the holds of jobs
  nobody picked up in time (``expire_creative_jobs``);
* ``NIGHTSHIFT_CREATIVE_DIR/<job id>/`` (default ``output/creative``) holds
  scratch files. The deployed worker keeps this directory on the media volume
  so a replacement worker can recover a pending delivery;
* ``NIGHTSHIFT_MEDIA_DIR`` holds source assets and generated media. The worker
  needs a writable library to start a new media generation. It settles the
  job after attaching the outputs to the organization's library. If delivery
  ultimately fails, the hold is released. Text and caption jobs deliver their
  results through the database;
* ``NIGHTSHIFT_REGION_EDITOR`` (default off) lets this worker run region edits (migration 0126, docs/REGION_EDITOR.md): an ``edit`` whose
  params carry ``regions``, run one call per region and pasted back through the pixel lock. Off, such a job fails at once with its credits
  released;
* ``NIGHTSHIFT_MUSIC_CHECK_URL`` is the music-check service (tools/music_check_server.py, modules/vocal_check.py) every Lyria
  song is measured by before it is delivered. Unset, out of reach, or short of memory: a Lyria job ends before it is submitted,
  nothing is sent to Google and its credits are released (the claim cannot pass such a job over: claim_creative_job takes no
  capability). ``NIGHTSHIFT_MUSIC_CHECK_TOKEN`` is the service's shared secret (the same value on both; required once the URL
  is set: without it every Lyria job ends the same way, and the start-up log names the variable, never its value).
  ``NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S`` (default 900) bounds one song's check, its wait for the service included;
* stored error text is scrubbed of every secret in this process's
  environment (the pipeline worker's scrubber) and of token-shaped strings.

SIGTERM (``docker stop``) stops claiming; a job waiting on its provider is
handed back with its task id stored, so the next start polls it instead of
paying for it again.
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import socket
import sys
import threading
from pathlib import Path
from typing import Callable, List, Optional

REPO_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_DIR))

from modules import credits as credit_rules  # noqa: E402
from modules import creative_worker as cw  # noqa: E402

logger = logging.getLogger("creative_worker")

DEFAULT_CONCURRENCY = 4
EXPIRE_EVERY_SECONDS = 60.0


def make_scrubber(env) -> Callable[[str], str]:
    # The pipeline worker's scrubber: every secret-named env value, and
    # token-shaped strings. Imported here so modules/ never imports tools/.
    from tools.queue_worker import scrub, secret_values  # noqa: PLC0415

    secrets = secret_values(env)
    return lambda text: scrub(text, secrets)


def media_root_from(env) -> Optional[Path]:
    """NIGHTSHIFT_MEDIA_DIR when it is an absolute, existing directory."""
    raw = (env.get("NIGHTSHIFT_MEDIA_DIR") or "").strip()
    if not raw:
        return None
    p = Path(raw)
    return p if p.is_absolute() and p.is_dir() else None


def idle_loop(queue, stop: threading.Event, every: float = EXPIRE_EVERY_SECONDS) -> None:
    """No adapters: claim nothing, but still give back the holds of jobs that
    expired in the queue, so a member's credits are never stuck."""
    while not stop.is_set():
        try:
            n = queue.expire()
            if n:
                logger.info("expired %s creative job(s) nobody picked up; their credits were released", n)
        except Exception as e:
            logger.warning("expire failed (%s)", type(e).__name__)
        stop.wait(every)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Claim and run creative_jobs (migration 0036)")
    parser.add_argument("--once", action="store_true", help="Claim at most one job, run it, and exit")
    parser.add_argument("--worker-id", default=os.environ.get("NIGHTSHIFT_WORKER_ID")
                        or f"{socket.gethostname()}-{os.getpid()}")
    parser.add_argument("--concurrency", type=int,
                        default=cw.parse_int(os.environ, "CREATIVE_WORKER_CONCURRENCY",
                                             DEFAULT_CONCURRENCY, 1, 16))
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, stream=sys.stdout,
                        format="%(asctime)s creative_worker %(levelname)s %(message)s")

    url = os.environ.get("SUPABASE_URL", "").strip()
    key = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    if not url or not key:
        logger.error("SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in the worker's env file "
                     "— the creative queue lives in Supabase.")
        return 2

    out_dir = Path(os.environ.get("NIGHTSHIFT_CREATIVE_DIR", "").strip() or REPO_DIR / "output" / "creative")
    enforce = credit_rules.enforcement_enabled(os.environ)
    scrub = make_scrubber(os.environ)
    stop = threading.Event()

    def on_signal(signum, _frame):
        logger.info("signal %s: no new jobs; jobs waiting on a provider are handed back", signum)
        stop.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    spec = os.environ.get(cw.ADAPTERS_ENV, "").strip()
    resolver = None
    if spec:
        try:
            resolver = cw.load_resolver(spec)
        except Exception as e:
            logger.error("%s=%s could not be loaded (%s); claiming nothing", cw.ADAPTERS_ENV, spec,
                         type(e).__name__)
    else:
        logger.warning("%s is not set: no provider adapters, so no creative job is claimed "
                       "(queued jobs expire and their credits are released)", cw.ADAPTERS_ENV)
    if resolver is None:
        if args.once:
            return 1
        idle_loop(cw.CreativeRest(url, key), stop)
        return 0

    media_root = media_root_from(os.environ)
    library_on = media_root is not None and os.access(media_root, os.W_OK)
    tools = None
    if library_on:
        from modules import media_library as ml  # noqa: PLC0415

        tools = ml.find_tools()

    # Region edits (docs/REGION_EDITOR.md) run only while NIGHTSHIFT_REGION_EDITOR is on in THIS process's environment (default off);
    # a region job that arrives while it is off fails at once and its credits are released.
    region_editor = cw.region_editor_enabled(os.environ)

    def run_thread(n: int) -> None:
        library = None
        if library_on:
            from modules import media_library as ml  # noqa: PLC0415

            library = cw.Library(ml.MediaStore(url, key), media_root, tools)
        worker = cw.CreativeWorker(
            cw.CreativeRest(url, key), resolver,
            worker_id=f"{args.worker_id}-{n}", out_dir=out_dir,
            credits=credit_rules.CreditsRest(url, key), enforce=enforce, scrub=scrub, stop=stop,
            media_root=media_root, library=library, region_editor=region_editor)
        worker.run_forever(once=args.once)

    from modules import vocal_check  # noqa: PLC0415

    # Said once at start, so an operator does not learn it only from failed jobs. Each Lyria job also says it.
    # A URL without its NIGHTSHIFT_MUSIC_CHECK_TOKEN is a ValueError here, and its message names the variable only (rule 1).
    try:
        configured = vocal_check.MusicCheckClient.from_env(os.environ) is not None
    except ValueError as e:
        logger.error("music check misconfigured (%s): Lyria music jobs end before they are submitted until it is fixed", e)
    else:
        if not configured:
            logger.warning("%s is not set: Lyria music jobs end before they are submitted (nothing is sent, the credits are "
                           "released) until the music-check service is configured", vocal_check.URL_ENV)

    concurrency = 1 if args.once else args.concurrency
    logger.info("creative worker %s started (%s at once, credits %s, media library %s, region editor %s)",
                args.worker_id, concurrency, "enforced" if enforce else "not enforced",
                "read/write" if library_on else ("read-only" if media_root else "not mounted"),
                "on" if region_editor else "off")
    threads = [threading.Thread(target=run_thread, args=(i,), name=f"creative-{i}")
               for i in range(concurrency)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
