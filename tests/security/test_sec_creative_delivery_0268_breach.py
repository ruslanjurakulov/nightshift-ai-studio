"""Breach on 0268 (#1004): a paid media generation is captured only once delivered to the library.

Two directions of the same money: a member must not end up with generated media that was never paid for (the hold released while
the file is live in their library), and nobody must be charged for a delivery that is not theirs. Plus the settlement's own edges:
who may call it, and repeat / sweep / late finishes that must not settle twice.

A test that fails here is an open hole, not a flaky one: it stays failing until the fix lands.
"""

import json
import uuid
from decimal import Decimal

import psycopg
import pytest

from test_sec_creative_media_inputs import ORG_A, ORG_B, UB, asset, create, db, drain, svc  # noqa: F401 (fixture)

FINISH = "select public.finish_creative_job(%s,%s,true)"


def _running_edit(db, worker):
    """A credit-paid edit in org B, claimed, held, submitted and at 'processing': the provider has been paid."""
    _clear(db)
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "make the sky purple", "source_asset_id": db.assets["b_png"]})["job"]
    jid = job["id"]
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    assert svc(db, "select public.start_credit_reservation(%s,%s)", [f"cj:{jid}", ORG_B]) == [(job["quoted_credits"],)]
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]
    return job


def _clear(db):
    """End whatever an earlier (failed) test left running, so its hold does not count against the parallel-run limit here."""
    drain(db)
    for jid, w in db.su("select id::text, worker_id from public.creative_jobs where worker_id is not null "
                        "and status not in ('completed','failed','cancelled','expired')"):
        svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'test_drain','x')", [jid, w])


def _hold(db, jid):
    return db.su("select status from public.credit_reservations where job_id = %s", [f"cj:{jid}"])[0][0]


def _account(db):
    return db.su("select balance, reserved from public.credit_accounts where org_id = %s", [ORG_B])[0]


def _member_sees_live(db, aid):
    """What the workspace's own library shows the member (RLS as the member, live rows): the file they can open and download."""
    return db.act("authenticated", UB, "select count(*) from public.media_assets where id = %s and deleted_at is null",
                  [aid])[0][0] == 1


# ── (3) the settlement is the worker's alone ─────────────────────────────────

FORGED = [
    ("anon", None, {"role": "anon"}),
    ("authenticated", UB, {"role": "authenticated", "sub": UB}),
    # A browser that forges the service role into its claims is still the authenticated database role.
    ("authenticated", UB, {"role": "service_role", "sub": UB}),
]


@pytest.mark.parametrize("role,uid,claims", FORGED, ids=["anon", "member", "member_forging_service_claim"])
@pytest.mark.parametrize("call", ["finish_ok", "finish_fail", "attach"])
def test_no_browser_settles_or_attaches(db, role, uid, claims, call):
    job = _running_edit(db, f"w-browser-{call}-{role}-{claims['role']}")
    jid = job["id"]
    worker = f"w-browser-{call}-{role}-{claims['role']}"
    mine = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    q = {"finish_ok": ("select public.finish_creative_job(%s,%s,true)", [jid, worker]),
         "finish_fail": ("select public.finish_creative_job(%s,%s,false,null,null,'delivery_failed','x')", [jid, worker]),
         "attach": ("select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [mine]])}[call]
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        c.execute(f"set local role {role}")
        with pytest.raises(psycopg.Error) as e:
            c.execute(*q)
        c.rollback()
    assert e.value.sqlstate == "42501"
    assert _hold(db, jid) == "open"
    assert db.su("select status, result_asset_ids from public.creative_jobs where id = %s", [jid]) == [("processing", [])]
    svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'test_drain','x')", [jid, worker])


# ── (1) a member's library actions before settlement do not make a delivered result free ──

def test_member_deletes_purges_and_moves_every_output_before_settlement_and_is_still_charged(db):
    """Delete, purge (the platform's purge worker after the member's delete) and move to a folder are the browser's reach over a
    library row. None of them changes org, source or the job link that 0268 counts, so a delivered result stays charged."""
    worker = "w-member-tamper"
    _clear(db)
    balance, reserved = _account(db)
    job = _running_edit(db, worker)
    jid = job["id"]
    outs = [asset(db, ORG_B, "image", "image/png", {"job_id": jid}) for _ in range(3)]
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, outs]) == [(True,)]
    db.act("authenticated", UB, "select public.soft_delete_asset(%s)", [outs[0]])
    db.act("authenticated", UB, "select public.soft_delete_asset(%s)", [outs[1]])
    assert svc(db, "select public.mark_asset_purged(%s)", [outs[1]]) == [(True,)]
    folder = db.act("authenticated", UB, "select public.save_media_folder(%s, null, 'loot')", [ORG_B])[0][0]
    db.act("authenticated", UB, "select public.move_media_assets(%s,%s,%s::uuid[])", [ORG_B, folder, [outs[2]]])
    done = svc(db, FINISH, [jid, worker])[0][0]
    assert (done["status"], done["error_code"], done["charged_credits"]) == ("completed", None, job["quoted_credits"])
    assert _hold(db, jid) == "captured"
    assert _account(db) == (balance - Decimal(str(job["quoted_credits"])), reserved)


