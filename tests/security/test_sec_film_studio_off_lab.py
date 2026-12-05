"""Film Studio switched off while a film is in flight (PR #1013), against the REAL migrations through the e2e lab's PostgREST stand-in.

What #1013 promises: with the organization's switch off, a take already at the vendor (task id stored) is still polled and settled
through 0171 (captured only if delivered); a take whose send began without a task id ends worker_lost and is never resent; a planned
take is never begun and is skipped at 0; the segment settles film_studio_off; the assembly is not begun. The e2e lab pins the
"delivered" case. This file pins the rest of the matrix: the vendor failing or timing out after the switch went off, the switch
toggled across several claims, two workers racing to reclaim the same segment while off, and the switch going off in the window
between film_take_job and the paid submit.
"""

from __future__ import annotations

import threading
from decimal import Decimal

import pytest

from modules import creative_worker as cw

from test_sec_film_e2e_lab import (  # noqa: F401 — fixtures reused as they are
    _age_lease, a, adapters, db, lab, settled_money_holds,
)

KEYFRAME, CLIP = Decimal(3), Decimal(20)


def _switch(lab, org, on):
    lab.d.su("select public.set_org_film_studio_enabled(%s, %s)", [org, on])


def _leave_clip_at_vendor(lab, a, worker_id="w-1", which=1):
    """Run a worker until clip number `which` (1-based, by submit order) is at the vendor with its task id stored, then stop it."""
    stop = threading.Event()
    ads = adapters()

    def pend(ad, task):
        if task.endswith(f"-{which}"):
            stop.set()
            return cw.ProviderPoll(cw.PENDING)
        return None

    ads["vid-clip"].on_poll = pend
    out = lab.worker(ads, worker_id, stop=stop).run_once()
    assert out.result == "left", out
    return ads


def _open_holds(lab, org):
    return [h for h in lab.d.holds(org) if h[2] == "open"]


# ── the vendor's answer after the switch went off ────────────────────────────

@pytest.mark.parametrize("answer", ["failed", "timeout"])
def test_a_clip_at_the_vendor_that_fails_or_times_out_after_switch_off_is_charged_zero_retried_never_and_the_hold_closes(
        lab, a, answer):
    fid, seg = lab.started(a)
    before = lab.d.account(a.org)[0]
    _leave_clip_at_vendor(lab, a)
    _age_lease(lab, seg["id"])
    _switch(lab, a.org, False)

    second = adapters()
    if answer == "failed":
        second["vid-clip"].on_poll = lambda ad, task: cw.ProviderPoll(cw.FAILED, error_code="provider_error", error="vendor 500")
        kw = {}
    else:
        second["vid-clip"].on_poll = lambda ad, task: cw.ProviderPoll(cw.PENDING)
        tick = iter(range(0, 10 ** 9, 100))
        kw = {"clock": lambda: float(next(tick)), "max_poll_seconds": 250}
    out = lab.worker(second, "w-2", **kw).run_once()

    rows = lab.take_rows(seg["id"])
    assert (out.result, out.reason) == ("settled", "film_studio_off"), (out, rows)
    assert second["vid-clip"].polls and second["vid-clip"].polls[0] == "lab-vid-clip-1"
    assert all(not ad.submits for ad in second.values()), "a paid call was made while Film Studio was off"
    clip0 = [r for r in rows if r[0] == "clip" and r[1] == 0]
    # 0171 plans the one retry (superseded + attempt 2), but the retry is never begun while off: it is skipped at 0.
    assert all(Decimal(r[4] or 0) == 0 for r in clip0), clip0
    assert not any(r[0] == "clip" and r[3] in ("running", "completed") for r in rows), rows
    assert not any(r[3] == "planned" for r in rows), rows
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == KEYFRAME
    assert _open_holds(lab, a.org) == []
    assert lab.assembled == [] and lab.d.film_row(fid) == ("paused", "film_studio_off")


# ── off -> on -> off across claims ────────────────────────────────────────────

