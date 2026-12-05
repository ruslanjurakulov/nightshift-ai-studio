"""Probe, PR #786 round 2 (migration 0280, the failed-job cap): the edges the round's own tests leave open, in a real database.

What would break, and which test says so:
  * uncounted refusals interleaved with counted ones shift the count or the retry_at the gate names (the (n - limit + 1)-th
    OLDEST COUNTED refusal, never an older uncounted one)                     test_mixed_*
  * a retry_at that falls exactly on a whole minute is named one minute late by the API sentence, or rounded up a second
                                                                             test_a_retry_at_exactly_on_the_minute_*
  * the sentence's minute and the detail's second disagree for some second   test_the_api_sentence_rounds_every_second_up_to_its_minute
  * the operator's credits-exempt organization is paused by source_too_large, or its workflow start is refused, or a waiting
    step there waits under the cap                                           test_the_exempt_organization_*
  * a waiting workflow step resumes before the count is BELOW the limit, or does not resume once it is (one refusal leaving the
    window is not enough when 6 are counted)                                 test_a_waiting_step_resumes_only_when_enough_refusals_leave

Runs in the scratch database of test_sec_workflows.py (its db fixture: this module gets its own copy). Lab database only, fake
organizations.
"""

import json
import re
import uuid
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from test_sec_failed_job_cap import (  # noqa: F401  helpers only, no tests
    DEFAULT_ORG,
    api_create,
    api_org,
    counted_finish_times,
    fail,
    footprint,
    press,
    refused,
    utc,
)
from test_sec_workflows import STEP_IMG, UADMIN, VALUES, db, flow, start_ok  # noqa: F401  (db: this module's own scratch database)


@pytest.fixture(scope="module", autouse=True)
def _many_runs_at_once(db):
    db.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")


def failed_rows(db, org):
    """Every failed job of the org, oldest first: (id, error_code, finished_at)."""
    return db.su("select id::text, error_code, finished_at from public.creative_jobs where org_id = %s and status = 'failed' "
                 "order by finished_at, id", [org])


def place(db, org, offsets_h):
    """Put the org's failed jobs (oldest first) at now() - offsets_h[i] hours, so the order is fixed, not the insert's."""
    rows = failed_rows(db, org)
    assert len(rows) == len(offsets_h)
    for (jid, _c, _f), h in zip(rows, offsets_h):
        db.su("update public.creative_jobs set finished_at = date_trunc('second', now()) - make_interval(secs => %s) "
              "where id = %s", [h * 3600, jid])


# ── 4, 5 and 6 counted refusals among uncounted ones ────────────────────────

UNCOUNTED_MIX = ["bad_request", "invalid_params", "provider_error", "source_unavailable", "unavailable", "provider_timeout"]


def test_mixed_four_counted_among_many_uncounted_still_start_a_job(db):
    o = db.new_org()
    codes = ["bad_request", "policy", "invalid_params", "source_too_large", "provider_error", "policy", "source_unavailable",
             "policy", "unavailable", "provider_timeout"]
    for c in codes:
        fail(db, o, 1, code=c)
    assert len(counted_finish_times(db, o.org)) == 4
    assert press(db, o)["job"]["status"] == "queued", "4 counted + 6 uncounted refusals paused the organization"


def test_mixed_five_counted_names_the_oldest_counted_not_an_older_uncounted(db):
    o = db.new_org()
    # Oldest first: two uncounted, then counted and uncounted interleaved. The oldest uncounted rows are the earliest in the
    # window: an OFFSET over all failed jobs (not only the counted ones) would name one of them.
    codes = ["bad_request", "invalid_params", "policy", "provider_error", "source_too_large", "policy", "bad_request",
             "policy", "source_too_large"]
    for c in codes:
        fail(db, o, 1, code=c)
    place(db, o.org, [23, 22.5, 22, 21, 20, 19, 18, 17, 16])
    times = counted_finish_times(db, o.org)
    assert len(times) == 5
    n, retry_at = refused(lambda: press(db, o))
    assert n == 5
    assert retry_at == utc(times[0]), (retry_at, times)
    oldest_any = failed_rows(db, o.org)[0][2]
    assert retry_at != utc(oldest_any), "the oldest failure is a bad_request: it never counted, so its leaving frees nothing"


