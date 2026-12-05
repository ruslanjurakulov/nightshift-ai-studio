"""Breach, PR #786 (migration 0280, the failed-job cap): attacks on the cap, in the security lab only.

FIXED (each was red on the first 0280, kept as a regression test):
  * retry_at was truncated to the second, so it named a moment BEFORE the window frees: a client that retried at retry_at was
    refused again                                                                   test_retry_at_is_never_before_the_window_frees
  * our own failure to fetch or send a file (an expired output link, a vendor 408/410) was written 'bad_request', which 0280
    counted against the customer: tests/test_failed_job_cap_transport.py (no database needed, so it runs in the unit suite)

OWNER DECISIONS (expected failures, strict: a change that makes one pass must update 0280's header and this file):
  * B2: Film Studio's take jobs write creative_jobs rows with no gate, and a moderated take is charged 0 (the platform pays the
    vendor)                                                                         test_every_door_that_writes_a_creative_job_is_gated
  * D1: any spender (a viewer, an API key, a connected app) can pause the whole organization for 24 hours, and no administrator
    can reset it                                                                    test_d1_a_viewers_refusals_do_not_pause_the_owner

PASSING (properties verified and pinned):
  * the count and retry_at in a refusal are the caller's organization's only; the session time zone changes nothing
  * a 429 is not cached under the API Idempotency-Key: the same key works once the window frees
  * the helper functions are not callable by anon, authenticated or service_role
  * a mixed race (Studio presses + workflow starts) at 5 starts nothing and holds nothing
  * drift guard and rollback: a replay on 0280's own bodies is a no-op, a foreign helper body is refused, the rollback restores
    the earlier bodies with the same security, search_path and grants, and 0280 goes back on
"""

import sys
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import sec_db  # noqa: E402
from test_sec_failed_job_cap import (  # noqa: E402  helpers only, no tests
    DETAIL_RE,
    api_create,
    api_org,
    counted_finish_times,
    err,
    fail,
    footprint,
    press,
    refused,
    utc,
)
from test_sec_workflows import VALUES, claims, db, flow  # noqa: E402,F401  (db: this module's own scratch database)

MIGRATION = REPO / "supabase" / "migrations" / "0280_failed_job_cap.sql"


@pytest.fixture(scope="module", autouse=True)
def _many_runs_at_once(db):
    db.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")