# ── (2) nobody is charged for another workspace's media, nor delivered with it ──

def test_another_workspaces_asset_carrying_this_jobs_link_is_neither_attachable_nor_counted(db):
    """An asset of org A whose provenance names org B's job (as if forged): attach refuses it, and a row forced past attach
    still does not count, so org B's job is released, not charged for org A's file."""
    worker = "w-foreign"
    job = _running_edit(db, worker)
    jid = job["id"]
    foreign = asset(db, ORG_A, "image", "image/png", {"job_id": jid})
    with pytest.raises(psycopg.Error) as e:
        svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [foreign]])
    assert e.value.sqlstate == "42501"
    mine = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    db.su("update public.creative_jobs set result_asset_ids = array[%s::uuid, %s::uuid] where id = %s", [mine, foreign, jid])
    done = svc(db, FINISH, [jid, worker])[0][0]
    assert (done["status"], done["error_code"], done["charged_credits"]) == ("failed", "delivery_failed", 0)
    assert _hold(db, jid) == "released"


def test_an_uploaded_file_naming_the_job_is_not_a_delivery(db):
    """source must be 'generated': a member's upload whose provenance names the job (an upload's provenance is not the worker's
    word) does not complete it."""
    worker = "w-upload-link"
    job = _running_edit(db, worker)
    jid = job["id"]
    aid = str(uuid.uuid4())
    db.su("insert into public.media_assets (id, org_id, kind, storage, bytes, mime, sha256, source, provenance) "
          "values (%s, %s, 'image', 'local', 10, 'image/png', %s, 'upload', %s::jsonb)",
          [aid, ORG_B, uuid.uuid4().hex * 2, json.dumps({"job_id": jid})])
    db.su("update public.creative_jobs set result_asset_ids = array[%s::uuid] where id = %s", [aid, jid])
    done = svc(db, FINISH, [jid, worker])[0][0]
    assert (done["status"], done["error_code"], done["charged_credits"]) == ("failed", "delivery_failed", 0)


# ── (4) one settlement, however the finishes and sweeps arrive ──────────────

def test_repeat_finish_fail_and_stale_sweep_after_capture_do_not_settle_again(db):
    worker = "w-repeat"
    job = _running_edit(db, worker)
    jid = job["id"]
    out = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [out]]) == [(True,)]
    done = svc(db, FINISH, [jid, worker])[0][0]
    assert done["status"] == "completed"
    after = _account(db)
    assert svc(db, FINISH, [jid, worker])[0][0] == done
    assert svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'delivery_failed','late')", [jid, worker])[0][0] == done
    svc(db, "select id from public.claim_creative_job('sweeper', interval '0 seconds')")
    drain(db)
    assert _hold(db, jid) == "captured"
    assert _account(db) == after
    assert db.su("select count(*) from public.credit_transactions where job_id = %s and kind = 'capture'", [f"cj:{jid}"]) == [(1,)]


def test_a_swept_worker_cannot_finish_and_the_next_claim_settles_once(db):
    """Reclaim + checkpoint: the stale sweep re-queues a job whose worker went quiet after attaching; the old worker's late finish
    is refused, the next claim re-attaches the same ids from its checkpoint and captures once."""
    worker = "w-old"
    job = _running_edit(db, worker)
    jid = job["id"]
    out = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [out]]) == [(True,)]
    db.su("update public.creative_jobs set heartbeat_at = now() - interval '1 hour' where id = %s", [jid])
    assert svc(db, "select id::text from public.claim_creative_job('w-new')") == [(jid,)]
    with pytest.raises(psycopg.Error) as e:
        svc(db, FINISH, [jid, worker])
    assert e.value.sqlstate == "42501"
    assert svc(db, "select public.advance_creative_job(%s,%s,'processing',null)", [jid, "w-new"]) == [(True,)]
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, "w-new", [out]]) == [(True,)]
    done = svc(db, FINISH, [jid, "w-new"])[0][0]
    assert (done["status"], done["charged_credits"]) == ("completed", job["quoted_credits"])
    assert db.su("select count(*) from public.credit_transactions where job_id = %s and kind = 'capture'", [f"cj:{jid}"]) == [(1,)]


