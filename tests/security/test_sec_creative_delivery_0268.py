"""The media delivery invariant is enforced atomically where credits are captured."""

from decimal import Decimal

import pytest

from sec_db import MIGRATIONS
from test_sec_creative_media_inputs import ORG_B, UB, asset, create, db, svc  # noqa: F401 (fixture)


@pytest.mark.parametrize("delivery", ["missing", "registered", "attached", "deleted_by_member_before_settlement"])
def test_capture_requires_every_output_delivered_to_the_library(db, delivery):
    """missing/registered: the result never became this job's library result, so nothing is charged and the hold is released.
    A member deleting a delivered result before the worker settles must not turn a delivered (and downloadable) result into a free
    one: that is still charged."""
    balance, reserved = db.su("select balance, reserved from public.credit_accounts where org_id = %s", [ORG_B])[0]
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "make the sky purple", "source_asset_id": db.assets["b_png"]})["job"]
    jid = job["id"]
    ref = f"cj:{jid}"
    quote = job["quoted_credits"]
    worker = "delivery-worker"
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    assert svc(db, "select public.start_credit_reservation(%s,%s)", [ref, ORG_B]) == [(quote,)]
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]

    assets = []
    if delivery != "missing":
        assets = [asset(db, ORG_B, "image", "image/png", {"job_id": jid}) for _ in range(2)]
    if delivery in ("attached", "deleted_by_member_before_settlement"):
        assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, assets]) == [(True,)]
    if delivery == "deleted_by_member_before_settlement":
        db.act("authenticated", UB, "select public.soft_delete_asset(%s)", [assets[1]])
        assert db.su("select count(*) from public.media_assets where id = %s and deleted_at is not null", [assets[1]]) == [(1,)]

    def finish():
        return svc(db, "select public.finish_creative_job(%s,%s,true)", [jid, worker])[0][0]

    done = finish()
    if delivery in ("attached", "deleted_by_member_before_settlement"):
        status, error, charge, hold_state = "completed", None, quote, "captured"
        assert set(done["result_asset_ids"]) == set(assets)
    else:
        status, error, charge, hold_state = "failed", "delivery_failed", 0, "released"
    assert (done["status"], done["error_code"], done["charged_credits"]) == (status, error, charge)
    assert finish() == done
    assert db.su("select status from public.credit_reservations where job_id = %s", [ref]) == [(hold_state,)]
    assert db.su("select balance, reserved from public.credit_accounts where org_id = %s", [ORG_B]) == [
        (balance - Decimal(str(charge)), reserved)
    ]


def test_an_asset_of_another_job_does_not_count_as_delivered(db):
    """attach_creative_job_assets refuses another job's asset; the settlement re-checks it, so a row forged past attach is still not
    a delivery of this job."""
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "make the sky purple", "source_asset_id": db.assets["b_png"]})["job"]
    jid, worker = job["id"], "delivery-worker-2"
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    assert svc(db, "select public.start_credit_reservation(%s,%s)", [f"cj:{jid}", ORG_B]) == [(job["quoted_credits"],)]
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]
    other = asset(db, ORG_B, "image", "image/png", {"job_id": "00000000-0000-0000-0000-00000000beef"})
    db.su("update public.creative_jobs set result_asset_ids = array[%s::uuid] where id = %s", [other, jid])
    done = svc(db, "select public.finish_creative_job(%s,%s,true)", [jid, worker])[0][0]
    assert (done["status"], done["error_code"], done["charged_credits"]) == ("failed", "delivery_failed", 0)
    assert db.su("select status from public.credit_reservations where job_id = %s", [f"cj:{jid}"]) == [("released",)]


def test_replay_keeps_settlement_service_only(db):
    sql = (MIGRATIONS / "0268_creative_delivery_settlement.sql").read_text(encoding="utf-8")
    db.su(sql)
    signature = "public.finish_creative_job(uuid,text,boolean,numeric,jsonb,text,text)"
    assert db.su("select has_function_privilege(role, %s, 'EXECUTE') from unnest(%s::text[]) role",
                 [signature, ["anon", "authenticated", "service_role"]]) == [(False,), (False,), (True,)]