def test_switch_toggled_off_on_off_across_claims_pays_each_take_once_and_settles_off(lab, a):
    fid, seg = lab.started(a)
    # Four claims: 0171 hands a segment out max_attempts (3) times; the lab raises the cap so the toggle, not the cap, is measured.
    lab.d.su("update public.film_segments set max_attempts = 5 where id = %s", [seg["id"]])
    before = lab.d.account(a.org)[0]
    first = _leave_clip_at_vendor(lab, a, "w-1")  # scene 1's clip is at the vendor

    # Claim 2, OFF: the stored task is only polled (still pending) and the worker is stopped; nothing is sent.
    _age_lease(lab, seg["id"])
    _switch(lab, a.org, False)
    stop2 = threading.Event()
    second = adapters()

    def pend_and_stop(ad, task):
        stop2.set()
        return cw.ProviderPoll(cw.PENDING)

    second["vid-clip"].on_poll = pend_and_stop
    out = lab.worker(second, "w-2", stop=stop2).run_once()
    assert out.result == "left", out
    assert all(not ad.submits for ad in second.values())
    assert lab.d.segment(seg["id"])[0] == "running"

    # Claim 3, ON again: clip 1 delivered from the stored task, scene 2's clip sent once and left at the vendor.
    _age_lease(lab, seg["id"])
    _switch(lab, a.org, True)
    stop3 = threading.Event()
    third = adapters()

    def pend_new(ad, task):
        if ad.submits:  # third's own submit (scene 2's clip); the stored task from claim 1 is delivered
            stop3.set()
            return cw.ProviderPoll(cw.PENDING)
        return None

    third["vid-clip"].on_poll = pend_new
    out = lab.worker(third, "w-3", stop=stop3).run_once()
    assert out.result == "left", (out, lab.take_rows(seg["id"]))
    assert len(third["vid-clip"].submits) == 1 and not third["img-key"].submits

    # Claim 4, OFF: scene 2's clip is reconciled (delivered), the narration is never voiced, nothing assembled.
    _age_lease(lab, seg["id"])
    _switch(lab, a.org, False)
    fourth = adapters()
    out = lab.worker(fourth, "w-4").run_once()
    rows = lab.take_rows(seg["id"])
    assert (out.result, out.reason) == ("settled", "film_studio_off"), (out, rows)
    assert all(not ad.submits for ad in fourth.values())
    assert len(first["vid-clip"].submits) + len(third["vid-clip"].submits) == 2  # one paid call per clip, never a second
    assert len(first["img-key"].submits) == 1
    assert [(r[0], r[1], r[3]) for r in rows] == [
        ("keyframe", 0, "completed"), ("clip", 0, "completed"), ("clip", 1, "completed"), ("narration", None, "skipped"),
    ], rows
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == KEYFRAME + 2 * CLIP
    assert lab.assembled == [] and lab.d.film_row(fid) == ("paused", "film_studio_off")
    assert lab.worker(adapters(), "w-5").run_once() is None  # nothing left to claim, nothing captured twice


# ── two workers reclaiming the same segment while off ─────────────────────────

def test_two_workers_reclaiming_the_same_segment_while_off_poll_once_and_capture_once(lab, a):
    fid, seg = lab.started(a)
    before = lab.d.account(a.org)[0]
    _leave_clip_at_vendor(lab, a)
    _age_lease(lab, seg["id"])
    _switch(lab, a.org, False)

    gate = threading.Barrier(2)
    ads = {"w-2": adapters(), "w-3": adapters()}
    outs, errs = {}, []

    def go(wid):
        try:
            w = lab.worker(ads[wid], wid)
            gate.wait(5)
            outs[wid] = w.run_once()
        except Exception as e:  # noqa: BLE001 — surfaced below
            errs.append((wid, repr(e)))

    ts = [threading.Thread(target=go, args=(w,)) for w in ads]
    [t.start() for t in ts]
    [t.join(60) for t in ts]
    assert errs == [], errs
    claimed = [o for o in outs.values() if o is not None]
    assert len(claimed) == 1, outs
    assert (claimed[0].result, claimed[0].reason) == ("settled", "film_studio_off"), (claimed, lab.take_rows(seg["id"]))
    assert sum(len(a_["vid-clip"].polls) for a_ in ads.values()) >= 1
    assert all(not ad.submits for set_ in ads.values() for ad in set_.values())
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == KEYFRAME + CLIP
    # A third claim after the settle finds nothing and captures nothing more.
    assert lab.worker(adapters(), "w-4").run_once() is None
    assert len(lab.d.ledger(a.org, "capture")) == 1


# ── the switch going off between film_take_job and the paid submit ────────────