def test_mixed_six_counted_names_the_second_oldest_counted(db):
    o = db.new_org()
    # 4 counted, then two jobs accepted at 4 (both in flight), each later refused: 6 counted, with uncounted between them.
    for c in ["policy", "bad_request", "source_too_large", "provider_error", "policy", "invalid_params", "policy"]:
        fail(db, o, 1, code=c)
    a, b = press(db, o)["job"]["id"], press(db, o)["job"]["id"]
    db.worker(a, ok=False, code="source_too_large")
    db.worker(b, ok=False, code="policy")
    assert len(failed_rows(db, o.org)) == 9
    place(db, o.org, [23, 22, 21, 20, 19, 18, 17, 16, 15])
    times = counted_finish_times(db, o.org)
    assert len(times) == 6
    n, retry_at = refused(lambda: press(db, o))
    assert n == 6
    assert retry_at == utc(times[1]), (retry_at, times)
    # The oldest COUNTED refusal leaves: 5 still counted, now the new oldest names the time.
    db.su("update public.creative_jobs set finished_at = now() - interval '25 hours' where id = (select id from "
          "public.creative_jobs where org_id = %s and status = 'failed' and error_code = any (public.creative_failed_job_codes()) "
          "order by finished_at, id limit 1)", [o.org])
    times = counted_finish_times(db, o.org)
    n, retry_at = refused(lambda: press(db, o))
    assert (n, retry_at) == (5, utc(times[0]))
    # The uncounted rows leaving the window change nothing.
    db.su("update public.creative_jobs set finished_at = now() - interval '25 hours' where org_id = %s and status = 'failed' "
          "and not (error_code = any (public.creative_failed_job_codes()))", [o.org])
    assert refused(lambda: press(db, o)) == (5, utc(times[0]))
    # One more counted leaves: 4, a job starts.
    db.su("update public.creative_jobs set finished_at = now() - interval '25 hours' where id = (select id from "
          "public.creative_jobs where org_id = %s and status = 'failed' and finished_at > now() - interval '24 hours' "
          "order by finished_at, id limit 1)", [o.org])
    before = footprint(db, o.org)
    assert press(db, o)["job"]["status"] == "queued"
    assert footprint(db, o.org) != before


# ── retry_at exactly on the minute ──────────────────────────────────────────

def _five_counted_freeing_at(db, o, frees_sql):
    """Five counted refusals, the oldest leaving the window exactly at `frees_sql` (an SQL timestamptz expression)."""
    fail(db, o, 5, code="policy")
    rows = failed_rows(db, o.org)
    db.su(f"update public.creative_jobs set finished_at = ({frees_sql}) - interval '24 hours' where id = %s", [rows[0][0]])
    for i, (jid, _c, _f) in enumerate(rows[1:], start=1):
        db.su("update public.creative_jobs set finished_at = now() - make_interval(hours => %s) where id = %s", [10 - i, jid])
    return db.su(f"select to_char(({frees_sql}) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')")[0][0]


def test_a_retry_at_exactly_on_the_minute_is_named_as_that_minute(db):
    o = api_org(db)
    exact = _five_counted_freeing_at(db, o, "date_trunc('minute', now()) + interval '2 hours'")
    assert exact.endswith(":00Z")
    n, retry_at = refused(lambda: press(db, o))
    assert (n, retry_at) == (5, exact), "a whole-second retry_at is not rounded up a second"
    out = api_create(db, o, f"minute-{uuid.uuid4()}")
    assert out["status"] == 429 and out["error"]["retry_at"] == exact, out
    minute = exact[:10] + " " + exact[11:16]
    assert f"Try again after {minute} UTC" in out["error"]["message"], out["error"]["message"]


def test_a_retry_at_a_microsecond_past_the_minute_is_named_as_the_next_minute(db):
    o = api_org(db)
    whole = _five_counted_freeing_at(db, o, "date_trunc('minute', now()) + interval '2 hours' + interval '1 microsecond'")
    n, retry_at = refused(lambda: press(db, o))
    at = datetime.strptime(whole, "%Y-%m-%dT%H:%M:%SZ") + timedelta(seconds=1)
    assert retry_at == at.strftime("%Y-%m-%dT%H:%M:%SZ"), (retry_at, whole)
    out = api_create(db, o, f"minute-{uuid.uuid4()}")
    nxt = (at.replace(second=0) + timedelta(minutes=1)).strftime("%Y-%m-%d %H:%M")
    assert f"Try again after {nxt} UTC" in out["error"]["message"], out["error"]["message"]