def parse_z(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


# ── retry_at ────────────────────────────────────────────────────────────────

def test_retry_at_is_never_before_the_window_frees(db):
    """FAILS on 0280: to_char(... 'HH24:MI:SS') truncates. A refusal at finished_at = hh:mm:ss.900 names hh:mm:ss, 0.9 s before
    the oldest failure leaves the window (finished_at > now() - 24 h is still true then). Fix: round UP to the next whole second
    (date_trunc('second', frees) + case when frees > date_trunc('second', frees) then interval '1 second' else interval '0' end)."""
    o = db.new_org()
    fail(db, o, 5)
    db.su("update public.creative_jobs set finished_at = date_trunc('second', now()) - interval '1 hour' + interval '900 milliseconds' "
          "where org_id = %s and status = 'failed'", [o.org])
    oldest = counted_finish_times(db, o.org)[0]
    frees = oldest + timedelta(hours=24)
    _n, retry_at = refused(lambda: press(db, o))
    assert parse_z(retry_at) >= frees, (
        f"retry_at {retry_at} is before the window frees ({frees.isoformat()}): a retry at retry_at is refused again")


def test_retry_at_is_the_same_whatever_the_session_time_zone(db):
    o = db.new_org()
    fail(db, o, 5)
    details = set()
    for tz in ("UTC", "Pacific/Kiritimati", "America/Adak", "Asia/Tashkent"):
        with psycopg.connect(db.dsn, autocommit=False) as c:
            c.execute("select set_config('request.jwt.claims', %s, true)", [claims("authenticated", o.owner)])
            c.execute(f"set local timezone = '{tz}'")
            c.execute("set local role authenticated")
            with pytest.raises(psycopg.Error) as e:
                c.execute("select public.create_creative_job(%s, 't2i', 'img-a', '{\"prompt\":\"x\"}'::jsonb, 'exact', %s, 4)",
                          [o.org, f"tz-{uuid.uuid4()}"])
            c.rollback()
        assert e.value.sqlstate == "NS429"
        details.add(e.value.diag.message_detail)
    assert len(details) == 1, details
    assert DETAIL_RE.match(details.pop())


# ── what a refusal discloses ───────────────────────────────────────────────

def test_a_refusal_names_only_the_callers_organizations_count_and_time(db):
    a, b = db.new_org(), db.new_org()
    fail(db, b, 4)
    in_flight = [press(db, b)["job"]["id"] for _ in range(3)]  # accepted at 4, refused later: B ends at 7
    for j in in_flight:
        db.worker(j, ok=False, code="policy")
    assert refused(lambda: press(db, b))[0] == 7
    fail(db, a, 5)
    n, retry_at = refused(lambda: press(db, a))
    assert n == 5, "B's 7 refusals leak into A's count"
    assert retry_at == utc(counted_finish_times(db, a.org)[0])
    # A's member naming B's organization learns nothing about B: refused as a non-member before the gate.
    st, _w, detail = err(lambda: db.one(
        "authenticated", a.owner,
        "select public.create_creative_job(%s, 't2i', 'img-a', '{\"prompt\":\"x\"}'::jsonb, 'exact', null, 4)", [b.org]))
    assert st == "42501" and "failed=" not in detail


@pytest.mark.parametrize("fn", ["public.creative_failed_job_gate(%s)", "public.creative_failed_job_codes()",
                                "public.api_creative_refusal('NS429', 'failed_job_limit', %s)"])
def test_the_helpers_are_not_callable_by_any_api_role(db, fn):
    o = db.new_org()
    arg = [o.org] if "gate" in fn else (["failed=5 limit=5 retry_at=2026-01-01T00:00:00Z"] if "refusal" in fn else None)
    for role, user in (("anon", None), ("authenticated", o.owner), ("service_role", None)):
        st, _w, _d = err(lambda: db.act(role, user, f"select {fn}", arg))
        assert st == "42501", (fn, role, st)


# ── the public API's Idempotency-Key ───────────────────────────────────────

def test_a_429_is_not_cached_under_the_idempotency_key(db):
    """A client that follows retry_at retries with the SAME key (the normal practice): the refusal must not be replayed."""
    o = api_org(db)
    for i in range(5):
        db.worker(api_create(db, o, f"k-{i}")["data"]["id"], ok=False, code="policy")
    out = api_create(db, o, "retry-me")
    assert out["status"] == 429 and out["error"]["code"] == "failed_job_limit"
    db.su("update public.creative_jobs set finished_at = finished_at - interval '25 hours' where org_id = %s and status = 'failed'",
          [o.org])
    again = api_create(db, o, "retry-me")
    assert again.get("ok") is not False and again["data"]["status"] == "queued", again


# ── blast radius (owner decision D1) ───────────────────────────────────────

@pytest.mark.xfail(strict=True, raises=AssertionError,
                   reason="Owner decision D1 (0280's header): the cap is per organization, so any spender (a viewer, an API key, a "
                          "connected app) can pause the whole organization for 24 hours, and no administrator can reset it.")
def test_d1_a_viewers_refusals_do_not_pause_the_owner(db):
    """What a per-member budget or an admin reset would give: a viewer's five safety refusals leave the owner able to start a job.
    Expected to fail with exactly today's behaviour (the owner's press refused NS429 failed_job_limit, an AssertionError); any
    other outcome is a real failure, and a fix of D1 passes it, which strict xfail turns red until 0280's header changes too."""
    o = db.new_org()
    fail(db, o, 5, who=o.viewer)
    try:
        job = press(db, o, who=o.owner)["job"]
    except psycopg.Error as e:
        if (e.sqlstate, str(e).splitlines()[0]) != ("NS429", "failed_job_limit"):
            raise RuntimeError(f"refused for another reason than D1: {e.sqlstate} {e}") from e
        raise AssertionError("D1: a viewer's five refusals paused the owner (failed_job_limit)") from None
    assert job["status"] == "queued", job


# ── a mixed race at the limit ──────────────────────────────────────────────

def test_a_mixed_race_of_presses_and_workflow_starts_at_the_limit_starts_nothing(db):
    o = db.new_org()
    wf = flow(db, o)
    fail(db, o, 5, who=o.editor)
    before = footprint(db, o.org)
    calls = [lambda: press(db, o) for _ in range(4)]
    calls += [lambda: db.start(o.editor, str(uuid.uuid4()), wf["id"], wf["version"], VALUES, 15.9) for _ in range(4)]
    barrier = threading.Barrier(len(calls))
    results, errors = [], []

    def go(fn):
        barrier.wait()
        try:
            results.append(fn())
        except psycopg.Error as e:
            errors.append(e)

    ts = [threading.Thread(target=go, args=(fn,)) for fn in calls]
    [t.start() for t in ts]
    [t.join(timeout=60) for t in ts]
    assert results == [], results
    assert {(e.sqlstate, str(e).splitlines()[0]) for e in errors} == {("NS429", "failed_job_limit")}
    assert footprint(db, o.org) == before
    assert db.su("select count(*) from public.workflow_runs where workflow_id = %s", [wf["id"]])[0][0] == 0


# ── every door ──────────────────────────────────────────────────────────────

#: The doors that write a creative job without the gate today, by the owner's decision B2: Film Studio's take job.
FILM_DOORS = ["film_take_job(uuid,text)"]

@pytest.mark.xfail(strict=True, reason="Owner decision B2 (0280's header): Film Studio takes are not gated; a moderated take is "
                   "charged 0 and the platform pays the vendor.")
def test_every_door_that_writes_a_creative_job_is_gated(db):
    """FAILS on 0280: film_take_job (0198/0215) inserts creative_jobs rows (payer 'film') and never consults the gate, and a
    moderated take ends with charged_credits = 0 and charge_basis 'moderated_vendor_billed' ("the platform absorbs"). That is the
    loop 0280's EVIDENCE names (a vendor-billed safety refusal the customer never pays for), still unbounded for an organization
    already at the cap, plus retries_per_take free attempts per take. Fix: gate start_film / the take's job too (or count a
    film's moderated takes), or record the owner's explicit acceptance of the film path in 0280's header."""
    rows = db.su("select p.oid::regprocedure::text, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
                 "where n.nspname = 'public' and p.prosrc ~* 'insert[[:space:]]+into[[:space:]]+public\\.creative_jobs'")
    if not rows:
        raise RuntimeError("no function writes creative_jobs?")
    ungated = sorted(sig for sig, src in rows if "creative_failed_job_gate" not in src)
    # Today's behaviour, exactly: the one ungated door is the Film Studio take's job (B2). Anything else ungated is a real failure,
    # not the owner's decision; none ungated (B2 fixed) passes this test, which strict xfail turns red until the header changes.
    if ungated and ungated != FILM_DOORS:
        raise RuntimeError(f"ungated doors beyond the Film take's (owner decision B2): {ungated}")
    assert ungated == [], f"B2: the Film take's job is written with no failed-job gate: {ungated}"


# ── drift guard and rollback ───────────────────────────────────────────────

SIGS = ("public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)",
        "public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)",
        "public.workflow_advance_locked(uuid, boolean)",
        "public.api_creative_refusal(text, text, text)")


def state(conn):
    out = {}
    for sig in SIGS:
        out[sig] = conn.execute(
            "select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), p.prosecdef, p.proconfig, p.provolatile, "
            "coalesce(p.proacl::text, ''), p.proowner from pg_proc p where p.oid = to_regprocedure(%s)", [sig]).fetchone()
    out["gate"] = conn.execute("select to_regprocedure('public.creative_failed_job_gate(uuid)') is not null, "
                               "to_regprocedure('public.creative_failed_job_codes()') is not null, "
                               "to_regclass('public.creative_jobs_failed_window_idx') is not null").fetchone()
    return out


def test_zz_replay_foreign_body_rollback_and_reapply(db):
    import sec_failed_job_cap_0280 as contract

    with psycopg.connect(db.dsn, autocommit=True) as c:
        on = state(c)
        assert on["gate"] == (True, True, True)
        assert [on[s][0] for s in SIGS] == [b[3] for b in contract.BODIES]
        # A replay on its own bodies changes nothing.
        c.execute(MIGRATION.read_text(encoding="utf-8"))
        assert state(c) == on
        # A helper body that is not 0280's is refused, not silently replaced.
        src = c.execute("select prosrc from pg_proc where oid = 'public.creative_failed_job_codes()'::regprocedure").fetchone()[0]
        c.execute("create or replace function public.creative_failed_job_codes() returns text[] language sql immutable "
                  "set search_path = public, pg_temp as $f$ select array['policy']::text[] $f$")
        try:
            with pytest.raises(psycopg.Error) as e:
                c.execute(MIGRATION.read_text(encoding="utf-8"))
            assert "creative_failed_job_codes" in str(e.value)
        finally:
            c.execute("create or replace function public.creative_failed_job_codes() returns text[] language sql immutable "
                      "set search_path = public, pg_temp as $f$" + src + "$f$")
            c.execute("revoke all on function public.creative_failed_job_codes() from public, anon, authenticated, service_role")
        assert state(c) == on
        # The rollback: the earlier bodies back, the same security, search_path, volatility, grants and owner; helpers gone.
        sec_db.take_off_0280(c)
        off = state(c)
        assert off["gate"] == (False, False, False)
        assert [off[s][0] for s in SIGS] == [b[2] for b in contract.BODIES]
        assert [off[s][1:] for s in SIGS] == [on[s][1:] for s in SIGS], "the rollback changed a door's security or grants"
        # And 0280 goes back on, exactly as it was.
        sec_db.put_back_0280(c)
        assert state(c) == on
