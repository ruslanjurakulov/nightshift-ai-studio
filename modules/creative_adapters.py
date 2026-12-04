"""The creative worker's adapter resolver: registry model id -> an adapter of
the capability layer, in the shape :mod:`modules.creative_worker` calls.

    NIGHTSHIFT_CREATIVE_ADAPTERS=modules.creative_adapters:resolve

The two halves were built separately: the worker knows jobs (``submit`` a
:class:`~modules.creative_worker.GenerationRequest`, ``poll`` a task id into a
job folder), the capability layer knows vendors (``CapabilityRequest``,
``ProviderTask``, ``PollResult``, ``fetch``). This module is only the seam:

* EXACT: the job's ``requested_model`` is looked up in
  ``schemas/model_registry.json`` and its own adapter is built — never another
  model's, never a fallback;
* a capability the model's adapter cannot serve (``remove_bg`` today: no
  wired vendor documents it) fails with ``capability_not_supported`` BEFORE
  any call, so the worker releases the hold — there is no fake result;
* the request is checked by the adapter and the registry entry
  (``problems``) before the paid call: a refusal is ``bad_request``, free;
* input images are the local files the worker resolved from the media
  library (``GenerationRequest.input_files``) — never a URL from a job row;
  for the voice tools (0050) that one file is a recording and goes to the
  adapter as ``input_media``, never as a picture; so is the video a video
  upscale (0052) starts from; for ``describe`` (0055) it is the one picture
  read, and the answer comes back as one text output; for ``captions``
  (0072) it is the one recording, and the answer is one JSON output (the
  words and their times) the worker cleans and stores as a caption track;
  for the picture ops (0099: expand, relight, erase) it is the one picture
  edited, and the answer is one picture;
* an i2v's end frame (0052, ``GenerationRequest.end_file``) goes as
  ``end_image`` only to a model whose registry entry has ``end_frame`` — a
  model that would drop it fails the job before any call instead of
  delivering a clip that ends somewhere else;
* a picture model that bills by quality (0060) is sent EXACTLY the tier the
  job was priced at (``params.quality``, written by the database at create
  time) and never a default of this process's own: a job without one (made
  before 0060, or priced flat by a database whose registry copy was not
  synced) fails before the call and its hold is released, because sending
  any tier would bill something the customer was not quoted;
* a picture model priced by size (0208; 0265 previews it) is likewise sent
  EXACTLY the size the job was priced at (``params.image_size``, settled by
  the database at the quote): a job with none, or with one the model does
  not list, fails before the call and its hold is released — never the
  vendor's default size, never one of ours;
* a video model priced by resolution or soundtrack (0070) is likewise sent
  EXACTLY the resolution and soundtrack the job was priced at
  (``params.resolution`` / ``params.audio``, written by the database at create
  time): this process has no default of its own, and a job of such a model
  without them fails before the call and its hold is released;
* style / character reference pictures (0048,
  ``GenerationRequest.reference_files``) follow them only for a capability
  the adapter lists in ``reference_capabilities``, and only as many as the
  registry entry's ``inputs.image_refs_max`` leaves (``style_support``);
* a submit's failure carries ``not_accepted`` (BR-L-019) only when it PROVES
  the vendor took nothing: no key, no connection opened, or an outright
  refusal (401/402/403/404/429) of the submit's first call. A timeout, a
  dropped connection or a 5xx never does — the worker never moves such a job
  to another model, because the vendor may be billing a task we never heard of;
* synchronous vendors (the image APIs) finish inside ``submit``: their
  outputs are kept in this process under a ``sync:<uuid>`` task id and
  written out by the first ``poll``. A worker that restarts in between has
  lost them; that job fails (``output_lost``) and its hold is released — the
  platform may have paid, the customer does not.

Keys stay in the adapters (worker env only); nothing here logs a prompt, a
key or a vendor body.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import uuid
from pathlib import Path
from typing import Dict, List, Mapping, Optional

from modules import model_registry
from modules.creative_style import StyleSupport
from modules.capabilities import build_adapter
from modules.capabilities.base import (
    FAILED,
    FILE_INPUT,
    MEDIA_INPUT,
    PENDING,
    QUALITY_CAPABILITIES,
    VIDEO_INPUT,
    VIDEO_VARIANT_CAPABILITIES,
    SUCCEEDED,
    AdapterError,
    CapabilityRequest,
    Output,
    PollResult,
    ProviderTask,
)
from modules.creative_worker import (
    FAILED as JOB_FAILED,
    PENDING as JOB_PENDING,
    SUCCEEDED as JOB_SUCCEEDED,
    GenerationRequest,
    ProviderPoll,
    ProviderUsage,
    vendor_percent,
    vendor_word,
)

logger = logging.getLogger(__name__)

SYNC_PREFIX = "sync:"
#: Finished synchronous outputs kept for their first poll (a few per thread).
MAX_SYNC_HELD = 64


class CreativeAdapterError(Exception):
    """A refusal the worker stores as the job's error: ``code`` + ``message``.
    ``usage``: what the vendor may have charged for a task that existed
    (the worker records it, 0037), else None."""

    def __init__(self, code: str, message: str, *, usage: Optional[ProviderUsage] = None):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.usage = usage


#: The vendor's own estimate of a created task was above what the job's price
#: covers, or it gave none we could read (or reading it failed). Each cancels
#: the task and fails the job (its hold released, nothing captured), and each
#: raises an operator alert (modules/operator_bot/alerts.py), because the fix
#: is the owner's: a price below the vendor's, a rate in the adapter that went
#: stale, or a docs change. ``_UNCANCELLED``: the DELETE failed or was not
#: confirmed, so the task may still run and bill; the owner looks in the
#: vendor's dashboard (Lens M2, #966: the alert said "Cancel sent" anyway).
E_ESTIMATE_OVER_QUOTE = "estimate_over_quote"
E_ESTIMATE_UNREADABLE = "estimate_unreadable"
E_ESTIMATE_OVER_QUOTE_UNCANCELLED = "estimate_over_quote_uncancelled"
E_ESTIMATE_UNREADABLE_UNCANCELLED = "estimate_unreadable_uncancelled"
ESTIMATE_CODES = (E_ESTIMATE_OVER_QUOTE, E_ESTIMATE_UNREADABLE, E_ESTIMATE_OVER_QUOTE_UNCANCELLED,
                  E_ESTIMATE_UNREADABLE_UNCANCELLED)
#: What the member reads (creative_jobs.error is member-readable): a fixed
#: sentence, never the vendor's figures or ours (Lens M1, #966), and nothing
#: about WHEN the task stopped, which nobody here can see. The figures go to
#: the log and to creative_job_costs.
_ESTIMATE_TEXT = {
    (E_ESTIMATE_OVER_QUOTE, True): "the provider's cost estimate was above this job's price, so it was cancelled; "
                                   "nothing was charged",
    (E_ESTIMATE_UNREADABLE, True): "the provider gave no cost estimate that could be checked against this job's "
                                   "price, so it was cancelled; nothing was charged",
    (E_ESTIMATE_OVER_QUOTE, False): "the provider's cost estimate was above this job's price, so the job was "
                                    "stopped; nothing was charged",
    (E_ESTIMATE_UNREADABLE, False): "the provider gave no cost estimate that could be checked against this job's "
                                    "price, so the job was stopped; nothing was charged",
}
#: DELETE answers that confirm the task is cancelled or gone (Runway: 204;
#: 404 already deleted, which its docs call safe to ignore).
_CANCEL_CONFIRMED = (200, 202, 204, 404)


def _estimate_number(v) -> Optional[float]:
    """An adapter's estimate as a finite positive float, else None: the seam
    does not trust each vendor adapter to have checked (CLAUDE.md #5).
    Credits are whole: a fraction is another unit, never "within" (#966
    round 2, Breach F3)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    try:
        f = float(v)
    except (OverflowError, ValueError):
        return None
    return f if 1 <= f < float("inf") and f.is_integer() else None


def _int(v) -> Optional[int]:
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and float(v).is_integer() else None


def _bool(v) -> Optional[bool]:
    return v if isinstance(v, bool) else None


def _str(v) -> Optional[str]:
    return v if isinstance(v, str) and v else None


def priced_size_problem(entry, image_size) -> Optional[str]:
    """Why a job on a model sold by picture size cannot be sent as quoted, or None. One wording for the adapter seam and
    the worker's region edit, so the two refusals never drift apart (#988 Lens). The worker's entry comes from its own
    registry file and the price from the database's spec: if they ever disagree (a sync lag), this refuses honestly
    rather than billing a size nobody quoted."""
    if getattr(entry, "variants_by", None) != "image_size":
        return None
    size = image_size if isinstance(image_size, str) and image_size else None
    if size is not None and size in entry.image_sizes:
        return None
    got = f"the {size} size" if size is not None else "no image size"
    offered = ", ".join(entry.image_sizes) or "none"
    return (f"this job carries {got} for {entry.id} (it is sold by picture size: {offered}), so it cannot be billed as "
            "quoted; nothing was charged — start it again and choose one of those sizes")


def capability_request(request: GenerationRequest) -> CapabilityRequest:
    """The job's validated params (0036/0046) in the capability layer's terms."""
    p: Mapping = request.params or {}
    # A recording (0050) or a video (0052): a file, never a picture.
    recording = request.capability in FILE_INPUT
    return CapabilityRequest(
        capability=request.capability,
        # The worker's prompt when it appended a style guide (0048), else the stored one.
        prompt=request.prompt if request.prompt is not None else str(p.get("prompt") or ""),
        negative_prompt=str(p.get("negative_prompt") or ""),
        aspect_ratio=_str(p.get("aspect_ratio")),
        resolution=_str(p.get("resolution")),
        # t2i / edit on a model priced by picture size (0208, 0265): the size quoted. Dropping it here once sent Gemini 3 Pro
        # no imageSize (Google made and billed its 1K default under a 2K or 4K price) and refused every Nano Banana job.
        image_size=_str(p.get("image_size")),
        duration_s=_int(p.get("duration_s")),
        voice_id=_str(p.get("voice_id")),
        # tts: the language the text is in, when the job names one. No SQL path stores one yet
        # (the creative quote does not take it); the film studio will, and is refused here then.
        # music: the language a song is SUNG in. No SQL path stores one yet (0036's checks refuse language on music), so every
        # music job reaches the adapter without one, and a Lyria job is then made instrumental (modules/capabilities/google_interactions.py).
        text_language=_str(p.get("language")) if request.capability in ("tts", "music") else None,
        scale=_int(p.get("factor")),
        # An opaque per-organization id for the vendors that ask for one.
        end_user=hashlib.sha256(f"nightshift-org:{request.org_id}".encode()).hexdigest()[:32],
        input_images=() if recording else tuple(str(f) for f in (*request.input_files, *request.reference_files)),
        input_media=tuple(str(f) for f in request.input_files) if recording else (),
        target_language=_str(p.get("target_language")),
        end_image=str(request.end_file) if request.end_file is not None else None,
        upscale_target=_str(p.get("target_resolution")),
        # describe (0055): the language the description is written in.
        output_language=_str(p.get("language")) if request.capability == "describe" else None,
        # captions (0072): the language spoken in the recording (absent = detected).
        spoken_language=_str(p.get("language")) if request.capability == "captions" else None,
        # t2i / edit on a model that bills by quality (0060): the tier quoted.
        quality=_str(p.get("quality")),
        # t2v / i2v on a model that prices the soundtrack apart (0070).
        audio=_bool(p.get("audio")),
        # relight (0099): the light, by name; the prompt carries it otherwise.
        look=_str(p.get("look")) if request.capability == "relight" else None,
    )


class RegistryAdapter:
    """One registry model's adapter, as the creative worker calls it."""

    def __init__(self, entry, adapter, *, sync_store: Optional[Dict[str, List[Output]]] = None,
                 lock: Optional[threading.Lock] = None):
        self.entry = entry
        self.adapter = adapter
        self._held = sync_store if sync_store is not None else _SYNC_HELD
        self._lock = lock or _SYNC_LOCK

    def _vendor_model(self, capability: str) -> str:
        return self.entry.vendor_model_for(capability)

    def style_support(self, request: GenerationRequest) -> StyleSupport:
        """How many reference pictures this model takes for the job beside its
        own inputs (0 unless the adapter declares references for the
        capability), and its longest prompt."""
        cap = request.capability
        slots = 0
        if cap in getattr(self.adapter, "reference_capabilities", ()):
            slots = max(0, self.entry.image_refs_max - len(request.input_files))
        return StyleSupport(reference_slots=slots, max_prompt_chars=self.entry.max_prompt_chars)

    @property
    def failover_out(self) -> bool:
        """False when a routed job on this model must never be moved to another (the adapter carries an output check other
        models lack: Lyria, BR-S6V-08). Adapters that say nothing may fail over as before."""
        return getattr(self.adapter, "failover_out", True) is not False

    def ready(self, request: GenerationRequest) -> None:
        """The adapter's own "can I run a job now?" (rule 6), for the worker to ask BEFORE it marks the job as submitting: Lyria
        refuses while its music check is not configured, out of reach or short of memory, because a song that cannot be checked
        could only be refused after Google made it. Raises the adapter's ``AdapterError``; an adapter without ``ready`` is ready."""
        fn = getattr(self.adapter, "ready", None)
        if callable(fn) and request.capability in self.adapter.capabilities:
            fn(capability_request(request))

    def submit(self, request: GenerationRequest) -> str:
        cap = request.capability
        if cap not in self.adapter.capabilities or cap not in self.entry.capabilities:
            raise CreativeAdapterError(
                "capability_not_supported",
                f"{self.entry.id} cannot do {cap} on this deployment; nothing was charged")
        # A reference must never reach an adapter that would drop it or read
        # it as something else (a first frame): the worker asks style_support
        # first, and this holds even if it did not.
        if request.reference_files and (
                cap not in getattr(self.adapter, "reference_capabilities", ())
                or len(request.input_files) + len(request.reference_files) > self.entry.image_refs_max):
            raise CreativeAdapterError("bad_request", f"{self.entry.id} cannot take these reference pictures")
        # The job asked for an end frame: it is sent, or nothing is.
        if request.params.get("end_asset_id") and (request.end_file is None or not self.entry.end_frame):
            raise CreativeAdapterError("bad_request", f"{self.entry.id} cannot end this clip on the chosen picture")
        req = capability_request(request)
        if self.entry.qualities and cap in QUALITY_CAPABILITIES and req.quality is None:
            # No tier was priced for this job. Sending none bills the vendor's
            # own default; sending one of ours bills a tier nobody quoted.
            raise CreativeAdapterError(
                "bad_request",
                f"this job carries no quality tier for {self.entry.id}, so it cannot be billed as quoted; "
                "nothing was charged — start it again")
        size_problem = priced_size_problem(self.entry, req.image_size) if cap in ("t2i", "edit") else None
        if size_problem:
            # The database settles the size at the quote and prices the job at it (0208): a job without one, or with one this
            # model does not list, was priced at no size it can be made at. Sending none bills the vendor's own default
            # (Gemini: 1K); sending one of ours bills a size nobody quoted. Refused before any call, so the hold is released.
            raise CreativeAdapterError("bad_request", size_problem)
        if cap in VIDEO_VARIANT_CAPABILITIES:
            # What the quote priced is what is sent (0070): the resolution and
            # the soundtrack the database wrote into the job. A priced variant
            # that is missing is never made up here — sending the vendor's (or
            # our) own setting would bill something nobody quoted.
            missing = [name for name, absent in (
                ("resolution", bool(self.entry.default_resolution) and req.resolution is None),
                ("audio setting", self.entry.priced_by_audio and req.audio is None)) if absent]
            if missing:
                raise CreativeAdapterError(
                    "bad_request",
                    f"this job carries no {' or '.join(missing)} for {self.entry.id}, so it cannot be billed as quoted; "
                    "nothing was charged — start it again")
        problems = self.adapter.problems(req, self.entry)
        if problems:
            raise CreativeAdapterError("bad_request", "; ".join(problems)[:500])
        # A vendor that answers a created task with "the most it may charge"
        # (Runway's estimatedCost) is held to the job's price: what that price
        # covers is known BEFORE anything is spent, or nothing is sent.
        estimates = callable(getattr(self.adapter, "estimated_credits", None))
        covered = self.adapter.covered_credits(req, request.quantity) if estimates else None
        if estimates and covered is None:
            raise CreativeAdapterError(
                "bad_request",
                f"this job carries no priced length for {self.entry.id}, so the provider's own estimate could not "
                "be checked against its price; nothing was charged — start it again")
        # BR-L-019: a failure proves "nothing was bought" only for the submit's
        # FIRST call to the vendor; once an earlier call went out (an upload, a
        # create), that call may have started a paid task, so no proof stands.
        self.adapter.calls_sent = 0
        try:
            task: ProviderTask = self.adapter.submit(req, self._vendor_model(cap))
        except AdapterError as e:
            if e.not_accepted and getattr(self.adapter, "calls_sent", 0) > 1:
                e.not_accepted = False
            raise
        if estimates and task.task_id:
            try:
                self._hold_to_estimate(task, request, covered)
            except CreativeAdapterError:
                raise
            except Exception as e:
                # The task exists and may be billing: ANY failure from here on
                # (Breach F3, #966: an OverflowError left a task running with
                # no DELETE and no cost row) cancels it and records the usage.
                self._give_up(task, request, covered, None, failed=type(e).__name__)
        if task.task_id:
            return str(task.task_id)
        if not task.outputs:
            raise CreativeAdapterError("bad_response", "the provider answered without a task or an output")
        key = SYNC_PREFIX + uuid.uuid4().hex
        with self._lock:
            while len(self._held) >= MAX_SYNC_HELD:
                self._held.pop(next(iter(self._held)))
            self._held[key] = list(task.outputs)
        return key

    def _hold_to_estimate(self, task: ProviderTask, request: GenerationRequest, covered: int) -> None:
        """Cancel the task and fail the job when the vendor's estimate is over
        what the price covers, or is not a number (CLAUDE.md #5: an unknown
        estimate is refused, never read as within; 0 is not a reading of a
        task). The job then ends through the worker's failure path, which
        releases the whole hold: the customer is never charged more than the
        quote, and nothing is captured."""
        estimate = _estimate_number(self.adapter.estimated_credits(task.task_id))
        if estimate is not None and estimate <= covered:
            return
        self._give_up(task, request, covered, estimate)

    def _give_up(self, task: ProviderTask, request: GenerationRequest, covered: int, estimate: Optional[float],
                 *, failed: Optional[str] = None) -> None:
        """DELETE the task, log the figures, raise the job's refusal with the
        usage. Never raises anything else: it runs because something already
        went wrong. What the vendor still bills for a cancelled task is not
        ours to assume (see the adapter's ``cancel``), so the estimate is
        recorded as a cost with no USD: unknown, never 0."""
        try:
            status = self.adapter.cancel(task.task_id)
        except Exception as e:
            logger.warning("job %s: cancelling the task raised %s", str(request.job_id)[:36], type(e).__name__)
            status = None
        try:
            frames = self.adapter.counted_frames(task.task_id) if callable(
                getattr(self.adapter, "counted_frames", None)) else None
        except Exception:
            frames = None
        confirmed = status in _CANCEL_CONFIRMED
        kind = E_ESTIMATE_UNREADABLE if estimate is None else E_ESTIMATE_OVER_QUOTE
        code = kind if confirmed else f"{kind}_uncancelled"
        said = (f"estimated {estimate:g} credits" if estimate is not None
                else f"gave no estimate we could read ({failed} while reading it)" if failed
                else "gave no estimate we could read")
        counted = f"{frames} frames counted" if isinstance(frames, int) else "frames not counted"
        cancelled = "the task was cancelled" if confirmed else "cancelling the task was not confirmed"
        # Ids, figures and closed words only: no key, no vendor body.
        logger.warning("job %s: %s %s; the price covers %s (%s); %s", str(request.job_id)[:36],
                       self.entry.provider, said, covered, counted, cancelled)
        raise CreativeAdapterError(
            code, _ESTIMATE_TEXT[(kind, confirmed)],
            usage=ProviderUsage(provider=self.entry.provider, vendor_model=task.vendor_model,
                                unit="vendor_credits_estimated", quantity=estimate, route="exact"))

    def poll(self, task_id: str, request: GenerationRequest, out_dir: Path) -> ProviderPoll:
        cap = request.capability
        if task_id.startswith(SYNC_PREFIX):
            with self._lock:
                outputs = self._held.get(task_id)
            if outputs is None:
                return ProviderPoll(JOB_FAILED, error_code="output_lost",
                                    error="the worker restarted before it stored the provider's result")
            result = PollResult(SUCCEEDED, outputs)
        else:
            result = self.adapter.poll(ProviderTask(self.adapter.key, self._vendor_model(cap), task_id))
        if result.state == PENDING:
            # The vendor's own percent and status word, passed on only once checked (a figure outside 0-100 is dropped).
            return ProviderPoll(JOB_PENDING, progress=vendor_percent(getattr(result, "progress", None)),
                                vendor_state=vendor_word(getattr(result, "vendor_state", None)))
        if result.state == FAILED:
            err = result.error or AdapterError("bad_response", "the provider failed the task without a reason")
            return ProviderPoll(JOB_FAILED, error_code=err.code, error=err.message)
        # Asked before anything is stored, so an adapter bug (a non-mapping) fails before the held outputs are dropped.
        provenance = self.provenance(request)
        # A failed download raises (retried by the worker with the same task);
        # held synchronous outputs are dropped only once they are on disk.
        files = self.adapter.fetch(result, out_dir, stem="output")
        if task_id.startswith(SYNC_PREFIX):
            with self._lock:
                self._held.pop(task_id, None)
        return ProviderPoll(JOB_SUCCEEDED, files=list(files), usage=self.usage(request, len(files)),
                            provenance=provenance)

    def provenance(self, request: GenerationRequest) -> Dict[str, object]:
        """What the adapter says every file of this job carries (Lyria: Google's SynthID watermark), for the library row. {} for an
        adapter that says nothing: a watermark is recorded only where its maker documents one, never assumed."""
        say = getattr(self.adapter, "output_provenance", None)
        if not callable(say):
            return {}
        out = say(capability_request(request), self._vendor_model(request.capability))
        if not isinstance(out, dict):
            # BR-L-208: an adapter that says something other than a mapping has a bug; hiding it would drop a watermark silently.
            raise CreativeAdapterError("bad_response", f"{self.adapter.key} stated its output provenance as {type(out).__name__}, not a mapping")
        return dict(out)

    def usage(self, request: GenerationRequest, n_files: int) -> ProviderUsage:
        """What the provider charged in its own unit (0037). USD stays None:
        the registry's prices are unconfirmed, and unknown is never 0."""
        unit = self.entry.raw.get("pricing", {}).get("unit")
        p = request.params or {}
        if request.capability in MEDIA_INPUT or request.capability in VIDEO_INPUT:
            # The recording's (or video's) seconds, as the database measured and priced them.
            qty = request.quantity if unit == "second" else None
        else:
            qty = {"second": _int(p.get("duration_s")),
                   "character": len(str(p.get("prompt") or "")),
                   "image": n_files,
                   # One call per job (a description): the provider bills its
                   # tokens, which this platform does not measure, so USD stays None.
                   "request": 1}.get(unit)
        return ProviderUsage(provider=self.entry.provider, vendor_model=self._vendor_model(request.capability),
                             unit=unit, quantity=float(qty) if qty is not None else None, route="exact")


_SYNC_HELD: Dict[str, List[Output]] = {}
_SYNC_LOCK = threading.Lock()


def resolve(model_id: str, *, env=None) -> Optional[RegistryAdapter]:
    """The adapter for ``model_id`` (registry file), or None when the file does
    not know it or holds it as registry-only — the worker then fails the job
    with ``adapter_missing``."""
    entry = model_registry.get(str(model_id or ""))
    # A registry-only entry (a capability the database does not know yet) has no row a job could have been priced or
    # held against: a job that names one did not come through create_creative_job, and it gets no adapter.
    if entry is None or entry.registry_only:
        return None
    return RegistryAdapter(entry, build_adapter(entry.adapter, env=env))