def _body_md5(db):
    return tuple(db.su("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = any(array["
                       "'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure, "
                       "'public.creative_end_locked(uuid, text, text, text)'::regprocedure]) order by proname desc")[i][0]
                 for i in range(2))


def test_rollback_restores_0126_and_replay_restores_0268(db):
    rollback = (MIGRATIONS.parent.parent / "docs" / "sql" / "rollback_0268_creative_delivery_settlement.sql").read_text(encoding="utf-8")
    migration = (MIGRATIONS / "0268_creative_delivery_settlement.sql").read_text(encoding="utf-8")
    assert _body_md5(db) == ("d807fb8aaf183577fa02c0b2f6c9c22d", "4345b3ee2c9a01e0ae5f016783b2113a")
    try:
        db.su(rollback)
        assert _body_md5(db) == ("6af709d6345f32e8eef6e9dd64d04c44", "a22314d13f14437a65b70401364a1bbc")
        db.su(rollback)  # idempotent
    finally:
        db.su(migration)
    assert _body_md5(db) == ("d807fb8aaf183577fa02c0b2f6c9c22d", "4345b3ee2c9a01e0ae5f016783b2113a")


def test_a_release_takes_back_only_this_jobs_generated_rows(db):
    """creative_end_locked soft-deletes a released job's own generated rows, never another job's output or a member's upload."""
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "make the sky purple", "source_asset_id": db.assets["b_png"]})["job"]
    jid, worker = job["id"], "delivery-worker-3"
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    assert svc(db, "select public.start_credit_reservation(%s,%s)", [f"cj:{jid}", ORG_B]) == [(job["quoted_credits"],)]
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]
    mine = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    other_job = asset(db, ORG_B, "image", "image/png", {"job_id": "00000000-0000-0000-0000-00000000cafe"})
    svc(db, "select public.finish_creative_job(%s,%s,false,null,null,'delivery_failed','x')", [jid, worker])
    live = dict(db.su("select id::text, deleted_at is null from public.media_assets where id = any(%s::uuid[])",
                      [[mine, other_job, db.assets["b_png"]]]))
    assert live == {mine: False, other_job: True, db.assets["b_png"]: True}


def test_a_late_register_is_deleted_only_for_a_released_credit_job(db):
    """media_assets_ended_job_guard: a 'generated' row naming a credit-paid job that ended without completing is inserted already
    deleted (its files go to the purge worker); one naming a running or completed job, or no job at all, is inserted live."""
    job = create(db, UB, ORG_B, "edit", "img-edit", {"prompt": "make the sky purple", "source_asset_id": db.assets["b_png"]})["job"]
    jid, worker = job["id"], "delivery-worker-4"
    assert svc(db, "select id::text from public.claim_creative_job(%s)", [worker]) == [(jid,)]
    assert svc(db, "select public.start_credit_reservation(%s,%s)", [f"cj:{jid}", ORG_B]) == [(job["quoted_credits"],)]
    for state in ("submitting", "submitted", "processing"):
        task = f"task-{jid}" if state == "submitted" else None
        assert svc(db, "select public.advance_creative_job(%s,%s,%s,%s)", [jid, worker, state, task]) == [(True,)]
    while_running = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, [while_running]]) == [(True,)]
    assert svc(db, "select public.finish_creative_job(%s,%s,true)", [jid, worker])[0][0]["status"] == "completed"
    after_completion = asset(db, ORG_B, "image", "image/png", {"job_id": jid})
    no_job = asset(db, ORG_B, "image", "image/png", {"job_id": "not-a-uuid"})
    live = dict(db.su("select id::text, deleted_at is null from public.media_assets where id = any(%s::uuid[])",
                      [[while_running, after_completion, no_job]]))
    assert live == {while_running: True, after_completion: True, no_job: True}