def test_the_api_sentence_rounds_every_second_up_to_its_minute(db):
    for s in range(60):
        detail = f"failed=5 limit=5 retry_at=2026-12-31T23:59:{s:02d}Z"
        msg = db.su("select public.api_creative_refusal('NS429', 'failed_job_limit', %s)", [detail])[0][0]["error"]["message"]
        want = "2026-12-31 23:59" if s == 0 else "2027-01-01 00:00"
        assert f"Try again after {want} UTC" in msg, (s, msg)


# ── the operator's credits-exempt organization ──────────────────────────────

class Op:
    org, owner, editor = DEFAULT_ORG, UADMIN, UADMIN


def _operator(db):
    db.su("insert into public.app_members (user_id, email, role) values (%s, 'admin@x.io', 'owner') on conflict do nothing", [UADMIN])
    db.su("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, 'admin@x.io', 'owner') "
          "on conflict do nothing", [DEFAULT_ORG, UADMIN])
    assert db.su("select public.credits_exempt(%s)", [DEFAULT_ORG])[0][0] is True


def test_the_exempt_organization_is_not_paused_by_source_too_large_or_policy(db):
    _operator(db)
    fail(db, Op, 3, code="source_too_large")
    fail(db, Op, 3, code="policy")
    assert len(counted_finish_times(db, DEFAULT_ORG)) >= 6
    job = press(db, Op)["job"]
    assert job["status"] == "queued", "the platform pays the operator's generations: no cap there"
    db.worker(job["id"], ok=False, code="source_too_large")  # leave nothing queued


def test_the_exempt_organization_starts_a_workflow_and_its_steps_never_wait_under_the_cap(db):
    _operator(db)
    fail(db, Op, 6, code="policy")
    # Two picture steps: the operator's organization prices them like any other (the video step reads a library picture).
    wf = flow(db, Op, steps=[STEP_IMG, STEP_IMG], inputs=[{"name": "idea", "kind": "text"}], name="Op promo")
    run = str(uuid.uuid4())
    out = db.start(UADMIN, run, wf["id"], wf["version"], {"idea": VALUES["idea"]}, 8)
    assert out["run"]["status"] == "running", out
    first = db.steps(run)[0]
    assert first[2] is not None, "the first step's job was written"
    db.worker(first[2], charge=4)
    db.advance(UADMIN, run)
    step2 = db.steps(run)[1]
    assert step2[5] != "failed_job_limit", step2
    assert step2[1] == "running", step2
    db.cancel(UADMIN, run)


# ── a waiting workflow step ────────────────────────────────────────────────

def test_a_waiting_step_resumes_only_when_enough_refusals_leave(db):
    o = db.new_org()
    fail(db, o, 4, who=o.editor)
    wf, run, _ = start_ok(db, o)
    db.worker(db.steps(run)[0][2], charge=4)
    # Two more counted refusals land before step 2 is due: 6 counted, so TWO must leave the window, not one.
    # Both accepted at 4 (in flight together), both refused later.
    a, b = press(db, o, who=o.editor)["job"]["id"], press(db, o, who=o.editor)["job"]["id"]
    db.worker(a, ok=False, code="source_too_large")
    db.worker(b, ok=False, code="policy")
    assert len(counted_finish_times(db, o.org)) == 6
    db.advance(o.editor, run)
    step2 = db.steps(run)[1]
    assert (step2[1], step2[2], step2[5]) == ("pending", None, "failed_job_limit"), step2
    held = db.holds(o.org)

    def age_oldest_counted():
        db.su("update public.creative_jobs set finished_at = now() - interval '25 hours' where id = (select id from "
              "public.creative_jobs where org_id = %s and status = 'failed' and finished_at > now() - interval '24 hours' "
              "and error_code = any (public.creative_failed_job_codes()) order by finished_at, id limit 1)", [o.org])

    age_oldest_counted()  # 5 counted: still at the limit
    out = db.advance(o.editor, run)
    assert out["run"]["status"] == "running", out["run"]
    step2 = db.steps(run)[1]
    assert (step2[1], step2[2], step2[5]) == ("pending", None, "failed_job_limit"), "at 5 the step still waits, holding nothing"
    assert db.holds(o.org) == held

    age_oldest_counted()  # 4 counted: below the limit
    db.advance(o.editor, run)
    step2 = db.steps(run)[1]
    assert step2[1] == "running" and step2[2] is not None, step2
    assert step2[5] is None, "a step that started no longer reads as waiting under the cap"
    db.cancel(o.editor, run)
