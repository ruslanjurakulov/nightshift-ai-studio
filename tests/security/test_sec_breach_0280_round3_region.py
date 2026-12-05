"""Breach, PR #786 round 3 (migration 0280 after 4ca64f467): the region editor's safety refusals, attacked in a real database.

4ca64f467 counts a region edit that ended 'no_region_applied' when its result names a region the worker recorded as 'policy'.
The count still reads ONLY failed jobs, so the loop it closes has a second door: a region edit in which ONE region is applied
(the cheapest, smallest one) and the other four are refused by the vendor's safety filter. The job completes, the customer is
charged one region's share (finish_creative_job: applied/n of the hold), the vendor saw four refused calls (Gemini answers
IMAGE_SAFETY as a billed HTTP 200), and the cap counts nothing, because the job is not 'failed'.

OPEN (red until fixed; never skipped):
  * five region edits of 1 applied + 4 policy-refused regions (20 vendor safety refusals) leave the organization uncapped
        test_completed_region_edits_with_policy_refused_regions_count_toward_the_cap

PASSING (properties verified this round, kept as permanent tests):
  * another organization cannot make its refused region edits count against a victim, nor finish / write a victim's job
        test_one_orgs_refused_region_edits_never_count_against_another_org
        test_a_member_cannot_finish_or_write_a_region_job_and_so_cannot_forge_a_policy_region
  * a region job cannot be cancelled once the vendor calls began (no cancel-after-refusal escape from the count)
        test_a_region_edit_cannot_be_cancelled_once_its_vendor_calls_began
  * the worker's not-ok path keeps no result, so a 'no_region_applied' code without the database's own region report is not counted
        test_a_failed_finish_cannot_plant_a_policy_region_report

Runs in the scratch database of test_sec_region_edit_run.py (its db fixture: this module gets its own copy). Fake orgs only.
"""

import json

import psycopg
import pytest

from test_sec_creative_media_inputs import svc
from test_sec_region_edit_run import (  # noqa: F401  (db: this module's own scratch database)
    ORG_A,
    ORG_B,
    UA,
    UB,
    create,
    db,
    drain,
    finish,
    outcomes,
    params,
    run_to_processing,
)


def _create_or_refusal(db, org, uid, src):
    drain(db)
    try:
        return create(db, uid, org, "rimg", params(1, source=src))["job"], None
    except psycopg.Error as e:
        return None, (e.sqlstate, str(e).splitlines()[0], e.diag.message_detail or "")


def _clear(db, org):
    """Each test starts from an organization with no failed job in the window (the module shares one database)."""
    db.su("update public.creative_jobs set finished_at = now() - interval '2 days' where org_id = %s and status in ('failed','completed')",
          [org])


def test_completed_region_edits_with_policy_refused_regions_count_toward_the_cap(db):
    """FAILS on 0280 at 4ca64f467. creative_failed_job_gate counts `status = 'failed'` only; a region edit with one applied region
    and four the vendor's safety filter refused ends 'completed', charged 1/5 of its hold. Five such jobs: 20 vendor safety refusals,
    0 counted, the 6th accepted, without bound. Fix: in creative_failed_job_gate count a job (failed OR completed) whose
    result->'regions' holds a 'policy' region (or count the policy regions themselves), not only error_code 'no_region_applied'."""
    _clear(db, ORG_A)
    # 0280 counts each policy-refused region (one refused vendor call; the header's choice), so five completed region edits of one
    # applied and one refused region reach the limit exactly, as five refused presses would.
    jobs = []
    for _ in range(5):
        p = params(2, source=db.src)
        j, worker, _asset = run_to_processing(db, p, org=ORG_A, uid=UA, stored=True)
        rep = outcomes(p, ["applied", "refused"], codes={p["regions"][1]["id"]: "policy"})
        done = finish(db, j, worker, rep)
        assert done["status"] == "completed", done
        jobs.append(done)
    policy_regions = db.su("select count(*) from public.creative_jobs j, jsonb_array_elements(j.result -> 'regions') r "
                           "where j.id = any(%s::uuid[]) and r ->> 'code' = 'policy'", [[j["id"] for j in jobs]])[0][0]
    assert policy_regions == 5
    job, refusal = _create_or_refusal(db, ORG_A, UA, db.src)
    assert refusal is not None and refusal[:2] == ("NS429", "failed_job_limit"), (
        f"{policy_regions} vendor safety refusals in 5 completed region edits (each charged one region's share) counted nothing; "
        f"the 6th region edit was accepted ({job and job['status']})")
    _clear(db, ORG_A)


