"""Breach, PR #786 round 4 (a99ba672f): the per-refused-call unit of creative_failed_job_gate, attacked in a real database.

All PASSING (properties verified this round; a fix must keep them):
  * four refused regions + one applied, then one ordinary 'policy' job: exactly the limit (units add across kinds)
        test_region_units_and_ordinary_refusals_add_up_to_the_limit
  * a region edit whose regions were all applied, or refused before any call, adds nothing; a region job refused for
    source_too_large (no result) still counts as one        test_region_jobs_count_only_vendor_policy_regions_and_their_own_counted_code
  * one org's refused regions never reach another org's count  test_units_never_cross_organizations

Runs in the scratch database of test_sec_region_edit_run.py. Fake orgs only.
"""

import psycopg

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


def _clear(db, org):
    db.su("update public.creative_jobs set finished_at = now() - interval '2 days' where org_id = %s and status in ('failed','completed')",
          [org])


def _refusal(db, org, uid, src):
    drain(db)
    try:
        create(db, uid, org, "rimg", params(1, source=src))
        return None
    except psycopg.Error as e:
        return (e.sqlstate, str(e).splitlines()[0], e.diag.message_detail or "")


def _region_job(db, org, uid, src, statuses, codes):
    p = params(len(statuses), source=src)
    j, worker, _ = run_to_processing(db, p, org=org, uid=uid, stored="applied" in statuses)
    return finish(db, j, worker, outcomes(p, statuses, codes={p["regions"][i]["id"]: c for i, c in codes.items()}))


def _ordinary_fail(db, org, uid, src, code):
    p = params(1, source=src)
    j, worker, _ = run_to_processing(db, p, org=org, uid=uid, stored=False)
    svc(db, "select public.finish_creative_job(%s,%s,false,null,null,%s,'x')", [j["id"], worker, code])


def test_region_units_and_ordinary_refusals_add_up_to_the_limit(db):
    _clear(db, ORG_A)
    done = _region_job(db, ORG_A, UA, db.src, ["applied", "refused", "refused", "refused", "refused"],
                       {1: "policy", 2: "policy", 3: "policy", 4: "policy"})
    assert done["status"] == "completed"
    assert _refusal(db, ORG_A, UA, db.src) is None, "4 units must not pause"
    _ordinary_fail(db, ORG_A, UA, db.src, "source_too_large")
    r = _refusal(db, ORG_A, UA, db.src)
    assert r is not None and r[:2] == ("NS429", "failed_job_limit") and "failed=5" in r[2], r
    _clear(db, ORG_A)


def test_region_jobs_count_only_vendor_policy_regions_and_their_own_counted_code(db):
    _clear(db, ORG_A)
    for _ in range(3):
        _region_job(db, ORG_A, UA, db.src, ["applied"] * 3, {})
    for code in ("region_out_of_bounds", "region_too_small", "bad_request", "provider_error", "unavailable"):
        _region_job(db, ORG_A, UA, db.src, ["refused", "failed"], {0: code, 1: "bad_response"})
    assert _refusal(db, ORG_A, UA, db.src) is None
    for _ in range(4):
        _ordinary_fail(db, ORG_A, UA, db.src, "provider_error")
    assert _refusal(db, ORG_A, UA, db.src) is None
    for _ in range(5):
        _ordinary_fail(db, ORG_A, UA, db.src, "source_too_large")
    r = _refusal(db, ORG_A, UA, db.src)
    assert r is not None and r[:2] == ("NS429", "failed_job_limit"), r
    _clear(db, ORG_A)


def test_units_never_cross_organizations(db):
    _clear(db, ORG_A)
    _clear(db, ORG_B)
    _region_job(db, ORG_A, UA, db.src, ["refused"] * 5, {i: "policy" for i in range(5)})
    assert _refusal(db, ORG_A, UA, db.src) is not None
    assert _refusal(db, ORG_B, UB, db.src_b) is None
    _clear(db, ORG_A)
