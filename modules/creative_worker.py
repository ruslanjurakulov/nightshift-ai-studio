"""The creative worker: run ``creative_jobs`` (migration 0036) one at a time
per thread — claim, pay, submit, poll, store, settle.

    claim_creative_job            the database hands this worker one job
    start_credit_reservation      the hold that pays for it (0020), checked
                                  under NIGHTSHIFT_CREDITS_ENFORCE
    advance 'submitting'          recorded BEFORE the billable provider call
    adapter.submit()              the one paid call; returns the task id
    advance 'submitted'           the task id stored BEFORE any polling
    adapter.poll()                until the provider is done
    advance 'processing'          files are being stored
    finish_creative_job           capture <= the hold on success, release on
                                  failure — in the database, one transaction

Never paying twice
------------------
A worker that dies after ``submitted`` leaves the task id on the row. The next
claim resumes from the stored media files when present, or polls the same task.
It never calls ``submit`` for a job that already has a task id. A worker
that dies between ``submitting`` and ``submitted`` leaves the provider's state
unknown; the database fails that job (``submit_interrupted``) and releases the
customer's hold rather than risk a second paid submit.

Cost rows
---------
Every call that reached a vendor (a task id came back) gets exactly one
``creative_job_costs`` row (0037), whatever the job's outcome: the failed
ones are spend the platform absorbs. A delivered file writes the vendor's
usage as soon as the poll returns it, before the job's 'processing' step or
the storing can be refused or lost; a failed task, a timeout, an answer without a
file, a refusal after the poll, or a task id that could not be stored writes
the adapter's usage for what was asked, ``price_source`` 'failed_call' with no
USD (a picture count NULL): an estimate, never a measurement. A job left with
its task id stored (the database out of reach, the worker stopping, the job no
longer ours) before its poll answered writes nothing: the claim that polls
the task next writes it,
after asking the database whether the call has a row already
(``resumed_call``). A step storing the task id that raised writes the
estimate only once the database says no task id was stored; stored, or not
readable, it writes nothing (``task_may_be_stored``, which asks twice).
Recording is reporting only: it never raises and never changes the outcome.
Not covered: a submit that raised (nothing says whether the vendor took it);
and a 'submitted' step that raised while the job could not be read twice
either: if no task id was stored, that paid call has no row at all, and
nothing in creative_job_costs marks it (a marker row would be read by
resumed_call as the call's row and hide a delivered one; a separate marker
needs a migration). The worker's warning ("could not be read ... no cost row
is written") is the only trace; the job itself fails as submit_interrupted.
A film take in the same state reads as a not_recorded unknown line.

No silent substitution
----------------------
EXACT mode (the model the person picked, CLAUDE.md #4): the job's adapter is
resolved for ``requested_model`` and nothing else, and any failure fails the
job with the provider's code. There is no second model, ever.

Routed modes (migration 0075: auto / cheap / fast / quality) run the job's
``routed_model`` — the model the person's quote named and confirmed. Only
when the submit failed in a way that PROVES the vendor took nothing does the
worker ask the DATABASE for the next compatible model (``reroute_creative_job``:
same settings, of the same tier for quality, no dearer than the hold — the
quoted price — at most ``MAX_FAILOVERS`` times). Proof (BR-L-019) is:

* no adapter for the model on this worker, or no key for it (nothing sent);
* the connection could not even be opened (sent to the database as
  ``unreachable``);
* the vendor refused the submit's first call outright: 401 / 403 (``auth``),
  402 / quota (``quota``), 404 (``not_found``), 429 (``rate_limited``).

A read timeout, a connection dropped after sending, any 5xx (502 / 504
included) and an answer we could not read are NOT proof: the vendor may have
accepted, and be billing, a task we never heard of. Such a job fails like
exact mode (``unavailable``), its hold is released, its ``submit_started_at``
stays set and it is never submitted again — to any model. The database keeps
the same list and records ``fallback_from`` / ``fallback_reason``; the worker
submits a NEW task for the new model (a task id never crosses models). A
refusal of the request itself (policy, bad request), a failure after the task
exists, and no compatible model all fail the job and release its hold.

The adapter seam
----------------
The provider adapters live in the capability layer (``modules/capabilities``,
built separately). This module needs only :class:`CreativeAdapter` — ``submit``
and ``poll`` — and a ``resolve_adapter(model_id)`` function handed to
:class:`CreativeWorker`. ``tools/creative_worker.py`` loads that function from
``NIGHTSHIFT_CREATIVE_ADAPTERS`` (``module:function``); the tests pass fakes.

Inputs from the media library (migration 0046)
-----------------------------------------------
``edit``, ``i2v``, ``upscale``, ``remove_bg`` and (0099) ``expand``, ``relight`` and
``erase`` start from a picture the
organization owns (``params.source_asset_id``). The database checked it when
the job was created; the worker asks again right before the paid call
(``creative_job_source`` — for the job it holds, in the JOB's organization, so
a picture deleted since is refused) and copies the file from the media volume
by its id alone (``media_library.copy_source``). A source that cannot be read
fails the job with ``source_unavailable`` and releases the hold. Nothing about
the file's location is stored or logged.

Recordings for the voice tools (migration 0050)
-----------------------------------------------
``voice_change`` and ``dub`` start from an audio or video file of the
organization (``params.source_asset_id`` again). The same
``creative_job_source`` answer names it, and it is copied by id like a
picture — but only as a recording (``media_library.copy_source(media=True)``),
so a picture tool can never be handed one, nor a voice tool a picture. The
price was the recording's length as the DATABASE measured it (0050); the
worker reports that same quantity as the provider's usage.

Video tools (migration 0052)
----------------------------
``video_upscale`` starts from a VIDEO of the organization: copied by id like a
recording, and refused unless the database's answer says it is a video — a
recording tool's audio never reaches it. Its price was the video's length as
the database measured it, reported back as the provider's usage. An ``i2v``
may also name an END frame (``params.end_asset_id``): the same
``creative_job_source`` answer re-checks it for the job's organization and it
is copied by id like the first picture; an answer without it (a database
without 0052) fails the job before any call — the clip is never made without
the ending the person paid for.

Describing a picture (migration 0055)
-------------------------------------
``describe`` starts from a picture of the organization like the picture tools
(``params.source_asset_id``, the same ``creative_job_source`` answer, copied by
id) and produces TEXT: a generation prompt for that picture. The adapter's one
``text/plain`` output is read here, cleaned again (``modules/describe_text``:
no instruction-like sentences, no addresses, at most 600 characters) and stored
on the job row as ``result.text`` — never as a library asset (0055's CHECK
refuses one). Nothing usable left fails the job (``bad_response``) and
releases the hold: an empty answer is never charged.

Captions (migration 0072)
------------------------
``captions`` starts from a recording of the organization like the voice tools
(``params.source_asset_id``, copied by id as a recording) and produces DATA:
the words the provider heard, each with its start and end second. The
adapter's one ``application/json`` output is read here, cleaned again
(``modules/captions``: words only, control and bidi characters removed, times
forward and inside the recording, nothing kept past 20 000 words) and stored
by ``store_caption_track`` — in the JOB's organization, for the job this
worker holds. The job row keeps only the track's id. A recording with no
speech, or nothing usable left, fails the job (``no_speech`` /
``bad_response``) and releases the hold: an empty transcript is never charged.
The price was the recording's length as the DATABASE measured it, reported
back as the provider's usage.

Style kits and @characters (migration 0048)
-------------------------------------------
``t2i``, ``t2v``, ``edit`` and ``i2v`` may name a style kit
(``params.style_kit_id``) and mention characters by ``@name``. Right before the
paid call the worker reads them for the job it holds (``creative_job_style``,
in the JOB's organization), checks the answer again in code, appends their
descriptions to the prompt it sends (the stored prompt is never changed) and
hands their reference pictures — copied by id like a source — only to an
adapter that declares it takes references (``modules/creative_style.py``). A
kit deleted since, an answer that is not the job's organization's, or a style
the model could not use at all fails the job with ``style_unavailable`` and
releases the hold.

Region edits (migration 0126, docs/REGION_EDITOR.md)
------------------------------------------------------
An ``edit`` job whose params carry ``regions`` (1 to 5 rectangles, each with its own words) is run by ``modules/region_edit.py`` instead
of one whole-picture call: ONE call per region through the ordinary image edit adapter of the model the person picked (``image.openai`` /
``image.gemini``), each answer pasted back into the ORIGINAL through the pixel lock, and the finished picture verified again before it is
stored. It is off unless ``NIGHTSHIFT_REGION_EDITOR`` is on in THIS process's environment (a job that arrives while it is off fails with
``region_editor_off`` and its hold is released in full). Everything about it is stricter than an ordinary job:

* EXACT mode only, and only a model ``sellable_models('edit')`` lists right now; a model that is not, is gated or cannot edit stops the job
  before any call (rule 4: there is no second model, no fallback, no retry on another);
* every region ends ``applied``, ``failed`` or ``refused`` with a code from a closed list (no vendor text, no prompt): a region that fails
  or is refused is not charged (the database counts the applied ones, 0126's ``finish_creative_job``); a region whose edit would break the
  pixel lock counts as failed;
* ``advance 'submitting'`` comes before the first call, and the synthetic task id ``region:<job>`` is stored only after the LAST call: a worker
  that dies in between leaves a job the database fails (``submit_interrupted``) with its hold released, and one that dies after it leaves a job
  that is failed here on its next claim (``output_lost``) rather than polled, because the answers were in memory only;
* the result is one new library picture: ``source='generated'``, ``parent_asset_id`` = the picture it was made from, provenance
  ``ai_generated`` written HERE (never by the browser). A result that cannot be stored fails the job: nothing is charged for it.

Still on sale at the moment of the paid call
--------------------------------------------
A job is priced when it is created and may wait in the queue; the model can be retired, hidden, unpriced or switched off in between
(a registry sync, a retirement migration, the owner's switch). The claim does not look (0036/0198's ``claim_creative_job`` asks only
for the oldest queued job), and 0124's ``advance 'submitting'`` asks only the owner's switch (and, since 0273, whether the model's vendor
account is known to be empty or below its floor: such a job is ended there with ``provider_unavailable`` and its hold released, and
``advance`` answers false, which this worker reads as "not ours to send any more"). So right before ``advance 'submitting'``
the worker asks the database again, through the same ``sellable_models`` the Studio lists from (availability beta/ga, probed, no terms
gate, priced, switch on, not past a shutdown date): a model that is not there for the job's capability now is NOT sent. The job fails
with ``model_not_available`` (``model_temporarily_off`` when the owner's switch is what took it off, the word 0124 writes itself), and
``finish_creative_job(ok=false)`` releases the hold through 0036's settle: no money code of its own, nothing captured. It never moves
to another model, routed or not (rule 4). An operator preview (0139: a ``hidden`` model marked ``operator_preview``, quoted only in
the operator's exempt organization) is not in that list by design; for that organization only, the model's own registry row is read
instead, with 0139's and 0125's rules (hidden, marked, probed, the capability listed, not past its date). When the answer cannot be
read (the database out of reach, an answer that is not a list), nothing is sent and the job is left to the stale sweep, which hands it
back unsent: unknown is never "available" (rule 5). A job that already has a task id is polled as before and never asked: a task at
the vendor is never abandoned.

Outputs into the library
------------------------
Each media output becomes a library asset of the job's organization
(``source='generated'``). ``attach_creative_job_assets`` records all the
outputs before success and capture. Temporary delivery failures are retried
from the same files. A delivery that cannot finish fails and releases the hold.

Nothing here logs a key, a token, a prompt or a provider response body: stored
error text goes through the scrubber the CLI provides.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import mimetypes
import os
import re
import shutil
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable, List, Mapping, Optional, Protocol, Sequence, Tuple

from modules import creative_style as cs
from modules import credits as credit_rules
from modules import media_library as ml
from modules.captions import CaptionsError, base_language, clean_words
from modules.describe_text import clean_description

logger = logging.getLogger("creative_worker")

PENDING = "pending"
SUCCEEDED = "succeeded"
FAILED = "failed"

#: Error codes worth polling again for (the task is still the provider's).
RETRYABLE_POLL_CODES = frozenset({"network", "provider_error", "rate_limited", "unavailable"})
#: The routed modes (migration 0075); exact is never routed.
ROUTED_MODES = frozenset({"auto", "cheap", "fast", "quality"})
#: Submit failures that PROVE no vendor task exists (BR-L-019), as sent to
#: ``reroute_creative_job``: a routed job may move to the next compatible
#: model (the database decides which). ``unreachable`` is an ``unavailable``
#: whose request never left this process. Never ``unavailable`` itself (a
#: timeout or a 5xx: the vendor may be billing), never policy or bad_request
#: (the request itself), never after the task id is stored. A code alone is
#: not proof: the adapter's failure must also say ``not_accepted``. The
#: database checks the same list.
FAILOVER_CODES = frozenset({"unreachable", "rate_limited", "quota", "auth", "not_configured", "not_found",
                            "adapter_missing"})
#: At most this many failovers per job (the database allows no more either).
MAX_FAILOVERS = 2
#: Consecutive poll errors before a job is given up on.
MAX_POLL_ERRORS = 10
DEFAULT_POLL_SECONDS = 5.0
#: How long a provider task may take before the job is failed and released.
DEFAULT_MAX_POLL_SECONDS = 45 * 60
DEFAULT_HEARTBEAT_SECONDS = 30.0
MAX_ERROR_CHARS = 2000
#: ``module:function`` of the adapter resolver the CLI loads.
ADAPTERS_ENV = "NIGHTSHIFT_CREATIVE_ADAPTERS"
#: Capabilities whose input is a library asset (params.source_asset_id): an
#: image (0046) or, for the voice tools, a recording (0050).
SOURCE_CAPABILITIES = frozenset({"edit", "i2v", "upscale", "remove_bg", "voice_change", "dub", "video_upscale",
                                 "describe", "captions", "expand", "relight", "erase",
                                 "video_edit", "video_reframe", "video_remove_bg"})
#: Of those, the ones whose input is a file copied whole: a recording (audio
#: or video, 0050) or a video (0052).
MEDIA_SOURCE_CAPABILITIES = frozenset({"voice_change", "dub", "video_upscale", "captions",
                                       "video_edit", "video_reframe", "video_remove_bg"})
#: Of those, the ones that take a VIDEO and nothing else (0052).
VIDEO_SOURCE_CAPABILITIES = frozenset({"video_upscale", "video_edit", "video_reframe", "video_remove_bg"})
#: Of those, the ones whose output is a new version of the input.
VERSION_CAPABILITIES = frozenset({"edit", "upscale", "remove_bg", "video_upscale", "expand", "relight", "erase",
                                  "video_edit", "video_reframe", "video_remove_bg"})
#: What each capability produces (the library checks the provider's output).
OUTPUT_KIND = {"t2i": "image", "edit": "image", "upscale": "image", "remove_bg": "image",
               "expand": "image", "relight": "image", "erase": "image",
               "video_edit": "video", "video_reframe": "video", "video_remove_bg": "video",
               "t2v": "video", "i2v": "video", "tts": "audio", "sfx": "audio", "music": "audio",
               "voice_change": "audio", "dub": "audio", "video_upscale": "video", "describe": "text", "captions": "text"}
#: Capabilities whose result is text on the job row, never a library asset (0055).
TEXT_CAPABILITIES = frozenset({"describe"})
#: Capabilities whose result is a caption track in its own table (0072), never a library asset.
CAPTION_CAPABILITIES = frozenset({"captions"})
MEDIA_CAPABILITIES = frozenset(cap for cap, kind in OUTPUT_KIND.items() if kind in ("image", "video", "audio"))
MEDIA_DELIVERY_ATTEMPTS = 3
MAX_MEDIA_OUTPUTS = 16  # attach_creative_job_assets accepts at most this many IDs.
DELIVERY_CHECKPOINT = ".delivery.json"
#: Free space the media volume must have before a new media job is sent to a provider: room for the output, its scratch copy and
#: the thumbnail / proxy store_generated derives. A job refused here costs nobody anything; one whose output cannot be stored after
#: the provider was paid is a loss for the platform (the hold is released).
MEDIA_MIN_FREE_BYTES = {"image": 256 * 1024 * 1024, "audio": 256 * 1024 * 1024, "video": 2 * 1024 * 1024 * 1024}
#: The largest provider answer read for a caption track (20 000 words fit well inside).
CAPTIONS_MAX_BYTES = 8 * 1024 * 1024
#: The languages a description is written in (0055); absent = English.
DESCRIBE_LANGUAGES = ("en", "ru", "uz")
#: Library asset ids of a job's outputs are derived from the job id, so a
#: retried store reuses the same rows instead of adding copies.
ASSET_NS = uuid.UUID("5b0c1d1e-0046-4c2e-9a7e-c4ea71e0a55e")

_CODE_RE = re.compile(r"^[a-z0-9_]{1,64}$")

#: The region editor's switch (docs/REGION_EDITOR.md), the same word the Command Center reads. Default OFF.
REGION_FLAG = "NIGHTSHIFT_REGION_EDITOR"
#: How a region can end. The database accepts these words and no others (migration 0126, creative_region_outcomes).
REGION_STATUSES = ("applied", "failed", "refused")
#: Why a region was not applied: closed, translated by the app, never a vendor's text or a person's words.
REGION_CODES = ("not_configured", "auth", "quota", "rate_limited", "bad_request", "policy", "not_found", "unavailable", "bad_response",
                "provider_error", "region_invalid", "region_too_small", "region_out_of_bounds", "crop_unavailable", "pixel_lock_failed")
#: Of those, the ones that mean the region was not accepted for editing (judged here before a call, or refused on policy by the vendor).
REGION_REFUSED_CODES = frozenset({"bad_request", "policy", "region_invalid", "region_too_small", "region_out_of_bounds", "crop_unavailable"})
#: The only adapters a region edit runs through: the ones whose edit call is synchronous and takes the crop as its one input picture
#: (``image.openai``, ``image.gemini``). An asynchronous adapter (a task to poll) would be asked once and never polled, so any other
#: adapter ends the job before a vendor is called.
REGION_ADAPTERS = frozenset({"image.openai", "image.gemini"})
#: The most bytes of a source picture read for a region edit (the library's own upload limit is far below this).
REGION_MAX_SOURCE_BYTES = 100 * 1024 * 1024


def region_editor_enabled(env: Mapping[str, str]) -> bool:
    """Is the region editor switched on in this process? ``on`` / ``1`` / ``true`` / ``yes``; anything else, or nothing, is off."""
    return str(env.get(REGION_FLAG, "") or "").strip().lower() in ("on", "1", "true", "yes")


def is_region_job(job: Mapping[str, Any]) -> bool:
    """An edit that carries ``regions`` (0126). The database refuses the key on every other capability."""
    params = job.get("params")
    return job.get("capability") == "edit" and isinstance(params, Mapping) and "regions" in params


def region_report_code(code: object) -> str:
    """A reason as the closed list has it: anything else is a provider error, never a sentence."""
    return code if isinstance(code, str) and code in REGION_CODES else "provider_error"


def _wire_region(r: Any) -> dict:
    """A stored region ``{id, name, rect: {x, y, w, h}, prompt}`` as the flat ``x y w h name prompt`` mapping modules/region_edit.py reads."""
    if not isinstance(r, Mapping) or not isinstance(r.get("rect"), Mapping):
        return {}
    return {**r["rect"], "name": r.get("name"), "prompt": r.get("prompt")}


class _JobLost(Exception):
    """The job is no longer this worker's (re-queued after a stall, or cancelled): stop spending."""


