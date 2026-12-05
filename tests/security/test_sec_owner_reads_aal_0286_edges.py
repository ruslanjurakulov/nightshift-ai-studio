"""Migration 0286, the edges the first lab file does not walk (Probe, PR #1285).

test_sec_owner_reads_aal_0286.py proves the eleven reads refuse aal1 and a nine-hour-old code with the default
recent_mfa_minutes. This file pins what would break quietly around that:

  * each read on its own line (a regression in one body must name that body, not drown in a loop);
  * the freshness window is the setting, not 480 hard-wired, and a newer *password* does not refresh a stale code;
  * the gate is read on every call: switched on, off and on again under one unchanged session;
  * an unverified (enrolling) factor is not a factor, and another person's verified factor does not gate the owner;
  * the owner check stays first even at aal1 and with bad arguments (42501, never NS401 or 22023);
  * argument validation runs after the gate: a refused session cannot probe a body's window rules, while a fresh
    session still gets 22023 (the gate did not swallow validation).

Every world is built inside one transaction that is rolled back.
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from sec_db import Session, as_superuser, user

FROM = datetime(2026, 1, 1, tzinfo=timezone.utc)
TO = datetime(2027, 1, 1, tzinfo=timezone.utc)

READS = {
    "money": ("select * from public.owner_analytics_money(%s, %s)", [FROM, TO]),
    "people": ("select * from public.owner_analytics_people()", None),
    "activity": ("select * from public.owner_analytics_activity(%s, %s)", [FROM, FROM + timedelta(days=30)]),
    "jobs": ("select * from public.owner_analytics_jobs(%s, %s)", [FROM, TO]),
    "internal_list": ("select * from public.owner_analytics_internal_list()", None),
    "export_log": ("select * from public.owner_analytics_export_log(50)", None),
    "provider_spend": ("select * from public.owner_analytics_provider_spend(%s, %s)", [FROM, TO]),
    "balances": ("select * from public.owner_analytics_balances()", None),
    "costs": ("select * from public.owner_analytics_costs(%s, %s)", [FROM.date(), TO.date()]),
    "model_activity": ("select * from public.owner_analytics_model_activity(%s, %s)", [FROM, FROM + timedelta(days=30)]),
    "fx_rates": ("select * from public.owner_analytics_fx_rates(%s, %s)", [FROM.date(), TO.date()]),
}

# The same reads with arguments each body refuses with 22023 (a reversed or over-long window, or a null bound).
BAD_ARGS = {
    "money": ("select * from public.owner_analytics_money(%s, %s)", [TO, FROM]),
    "money_null": ("select * from public.owner_analytics_money(%s, %s)", [None, TO]),
    "activity": ("select * from public.owner_analytics_activity(%s, %s)", [FROM, FROM + timedelta(days=401)]),
    "jobs": ("select * from public.owner_analytics_jobs(%s, %s)", [TO, FROM]),
    "provider_spend": ("select * from public.owner_analytics_provider_spend(%s, %s)", [TO, FROM]),
    "costs": ("select * from public.owner_analytics_costs(%s, %s)", [TO.date(), FROM.date()]),
    "model_activity": ("select * from public.owner_analytics_model_activity(%s, %s)", [FROM, FROM + timedelta(days=201)]),
    "fx_rates": ("select * from public.owner_analytics_fx_rates(%s, %s)", [TO.date(), FROM.date()]),
}


def _now() -> int:
    return int(time.time())


def _aal2(totp_age_s: int, method: str = "totp", password_age_s: int | None = None) -> dict:
    amr = [{"method": method, "timestamp": _now() - totp_age_s}]
    if password_age_s is not None:
        amr.insert(0, {"method": "password", "timestamp": _now() - password_age_s})
    return {"aal": "aal2", "amr": amr}


def _aal1() -> dict:
    return {"aal": "aal1", "amr": [{"method": "password", "timestamp": _now() - 30}]}


def _as(su: Session, who, extra: dict) -> Session:
    su.conn.execute("reset role")
    claims = {"role": "authenticated", "sub": who.uid, "email": who.email, **extra}
    su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
    su.conn.execute("set local role authenticated")
    return su


def _back(su: Session) -> Session:
    su.conn.execute("reset role")
    su.conn.execute("select set_config('request.jwt.claims', '', true)")
    return su


def _settings(su: Session, *, gate: bool, minutes: int | None = None) -> None:
    _back(su)
    if minutes is None:
        su.rows("update public.owner_security_settings set admin_aal2_required = %s returning 1", [gate])
    else:
        su.rows("update public.owner_security_settings set admin_aal2_required = %s, recent_mfa_minutes = %s returning 1",
                [gate, minutes])


def _factor(su: Session, who, status: str = "verified") -> None:
    _back(su)
    su.rows("insert into auth.mfa_factors (user_id, status) values (%s, %s) returning 1", [who.uid, status])


def _refused_mfa(out) -> bool:
    return (not out.ok) and out.sqlstate == "NS401" and out.error == "mfa_required"


@pytest.mark.parametrize("name", list(READS))
def test_each_read_alone_is_refused_at_aal1_and_reads_at_fresh_aal2(conn, sc, name):
    q, p = READS[name]
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator)
        refused = _as(su, sc.operator, _aal1()).run(q, p)
        fresh = _as(su, sc.operator, _aal2(60, password_age_s=3600)).run(q, p)
    assert _refused_mfa(refused), f"{name} at aal1 with the gate on: {refused!r}"
    assert fresh.ok, f"{name} at a one-minute-old aal2 with the gate on: {fresh!r}"


@pytest.mark.parametrize("name", list(READS))
def test_the_freshness_window_is_the_setting_not_a_constant(conn, sc, name):
    # recent_mfa_minutes = 5: a code from 6 minutes ago is stale, one from 4 minutes ago is fresh. With the default
    # 480 both would pass, so a body that hard-coded the window (or skipped the age test) fails here.
    q, p = READS[name]
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True, minutes=5)
        _factor(su, sc.operator)
        stale = _as(su, sc.operator, _aal2(6 * 60)).run(q, p)
        fresh = _as(su, sc.operator, _aal2(4 * 60)).run(q, p)
    assert _refused_mfa(stale), (name, stale)
    assert fresh.ok, (name, fresh)


@pytest.mark.parametrize("method", ["totp", "webauthn"])
def test_a_fresh_password_does_not_refresh_a_stale_second_factor(conn, sc, method):
    # Signing in again with the password alone (amr password: now) while the code is nine hours old is still stale.
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator)
        s = _as(su, sc.operator, _aal2(9 * 3600, method=method, password_age_s=5))
        assert s.value("select public.admin_aal_ok()") is False
        outs = {name: s.run(q, p) for name, (q, p) in READS.items()}
    for name, out in outs.items():
        assert _refused_mfa(out), (method, name, out)


def test_the_gate_is_asked_on_every_call_flipped_on_off_on_under_one_session(conn, sc):
    # The same aal1 claims throughout; only the switch moves. A body that cached the answer, or read the setting
    # once per transaction, would leak in the middle step's neighbours or refuse the middle step.
    with as_superuser(conn, commit=False) as su:
        _factor(su, sc.operator)
        seen = []
        for on in (True, False, True):
            _settings(su, gate=on)
            s = _as(su, sc.operator, _aal1())
            seen.append((on, {name: s.run(q, p) for name, (q, p) in READS.items()}))
    for on, outs in seen:
        for name, out in outs.items():
            if on:
                assert _refused_mfa(out), (on, name, out)
            else:
                assert out.ok, (on, name, out)


def test_a_session_that_verifies_mid_way_reads_and_one_that_ages_out_is_refused_again(conn, sc):
    # The gate stays on; the token changes as it would after /login/verify, then the setting shrinks under it.
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator)
        before = _as(su, sc.operator, _aal1()).run(*READS["money"])
        after = _as(su, sc.operator, _aal2(10 * 60)).run(*READS["money"])
        _settings(su, gate=True, minutes=5)
        aged = _as(su, sc.operator, _aal2(10 * 60)).run(*READS["money"])
    assert _refused_mfa(before), before
    assert after.ok, after
    assert _refused_mfa(aged), aged


@pytest.mark.parametrize("status", ["unverified"])
def test_an_enrolling_factor_is_not_a_factor_and_does_not_lock_the_owner_out(conn, sc, status):
    # 0107: only a VERIFIED factor makes the gate ask. An owner half-way through enrolment reads at aal1.
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator, status=status)
        s = _as(su, sc.operator, _aal1())
        assert s.value("select public.admin_aal_ok()") is True
        outs = {name: s.run(q, p) for name, (q, p) in READS.items()}
    for name, out in outs.items():
        assert out.ok, (status, name, out)


def test_someone_elses_verified_factor_does_not_gate_the_owner(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.bob.actor)
        s = _as(su, sc.operator, _aal1())
        outs = {name: s.run(q, p) for name, (q, p) in READS.items()}
    for name, out in outs.items():
        assert out.ok, (name, out)


@pytest.mark.parametrize("claims", ["aal1", "fresh_aal2", "no_claims"])
def test_a_platform_admin_who_is_not_owner_gets_42501_first_whatever_the_session(conn, sc, claims):
    # The owner check precedes the gate: an admin (who has a verified factor, gate on) at aal1 must not learn
    # "mfa_required" (which would tell them the gate is on and that a code would open the read).
    admin = user("oa286e-admin", "oa286e-admin@example.test")
    extra = {"aal1": _aal1(), "fresh_aal2": _aal2(60), "no_claims": {}}[claims]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now()) returning 1", [admin.uid, admin.email])
        su.rows("insert into public.app_members (user_id, email, role) values (%s, %s, 'admin') returning 1", [admin.uid, admin.email])
        _settings(su, gate=True)
        _factor(su, admin)
        s = _as(su, admin, extra)
        outs = {name: s.run(q, p) for name, (q, p) in {**READS, **{f"bad:{k}": v for k, v in BAD_ARGS.items()}}.items()}
    for name, out in outs.items():
        assert not out.ok and out.sqlstate == "42501" and out.error == "not available", (claims, name, out)


@pytest.mark.parametrize("name", list(BAD_ARGS))
def test_argument_validation_runs_after_the_gate_and_still_runs(conn, sc, name):
    # At aal1 a malformed window must answer NS401, not 22023: the refused session may not probe a body's window
    # rules (nor, for money, learn that it reached the read). At a fresh aal2 the same call is still 22023, so the
    # gate did not replace validation with a read over a reversed window.
    q, p = BAD_ARGS[name]
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator)
        gated = _as(su, sc.operator, _aal1()).run(q, p)
        fresh = _as(su, sc.operator, _aal2(60)).run(q, p)
        _settings(su, gate=False)
        gate_off_bad = _as(su, sc.operator, _aal1()).run(q, p)
    assert _refused_mfa(gated), (name, gated)
    assert not fresh.ok and fresh.sqlstate == "22023", (name, fresh)
    assert not gate_off_bad.ok and gate_off_bad.sqlstate == "22023", (name, gate_off_bad)


def test_the_refusal_carries_no_data_and_no_detail(conn, sc):
    # The NS401 message is the bare code the app maps; no row count, no window, no "why" from admin_mfa_state.
    with as_superuser(conn, commit=False) as su:
        _settings(su, gate=True)
        _factor(su, sc.operator)
        s = _as(su, sc.operator, _aal2(9 * 3600))
        outs = {name: s.run(q, p) for name, (q, p) in READS.items()}
    for name, out in outs.items():
        assert _refused_mfa(out), (name, out)
        assert out.rows is None, (name, out)
        for leak in ("stale", "aal1", "minutes", "2026", "operator@"):
            assert leak not in repr(out.error), (name, leak, out)