def test_switch_off_between_take_job_and_submit_sends_nothing_to_the_vendor(lab, a):
    """film_take_job checked the switch (on) and made the job; the owner switches the org off before advance_job('submitting').
    #1013's promise is that a take that has not been sent is never sent while off; 0124's advance_creative_job is the last gate
    before the vendor."""
    fid, seg = lab.started(a)
    before = lab.d.account(a.org)[0]
    real = lab.rest.take_job
    flipped = []

    def take_job_then_off(take, worker_id):
        out = real(take, worker_id)
        if not flipped:  # the very first take (the key frame): a fresh job, nothing sent yet
            flipped.append(take)
            _switch(lab, a.org, False)
        return out

    lab.rest.take_job = take_job_then_off
    ads = adapters()
    out = lab.worker(ads, "w-1").run_once()
    rows = lab.take_rows(seg["id"])
    submits = {m: len(ad.submits) for m, ad in ads.items()}
    assert submits == {"img-key": 0, "vid-clip": 0, "tts-a": 0}, (submits, rows)
    assert (out.result, out.reason) == ("settled", "film_studio_off"), (out, rows)
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == 0
    assert _open_holds(lab, a.org) == []
    # Nothing was captured, so 0171 returns the film to draft (as a first segment that spent nothing does), naming the switch.
    assert lab.assembled == [] and lab.d.film_row(fid) == ("draft", "film_studio_off")


def _off_after_the_worker_asked(lab, a, advance):
    """The worker asked the switch (on) right before the paid call; the owner switches the org off between that read and
    advance_job('submitting'), which goes through `advance`."""
    flipped = []

    def off_then_advance(job, worker_id, step, task=None, route=None):
        if step == "submitting" and not flipped:  # the key frame's job: the worker's own re-check has already read "on"
            flipped.append(job)
            _switch(lab, a.org, False)
        return advance(job, worker_id, step, task, route)

    lab.rest.advance_job = off_then_advance
    return flipped


def _settled_off_with_nothing_sent(lab, a, fid, seg, before, ads):
    rows = lab.take_rows(seg["id"])
    submits = {m: len(ad.submits) for ad_set in ads for m, ad in ad_set.items() if ad.submits}
    assert submits == {}, (submits, rows)
    # The key frame ends with the switch's own word, never as a provider error; its retry and every later take are never begun.
    assert rows[0][:4] + rows[0][5:7] == ("keyframe", 0, 1, "superseded", "retried_not_charged", "film_studio_off"), rows
    assert not any(r[3] in ("running", "completed", "planned") for r in rows), rows
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == 0
    assert _open_holds(lab, a.org) == []
    assert lab.assembled == [] and lab.d.film_row(fid) == ("draft", "film_studio_off")


def test_switch_off_after_the_worker_asked_and_before_submitting_sends_nothing_to_the_vendor(lab, a):
    """BR-0198-01, the window #1013 left. Only the database can close it: 0287 makes advance_creative_job refuse 'submitting' for a
    film take's job while film_studio_on_for(org) is false, with film_take_job's own word (film_studio_disabled), and the worker
    reads that word and ends the take film_studio_off in the same claim: its retry unstarted, the segment settled, the hold
    returned. Without 0287 the key frame reaches the vendor."""
    fid, seg = lab.started(a)
    before = lab.d.account(a.org)[0]
    flipped = _off_after_the_worker_asked(lab, a, lab.rest.advance_job)
    ads = adapters()
    out = lab.worker(ads, "w-1").run_once()
    assert flipped, "the worker never reached advance_job('submitting')"
    assert out is not None and (out.result, out.reason) == ("settled", "film_studio_off"), (out, lab.take_rows(seg["id"]))
    assert lab.d.su("select status, submit_started_at is null, provider_task_id is null from public.creative_jobs where id = %s",
                    [flipped[0]]) == [("failed", True, True)]
    _settled_off_with_nothing_sent(lab, a, fid, seg, before, [ads])


def test_a_worker_that_reads_the_0287_refusal_as_db_unavailable_still_sends_nothing_and_the_next_claim_settles_off(lab, a):
    """A worker deployed before 0287's worker change: 'submitting' through CreativeRest, which answers any refusal as
    CreativeUnavailable. The claim is left with nothing recorded; the next claim's film_take_job refuses film_studio_disabled and
    ends the take the same way. Applying 0287 before the worker is deployed is therefore safe."""
    fid, seg = lab.started(a)
    before = lab.d.account(a.org)[0]
    real = lab.rest.advance_job
    flipped = _off_after_the_worker_asked(lab, a, lab.rest.creative.advance)
    ads = adapters()
    out = lab.worker(ads, "w-1").run_once()
    assert flipped and out is not None and (out.result, out.reason) == ("left", "db_unavailable"), out
    assert lab.d.su("select submit_started_at is null and provider_task_id is null from public.creative_jobs where id = %s",
                    [flipped[0]]) == [(True,)]

    lab.rest.advance_job = real
    _age_lease(lab, seg["id"])
    again = adapters()
    out = lab.worker(again, "w-2").run_once()
    assert (out.result, out.reason) == ("settled", "film_studio_off"), (out, lab.take_rows(seg["id"]))
    _settled_off_with_nothing_sent(lab, a, fid, seg, before, [ads, again])
