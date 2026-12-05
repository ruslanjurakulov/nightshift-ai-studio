"""Breach, PR #978: the film worker's new write-after-'processing' window turns a DELIVERED (billed) call into a failed_call
estimate.

PR #978 moved a take's delivered cost row from "as soon as the vendor answered" to "once the job records 'processing'"
(modules/film_orchestrator.py _poll keeps call.deliver(usage); _deliver writes it after advance_job). A worker that is
killed, refused or cut off between the vendor's answer and 'processing' now leaves the call with no row and a 'submitted'
job. When a later claim resumes that job, it polls again and writes the measured row (FilmResume in
tests/test_failed_call_costs.py pins that). But when the job is instead ended first (0171 fails it as worker_lost after its
last lease, or the stale sweep), the next claim takes the ``_abandoned_call`` path: it cannot know the vendor delivered, and
writes a ``failed_call`` estimate for a call that was delivered and billed.

What breaks: owner_provider_spend (0263) then drops that call's units ("a failed call adds no units"), the operator bot labels
it "failed call; the vendor may not bill it", and the one-off (docs/sql/oneoff_duplicate_film_cost_rows.sql) can never see it.
Before #978 the measured row was already in the table at that point. CLAUDE.md #5: a measurement turned into an assumption.

This test FAILED on cc27c889f. Fixed by writing the delivered usage in _poll, right after the vendor's answer and before any step
that can be refused or lost; it stays as a permanent regression test.
"""

from __future__ import annotations

from modules import creative_worker as cw
from tests import test_failed_call_costs as tfc
from tests import test_film_orchestrator as tfo


def _delivered_then_ended(how):
    db = tfc.CostDb()
    adapters = {m: tfc.FilmAdapter(m) for m in ("img-key", "vid-clip", "tts-a")}
    real = db.advance_job
    state = {"once": True}

    def adv(job, w, step, task=None, route=None):
        if step == "processing" and state["once"]:
            state["once"] = False
            return how()
        return real(job, w, step, task, route)

    db.advance_job = adv
    try:
        tfo.Harness(db, adapters).run()
    except KeyboardInterrupt:
        pass  # exit 143 after the vendor delivered the key frame
    kf = db.take("keyframe")
    job = kf["job"]
    assert adapters["img-key"].polls >= 1 and db.jobs[job]["task"] == "task-img-key-1"
    # On cc27c889f the delivered answer had no row at this point; it is not asserted either way here, only the end state is.
    # 0171 ends the job as worker_lost after its last lease, before any claim resumes it.
    db.jobs[job]["status"] = "failed"
    db.lost, db.seg["worker"] = True, "w-dead"
    tfo.Harness(db, adapters, worker_id="w-2").run()
    return [u for j, u in db.costs if j == job]


def _assert_measured(rows):
    assert len(rows) == 1, rows
    assert rows[0].price_source != cw.FAILED_CALL_PRICE_SOURCE, (
        "a delivered, billed key frame was recorded as a failed_call estimate", rows)
    assert rows[0].quantity == 1.0


def test_a_worker_killed_after_delivery_and_then_swept_keeps_the_measured_row():
    def die():
        raise KeyboardInterrupt("killed")

    _assert_measured(_delivered_then_ended(die))


def test_a_processing_step_refused_after_delivery_and_then_swept_keeps_the_measured_row():
    _assert_measured(_delivered_then_ended(lambda: False))


def test_a_creative_job_refused_processing_after_delivery_keeps_the_measured_row(tmp_path):
    """The creative worker had the same window: _store kept the delivered usage and wrote it only after finish, so a job whose
    'processing' step was refused ("left": no longer this worker's, and the sweep ends it) had no row for a call the vendor
    delivered and billed. The row is written as the vendor answers; the refusal changes nothing about it."""
    from tests import test_creative_worker as tcw

    q = tfc.CostQueue(tcw.job())
    real = q.advance
    q.advance = lambda job_id, w, step, task_id=None, route=None: (
        False if step == "processing" else real(job_id, w, step, task_id, route))
    adapter = tfc.CreativeAdapterWithUsage(polls=["ok"])
    # A writable library, as the deployed worker has: since 0268 a worker without one refuses a media job before submitting
    # (library_unavailable), which would never reach the delivery this test is about.
    worker = cw.CreativeWorker(q, lambda model: adapter, worker_id="w1", out_dir=tmp_path / "jobs", credits=tcw.FakeCredits(),
                               enforce=True, sleep=lambda s: None, heartbeat_seconds=0,
                               library=cw.Library(tcw.FakeMediaStore(), tmp_path / "media"))
    worker.run_once()
    assert q.finished is None  # left: the job is not this worker's to settle
    assert len(q.costs) == 1, q.costs
    assert q.costs[0].price_source is None and q.costs[0].quantity == 1.0