def test_a_member_cannot_cancel_a_job_the_provider_is_working_on(db):
    """cancel racing finish: once submitted, a member's cancel is refused, so it cannot release the hold under the worker."""
    worker = "w-cancel"
    job = _running_edit(db, worker)
    jid = job["id"]
    with pytest.raises(psycopg.Error):
        db.act("authenticated", UB, "select public.cancel_creative_job(%s)", [jid])
    assert _hold(db, jid) == "open"
    svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'test_drain','x')", [jid, worker])


# ── (1)/(5) OPEN: released in full while an output is live in the library ────

def _end(db, jid, worker, how):
    if how == "worker_reports_delivery_failed":
        # modules/creative_worker.py _to_library: output 0 registered, output 1 refused (IngestReject) or the register / attach
        # retries ran out -> _Refused('delivery_failed') -> _fail -> finish(ok=false). Output 0 is never taken back.
        svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'delivery_failed','the media library refused the output')",
            [jid, worker])
    elif how == "stale_sweep_on_last_attempt":
        # The worker registered output 0 and then lost its lease on the job's last attempt: the sweep fails it 'worker_lost'.
        db.su("update public.creative_jobs set attempts = max_attempts, heartbeat_at = now() - interval '1 hour' where id = %s", [jid])
        svc(db, "select id from public.claim_creative_job('sweeper')")
        drain(db)
    elif how == "older_worker_reports_success_without_attach":
        svc(db, FINISH, [jid, worker])
    else:
        raise AssertionError(how)


@pytest.mark.parametrize("how", ["worker_reports_delivery_failed", "stale_sweep_on_last_attempt",
                                 "older_worker_reports_success_without_attach"])
def test_a_job_released_in_full_leaves_no_generated_output_live_in_the_members_library(db, how):
    """BREACH-0268-1. 0268's header: 'Only a result that never reached the library is released.' The worker registers each output
    (register_asset: a live, member-visible library row) BEFORE it attaches them, and a register is never taken back. When output 1
    is refused, or the job is lost/settled before attach, the job ends failed with the WHOLE hold released while output 0 stays in
    the member's library to open and download: paid provider media for free. Before #1004 the same failure captured the hold.

    Fix (either side of the money, never both): a release of a credit-paid media job must also soft-delete its generated rows
    (provenance job_id = the job, source 'generated', same org) in the same transaction, or a registered output must be charged."""
    worker = f"w-partial-{how}"
    _clear(db)
    balance, reserved = _account(db)
    job = _running_edit(db, worker)
    jid = job["id"]
    output0 = asset(db, ORG_B, "image", "image/png", {"job_id": jid})  # store_generated -> register_asset, as the worker does
    assert _member_sees_live(db, output0)
    _end(db, jid, worker, how)
    status, charged = db.su("select status, charged_credits from public.creative_jobs where id = %s", [jid])[0]
    assert (status, charged, _hold(db, jid)) == ("failed", 0, "released")
    assert _account(db) == (balance, reserved)
    # The hold went back in full: the output must not still be the member's.
    assert not _member_sees_live(db, output0), (
        "BREACH-0268-1: the job was released in full (nothing charged) yet its generated output is live in the member's library")


# ── re-attack of 72cf23d62: what 0268's creative_end_locked soft-delete may and may not touch ──

def _complete_with_output(db, worker):
    """A credit-paid edit run to completion with one attached generated output: a delivered, charged library file."""
    job = _running_edit(db, worker)
    jid = job["id"]
    out = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [out]]) == [(True,)]
    assert svc(db, FINISH, [jid, worker])[0][0]["status"] == "completed"
    return jid, out


@pytest.mark.parametrize("how", ["worker_reports_delivery_failed", "stale_sweep_on_last_attempt",
                                 "older_worker_reports_success_without_attach"])
