"""Breach on #1286 (0287): races, a missing org switch row, a member rewriting the job, and the REAL 0273 next to 0287.

0273 is not on main yet: its file and rollback are read from the repository when merged (supabase/migrations/0273_*.sql), else
from NIGHTSHIFT_0273_DIR or the 0273 branch in the git object store, and that test is skipped otherwise, so it never pretends to
have run.
"""

from __future__ import annotations

import os
import subprocess
import threading
import time
from pathlib import Path

import psycopg
import pytest

import sec_db
from test_sec_film_e2e_lab import a, adapters, db, lab  # noqa: F401 — fixtures reused as they are
from test_sec_film_switch_at_submit_0287 import (  # noqa: F401
    SIG, _anchor_and_hunk, _body_0124, _film_job_left_before_submitting, _job, _src, _switch, restored)


def _svc_conn(dsn):
    c = psycopg.connect(dsn, autocommit=False)
    c.execute("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)")
    c.execute("set local role service_role")
    return c


# ── 1. two concurrent 'submitting' calls on one film job: sent once ─────────────────────────────────────────────────────────────

def test_two_concurrent_submitting_calls_on_one_film_job_mark_it_sent_exactly_once(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    gate = threading.Barrier(2)
    out = []

    def go():
        with _svc_conn(db.dsn) as c:
            gate.wait()
            out.append(c.execute("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]).fetchone()[0])
            c.commit()

    ts = [threading.Thread(target=go) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(30)
    assert sorted(out) == [False, True]
    assert db.su("select count(*) from public.creative_job_events where job_id = %s and event = 'submitting'", [job])[0][0] == 1


# ── 2. the switch going off while 'submitting' waits on the job's row lock ──────────────────────────────────────────────────────

def test_switch_off_committed_while_submitting_waits_on_the_job_lock_still_refuses(lab, a):
    """FINDING (low). 0287 reads film_studio_on_for(org) BEFORE 0124's `for update` and never again. Anything that holds the job's
    row (a heartbeat, a concurrent second 'submitting', a sweep) stretches the gap between that read and the 'sent' mark. Here the
    switch is turned off and committed during the gap: the job is then marked sent, i.e. the 'sent' mark is written while the
    organization is already off, and the worker goes on to pay the vendor. Fix: re-ask film_studio_on_for after the lock (or take
    org_film_settings FOR SHARE in the hunk so the setter orders strictly after)."""
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    result = {}
    holder = psycopg.connect(db.dsn, autocommit=False)
    try:
        holder.execute("select 1 from public.creative_jobs where id = %s for update", [job])

        def submit():
            with _svc_conn(db.dsn) as c:
                try:
                    result["v"] = c.execute("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]).fetchone()[0]
                    c.commit()
                except psycopg.Error as e:
                    result["err"] = str(e).splitlines()[0]

        t = threading.Thread(target=submit)
        t.start()
        # Wait until the call is parked on the job's row lock: past g0 and past 0287's switch read.
        for _ in range(200):
            waiting = db.su("select count(*) from pg_stat_activity where wait_event_type = 'Lock' "
                            "and query like '%%advance_creative_job%%'")[0][0]
            if waiting:
                break
            time.sleep(0.02)
        assert waiting, "the submitting call never reached the job lock"
        _switch(db, a.org, False)  # committed now: the organization is off
        assert db.su("select public.film_studio_on_for(%s)", [a.org])[0][0] is False
        holder.commit()
        t.join(30)
    finally:
        holder.close()
        _switch(db, a.org, True)
    sent = _job(db, job)[2]
    assert not sent and result.get("err") == "film_studio_disabled", (
        f"a film take was marked sent after its organization's Film Studio was switched off: {result}")


# ── 3. no org_film_settings row: fails closed, with the honest word ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("platform_on", [True, False])
def test_an_org_with_no_film_settings_row_is_refused_whatever_the_platform_switch(lab, a, platform_on):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    was_row = db.su("select to_jsonb(s) from public.org_film_settings s where org_id = %s", [a.org])[0][0]
    was_platform = db.su("select film_studio_enabled from public.film_studio_settings")[0][0]
    db.su("delete from public.org_film_settings where org_id = %s", [a.org])
    db.su("update public.film_studio_settings set film_studio_enabled = %s", [platform_on])
    try:
        with pytest.raises(psycopg.Error) as e:
            db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
        assert (e.value.sqlstate, str(e.value).splitlines()[0]) == ("NS409", "film_studio_disabled")
        assert _job(db, job) == ("running", "w-1", False, None, True)
    finally:
        db.su("update public.film_studio_settings set film_studio_enabled = %s", [was_platform])
        db.su("insert into public.org_film_settings select * from jsonb_populate_record(null::public.org_film_settings, %s::jsonb) "
              "on conflict (org_id) do nothing", [psycopg.types.json.Jsonb(was_row)])


# ── 4. a member cannot dodge the gate by rewriting film_take_id / org_id, nor call the function ─────────────────────────────────

@pytest.mark.parametrize("who", ["owner", "admin", "editor"])
@pytest.mark.parametrize("change", ["film_take_id = null", "org_id = gen_random_uuid()", "payer = 'credits'"])
def test_a_member_cannot_rewrite_a_film_jobs_take_or_org(lab, a, who, change):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    user = getattr(a, who)
    before = db.su("select to_jsonb(j) from public.creative_jobs j where id = %s", [job])[0][0]
    try:
        db.act("authenticated", user, f"update public.creative_jobs set {change} where id = %s", [job])
    except psycopg.Error as e:
        assert e.sqlstate in ("42501",), e
    assert db.su("select to_jsonb(j) from public.creative_jobs j where id = %s", [job])[0][0] == before
    for role in ("authenticated", "anon"):
        with pytest.raises(psycopg.Error) as e:
            db.act(role, user if role == "authenticated" else None,
                   "select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
        assert e.value.sqlstate == "42501"


def test_forged_service_role_claims_from_authenticated_cannot_submit(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)")
        c.execute("set local role authenticated")
        with pytest.raises(psycopg.Error) as e:
            c.execute("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
        assert e.value.sqlstate == "42501"


def test_non_film_steps_and_another_workers_call_are_untouched_while_off(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    _switch(db, a.org, False)
    try:
        # 'requeue' of an unsent film job is not refused with the switch's word (0287 is 'submitting' only).
        assert db.svc("select public.advance_creative_job(%s, 'w-other', 'requeue')", [job]) is False
        with pytest.raises(psycopg.Error) as e:
            db.svc("select public.advance_creative_job(%s, 'w-1', 'nonsense')", [job])
        assert e.value.sqlstate == "22023"
    finally:
        _switch(db, a.org, True)


# ── 5. the REAL 0273 beside 0287: a switched-off film never reaches vendor_balance_stop_unsent; both rollbacks, either order ─────

def _load_0273() -> tuple[str, str] | None:
    """0273's file and rollback: the repository's own once #1271 is merged, else NIGHTSHIFT_0273_DIR, else the 0273 branch in the
    git object store. None (the test skips, saying why) when none of them is there."""
    mig = sorted(sec_db.MIGRATIONS.glob("0273_*.sql"))
    rb = sorted((sec_db.REPO / "docs" / "sql").glob("rollback_0273_*.sql"))
    if mig and rb:
        return mig[0].read_text(encoding="utf-8"), rb[0].read_text(encoding="utf-8")
    d = os.environ.get("NIGHTSHIFT_0273_DIR")
    if d:
        p = Path(d)
        return (p / "0273_vendor_balance_guard.sql").read_text(), (p / "rollback_0273_vendor_balance_guard.sql").read_text()
    ref = "origin/claude/nsai-s4-vendor-balance-guard"
    try:
        m = subprocess.run(["git", "-C", str(sec_db.REPO), "show", f"{ref}:supabase/migrations/0273_vendor_balance_guard.sql"],
                           capture_output=True, text=True, check=True).stdout
        r = subprocess.run(["git", "-C", str(sec_db.REPO), "show", f"{ref}:docs/sql/rollback_0273_vendor_balance_guard.sql"],
                           capture_output=True, text=True, check=True).stdout
        return m, r
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


@pytest.mark.parametrize("first_rollback", ["0273", "0287"])
def test_real_0273_switched_off_film_is_refused_by_0287_before_the_vendor_balance_gate(lab, a, restored, first_rollback):
    files = _load_0273()
    if files is None:
        pytest.skip("0273's file is not in supabase/migrations, NIGHTSHIFT_0273_DIR or the 0273 branch here: this case did not run")
    m0273, rb0273 = files
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    db.su(m0273)
    try:
        prov = db.su("select r.provider from public.model_registry r where r.id = public.model_switch_job_model("
                     "(select j from public.creative_jobs j where id = %s))", [job])[0][0]
        db.su("insert into public.provider_balance_floors (provider, metric) values (%s, 'credits') on conflict do nothing", [prov])
        db.su("insert into public.provider_balances (provider, metric, remaining, unit, source) values (%s, 'credits', 0, 'credits', 'api')",
              [prov])
        assert db.su("select public.model_vendor_balance_state(public.model_switch_job_model("
                     "(select j from public.creative_jobs j where id = %s))) ->> 'state'", [job])[0][0] == "empty"
        alerts = db.su("select count(*) from public.alert_events")[0][0]
        _switch(db, a.org, False)
        with pytest.raises(psycopg.Error) as e:
            db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
        assert str(e.value).splitlines()[0] == "film_studio_disabled"
        assert _job(db, job) == ("running", "w-1", False, None, True)
        assert db.su("select count(*) from public.alert_events")[0][0] == alerts, "a switched-off film alerted about a vendor balance"
        # On again: 0273's gate now speaks (0287 does not mask it): ended provider_unavailable, never sent.
        _switch(db, a.org, True)
        assert db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]) is False
        row = db.su("select status, submit_started_at is null, error_code from public.creative_jobs where id = %s", [job])[0]
        assert row == ("failed", True, "provider_unavailable"), row
        # Both rollbacks, in the given order, leave 0124's body byte for byte.
        order = [rb0273, sec_db.ROLLBACK_0287.read_text()] if first_rollback == "0273" else [sec_db.ROLLBACK_0287.read_text(), rb0273]
        for sql in order:
            db.su(sql)
        assert _src(db) == _body_0124()
    finally:
        _switch(db, a.org, True)
        if "0273 vendor balance gate" in _src(db) or db.su("select to_regprocedure('public.provider_balance_state(text)') is not null")[0][0]:
            db.su(rb0273)
        db.su("delete from public.provider_balance_floors")