# ── the seam to the capability layer ────────────────────────────────────────

@dataclass(frozen=True)
class GenerationRequest:
    """What the job asks for, as the database validated it (0036)."""
    job_id: str
    org_id: str
    capability: str
    model: str
    params: Mapping[str, Any]
    #: Local copies of the job's input pictures (0046), made by the worker
    #: from the media library just before submit. Empty when resuming a task.
    input_files: Tuple[Path, ...] = ()
    #: The prompt to send when the worker built one (0048: the style guide
    #: appended); None = ``params.prompt`` as stored.
    prompt: Optional[str] = None
    #: Style / character reference pictures (0048), local copies, sent after
    #: ``input_files`` — only ever to an adapter that takes references.
    reference_files: Tuple[Path, ...] = ()
    #: What the style added, for the job's result (counts only).
    style: Optional[Mapping[str, Any]] = None
    #: The quantity the DATABASE priced the job at (creative_jobs.quantity):
    #: for the voice tools, the recording's seconds — never a client's number.
    quantity: Optional[float] = None
    #: The picture an i2v clip ends on (0052), a local copy; None = no end frame.
    end_file: Optional[Path] = None
    #: The source picture's pixel size as the library recorded it (width,
    #: height) — a description keeps it so "Make similar" can pick the shape.
    source_size: Optional[Tuple[int, int]] = None
    #: The recording's length as the library measured it (captions, 0072): words
    #: are kept inside it.
    source_duration_s: Optional[float] = None


@dataclass(frozen=True)
class ProviderUsage:
    """What the provider charged the platform, for creative_job_costs (0037).
    ``usd`` stays None unless a price was configured; then ``price_source``
    says where it came from."""
    provider: str
    vendor_model: Optional[str] = None
    unit: Optional[str] = None
    quantity: Optional[float] = None
    usd: Optional[float] = None
    price_source: Optional[str] = None
    route: Optional[str] = None


#: BR-L-208: the only provenance keys an adapter may add to a library row (``ProviderPoll.provenance``), and how long a string may be.
ADAPTER_PROVENANCE_KEYS = frozenset({"synthid", "vendor_model", "vocals_requested"})
ADAPTER_PROVENANCE_MAX_CHARS = 200


@dataclass
class ProviderPoll:
    """One look at a submitted task. On SUCCEEDED the adapter has written the
    outputs under the ``out_dir`` it was given and lists them in ``files``."""
    state: str
    files: List[Path] = field(default_factory=list)
    error_code: Optional[str] = None
    error: Optional[str] = None
    usage: Optional[ProviderUsage] = None
    #: What the adapter says every output carries (Lyria: ``synthid``), added to each library row's provenance. Never overrides
    #: what the worker itself records (the job, the model, the rights).
    provenance: Mapping[str, Any] = field(default_factory=dict)
    #: PENDING only: the vendor's own percent (0-100) and status word, already checked (vendor_percent, vendor_word). None is
    #: "not known", never 0 (CLAUDE.md #5).
    progress: Optional[float] = None
    vendor_state: Optional[str] = None


_VENDOR_WORD = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


