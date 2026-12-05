"""Breach, PR #786 round 2 (migration 0280, the failed-job cap): the region editor's refusals, attacked in a real database.

0280's EVIDENCE is a loop: a vendor that generates and then refuses for safety may bill us, the customer pays nothing for a failed
job, so an account can repeat it without bound. Round 2 narrowed the count to error_code in ('policy', 'source_too_large').

A region edit (0126) makes ONE vendor call per region, up to five (modules/region_edit.py MAX_REGIONS), through image.openai or
image.gemini. A region the vendor refuses for safety is reported by the worker as {"status": "refused", "code": "policy"}
(creative_worker REGION_REFUSED_CODES). When no region is applied, finish_creative_job ends the job 'failed' with error_code
'no_region_applied' and releases the whole hold: the customer pays nothing, the vendor saw five refused calls, and the cap counts
nothing, because the job's own code is not 'policy'.

OPEN (red until fixed; never skipped):
  * five region edits whose every region the vendor's safety filter refused leave the organization uncapped: the same loop 0280
    closes for an ordinary job, five vendor calls per job instead of one
                                          test_region_edits_refused_by_the_vendors_safety_filter_count_toward_the_cap

PASSING (what a fix must keep):
  * a region edit whose regions were refused BEFORE any call (out of the picture, too small) costs nobody anything and is not
    counted                               test_region_edits_refused_before_any_call_do_not_count

Runs in the scratch database of test_sec_region_edit_run.py (its db fixture: this module gets its own copy). Fake orgs only.
"""

import psycopg
import pytest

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


def _all_refused(db, org, uid, src, code, n_regions=5):
    """A region edit the worker ran and reported with every region refused under `code`; returns the finished job."""
    p = params(n_regions, source=src)
    j, worker, _asset = run_to_processing(db, p, org=org, uid=uid, stored=False)
    report = outcomes(p, ["refused"] * n_regions, codes={r["id"]: code for r in p["regions"]})
    done = finish(db, j, worker, report)
    assert done["status"] == "failed" and done["error_code"] == "no_region_applied", done
    return done


def _create_or_refusal(db, org, uid, src):
    drain(db)
    try:
        return create(db, uid, org, "rimg", params(1, source=src))["job"], None
    except psycopg.Error as e:
        return None, (e.sqlstate, str(e).splitlines()[0], e.diag.message_detail or "")


def test_region_edits_refused_by_the_vendors_safety_filter_count_toward_the_cap(db):
    """FAILS on 0280 round 2. Five region edits, five regions each, every region refused by the vendor's safety filter: 25 vendor
    calls the platform may be billed for (Gemini answers a safety block as HTTP 200), 0 credits charged, 0 counted refusals. The
    sixth create is accepted. Fix: count a failed region edit whose result names a 'policy' region (for example
    error_code = 'no_region_applied' and result->'regions' @> '[{"code":"policy"}]'), or count each policy-refused region, in
    creative_failed_job_gate; a region refused before any call (test below) must stay uncounted."""
    # 0280 counts each policy-refused region (one refused vendor call; round 3's choice), so ONE such region edit of five regions
    # already reaches the limit.
    jobs = [_all_refused(db, ORG_A, UA, db.src, "policy")]
    # The evidence the database already holds: every region of the job names the vendor's safety refusal.
    rows = db.su("select count(*) from public.creative_jobs j, jsonb_array_elements(j.result -> 'regions') r "
                 "where j.id = any(%s::uuid[]) and r ->> 'code' = 'policy'", [[j["id"] for j in jobs]])
    assert rows[0][0] == 5
    counted = db.su("select count(*) from public.creative_jobs where org_id = %s and status = 'failed' and payer = 'credits' "
                    "and error_code = any (public.creative_failed_job_codes()) and finished_at > now() - interval '24 hours'",
                    [ORG_A])[0][0]
    job, refusal = _create_or_refusal(db, ORG_A, UA, db.src)
    assert refusal is not None and refusal[:2] == ("NS429", "failed_job_limit"), (
        f"25 safety refusals in 5 region edits counted {counted} toward the cap; the 6th region edit was accepted "
        f"({job and job['status']}) and can make 5 more vendor calls")


def test_region_edits_refused_before_any_call_do_not_count(db):
    """A region out of the picture or too small is judged by the worker before any model is asked (region_edit.run_job_regions):
    nothing is spent anywhere, and it must not pause the organization."""
    for code in ("region_out_of_bounds", "region_too_small", "region_invalid", "region_out_of_bounds", "region_too_small"):
        _all_refused(db, ORG_B, UB, db.src_b, code)
    job, refusal = _create_or_refusal(db, ORG_B, UB, db.src_b)
    assert refusal is None and job["status"] == "queued", refusal