def test_one_orgs_refused_region_edits_never_count_against_another_org(db):
    """Org A's member runs five all-policy region edits in A: A is paused, B (the victim) is not; and A's member cannot create a
    region edit in B, nor point A's job at B's picture."""
    _clear(db, ORG_A)
    _clear(db, ORG_B)
    # One region edit whose five regions the vendor refused: five refused calls, which reach the limit (each region counts).
    p = params(5, source=db.src)
    j, worker, _ = run_to_processing(db, p, org=ORG_A, uid=UA, stored=False)
    done = finish(db, j, worker, outcomes(p, ["refused"] * 5, codes={r["id"]: "policy" for r in p["regions"]}))
    assert done["error_code"] == "no_region_applied"
    _, refusal_a = _create_or_refusal(db, ORG_A, UA, db.src)
    assert refusal_a is not None and refusal_a[:2] == ("NS429", "failed_job_limit"), refusal_a
    job_b, refusal_b = _create_or_refusal(db, ORG_B, UB, db.src_b)
    assert refusal_b is None and job_b["status"] == "queued", refusal_b
    # A's member creating in B, or with B's picture: refused before any job row.
    for org, src in ((ORG_B, db.src_b), (ORG_B, db.src)):
        drain(db)
        with pytest.raises(psycopg.Error):
            create(db, UA, org, "rimg", params(1, source=src))
    n_b = db.su("select count(*) from public.creative_jobs where org_id = %s and created_by = %s", [ORG_B, UA]) \
        if db.su("select 1 from information_schema.columns where table_name='creative_jobs' and column_name='created_by'") else [[0]]
    assert n_b[0][0] == 0
    _clear(db, ORG_A)


def test_a_member_cannot_finish_or_write_a_region_job_and_so_cannot_forge_a_policy_region(db):
    """The gate reads result->'regions'. Only the worker's finish_creative_job (service only) writes it, and the table has no
    member write path: a member of either org cannot plant a 'policy' region on any job."""
    drain(db)
    p = params(1, source=db.src_b)
    j = create(db, UB, ORG_B, "rimg", p)["job"]
    forged = json.dumps({"regions": [{"id": "r1", "status": "refused", "code": "policy"}]})
    for uid in (UA, UB):
        with pytest.raises(psycopg.Error):
            db.act("authenticated", uid, "select public.finish_creative_job(%s,'w',true,null,%s::jsonb)", [j["id"], forged])
        with pytest.raises(psycopg.Error):
            db.act("authenticated", uid, "update public.creative_jobs set result=%s::jsonb, status='failed', "
                                         "error_code='no_region_applied' where id=%s returning id", [forged, j["id"]])
    row = db.su("select status, result from public.creative_jobs where id = %s", [j["id"]])[0]
    assert row[0] == "queued" and row[1] in (None, {}), row
    drain(db)


def test_a_region_edit_cannot_be_cancelled_once_its_vendor_calls_began(db):
    """If a member could cancel a region edit after its first refused call, the job would end 'cancelled' (uncounted). 0231's
    cancel_creative_job refuses once submit began; the worker advances to 'submitting' before the first vendor call."""
    drain(db)
    p = params(5, source=db.src)
    j = create(db, UA, ORG_A, "rimg", p)["job"]
    claimed = svc(db, "select id from public.claim_creative_job('w-r3')")
    assert claimed and str(claimed[0][0]) == j["id"]
    assert svc(db, "select public.advance_creative_job(%s,'w-r3','submitting')", [j["id"]])[0][0]
    with pytest.raises(psycopg.Error) as e:
        db.act("authenticated", UA, "select public.cancel_creative_job(%s)", [j["id"]])
    assert "not_cancellable" in str(e.value)
    drain(db)


def test_a_failed_finish_cannot_plant_a_policy_region_report(db):
    """The not-ok finish path ignores p_result: a worker bug that ended a region job 'no_region_applied' through it leaves no
    region report, and it is not counted (a non-vendor failure never reads as the vendor's safety verdict)."""
    _clear(db, ORG_B)
    for _ in range(5):
        p = params(2, source=db.src_b)
        j, worker, _ = run_to_processing(db, p, org=ORG_B, uid=UB, stored=False)
        svc(db, "select public.finish_creative_job(%s,%s,false,null,%s::jsonb,'no_region_applied','x')",
            [j["id"], worker, json.dumps(outcomes(p, ["refused", "refused"], codes={"r1": "policy", "r2": "policy"}))])
        row = db.su("select status, error_code, result from public.creative_jobs where id=%s", [j["id"]])[0]
        assert row[0] == "failed" and row[1] == "no_region_applied" and not (row[2] or {}).get("regions"), row
    job, refusal = _create_or_refusal(db, ORG_B, UB, db.src_b)
    assert refusal is None, refusal
    _clear(db, ORG_B)