def vendor_percent(value: Any) -> Optional[float]:
    """A vendor's progress as a percent the platform may show: a real number in [0, 100], rounded to 0.01. Anything else
    (missing, a bool, text, NaN, an infinity, -3, 140) is dropped, None, never clamped: an out-of-range figure is a figure
    we do not understand, and showing 100 for it would be a guess."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        v = float(value)
    except OverflowError:   # an integer too big for a float (valid JSON) is not a percent either (BR-S6V-09)
        return None
    if v != v or v < 0 or v > 100:
        return None
    return round(v, 2)


def vendor_word(value: Any) -> Optional[str]:
    """A vendor's status word as the platform may store and show it: one short lowercase word ("queued", "in_progress").
    Spaces and dashes become underscores; anything longer or with other characters (a sentence, an id, an error text) is
    dropped, None."""
    if not isinstance(value, str):
        return None
    w = re.sub(r"[\s-]+", "_", value.strip().lower())
    return w if _VENDOR_WORD.match(w) else None


class CreativeAdapter(Protocol):
    def submit(self, request: GenerationRequest) -> str:
        """Start the (billable) task; return the provider's task id. Raise on
        failure — an exception with a ``code`` attribute names the reason."""

    def poll(self, task_id: str, request: GenerationRequest, out_dir: Path) -> ProviderPoll:
        """Look at the task. Never submits. On success, write the outputs
        into ``out_dir`` and return them."""


AdapterResolver = Callable[[str], Optional[CreativeAdapter]]


# ── one vendor call, one cost row (0037) ────────────────────────────────────

#: The price_source of a cost row for a vendor call that delivered nothing usable (failed, timed out, answered without a file, or
#: was abandoned with nobody left to poll it). Its usd stays None and its quantity is what was ASKED for, never a measurement: the
#: platform absorbs these calls (0171 charges the customer 0), the vendor may or may not bill them, and a spend total that left them
#: out read as complete while it ran short.
FAILED_CALL_PRICE_SOURCE = "failed_call"


class VendorCall:
    """One call that reached a vendor (a task id came back, or a synchronous answer did), so that it gets exactly one cost row
    whatever happens next. ``recorded``: its row was written (or attempted: a record that raised is not retried as a second row).
    ``delivered``: the vendor answered with a usable file; ``usage`` is what it reported for it (None when it reported nothing).
    A delivered call's row is the vendor's usage, or no row at all, never a failed_call estimate in its place."""

    __slots__ = ("recorded", "delivered", "usage")

    def __init__(self, *, recorded: bool = False):
        self.recorded = recorded
        self.delivered = False
        self.usage: Optional[ProviderUsage] = None

    def deliver(self, usage: Optional[ProviderUsage]) -> None:
        self.delivered, self.usage = True, usage


def resumed_call(sink: Any, job_id: str) -> VendorCall:
    """The call of a job this claim resumes (its task id stored by a worker that left). That worker may have written the call's
    row before it left (its delivered answer, or a failure just before it died), so the database is asked; a call that already
    has a row, or whose row cannot be checked, is never written again here: a missing row reads as unknown, a second one as
    spend that never happened."""
    ask = getattr(sink, "has_cost", None)
    if not callable(ask):
        return VendorCall(recorded=True)
    try:
        return VendorCall(recorded=bool(ask(job_id)))
    except Exception as e:  # noqa: BLE001 — reporting only
        logger.warning("job %s: whether its call has a cost row could not be read (%s); none is written", job_id, type(e).__name__)
        return VendorCall(recorded=True)


#: Seconds before the one second read of a job's task id (task_may_be_stored): the database that refused the 'submitted' step
#: is often back a moment later, and without an answer the call gets no row at all.
TASK_READ_BACKOFF_S = 2.0


def task_may_be_stored(sink: Any, job_id: str, sleep: Optional[Callable[[float], Any]] = None) -> bool:
    """After the step that stores a task id raised: whether the database may hold it anyway (it stored the id and only its answer
    was lost). True when the job's row names a task id, and when that cannot be read: a claim may then poll the task and write
    its delivered row, which a failed_call estimate written here would hide (resumed_call finds a row and writes none). A missing
    row reads as unknown; an estimate for a call that may deliver reads as spend that may be wrong.

    A read that fails is asked once more after TASK_READ_BACKOFF_S (through the worker's own ``sleep``, so tests do not wait);
    still unreadable, one warning names the exception's type only, and no row is written (module doc, "Not covered")."""
    ask = getattr(sink, "job_task", None)
    if not callable(ask):
        return True
    for attempt in (1, 2):
        try:
            return ask(job_id) is not None
        except Exception as e:  # noqa: BLE001 — reporting only
            if attempt == 1:
                if sleep is not None:
                    sleep(TASK_READ_BACKOFF_S)
                continue
            logger.warning("job %s: whether its task id was stored could not be read (%s, twice); no cost row is written",
                           job_id, type(e).__name__)
    return True


def failed_call_usage(adapter: Any, request: GenerationRequest,
                      reported: Optional[ProviderUsage] = None) -> Optional[ProviderUsage]:
    """The usage row for a call that delivered nothing: the adapter's own ``usage(request, 0)`` (the requested seconds, the
    prompt's characters), else what the vendor's answer reported, marked failed_call with no USD. A picture's count is not
    known for a call that returned none (the vendor may bill the pictures it began, or none), so it is NULL, never 0. None when
    there is no usage at all; nothing is made up."""
    usage = None
    fn = getattr(adapter, "usage", None)
    if callable(fn):
        try:
            usage = fn(request, 0)
        except Exception as e:  # noqa: BLE001 — reporting only
            logger.warning("job %s: the failed call's usage could not be computed (%s)", request.job_id, type(e).__name__)
            usage = None
    if not isinstance(usage, ProviderUsage):
        usage = reported if isinstance(reported, ProviderUsage) else None
    if usage is None:
        return None
    quantity = None if usage.unit == "image" else usage.quantity
    return replace(usage, quantity=quantity, usd=None, price_source=FAILED_CALL_PRICE_SOURCE)


def record_call_cost(sink: Any, job_id: str, usage: Optional[ProviderUsage], call: VendorCall) -> None:
    """Write the call's one row (or nothing, if it already has one). Reporting only: it never raises and never changes the job's
    outcome; only the exception's type is logged (its text could carry a URL or a vendor's body)."""
    if call.recorded:
        return
    call.recorded = True
    if usage is None:
        return
    try:
        sink.record_cost(job_id, usage)
    except Exception as e:  # noqa: BLE001 — reporting only
        logger.warning("job %s: provider cost not recorded (%s)", job_id, type(e).__name__)


def record_unfinished_call(sink: Any, adapter: Any, request: GenerationRequest, call: VendorCall,
                           reported: Optional[ProviderUsage] = None) -> None:
    """The call ended here without its row: the vendor's own usage if it delivered a file (or nothing, if it reported none),
    else a failed_call estimate."""
    if call.recorded:
        return
    usage = call.usage if call.delivered else failed_call_usage(adapter, request, reported)
    record_call_cost(sink, request.job_id, usage, call)


# ── the database (PostgREST, service key) ───────────────────────────────────

class CreativeUnavailable(RuntimeError):
    """The 0036 functions could not be reached. Never carries a key or body."""


class CreativeFunctionMissing(CreativeUnavailable):
    """PostgREST answered 404: the function is not there (its migration is not
    applied). Retrying will not help, unlike a database out of reach."""


class CreativeRest:
    """The worker's 0036/0037 functions over Supabase REST with the service
    key. Every write is a security-definer function that checks the worker id,
    so a job re-queued away from this worker ignores its late calls."""

    def __init__(self, url: str, service_key: str, *, timeout: float = 20.0, session=None):
        import requests  # noqa: PLC0415 — keep the tests import-light

        self.url = url.rstrip("/")
        self._key = service_key
        self._timeout = timeout
        self._http = session or requests.Session()
        # The job's thread and its heartbeat thread share this client; a
        # Session is not promised to be thread-safe.
        self._lock = threading.Lock()

    def _rpc(self, name: str, body: dict):
        try:
            with self._lock:
                r = self._http.post(
                    f"{self.url}/rest/v1/rpc/{name}", json=body, timeout=self._timeout,
                    headers={"apikey": self._key, "Authorization": f"Bearer {self._key}",
                             "Content-Type": "application/json"},
                )
        except Exception as e:
            raise CreativeUnavailable(f"{name}: {type(e).__name__}") from None
        if r.status_code == 404:
            raise CreativeFunctionMissing(f"{name}: HTTP 404 (is its migration applied?)")
        if r.status_code >= 300:
            raise CreativeUnavailable(f"{name}: HTTP {r.status_code} (is migration 0036 applied?)")
        try:
            return r.json()
        except ValueError:
            return None

    def claim(self, worker_id: str, stale_minutes: int = 10) -> Optional[dict]:
        rows = self._rpc("claim_creative_job",
                         {"p_worker": worker_id, "p_stale_after": f"{int(stale_minutes)} minutes"})
        if isinstance(rows, dict):
            rows = [rows]
        return rows[0] if rows else None

    def heartbeat(self, job_id: str, worker_id: str) -> Optional[bool]:
        return bool(self._rpc("heartbeat_creative_job", {"p_job": job_id, "p_worker": worker_id}))

    def advance(self, job_id: str, worker_id: str, step: str, task_id: Optional[str] = None,
                route: Optional[dict] = None) -> bool:
        return bool(self._rpc("advance_creative_job", {
            "p_job": job_id, "p_worker": worker_id, "p_step": step,
            "p_provider_task_id": task_id, "p_route": route}))

    def finish(self, job_id: str, worker_id: str, ok: bool, *, charge: Optional[float] = None,
               result: Optional[dict] = None, error_code: Optional[str] = None,
               error: Optional[str] = None) -> Optional[dict]:
        return self._rpc("finish_creative_job", {
            "p_job": job_id, "p_worker": worker_id, "p_ok": ok, "p_charge": charge,
            "p_result": result, "p_error_code": error_code, "p_error": error})

    def expire(self) -> Optional[int]:
        return self._rpc("expire_creative_jobs", {})

    def reroute(self, job_id: str, worker_id: str, code: str) -> Optional[dict]:
        """The database's next compatible model for a routed job (0075), or
        None: no failover (a database without 0075 has none either)."""
        try:
            out = self._rpc("reroute_creative_job", {"p_job": job_id, "p_worker": worker_id, "p_code": code})
        except CreativeFunctionMissing:
            return None
        return out if isinstance(out, dict) else None

    def sellable_models(self, capability: str) -> Optional[List[str]]:
        """The ids of the models the database sells for ``capability`` on the web surface right now (probed, priced, no open gate and,
        with 0124, not switched off), or None when the answer cannot be read: an unreadable answer is never "every model"."""
        rows = self._rpc("sellable_models", {"p_capability": capability, "p_surface": "web"})
        if not isinstance(rows, list):
            return None
        return [str(r["id"]) for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str)]

    def on_sale(self, capability: str) -> Optional[List[str]]:
        """The ids of the models ``sellable_models`` lists on the web surface right now that list ``capability``, or None when the answer
        cannot be read. Asked with no capability and filtered here, because ``sellable_models`` refuses a capability its own list does not
        name (``music``), and a refusal must not read as "nothing is on sale"."""
        rows = self._rpc("sellable_models", {"p_capability": None, "p_surface": "web"})
        if not isinstance(rows, list):
            return None
        return [str(r["id"]) for r in rows
                if isinstance(r, dict) and isinstance(r.get("id"), str)
                and isinstance(r.get("capabilities"), list) and capability in r["capabilities"]]

    def model_switched_on(self, model_id: str) -> Optional[bool]:
        """0124's model_is_available for the platform's own caller: False when the owner's switch has the model (or its provider) off."""
        out = self._rpc("model_is_available", {"p_model": model_id})
        return out if isinstance(out, bool) else None

    def registry_row(self, model_id: str) -> Optional[dict]:
        """One model_registry row (service role: 0035 grants it select), for the operator-preview rule only. None when there is none."""
        try:
            with self._lock:
                r = self._http.get(
                    f"{self.url}/rest/v1/model_registry", timeout=self._timeout,
                    params={"id": f"eq.{model_id}", "select": "id,availability,verified_at,capabilities,spec"},
                    headers={"apikey": self._key, "Authorization": f"Bearer {self._key}"},
                )
        except Exception as e:
            raise CreativeUnavailable(f"model_registry: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise CreativeUnavailable(f"model_registry: HTTP {r.status_code}")
        try:
            rows = r.json()
        except ValueError:
            raise CreativeUnavailable("model_registry: unreadable answer") from None
        if not isinstance(rows, list):
            raise CreativeUnavailable("model_registry: unreadable answer")
        return rows[0] if rows and isinstance(rows[0], dict) else None

    def job_end(self, job_id: str) -> Optional[str]:
        """The error_code of a job that has ended (0124's switch and 0273's vendor gate end a job inside advance 'submitting'), or
        None. For the log only: raises CreativeUnavailable when the row cannot be read."""
        try:
            with self._lock:
                r = self._http.get(
                    f"{self.url}/rest/v1/creative_jobs", timeout=self._timeout,
                    params={"id": f"eq.{job_id}", "select": "status,error_code"},
                    headers={"apikey": self._key, "Authorization": f"Bearer {self._key}"},
                )
        except Exception as e:
            raise CreativeUnavailable(f"creative_jobs: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise CreativeUnavailable(f"creative_jobs: HTTP {r.status_code}")
        try:
            rows = r.json()
        except ValueError:
            raise CreativeUnavailable("creative_jobs: unreadable answer") from None
        row = rows[0] if isinstance(rows, list) and rows and isinstance(rows[0], dict) else {}
        code = row.get("error_code") if row.get("status") in ("failed", "cancelled", "expired") else None
        return code if isinstance(code, str) else None

    def job_source(self, job_id: str, worker_id: str) -> Optional[dict]:
        out = self._rpc("creative_job_source", {"p_job": job_id, "p_worker": worker_id})
        return out if isinstance(out, dict) else None

    def job_segment_source(self, job_id: str, worker_id: str) -> Optional[dict]:
        out = self._rpc("creative_job_segment_source", {"p_job": job_id, "p_worker": worker_id})
        return out if isinstance(out, dict) else None

    def job_style(self, job_id: str, worker_id: str) -> Optional[dict]:
        out = self._rpc("creative_job_style", {"p_job": job_id, "p_worker": worker_id})
        return out if isinstance(out, dict) else None

    def store_caption_track(self, job_id: str, worker_id: str, language: str, duration_s: float,
                            words: Sequence[Mapping[str, Any]]) -> Optional[str]:
        """0072: the words of the captions job this worker holds; the track's id."""
        out = self._rpc("store_caption_track", {
            "p_job": job_id, "p_worker": worker_id, "p_language": language,
            "p_duration_s": duration_s, "p_words": list(words)})
        return out if isinstance(out, str) and out else None

    def attach_assets(self, job_id: str, worker_id: str, asset_ids: Sequence[str]) -> bool:
        return bool(self._rpc("attach_creative_job_assets", {
            "p_job": job_id, "p_worker": worker_id, "p_assets": list(asset_ids)}))

    def record_cost(self, job_id: str, usage: ProviderUsage) -> None:
        self._rpc("record_creative_job_cost", {
            "p_job": job_id, "p_provider": usage.provider, "p_route": usage.route,
            "p_vendor_model": usage.vendor_model, "p_unit": usage.unit,
            "p_quantity": usage.quantity, "p_usd": usage.usd, "p_price_source": usage.price_source})

    def has_cost(self, job_id: str) -> bool:
        """Whether the job already has a cost row (0037 grants the service role select). Asked only when a claim resumes a call
        another worker made, so that call is never written twice. Raises CreativeUnavailable when it cannot be read."""
        try:
            with self._lock:
                r = self._http.get(f"{self.url}/rest/v1/creative_job_costs",
                                   params={"select": "id", "job_id": f"eq.{job_id}", "limit": "1"}, timeout=self._timeout,
                                   headers={"apikey": self._key, "Authorization": f"Bearer {self._key}"})
        except Exception as e:
            raise CreativeUnavailable(f"creative_job_costs: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise CreativeUnavailable(f"creative_job_costs: HTTP {r.status_code}")
        try:
            rows = r.json()
        except ValueError:
            raise CreativeUnavailable("creative_job_costs: unreadable answer") from None
        return isinstance(rows, list) and len(rows) > 0

    def job_task(self, job_id: str) -> Optional[str]:
        """The job's stored provider task id, or None when it has none (0036 grants the service role select). Asked only after
        the step that stores it raised. Raises CreativeUnavailable when the job cannot be read, a missing row included: that is
        not an answer that no task was stored."""
        try:
            with self._lock:
                r = self._http.get(f"{self.url}/rest/v1/creative_jobs",
                                   params={"select": "provider_task_id", "id": f"eq.{job_id}"}, timeout=self._timeout,
                                   headers={"apikey": self._key, "Authorization": f"Bearer {self._key}"})
        except Exception as e:
            raise CreativeUnavailable(f"creative_jobs: {type(e).__name__}") from None
        if r.status_code >= 300:
            raise CreativeUnavailable(f"creative_jobs: HTTP {r.status_code}")
        try:
            rows = r.json()
        except ValueError:
            raise CreativeUnavailable("creative_jobs: unreadable answer") from None
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            raise CreativeUnavailable("creative_jobs: the job could not be read")
        task = rows[0].get("provider_task_id")
        return task if isinstance(task, str) and task else None


# ── helpers ─────────────────────────────────────────────────────────────────

#: safe_fetch.AFTER_COMPLETION, the note in front of every refusal of an answer the vendor already completed. Copied, not
#: imported, because this module does not import the capability layer; tests/test_vocal_check.py pins that the two agree.
_AFTER_COMPLETION = "SPEND MAY HAVE OCCURRED"


def error_code_of(exc: BaseException, default: str = "provider_error") -> str:
    code = getattr(exc, "code", None)
    return code if isinstance(code, str) and _CODE_RE.match(code) else default


def error_text_of(exc: BaseException) -> str:
    msg = getattr(exc, "message", None)
    return str(msg if isinstance(msg, str) and msg else exc) or type(exc).__name__


_SHUTDOWN_DATE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")


def past_shutdown(spec: Any, today: Optional[date] = None) -> bool:
    """0125's model_past_shutdown, for the one row this worker reads itself (an operator preview). Fails closed as the SQL does: a
    ``shutdown`` that is not an object, or a date that is not YYYY-MM-DD, reads as past. No ``shutdown`` is not past.
    tests/security/test_sec_creative_model_recheck.py runs both on one corpus."""
    if not isinstance(spec, Mapping) or "shutdown" not in spec:
        return False
    s = spec.get("shutdown")
    on = s.get("on") if isinstance(s, Mapping) else None
    if not isinstance(on, str) or not _SHUTDOWN_DATE_RE.match(on):
        return True
    try:
        day = date.fromisoformat(on)
    except ValueError:
        return True
    return day <= (today or datetime.now(timezone.utc).date())


def not_on_sale(queue, model: str, capability: str, org_id: str, *, previews: bool) -> Optional[Tuple[str, str]]:
    """Asked right before a paid submit of a job queued earlier (module doc, "Still on sale"). None: the model may be sent. Otherwise
    ``(code, message)``: it must not be, and the caller fails the job with that code. Raises :class:`CreativeUnavailable` when the
    database's answer cannot be read, so the caller sends nothing and leaves the job (unknown is not "available"). ``previews``: the
    caller sells operator previews (the Studio's creative jobs do; Film Studio's takes do for the exempt organization only, which is
    where 0235's film_check_model lets a platform admin start a film on one). Either way the exempt organization is asked here too."""
    sold = queue.on_sale(capability)
    if not isinstance(sold, list):
        raise CreativeUnavailable("sellable_models: unreadable answer")
    if model in sold:
        return None
    if previews and credit_rules.is_exempt(org_id) and operator_preview_runnable(queue.registry_row(model), capability):
        # The switch is the one rule of 0124 a preview keeps; ask it here too rather than lean on advance alone.
        if queue.model_switched_on(model) is not False:
            return None
    try:
        switched_on = queue.model_switched_on(model)
    except CreativeUnavailable:
        switched_on = None  # the job is refused either way; only the word is less precise
    if switched_on is False:
        return ("model_temporarily_off",
                "this model was switched off before the job was sent to the vendor; nothing was submitted and the credits were released")
    return ("model_not_available",
            f"{model} is no longer on sale for {capability} (retired, hidden, unpriced or past its shutdown date since the job was "
            "queued); nothing was submitted and the credits were released")


def last_gate_note(queue, job_id: str) -> str:
    """What the log says when advance 'submitting' answered False. The database's last gate (0124's switch, 0273's vendor balance)
    ends the job there with its own word; otherwise the job is someone else's now. Never raises: the note is for the log only."""
    try:
        code = queue.job_end(job_id)
    except Exception as e:  # noqa: BLE001 - a log line must never stop the worker
        return f"not sent; its end reason could not be read ({type(e).__name__}); leaving it"
    if code:
        return f"ended at the last gate ({code}); nothing was sent"
    return "not ours to submit any more; leaving it"


def operator_preview_runnable(row: Any, capability: str, today: Optional[date] = None) -> bool:
    """Whether a model NOT in sellable_models may still be sent for a job of the operator's exempt organization: 0139's rule (hidden,
    never disabled; spec.operator_preview the JSON true) with creative_price's other row checks (probed, the capability listed, not past
    its shutdown date). The owner's switch is asked separately (model_switched_on) and again by advance 'submitting'."""
    if not isinstance(row, Mapping):
        return False
    spec = row.get("spec")
    caps = row.get("capabilities")
    return (row.get("availability") == "hidden"
            and isinstance(spec, Mapping) and spec.get("operator_preview") is True
            and bool(row.get("verified_at"))
            and isinstance(caps, list) and capability in caps
            and not past_shutdown(spec, today))


def describe_files(files: Sequence[Path]) -> List[dict]:
    """What the job row keeps about each output: name, type, size, digest —
    never an absolute path (the file is found from the job id)."""
    out = []
    for f in files:
        p = Path(f)
        digest = hashlib.sha256()
        with p.open("rb") as fh:  # a video can be large: never whole in memory
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
        out.append({
            "name": p.name,
            "mime": mimetypes.guess_type(p.name)[0] or "application/octet-stream",
            "bytes": p.stat().st_size,
            "sha256": digest.hexdigest(),
        })
    return out


def _delivery_task(task_id: str) -> str:
    return hashlib.sha256(task_id.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class _SavedDelivery:
    result: ProviderPoll
    style: Optional[dict]
    end_frame_verified: bool
    cost_recorded: bool = False


def _save_delivery(task_id: str, output_dir: Path, request: GenerationRequest, result: ProviderPoll) -> None:
    """Publish the file list only after the adapter has written every output."""
    marker = output_dir.parent / DELIVERY_CHECKPOINT
    temp = output_dir / DELIVERY_CHECKPOINT
    temp.write_text(json.dumps({"task": _delivery_task(task_id), "output_dir": output_dir.name,
                                "files": [f.name for f in result.files],
                                "usage": asdict(result.usage) if result.usage is not None else None,
                                "provenance": _adapter_provenance(result.provenance), "style": request.style,
                                "end_frame_verified": request.end_file is not None}), encoding="utf-8")
    temp.replace(marker)


def _load_delivery(folder: Path, task_id: str) -> Optional[_SavedDelivery]:
    """Use only complete files from a previous poll of this job's stored task."""
    try:
        marker = folder / DELIVERY_CHECKPOINT
        if marker.is_symlink():
            return None
        with marker.open(encoding="utf-8") as stream:
            data = json.loads(stream.read(32_768))
        if not isinstance(data, dict) or data.get("task") != _delivery_task(task_id):
            return None
        dirname = data.get("output_dir")
        names = data.get("files")
        if not isinstance(dirname, str) or not re.fullmatch(r"delivery-[0-9a-f]{32}", dirname):
            return None
        if not isinstance(names, list) or not 1 <= len(names) <= MAX_MEDIA_OUTPUTS:
            return None
        if not all(isinstance(name, str) and Path(name).name == name and name not in ("", ".", "..") for name in names):
            return None
        output_dir = folder / dirname
        files = [output_dir / name for name in names]
        if output_dir.is_symlink() or not all(_complete_output(f) for f in files):
            return None
        usage = ProviderUsage(**data["usage"]) if data.get("usage") is not None else None
        style = data.get("style")
        provenance = data.get("provenance")
        if (style is not None and not isinstance(style, dict)) or not isinstance(provenance, dict):
            return None
        return _SavedDelivery(ProviderPoll(SUCCEEDED, files=files, usage=usage, provenance=provenance),
                              style, data.get("end_frame_verified") is True, data.get("cost_recorded") is True)
    except (OSError, ValueError, TypeError):
        return None


def _mark_cost_recorded(folder: Path) -> None:
    """Note in the checkpoint that the call's cost row is written, so a reclaim that delivers from it does not write a second one.
    Best effort: a reporting row, never the job's outcome."""
    marker = folder / DELIVERY_CHECKPOINT
    try:
        if marker.is_symlink() or not marker.is_file():
            return
        data = json.loads(marker.read_text(encoding="utf-8")[:32_768])
        if not isinstance(data, dict):
            return
        data["cost_recorded"] = True
        temp = folder / (DELIVERY_CHECKPOINT + ".tmp")
        temp.write_text(json.dumps(data), encoding="utf-8")
        temp.replace(marker)
    except (OSError, ValueError, TypeError) as e:
        logger.warning("delivery checkpoint not updated (%s)", type(e).__name__)


def _complete_output(path: Path) -> bool:
    return not path.is_symlink() and path.is_file() and path.stat().st_size > 0


def _adapter_provenance(said: Optional[Mapping[str, Any]]) -> dict:
    # BR-L-208: only adapter facts, never keys that SQL reads as authority.
    return {k: (v[:ADAPTER_PROVENANCE_MAX_CHARS] if isinstance(v, str) else v)
            for k, v in (said or {}).items()
            if k in ADAPTER_PROVENANCE_KEYS and isinstance(v, (bool, str, int, float))
            and not (isinstance(v, float) and not math.isfinite(v))}


def _pixel_size(info: Mapping[str, Any]) -> Optional[Tuple[int, int]]:
    """The source's (width, height) as the library recorded it, when both are
    whole positive numbers; else None (a description then leaves the shape out)."""
    w, h = info.get("width"), info.get("height")
    ok = all(isinstance(v, int) and not isinstance(v, bool) and v > 0 for v in (w, h))
    return (int(w), int(h)) if ok else None


def _duration_s(info: Mapping[str, Any]) -> Optional[float]:
    """The source's length in seconds as the library recorded it, when it is a
    positive number; else None."""
    d = info.get("duration_s")
    try:
        f = float(d)
    except (TypeError, ValueError):
        return None
    return f if f > 0 and f == f and f != float("inf") else None


class _Refused(Exception):
    """The job must end now, without a provider call; ``code`` is stored.
    ``not_accepted``: the failure proves no vendor task exists (BR-L-019).
    ``failover_out``: False when the model refused may not hand the job to another (BR-S6V-08: it carries an output check
    no other model has). A separate flag on purpose: ``not_accepted`` is a fact about the vendor, this is the model's rule."""

    def __init__(self, code: str, message: str, *, not_accepted: bool = False, failover_out: bool = True):
        super().__init__(message)
        self.code = code
        self.message = message
        self.not_accepted = not_accepted
        self.failover_out = failover_out


def _cut_video_source(source: Path, request: GenerationRequest, info: Mapping[str, Any]) -> Tuple[Path, float]:
    """Prepare the provider's only input from the same bounds the database priced."""
    bounds = info.get("source_range_ms")
    duration = _duration_s(info)
    if (request.capability != "video_edit" or not isinstance(bounds, list) or len(bounds) != 2
            or any(type(n) is not int for n in bounds) or bounds != request.params["source_range_ms"]
            or duration is None or not 0 <= bounds[0] < bounds[1] <= round(duration * 1000)):
        raise _Refused("source_unavailable", "the source interval cannot be used")
    seconds = (bounds[1] - bounds[0]) / 1000
    if request.quantity != math.ceil(seconds):
        raise _Refused("source_unavailable", "the selected interval no longer matches the quote")
    segment = source.with_name("segment.mp4")
    mime = str(info.get("mime"))
    if mime not in ml.DEMUXER or not mime.startswith("video/"):
        raise _Refused("source_unavailable", "this video type cannot be trimmed")
    try:
        # Decode rather than copying from the preceding keyframe. Drop metadata, chapters
        # and non-program streams so none of the original outside the cut is delivered.
        cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error", *ml.ffmpeg_limits.thread_options(),
               "-protocol_whitelist", "file", "-f", ml.DEMUXER[mime], *ml.decoder_cap(mime),
               "-ss", f"{bounds[0] / 1000:.3f}", "-i", str(source), "-t", f"{seconds:.3f}",
               "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "17",
               *ml.ffmpeg_limits.encode_thread_options(ml.ffmpeg_limits.DECODE_THREADS),
               "-c:a", "aac", "-movflags", "+faststart", "-f", "mp4", str(segment)]
        if ml.run_tool(cmd, lambda: None, timeout_s=180) == 0 and 0 < segment.stat().st_size <= 25 * 1024 * 1024:
            measured = ml.run_probe("ffprobe", segment, "video/mp4").duration
            if measured and abs(seconds - measured) <= 0.05 and math.ceil(measured) <= math.ceil(seconds):
                return segment, measured
    except (OSError, ml.IngestReject):
        pass
    segment.unlink(missing_ok=True)
    raise _Refused("source_unavailable", "the selected interval could not be prepared at the quoted duration")


class _Heartbeat:
    """Refreshes heartbeat_at while a job runs; notes when the job stops being
    this worker's (re-queued after a stall, or cancelled)."""

    def __init__(self, queue, job_id: str, worker_id: str, every: float):
        self.lost = threading.Event()
        self._stop = threading.Event()
        self._args = (queue, job_id, worker_id)
        self._every = every
        self._thread: Optional[threading.Thread] = None

    def __enter__(self):
        if self._every > 0:
            self._thread = threading.Thread(target=self._run, daemon=True)
            self._thread.start()
        return self

    def _run(self):
        queue, job_id, worker_id = self._args
        while not self._stop.wait(self._every):
            try:
                if queue.heartbeat(job_id, worker_id) is False:
                    self.lost.set()
                    return
            except Exception as e:  # a missed beat is not a lost job
                logger.warning("job %s: heartbeat failed (%s)", job_id, type(e).__name__)

    def __exit__(self, *exc):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        return False


# ── the media library (0046) ────────────────────────────────────────────────

@dataclass
class Library:
    """Where generated outputs become library assets: the 0038 functions
    (``register_asset``, service key) and the media volume, writable here.
    ``tools`` (ffprobe / ffmpeg) add dimensions and thumbnails when present."""
    store: Any
    media_root: Path
    tools: Optional[Any] = None


# ── the worker ──────────────────────────────────────────────────────────────

class CreativeWorker:
    def __init__(self, queue, resolve_adapter: AdapterResolver, *, worker_id: str,
                 out_dir: Path, credits=None, enforce: bool = False,
                 media_root: Optional[Path] = None, library: Optional[Library] = None,
                 region_editor: bool = False,
                 scrub: Callable[[str], str] = lambda s: s,
                 poll_seconds: float = DEFAULT_POLL_SECONDS,
                 max_poll_seconds: float = DEFAULT_MAX_POLL_SECONDS,
                 heartbeat_seconds: float = DEFAULT_HEARTBEAT_SECONDS,
                 stale_minutes: int = 10,
                 stop: Optional[threading.Event] = None,
                 sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic):
        self.queue = queue
        self.resolve_adapter = resolve_adapter
        #: The media volume source pictures are read from (read-only is enough).
        self.media_root = Path(media_root) if media_root is not None else None
        self.library = library
        #: NIGHTSHIFT_REGION_EDITOR in this process (default off): a region edit is refused while it is off.
        self.region_editor = bool(region_editor)
        self.worker_id = worker_id
        self.out_dir = Path(out_dir)
        self.credits = credits
        self.enforce = enforce
        self.scrub = scrub
        self.poll_seconds = poll_seconds
        self.max_poll_seconds = max_poll_seconds
        self.heartbeat_seconds = heartbeat_seconds
        self.stale_minutes = stale_minutes
        self.stop = stop or threading.Event()
        self.sleep = sleep
        self.clock = clock

    # -- one job ---------------------------------------------------------------

    def run_once(self) -> bool:
        """Claim and run at most one job. False when the queue was empty."""
        job = self.queue.claim(self.worker_id, self.stale_minutes)
        if not job:
            return False
        self.process(job)
        return True

    def process(self, job: Mapping[str, Any]) -> str:
        """Run one claimed job to its end. Returns what happened, for logs."""
        job_id = str(job["id"])
        cleanup_media = job.get("capability") in MEDIA_CAPABILITIES and not is_region_job(job)
        with _Heartbeat(self.queue, job_id, self.worker_id, self.heartbeat_seconds) as beat:
            try:
                return self._process(job, beat)
            except _Refused as r:
                self._fail(job_id, r.code, r.message, cleanup_media=cleanup_media)
                return f"failed:{r.code}"
            except _JobLost:
                logger.info("job %s: no longer this worker's; leaving its delivery for the next claim", job_id)
                return "left"
            except CreativeUnavailable as e:
                # The database is out of reach: nothing can be recorded now.
                # The heartbeat stops, and the claim's stale sweep re-queues
                # the job (its stored task id is polled, never re-submitted)
                # or, if the task id never got stored, fails and releases it.
                logger.warning("job %s: %s; left for the stale sweep", job_id, e)
                return "left"
            except Exception as e:  # the worker must outlive any one job
                logger.error("job %s: unexpected %s", job_id, type(e).__name__)
                self._fail(job_id, "worker_error", f"the worker hit an unexpected {type(e).__name__}",
                           cleanup_media=cleanup_media)
                return "failed:worker_error"

    def _process(self, job: Mapping[str, Any], beat: _Heartbeat) -> str:
        job_id = str(job["id"])
        mode = str(job.get("mode") or "exact")
        if mode != "exact" and mode not in ROUTED_MODES:
            raise _Refused("mode_not_supported", "this worker runs exact and routed jobs only")
        if mode != "exact" and "source_range_ms" in (job.get("params") or {}):
            raise _Refused("mode_not_supported", "select an exact model for this clip interval")
        if (job.get("payer") or "credits") != "credits":
            raise _Refused("payer_not_supported", "this worker settles credit-paid jobs only")
        self._check_hold(job)
        if is_region_job(job):
            return self._process_region(job, beat)

        # EXACT: the model the person picked. Routed: the model the database
        # routed the job to (the quoted pick, or a failover it recorded).
        model = str(job.get("requested_model") or "") if mode == "exact" else str(job.get("routed_model") or "")
        if not model:
            raise _Refused("mode_not_supported", "a routed job without its routed model is not run")
        try:
            quantity = float(job["quantity"]) if job.get("quantity") is not None else None
        except (TypeError, ValueError):
            quantity = None
        params = dict(job.get("params") or {})
        params.pop("editor_cut", None)  # The return address belongs to Studio, outside the model's request.
        request = GenerationRequest(job_id=job_id, org_id=str(job.get("org_id") or ""),
                                    capability=str(job.get("capability") or ""), model=model,
                                    params=params, quantity=quantity)
        task_id = job.get("provider_task_id")
        if request.capability in MEDIA_CAPABILITIES:
            if task_id:
                saved = _load_delivery(self.out_dir / job_id, str(task_id))
                if saved is not None:
                    # The call's row: the checkpoint says it was written, else the database is asked (resumed_call).
                    call = VendorCall(recorded=True) if saved.cost_recorded else resumed_call(self.queue, job_id)
                    call.deliver(saved.result.usage)
                    return self._deliver_media(replace(request, style=saved.style), saved.result, beat, call,
                                               end_frame_verified=saved.end_frame_verified)
                attached = self._attached_media(job)
                if attached:
                    return self._finish_media(job_id, {"storage": "library", "asset_ids": attached}, beat)
            # A resumed task is polled even without a library: the provider was already paid, and _deliver_media writes the
            # call's cost row before it refuses (delivery_failed), which a refusal here would lose.
        elif request.capability not in TEXT_CAPABILITIES | CAPTION_CAPABILITIES and not task_id:
            # Nothing this worker could store or settle: refused before anything is sent.
            raise _Refused("capability_not_supported", "this worker cannot deliver this capability's output")
        if task_id:
            # Resuming: the task is this model's; it is polled, never moved.
            adapter = self.resolve_adapter(model)
            if adapter is None:
                raise _Refused("adapter_missing", f"this worker has no adapter for {model}")
            # The worker that submitted it left the task stored for this claim to poll, normally without the call's row; this
            # claim's outcome is that row, unless the database already holds one (resumed_call).
            return self._poll(request, adapter, str(task_id), beat, resumed_call(self.queue, job_id))

        if request.capability in SOURCE_CAPABILITIES:
            # Before 'submitting': a refusal here costs nobody anything.
            info = self._source_answer(request)
            path = self._source(request, info)
            duration = _duration_s(info)
            if "source_range_ms" in request.params:
                path, duration = _cut_video_source(path, request, info)
            request = replace(request, input_files=(path,), source_size=_pixel_size(info), source_duration_s=duration)
            if request.params.get("end_asset_id"):
                request = replace(request, end_file=self._end_frame(request, info))
        if request.capability in MEDIA_CAPABILITIES:
            self._check_library(request)
        base = request
        failovers = 0
        while True:
            try:
                # The model's adapter, or nothing — never another model unless
                # the DATABASE moved a routed job (below).
                adapter = self.resolve_adapter(model)
                if adapter is None:
                    raise _Refused("adapter_missing", f"this worker has no adapter for {model}", not_accepted=True)
                request = replace(base, model=model)
                if cs.wants_style(request.capability, request.params):
                    request = self._style(request, adapter)
                # The last look before the paid call (module doc, "Still on sale"): a model retired or hidden since the job was queued
                # is not sent. A refusal here proves nothing about the vendor, so it is never a failover (not_accepted stays False).
                gone = not_on_sale(self.queue, model, request.capability, request.org_id, previews=True)
                if gone is not None:
                    raise _Refused(*gone)
                # Rule 6: what the adapter needs beside the vendor (Lyria: its music-check service) is asked for BEFORE
                # 'submitting', so a job that could not be finished is ended with nothing sent and its whole hold released.
                # The claim itself cannot skip such a job: claim_creative_job takes no capability.
                ready = getattr(adapter, "ready", None)
                if callable(ready):
                    try:
                        ready(request)
                    except Exception as e:
                        raise _Refused(error_code_of(e), error_text_of(e),
                                       not_accepted=getattr(e, "not_accepted", False) is True,
                                       failover_out=getattr(adapter, "failover_out", True) is not False) from None
                if not self.queue.advance(job_id, self.worker_id, "submitting"):
                    logger.warning("job %s: %s", job_id, last_gate_note(self.queue, job_id))
                    return "left"
                try:
                    task_id = adapter.submit(request)
                except Exception as e:
                    usage = getattr(e, "usage", None)
                    if isinstance(usage, ProviderUsage):
                        # A task existed and was given up (a vendor estimate over the price): what it may cost the
                        # platform is a vendor fact for creative_job_costs, recorded before the job fails.
                        try:
                            self.queue.record_cost(job_id, usage)
                        except Exception as rec:
                            logger.warning("job %s: the provider's estimate could not be recorded (%s)", job_id,
                                           type(rec).__name__)
                    elif error_text_of(e).startswith(_AFTER_COMPLETION):
                        # The vendor made it and refused it afterwards (Lyria: a sung song, or its check did not run): the
                        # platform may have paid for that call, so it gets its one cost row (a failed_call, no USD) although
                        # the job ends failed and its hold is released.
                        record_unfinished_call(self.queue, adapter, request, VendorCall())
                    raise _Refused(error_code_of(e), error_text_of(e),
                                   not_accepted=getattr(e, "not_accepted", False) is True,
                                   failover_out=getattr(adapter, "failover_out", True) is not False) from None
                break
            except _Refused as r:
                moved = self._failover(job_id, mode, r, failovers)
                if moved is None:
                    raise
                logger.info("job %s: %s answered %s; the database moved the job to %s", job_id, model, r.code,
                            moved["model"])
                model, base, failovers = moved["model"], replace(base, params=moved["params"]), failovers + 1
        # The vendor answered: from here the call has one cost row, whatever the outcome.
        call = VendorCall()
        if not task_id or not isinstance(task_id, str):
            record_unfinished_call(self.queue, adapter, request, call)
            raise _Refused("bad_response", "the provider accepted the job without a task id")
        try:
            stored = self.queue.advance(job_id, self.worker_id, "submitted", task_id, {"model": model})
        except BaseException:
            # Not stored: no later claim polls this call (the stale sweep fails the job), so its row is written here. Stored
            # before the answer was lost, or unknown: a claim may poll it and write the delivered row, which an estimate written
            # here would hide, so nothing is written (task_may_be_stored).
            if not task_may_be_stored(self.queue, job_id, self.sleep):
                record_unfinished_call(self.queue, adapter, request, call)
            raise
        if not stored:
            logger.error("job %s: the task id could not be stored; leaving it", job_id)
            record_unfinished_call(self.queue, adapter, request, call)
            return "left"
        return self._poll(request, adapter, str(task_id), beat, call)

    # -- a region edit (migration 0126) ----------------------------------------

    def _process_region(self, job: Mapping[str, Any], beat: _Heartbeat) -> str:
        """Run one claimed region edit (module doc). Every refusal before ``advance 'submitting'`` costs nobody anything."""
        from modules import region_edit as re_  # noqa: PLC0415 — numpy / Pillow are only needed when a region job arrives

        job_id = str(job["id"])
        if not self.region_editor:
            raise _Refused("region_editor_off", f"the region editor is not switched on for this worker ({REGION_FLAG}); nothing was charged")
        if str(job.get("mode") or "exact") != "exact":
            raise _Refused("mode_not_supported", "a region edit runs the model that was picked and never another")
        if job.get("provider_task_id"):
            # The answers of the regions were held in memory only: they cannot be polled again, and asking again would pay twice.
            raise _Refused("output_lost", "the worker stopped after the regions were edited and before the result was stored; nothing was charged")
        if self.library is None or self.media_root is None:
            raise _Refused("library_unavailable", "this worker cannot store a result in the library, so it does not start a region edit")
        model = str(job.get("requested_model") or "")
        params = dict(job.get("params") or {})
        wire = params.get("regions")
        if not model or not isinstance(wire, list) or not 1 <= len(wire) <= re_.MAX_REGIONS:
            raise _Refused("invalid_params", "the job carries no usable regions")
        feather = params.get("region_feather", re_.DEFAULT_FEATHER)
        try:
            feather = re_.check_feather(feather)
        except re_.RegionEditError as e:
            raise _Refused(e.code, e.message) from None

        adapter = self.resolve_adapter(model)
        if adapter is None:
            raise _Refused("adapter_missing", f"this worker has no adapter for {model}")
        entry, inner = getattr(adapter, "entry", None), getattr(adapter, "adapter", None)
        if entry is None or inner is None or not callable(getattr(inner, "problems", None)) or not callable(getattr(inner, "submit", None)):
            raise _Refused("capability_not_supported", f"{model} cannot take a region edit on this deployment; nothing was charged")
        if str(getattr(entry, "adapter", "")) not in REGION_ADAPTERS:
            raise _Refused("capability_not_supported", f"{model} is not run through an adapter that takes a region edit; nothing was charged")
        # Rule 4: the model the person picked, if the database still sells it for editing, or nothing. No default, no second choice.
        sold = self.queue.sellable_models("edit")
        try:
            re_.resolve_edit_model(model, available=sold if isinstance(sold, list) else (), registry={str(getattr(entry, "id", "")): entry})
        except re_.RegionEditError as e:
            raise _Refused(e.code, e.message) from None
        quality = params.get("quality")
        quality = quality if isinstance(quality, str) else None
        if entry.qualities and quality not in entry.qualities:
            # What the quote priced is what is sent: no tier of this process's own is made up.
            raise _Refused("bad_request", f"this job carries no usable quality tier for {entry.id}, so it cannot be billed as quoted; "
                                          "nothing was charged")
        image_size = params.get("image_size")
        image_size = image_size if isinstance(image_size, str) and image_size else None
        # The same for a model sold by picture size (0208 lets a region edit name one): every region's call is sent the size
        # the quote priced, never Google's own default (1K) under a 2K or 4K price.
        from modules.creative_adapters import priced_size_problem  # creative_adapters imports this module
        size_problem = priced_size_problem(entry, image_size)
        if size_problem:
            raise _Refused("bad_request", size_problem)

        request = GenerationRequest(job_id=job_id, org_id=str(job.get("org_id") or ""), capability="edit", model=model, params=params)
        info = self._source_answer(request)
        if info.get("kind") != "image":
            raise _Refused("source_unavailable", "the source must be a picture")
        source_path = self._source(request, info)
        try:
            if source_path.stat().st_size > REGION_MAX_SOURCE_BYTES:
                raise _Refused("source_unavailable", "the source picture is too large for a region edit")
            data = source_path.read_bytes()
            # Unreadable, unsupported and too-large pictures stop here, before 'submitting' and without decoding a pixel: a source of
            # more than REGION_MAX_SOURCE_PIXELS (16 MP) would need gigabytes of memory, and is refused at no cost.
            re_.inspect_source(data)
        except re_.RegionEditError as e:
            raise _Refused("source_too_large" if e.code == "source_too_large" else "source_unavailable", e.message) from None
        except OSError as e:
            raise _Refused("source_unavailable", f"the source could not be read ({type(e).__name__})") from None

        if not self.queue.advance(job_id, self.worker_id, "submitting"):
            logger.warning("job %s: not ours to submit any more; leaving it", job_id)
            return "left"
        calls = [0]
        try:
            return self._run_regions(request, wire, data, entry, inner, quality, image_size, feather, beat, calls)
        finally:
            # The vendor was paid for every call made, whatever happens next (a release path, a lost job, a store that failed): the
            # telemetry is written once, in every case, when at least one call was made. Reporting only; it never changes the outcome.
            if calls[0]:
                unit = (entry.raw.get("pricing") or {}).get("unit")
                # Through a name, not a literal: tests/test_gemini_quota.py greps every module for a call of model_for with a quoted stage to
                # find the Gemini stage labels, and the registry's vendor-model lookup ends in the same letters but is not a stage.
                capability = request.capability
                try:
                    self.queue.record_cost(request.job_id, ProviderUsage(
                        provider=entry.provider, vendor_model=entry.vendor_model_for(capability), unit=unit,
                        quantity=float(calls[0]) if unit == "image" else None, route="exact"))
                except Exception as e:  # reporting only; the job is settled
                    logger.warning("job %s: provider cost not recorded (%s)", request.job_id, type(e).__name__)

    def _run_regions(self, request: GenerationRequest, wire: Sequence[Any], data: bytes, entry, inner, quality: Optional[str],
                     image_size: Optional[str], feather: int, beat: _Heartbeat, calls: List[int]) -> str:
        """The paid part of a region edit: one call per region, the composite, the result stored, the job finished. ``calls`` counts the
        calls made, for the cost record the caller writes in every case."""
        from modules import region_edit as re_  # noqa: PLC0415
        from modules.capabilities.base import AdapterError  # noqa: PLC0415

        job_id, model = request.job_id, request.model
        end_user = hashlib.sha256(f"nightshift-org:{request.org_id}".encode()).hexdigest()[:32]
        ask = re_.adapter_edit_fn(inner, entry, work_dir=self.out_dir / job_id / "regions", quality=quality,
                                  image_size=image_size, end_user=end_user)

        def edit(call):
            if beat.lost.is_set():
                raise _JobLost()
            calls[0] += 1
            try:
                return ask(call)
            except (re_.RegionEditError, AdapterError):
                raise
            except Exception as e:  # noqa: BLE001 — one region's unexpected failure must not lose the regions already applied
                # Only the type is logged (a message could carry a vendor's text or a path); the region is reported failed.
                logger.warning("job %s: region %s failed unexpectedly (%s)", job_id, call.index, type(e).__name__)
                raise re_.RegionEditError("provider_error", "the model call failed") from None

        try:
            ran = re_.run_job_regions(data, [_wire_region(r) for r in wire], edit, aspects=entry.aspects_for("edit"), feather=feather)
        except _JobLost:
            logger.warning("job %s: no longer this worker's; stopped between regions", job_id)
            return "left"
        except re_.RegionEditError as e:
            # The picture itself (decoded again) or the feather was refused before any call; nothing was asked of the model.
            raise _Refused("source_unavailable" if e.code.startswith("source_") else e.code, e.message) from None

        shutil.rmtree(self.out_dir / job_id / "regions", ignore_errors=True)  # the crops and the vendor's answers are scratch
        report = []
        for i, raw in enumerate(wire):
            o = ran.outcomes[i]
            rid = str(raw.get("id") if isinstance(raw, Mapping) else "")
            if o.status == "applied":
                report.append({"id": rid, "status": "applied"})
                continue
            code = region_report_code(o.code if o.status != "skipped" else "region_invalid")
            status = "refused" if o.status in ("refused", "skipped") or code in REGION_REFUSED_CODES else "failed"
            report.append({"id": rid, "status": status, "code": code})

        if not self.queue.advance(job_id, self.worker_id, "submitted", f"region:{job_id}", {"model": model}):
            logger.error("job %s: the regions ran but the job is no longer this worker's; leaving it", job_id)
            return "left"
        out: dict = {"regions": report, "feather": feather}
        asset_ids: List[str] = []
        if ran.png is not None:
            if not self.queue.advance(job_id, self.worker_id, "processing"):
                logger.warning("job %s: no longer this worker's; its result is not recorded here", job_id)
                return "left"
            asset_ids = self._store_region_result(request, ran, wire, entry, model, str(request.params.get("source_asset_id") or "").lower())
            out.update({"files": describe_files([self.out_dir / job_id / "output_0.png"]), "storage": "library", "asset_ids": asset_ids})
        done = self.queue.finish(job_id, self.worker_id, True, result=out)
        shutil.rmtree(self.out_dir / job_id, ignore_errors=True)
        status = (done or {}).get("status") if isinstance(done, dict) else None
        applied = sum(1 for r in report if r["status"] == "applied")
        return f"completed:{applied}/{len(report)}" if status in (None, "completed") else str(status)


    def _store_region_result(self, request: GenerationRequest, ran, wire: Sequence[Any], entry, model: str, source: str) -> List[str]:
        """The finished picture as ONE new library asset (module doc): written to the job folder, registered ``source='generated'`` with the
        picture it came from as its parent and the AI provenance set here, then attached to the job. Anything that goes wrong fails the job
        (full release): the person is not charged for pixels they cannot open."""
        from modules import region_edit as re_  # noqa: PLC0415

        job_id = request.job_id
        path = self.out_dir / job_id / "output_0.png"
        regions = [re_.check_region(_wire_region(r), (ran.width, ran.height), i + 1) if o.status == "applied" else None
                   for i, (r, o) in enumerate(zip(wire, ran.outcomes))]
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(ran.png)
            provenance = {**re_.provenance(ran, regions, model_id=model, source_asset_id=source or None),
                          "job_id": job_id, "provider": entry.provider}
            aid = str(uuid.uuid5(ASSET_NS, f"{job_id}:0"))
            ml.store_generated(path, asset_id=aid, org_id=request.org_id, store=self.library.store, media_root=self.library.media_root,
                               tools=self.library.tools, provenance=provenance, expect_kind="image", parent_asset_id=source or None)
            attached = self.queue.attach_assets(job_id, self.worker_id, [aid])
        except Exception as e:
            logger.warning("job %s: the region result was not stored (%s)", job_id, type(e).__name__)
            raise _Refused("result_not_stored", "the finished picture could not be stored; nothing was charged") from None
        if not attached:
            raise _Refused("result_not_stored", "the finished picture could not be attached to the job; nothing was charged")
        return [aid]

    def _failover(self, job_id: str, mode: str, refused: "_Refused", failovers: int) -> Optional[dict]:
        """A routed job whose submit failed with PROOF that no vendor task
        exists (``not_accepted`` and a FAILOVER_CODES code): the database's
        next compatible model and the params it priced, or None. Exact never
        asks; a timeout or a 5xx never asks; nothing here picks a model.
        A model whose adapter says ``failover_out = False`` (Lyria, BR-S6V-08) is never moved from. Residual: an
        ``adapter_missing`` refusal has no adapter to ask, so a worker deployed without the Lyria adapter still lets the
        database move such a job; the database only offers a sellable music model, and none but Lyria is sold today."""
        if mode not in ROUTED_MODES or failovers >= MAX_FAILOVERS or not refused.not_accepted or not refused.failover_out:
            return None
        code = "unreachable" if refused.code == "unavailable" else refused.code
        if code not in FAILOVER_CODES:
            return None
        reroute = getattr(self.queue, "reroute", None)
        if not callable(reroute):
            return None
        moved = reroute(job_id, self.worker_id, code)
        if not isinstance(moved, dict) or not isinstance(moved.get("model"), str) or not moved["model"]:
            return None
        params = moved.get("params")
        if not isinstance(params, dict):
            # Without the settings the database priced, nothing is sent.
            return None
        return {"model": moved["model"], "params": dict(params)}

    def _source_answer(self, request: GenerationRequest) -> dict:
        """The database's answer about the job's inputs (for this worker's
        job, in the job's organization), re-checked right before the call."""
        if self.media_root is None:
            raise _Refused("source_unavailable", "this worker cannot read the media library")
        read = self.queue.job_segment_source if "source_range_ms" in request.params else self.queue.job_source
        info = read(request.job_id, self.worker_id)
        if not isinstance(info, dict) or info.get("ok") is not True:
            problem = (info or {}).get("problem") if isinstance(info, dict) else None
            raise _Refused("source_unavailable", str(problem or "the source cannot be used"))
        return info

    def _source(self, request: GenerationRequest, info: Mapping[str, Any]) -> Path:
        """The job's input picture (or, for a voice tool, its recording; for a
        video tool, its video), copied into its folder. The path comes from
        the asset id alone."""
        try:
            aid = ml.canonical_id(str(info.get("asset_id") or "").lower())
        except ValueError:
            raise _Refused("source_unavailable", "the source cannot be used") from None
        if aid != str(request.params.get("source_asset_id") or "").lower():
            raise _Refused("source_unavailable", "the source cannot be used")
        if request.capability in VIDEO_SOURCE_CAPABILITIES and (
                info.get("kind") != "video" or not str(info.get("mime") or "").startswith("video/")):
            raise _Refused("source_unavailable", "the source must be a video")
        try:
            return ml.copy_source(self.media_root, aid, str(info.get("mime") or ""),
                                  list(info.get("variants") or ()), self.out_dir / request.job_id / "input",
                                  media=request.capability in MEDIA_SOURCE_CAPABILITIES)
        except ml.SourceUnavailable as e:
            raise _Refused("source_unavailable", str(e)) from None
        except OSError as e:
            raise _Refused("source_unavailable", f"the source could not be read ({type(e).__name__})") from None

    def _end_frame(self, request: GenerationRequest, info: Mapping[str, Any]) -> Path:
        """The picture an i2v ends on (0052), named by the same database
        answer as the first frame and copied by its id like it."""
        end = info.get("end_frame")
        if request.capability != "i2v" or not isinstance(end, dict):
            raise _Refused("source_unavailable", "the end frame cannot be used on this deployment yet")
        try:
            aid = ml.canonical_id(str(end.get("asset_id") or "").lower())
        except ValueError:
            raise _Refused("source_unavailable", "the end frame cannot be used") from None
        if aid != str(request.params.get("end_asset_id") or "").lower():
            raise _Refused("source_unavailable", "the end frame cannot be used")
        try:
            return ml.copy_source(self.media_root, aid, str(end.get("mime") or ""), list(end.get("variants") or ()),
                                  self.out_dir / request.job_id / "input", name="end")
        except ml.SourceUnavailable as e:
            raise _Refused("source_unavailable", f"the end frame cannot be used: {e}") from None
        except OSError as e:
            raise _Refused("source_unavailable", f"the end frame could not be read ({type(e).__name__})") from None

    def _style(self, request: GenerationRequest, adapter: CreativeAdapter, *, reserved_slots: int = 0,
               snapshot: Any = None, stored_prompt: Optional[str] = None) -> GenerationRequest:
        """The job's style kit and mentioned characters, applied to the request
        (module doc). Before 'submitting': a refusal here costs nobody anything.

        ``reserved_slots`` is how many of the model's reference pictures the
        caller sends itself beside these (a film key frame's own references,
        put in front of them): the kit and the characters get what is left,
        so the request never carries more than the model takes (the adapter
        refuses that at submit, after the film's hold).

        ``snapshot`` is a started film's pictures as they were at Start
        (migration 0264, ``creative_style.restrict``); None reads them live,
        as every Studio job does. ``stored_prompt`` is the job's prompt as
        stored, the one creative_job_style reads the @names from, when the
        request's differs (a spoken clip's request carries its lines)."""
        try:
            info = self.queue.job_style(request.job_id, self.worker_id)
        except CreativeFunctionMissing:
            # 0048 not applied: say so and release the hold now, rather than
            # leave the job to be re-claimed until its attempts run out.
            raise _Refused("style_unavailable", "style kits and characters cannot be used for generations "
                                                "on this deployment yet") from None
        if cs.kit_gone(info, request.params.get("style_kit_id"), snapshot):
            raise _Refused("style_unavailable", cs.KIT_GONE)  # a started film's kit, deleted since Start (migration 0264)
        if not isinstance(info, dict) or info.get("ok") is not True:
            problem = info.get("problem") if isinstance(info, dict) else None
            raise _Refused("style_unavailable", str(problem or "the style kit cannot be used"))
        prompt = str(request.params.get("prompt") or "")
        try:
            inputs = cs.parse_answer(info, org_id=request.org_id,
                                     kit_id=request.params.get("style_kit_id"), prompt=prompt)
            if snapshot is not None:
                inputs = cs.restrict(inputs, snapshot, prompt=prompt if stored_prompt is None else str(stored_prompt))
        except cs.StyleProblem as e:
            logger.warning("job %s: the style answer was refused (%s)", request.job_id, e)
            raise _Refused("style_unavailable", str(e)) from None
        if inputs.empty:
            return request  # only unknown @names: the prompt goes as typed
        support_of = getattr(adapter, "style_support", None)
        support = support_of(request) if callable(support_of) else cs.StyleSupport()
        picked = cs.pick_references(inputs, max(0, support.reference_slots - max(0, int(reserved_slots))))
        lost = cs.unusable(inputs, picked)
        if lost:
            one = len(lost) == 1
            raise _Refused("style_unavailable",
                           f"{' and '.join(lost)} {'has' if one else 'have'} no description and this model "
                           f"cannot use {'its' if one else 'their'} pictures; add a description or pick a "
                           "model that takes reference pictures")
        text = cs.compose_prompt(prompt, inputs, picked)
        if support.max_prompt_chars and cs.prompt_units(text) > support.max_prompt_chars:
            raise _Refused("style_unavailable",
                           f"the prompt with the style and character descriptions is longer than this model "
                           f"takes ({support.max_prompt_chars} characters); shorten the prompt or the descriptions")
        files: List[Path] = []
        if picked:
            if self.media_root is None:
                raise _Refused("style_unavailable", "this worker cannot read the reference pictures")
            dest = self.out_dir / request.job_id / "input"
            for i, (_owner, ref) in enumerate(picked):
                try:
                    files.append(ml.copy_source(self.media_root, ref.asset_id, ref.mime, list(ref.variants),
                                                dest, name=f"ref_{i}"))
                except ml.SourceUnavailable as e:
                    raise _Refused("style_unavailable", f"a reference picture cannot be used: {e}") from None
                except (OSError, ValueError) as e:
                    raise _Refused("style_unavailable",
                                   f"a reference picture could not be read ({type(e).__name__})") from None
        return replace(request, prompt=text, reference_files=tuple(files), style=cs.summary(inputs, picked))

    def _check_hold(self, job: Mapping[str, Any]) -> None:
        """The hold must be open before anything is spent (enforced), as for
        render_jobs: a browser cannot create a job without one, but a hold can
        expire between create and claim."""
        org = str(job.get("org_id") or "")
        quoted = float(job.get("quoted_credits") or 0)
        ref = job.get("credit_ref")
        if credit_rules.is_exempt(org) or quoted <= 0:
            return
        if not ref:
            if self.enforce:
                raise _Refused("no_credit_hold", "the job has no credit hold")
            return
        if self.credits is None:
            if self.enforce:
                raise _Refused("credits_unavailable", "this worker cannot check credit holds")
            return
        try:
            amount = self.credits.start(str(ref), org)
        except credit_rules.CreditsUnavailable as e:
            if self.enforce:
                raise _Refused("credits_unavailable", f"credits are unavailable ({e})") from None
            logger.warning("job %s: credits unavailable (%s); enforcement is off", job.get("id"), e)
            return
        if amount is None:
            if self.enforce:
                raise _Refused("hold_not_open", "the credit hold is not open (expired or settled)")
            return
        if self.enforce and float(amount) + 1e-9 < quoted:
            raise _Refused("hold_below_quote", "the credit hold is smaller than the quote")

    def _check_library(self, request: GenerationRequest) -> None:
        """Per job, before 'submitting' (rule 6): the output can be stored. A library that was writable at start-up can since have
        been remounted read-only or filled up, and a provider paid for an output that cannot be stored is money nobody gets back.
        The same code as a region edit's refusal: nothing was sent, nothing was charged."""
        library = self.library
        if library is None:
            raise _Refused("library_unavailable", "this worker has no writable media library; nothing was charged")
        try:
            for d in (library.media_root, self.out_dir):
                d.mkdir(parents=True, exist_ok=True)  # what store_generated and the poll would do first anyway
            writable = all(os.access(d, os.W_OK) for d in (library.media_root, self.out_dir))
            free = shutil.disk_usage(library.media_root).free
        except OSError:
            writable, free = False, 0
        if not writable:
            raise _Refused("library_unavailable", "the media library is not writable; nothing was charged")
        if free < MEDIA_MIN_FREE_BYTES.get(OUTPUT_KIND[request.capability], 0):
            raise _Refused("library_unavailable", "the media volume is too full to store the result; nothing was charged")
        # register_asset goes to the same Supabase project, with the same service key, as this queue (tools/creative_worker.py):
        # a heartbeat that answers proves the store is reachable now, without a write of its own.
        if self.queue.heartbeat(request.job_id, self.worker_id) is False:
            raise _JobLost()

    def _poll(self, request: GenerationRequest, adapter: CreativeAdapter, task_id: str, beat: _Heartbeat, call: VendorCall) -> str:
        """Poll the stored task to its end, and give the call its one cost row. A job that ends here (refused, failed, timed
        out, an unexpected error) records it here; one left with its task id stored (the database out of reach, the job no longer
        this worker's, the worker stopping) does not, because the claim that polls the same task next writes it."""
        try:
            return self._poll_task(request, adapter, task_id, beat, call)
        except (CreativeUnavailable, _JobLost):
            raise
        except Exception:
            record_unfinished_call(self.queue, adapter, request, call)
            raise

    def _poll_task(self, request: GenerationRequest, adapter: CreativeAdapter, task_id: str, beat: _Heartbeat, call: VendorCall) -> str:
        job_id = request.job_id
        job_dir = self.out_dir / job_id
        media = request.capability in MEDIA_CAPABILITIES
        output_dir = job_dir / f"delivery-{uuid.uuid4().hex}" if media else job_dir
        deadline = self.clock() + self.max_poll_seconds
        errors = 0
        while True:
            if beat.lost.is_set():
                logger.warning("job %s: no longer this worker's; stopped polling", job_id)
                return "left"
            if self.stop.is_set():
                # The task id is stored: the next claim polls it.
                self.queue.advance(job_id, self.worker_id, "requeue")
                return "requeued"
            try:
                result = adapter.poll(task_id, request, output_dir)
                errors = 0
            except Exception as e:
                code = error_code_of(e)
                errors += 1
                if code not in RETRYABLE_POLL_CODES or errors >= MAX_POLL_ERRORS:
                    raise _Refused(code, error_text_of(e)) from None
                result = ProviderPoll(PENDING)
            if result.state == SUCCEEDED:
                if media:
                    return self._store_media(request, result, beat, call, task_id, output_dir)
                return self._store_nonmedia(request, result, call)
            if result.state == FAILED:
                record_unfinished_call(self.queue, adapter, request, call, result.usage)
                raise _Refused(result.error_code if result.error_code and _CODE_RE.match(result.error_code)
                               else "provider_error", result.error or "the provider failed the task")
            if self.clock() >= deadline:
                raise _Refused("provider_timeout",
                               f"the provider did not finish within {int(self.max_poll_seconds)} s")
            self.sleep(self.poll_seconds)

    def _store_nonmedia(self, request: GenerationRequest, result: ProviderPoll, call: VendorCall) -> str:
        job_id = request.job_id
        files = [Path(f) for f in result.files]
        if not files or not all(f.is_file() and f.stat().st_size > 0 for f in files):
            # Nothing usable came back: charging for it would be charging for nothing. The call is still the vendor's
            # (a failed_call row, written by _poll).
            raise _Refused("bad_response", "the provider reported success without an output file")
        # A file came back: the vendor's own usage is this call's row, written now, before 'processing' or the storing can be
        # refused or lost. Kept for after the settling, a refused step ("left") or a job the sweep ended left a billed call with no
        # row at all; a claim that resumes the task polls again and finds this one (resumed_call).
        call.deliver(result.usage)
        record_call_cost(self.queue, job_id, result.usage, call)
        if request.capability in TEXT_CAPABILITIES:
            return self._store_text(request, files, result, call)
        if request.capability in CAPTION_CAPABILITIES:
            return self._store_captions(request, files, result, call)
        raise _Refused("capability_not_supported", "this job has no supported output type")

    def _store_media(self, request: GenerationRequest, result: ProviderPoll, beat: _Heartbeat,
                     call: VendorCall, task_id: str, output_dir: Path) -> str:
        files = [Path(f) for f in result.files]
        if not 1 <= len(files) <= MAX_MEDIA_OUTPUTS or not all(f.parent == output_dir and _complete_output(f) for f in files):
            raise _Refused("bad_response", "the provider reported success without usable output files")
        call.deliver(result.usage)
        result = replace(result, files=files)
        try:
            _save_delivery(task_id, output_dir, request, result)
        except (OSError, TypeError, ValueError) as e:
            # A warning is enough: the checkpoint only spares a reclaim a second poll. This lease still delivers the files it has,
            # and a reclaim without it polls the same stored task again (never a second submit) or finds the ids already attached.
            logger.warning("job %s: media delivery checkpoint not saved (%s)", request.job_id, type(e).__name__)
        # A file came back: the vendor's usage is this call's row, written now (0263, module doc "Cost rows"), before
        # 'processing', the storing or the settling can be refused or lost. The checkpoint notes it, so a claim that delivers
        # from the saved files writes no second row.
        self._record_delivery_cost(request.job_id, result.usage, call)
        return self._deliver_media(request, result, beat, call)

    def _attached_media(self, job: Mapping[str, Any]) -> List[str]:
        """Recover an earlier successful attachment even if its scratch files are gone."""
        ids = job.get("result_asset_ids")
        if self.library is None or not isinstance(ids, list) or not 1 <= len(ids) <= MAX_MEDIA_OUTPUTS:
            return []
        expected = [str(uuid.uuid5(ASSET_NS, f"{job['id']}:{i}")) for i in range(len(ids))]
        if not all(isinstance(aid, str) for aid in ids) or set(ids) != set(expected):
            return []
        try:
            if all(_complete_output(ml.asset_file(self.library.media_root, aid, "original")) for aid in ids):
                return expected
        except OSError:
            pass
        return []

    def _deliver_media(self, request: GenerationRequest, result: ProviderPoll, beat: _Heartbeat, call: VendorCall,
                       *, end_frame_verified: bool = False) -> str:
        job_id = request.job_id
        if beat.lost.is_set():
            raise _JobLost()
        if not self.queue.advance(job_id, self.worker_id, "processing"):
            raise _JobLost()
        try:
            described = describe_files(result.files)
            asset_ids = self._to_library(request, result.files, result.usage, result.provenance, beat,
                                         end_frame_verified=end_frame_verified)
        except OSError:
            self._record_delivery_cost(job_id, result.usage, call)
            raise _Refused("delivery_failed", "the generated media file could not be read; nothing was charged") from None
        except _Refused:
            self._record_delivery_cost(job_id, result.usage, call)
            raise
        out = {"files": described, "storage": "library", "asset_ids": asset_ids}
        if request.style:
            out["style"] = dict(request.style)
        status = self._finish_media(job_id, out, beat)
        return f"completed:{len(described)}" if status == "completed" else status

    def _record_delivery_cost(self, job_id: str, usage: Optional[ProviderUsage], call: VendorCall) -> None:
        """The call's one cost row, noted in the checkpoint: if the failure that follows cannot be recorded (the database out of
        reach), the job's files stay for the next claim, which must not write the row again."""
        if call.recorded:
            return
        record_call_cost(self.queue, job_id, usage, call)
        _mark_cost_recorded(self.out_dir / job_id)

    def _finish_media(self, job_id: str, out: dict, beat: _Heartbeat) -> str:
        if beat.lost.is_set():
            raise _JobLost()
        done = self.queue.finish(job_id, self.worker_id, True, result=out)
        status = done.get("status") if isinstance(done, dict) else None
        if status not in ("completed", "failed", "cancelled", "expired"):
            return "left"  # No settlement confirmed. Keep the files for the next claim.
        shutil.rmtree(self.out_dir / job_id, ignore_errors=True)
        return status

    def _store_text(self, request: GenerationRequest, files: Sequence[Path], result: ProviderPoll, call: VendorCall) -> str:
        """A description: the text kept on the job row (module doc). The
        provider's file is scratch; nothing goes to the library."""
        job_id = request.job_id
        try:
            raw = Path(files[0]).read_bytes()[:64 * 1024].decode("utf-8", errors="replace")
        except OSError as e:
            raise _Refused("bad_response", f"the description could not be read ({type(e).__name__})") from None
        text = clean_description(raw)
        if not text:
            raise _Refused("bad_response", "the provider returned no usable description")
        if not self.queue.advance(job_id, self.worker_id, "processing"):
            logger.warning("job %s: no longer this worker's; its description is not recorded here", job_id)
            return "left"
        lang = request.params.get("language")
        out: dict = {"text": text, "language": lang if lang in DESCRIBE_LANGUAGES else "en", "storage": "job"}
        if request.source_size:
            out["width"], out["height"] = request.source_size
        done = self.queue.finish(job_id, self.worker_id, True, result=out)
        shutil.rmtree(self.out_dir / job_id, ignore_errors=True)
        status = (done or {}).get("status") if isinstance(done, dict) else None
        return "completed:text" if status in (None, "completed") else str(status)

    def _store_captions(self, request: GenerationRequest, files: Sequence[Path], result: ProviderPoll, call: VendorCall) -> str:
        """Captions: the cleaned words kept as a caption track (module doc).
        The provider's file is scratch; nothing goes to the library."""
        import json  # noqa: PLC0415 — one call site

        job_id = request.job_id
        try:
            size = Path(files[0]).stat().st_size
            if size > CAPTIONS_MAX_BYTES:
                raise _Refused("bad_response", "the transcript is larger than a caption track may be")
            doc = json.loads(Path(files[0]).read_bytes().decode("utf-8", errors="replace"))
        except OSError as e:
            raise _Refused("bad_response", f"the transcript could not be read ({type(e).__name__})") from None
        except ValueError:
            raise _Refused("bad_response", "the transcript is not readable") from None
        if not isinstance(doc, Mapping) or not isinstance(doc.get("words"), list):
            raise _Refused("bad_response", "the transcript has no words")
        try:
            words = clean_words(doc["words"], duration_s=request.source_duration_s)
        except CaptionsError as e:
            raise _Refused(e.code if _CODE_RE.match(e.code) else "bad_response", e.message) from None
        asked = request.params.get("language")
        # The language the person named, else the one the provider detected;
        # "und" (undetermined) when neither is a language tag — never a guess.
        language = (asked if isinstance(asked, str) and asked in DESCRIBE_LANGUAGES
                    else base_language(doc.get("language"))) or "und"
        duration = max(words[-1]["e"], request.source_duration_s or 0.0)
        if not self.queue.advance(job_id, self.worker_id, "processing"):
            logger.warning("job %s: no longer this worker's; its captions are not recorded here", job_id)
            return "left"
        track = self.queue.store_caption_track(job_id, self.worker_id, language, duration, words)
        if not track:
            raise _Refused("bad_response", "the caption track could not be stored")
        out = {"track_id": track, "language": language, "words": len(words), "duration_s": round(duration, 3),
               "storage": "table"}
        done = self.queue.finish(job_id, self.worker_id, True, result=out)
        shutil.rmtree(self.out_dir / job_id, ignore_errors=True)
        status = (done or {}).get("status") if isinstance(done, dict) else None
        return "completed:captions" if status in (None, "completed") else str(status)

    def _to_library(self, request: GenerationRequest, files: Sequence[Path],
                    usage: Optional[ProviderUsage], said: Optional[Mapping[str, Any]], beat: _Heartbeat,
                    *, end_frame_verified: bool = False) -> List[str]:
        """Register every output and attach them as one result before settlement."""
        if self.library is None:
            raise _Refused("delivery_failed", "the media library is unavailable; nothing was charged")
        source = str(request.params.get("source_asset_id") or "").lower() or None
        provenance = _adapter_provenance(said)
        provenance.update({"job_id": request.job_id, "capability": request.capability, "model": request.model,
                           "rights": "generated_for_org"})
        if usage is not None and usage.provider:
            provenance["provider"] = usage.provider
        if source:
            provenance["source_asset_id"] = source
            if request.capability == "video_edit" and "source_range_ms" in request.params:
                provenance["source_range_ms"] = request.params["source_range_ms"]
        end = str(request.params.get("end_asset_id") or "").lower()
        if end and (request.end_file is not None or end_frame_verified):
            provenance["end_asset_id"] = end
        ids = [str(uuid.uuid5(ASSET_NS, f"{request.job_id}:{i}")) for i in range(len(files))]
        library = self.library
        # Every file passes the library's type checks before the first is registered: a registered output is a live library row,
        # and a refused second file must not leave the first one behind on a job whose hold is then released (BREACH-0268-1;
        # 0268's creative_end_locked also soft-deletes whatever was registered when a job ends without completing).
        for f in files:
            try:
                ml.check_generated(f, OUTPUT_KIND[request.capability])
            except ml.IngestReject as e:
                raise _Refused("delivery_failed", f"the media library refused the output ({e.reason}); nothing was charged") from None
        for f, aid in zip(files, ids):
            self._retry_delivery(request.job_id, beat, lambda: ml.store_generated(
                f, asset_id=aid, org_id=request.org_id, store=library.store,
                media_root=library.media_root, tools=library.tools, provenance=provenance,
                expect_kind=OUTPUT_KIND[request.capability],
                parent_asset_id=source if request.capability in VERSION_CAPABILITIES else None))
        if not self._retry_delivery(request.job_id, beat, lambda: self.queue.attach_assets(request.job_id, self.worker_id, ids)):
            raise _JobLost()
        return ids

    def _retry_delivery(self, job_id: str, beat: _Heartbeat, deliver: Callable[[], Any]) -> Any:
        """Retry storage against the same files and asset IDs, under this lease."""
        for attempt in range(1, MEDIA_DELIVERY_ATTEMPTS + 1):
            if beat.lost.is_set() or self.queue.heartbeat(job_id, self.worker_id) is False:
                raise _JobLost()
            try:
                return deliver()
            except ml.IngestReject as e:
                raise _Refused("delivery_failed", f"the media library refused the output ({e.reason}); nothing was charged") from None
            except Exception as e:
                logger.warning("job %s: media delivery attempt %s failed (%s)", job_id, attempt, type(e).__name__)
                if attempt < MEDIA_DELIVERY_ATTEMPTS:
                    self.sleep(self.poll_seconds)
        raise _Refused("delivery_failed", "the output could not be delivered to the media library; nothing was charged")

    def _fail(self, job_id: str, code: str, message: str, *, cleanup_media: bool = False) -> None:
        # The input copy is scratch; a failed job has no use for it.
        shutil.rmtree(self.out_dir / job_id / "input", ignore_errors=True)
        text = self.scrub(message or code)[:MAX_ERROR_CHARS]
        try:
            done = self.queue.finish(job_id, self.worker_id, False, error_code=code, error=text)
            if cleanup_media and isinstance(done, dict) and done.get("status") in ("failed", "cancelled", "expired"):
                shutil.rmtree(self.out_dir / job_id, ignore_errors=True)
        except Exception as e:
            # The heartbeat stops with this job, so the claim's stale sweep
            # ends it (and releases the hold) later.
            logger.error("job %s: could not record the failure (%s)", job_id, type(e).__name__)

    # -- the loop --------------------------------------------------------------

    def run_forever(self, *, idle_seconds: float = 5.0, once: bool = False) -> None:
        while not self.stop.is_set():
            try:
                worked = self.run_once()
            except Exception as e:
                logger.warning("claim failed (%s)", type(e).__name__)
                worked = False
            if once:
                return
            if not worked:
                self.stop.wait(idle_seconds)


def load_resolver(spec: str) -> AdapterResolver:
    """``module:function`` -> the adapter resolver. Raises ImportError /
    AttributeError / ValueError with the spec in the message (no secrets)."""
    import importlib  # noqa: PLC0415

    mod_name, sep, fn_name = (spec or "").partition(":")
    if not sep or not mod_name or not fn_name:
        raise ValueError(f"expected module:function, got {spec!r}")
    fn = getattr(importlib.import_module(mod_name), fn_name)
    if not callable(fn):
        raise ValueError(f"{spec} is not callable")
    return fn


def parse_int(env: Mapping[str, str], name: str, default: int, lo: int, hi: int) -> int:
    try:
        v = int(str(env.get(name, "") or default))
    except ValueError:
        return default
    return max(lo, min(hi, v))