def test_a_failed_edit_never_takes_back_its_source_or_any_other_row_of_the_workspace(db, how):
    """The soft-delete keys on provenance job_id = THIS job. The edit's source is a paid output of an earlier completed job (its
    provenance names that job), beside a member upload naming this job, another job's output, and a pipeline row naming it: a
    failed edit must leave every one of them live. Destroying a customer's source file on a failed job would be the regression."""
    _clear(db)
    _, earlier_out = _complete_with_output(db, f"w-src-earlier-{how}")
    worker = f"w-src-{how}"
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "purple sky", "source_asset_id": earlier_out})["job"]
    jid = job["id"]
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    svc(db, "select public.start_credit_reservation(%s,%s)", [f"cj:{jid}", ORG_B])
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]
    upload = str(uuid.uuid4())
    db.su("insert into public.media_assets (id, org_id, kind, storage, bytes, mime, sha256, source, provenance) "
          "values (%s, %s, 'image', 'local', 10, 'image/png', %s, 'upload', %s::jsonb)",
          [upload, ORG_B, uuid.uuid4().hex * 2, json.dumps({"job_id": jid})])
    pipeline = asset(db, ORG_B, "image", "image/png", {"job_id": "x"})
    db.su("update public.media_assets set source = 'pipeline', provenance = %s::jsonb where id = %s",
          [json.dumps({"job_id": jid}), pipeline])
    in_a = asset(db, ORG_A, "image", "image/png", {"job_id": jid})
    mine = asset(db, ORG_B, "image", "image/png", {"job_id": jid, "source_asset_id": earlier_out})
    _end(db, jid, worker, how)
    assert not _member_sees_live(db, mine)
    for keep in (earlier_out, upload, pipeline, db.assets["b_png"]):
        assert _member_sees_live(db, keep), f"a failed edit soft-deleted {keep}, which is not its own generated output"
    assert db.su("select deleted_at is null from public.media_assets where id = %s", [in_a]) == [(True,)]


def test_no_late_end_path_takes_back_a_completed_jobs_output(db):
    """Captured is final: a repeat finish(false), a stale sweep with the job aged and at its last attempt, expiry and a member
    cancel after completion reach creative_end_locked only to return on the terminal status; the output stays live."""
    _clear(db)
    jid, out = _complete_with_output(db, "w-late-end")
    svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'delivery_failed','late')", [jid, "w-late-end"])
    db.su("update public.creative_jobs set attempts = max_attempts, heartbeat_at = now() - interval '1 hour', "
          "expires_at = now() - interval '1 hour' where id = %s", [jid])
    svc(db, "select id from public.claim_creative_job('sweeper', interval '0 seconds')")
    drain(db)
    db.act("authenticated", UB, "select public.cancel_creative_job(%s)", [jid])
    assert db.su("select status from public.creative_jobs where id = %s", [jid]) == [("completed",)]
    assert _hold(db, jid) == "captured"
    assert _member_sees_live(db, out)


def test_an_output_registered_after_the_job_was_released_is_not_live(db):
    """BREACH-0268-2 (OPEN). The take-back runs once, inside creative_end_locked; register_asset never asks whether the job it is
    registering for is still running. _retry_delivery checks the lease and THEN calls store_generated (copy, hash, derived variants,
    register_asset): a sweep that ends the job inside that window (last attempt, worker quiet past p_stale_after) soft-deletes what
    was there, and the store finishing a moment later inserts a NEW live row (the uuid5 id was not registered yet, e.g. output 1 of
    2). attach_assets then refuses, the worker treats it as _JobLost ('left', nothing cleaned up), and nobody claims the ended job
    again: the hold is released in full and that output is live in the member's library. Fix sketch: register_asset (or a BEFORE INSERT trigger on media_assets) refuses, or inserts
    already deleted, a 'generated' row whose provenance job_id names a credit-paid creative job that ended without completing."""
    worker, how = "w-late-reg", "stale_sweep_on_last_attempt"
    _clear(db)
    balance, reserved = _account(db)
    job = _running_edit(db, worker)
    jid = job["id"]
    output0 = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    _end(db, jid, worker, how)
    assert not _member_sees_live(db, output0)
    assert (_hold(db, jid), _account(db)) == ("released", (balance, reserved))
    output1 = None
    try:
        output1 = asset(db, ORG_B, "image", "image/png", {"job_id": jid})  # the store that was already in flight
    except psycopg.Error:
        pass  # refusing the late register is a fix
    assert output1 is None or not _member_sees_live(db, output1), (
        "BREACH-0268-2: an output registered after its job was released in full is live in the member's library")
