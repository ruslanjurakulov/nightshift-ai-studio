"""The media delivery invariant is enforced atomically where credits are captured."""

from decimal import Decimal

import pytest

from sec_db import MIGRATIONS
from test_sec_creative_media_inputs import ORG_B, UB, asset, create, db, svc  # noqa: F401 (fixture)


@pytest.mark.parametrize("delivery", ["missing", "registered", "partially_deleted", "attached"])
def test_capture_requires_all_attached_outputs_to_be_live(db, delivery):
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
    if delivery in ("attached", "partially_deleted"):
        assert svc(db, "select public.attach_creative_job_assets(%s,%s,%s::uuid[])", [jid, worker, assets]) == [(True,)]
    if delivery == "partially_deleted":
        db.act("authenticated", UB, "select public.soft_delete_asset(%s)", [assets[1]])

    def finish():
        return svc(db, "select public.finish_creative_job(%s,%s,true)", [jid, worker])[0][0]

    done = finish()
    if delivery == "attached":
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


def test_replay_keeps_settlement_service_only(db):
    sql = (MIGRATIONS / "0242_creative_delivery_settlement.sql").read_text(encoding="utf-8")
    db.su(sql)
    signature = "public.finish_creative_job(uuid,text,boolean,numeric,jsonb,text,text)"
    assert db.su("select has_function_privilege(role, %s, 'EXECUTE') from unnest(%s::text[]) role",
                 [signature, ["anon", "authenticated", "service_role"]]) == [(False,), (False,), (True,)]
