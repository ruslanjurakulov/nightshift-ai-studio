"""Migration 0286: the owner analytics reads ask 0107's second-factor gate (Breach B882-5, Lens M1).

Before 0286, owner_analytics_money / _people / _activity / _jobs / _internal_list / _export_log (0182), _provider_spend /
_balances / _costs / _model_activity (0184) and _fx_rates (0185) checked only that the caller is the platform owner. With
owner_security_settings.admin_aal2_required on, an owner session that proved only a password (aal1), or whose authenticator code
is older than recent_mfa_minutes, still read every payment and every person, while 0182's own export record and internal flag
refused the same session with 'mfa_required' (NS401). Each test here would fail on the earlier bodies.

Every world is built inside one transaction that is rolled back.
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone

import pytest

import sec_db
from sec_db import MIGRATIONS, REPO, Session, as_superuser, user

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
SIGS = {
    "money": "public.owner_analytics_money(timestamptz, timestamptz)",
    "people": "public.owner_analytics_people()",
    "activity": "public.owner_analytics_activity(timestamptz, timestamptz)",
    "jobs": "public.owner_analytics_jobs(timestamptz, timestamptz)",
    "internal_list": "public.owner_analytics_internal_list()",
    "export_log": "public.owner_analytics_export_log(integer)",
    "provider_spend": "public.owner_analytics_provider_spend(timestamptz, timestamptz)",
    "balances": "public.owner_analytics_balances()",
    "costs": "public.owner_analytics_costs(date, date)",
    "model_activity": "public.owner_analytics_model_activity(timestamptz, timestamptz)",
    "fx_rates": "public.owner_analytics_fx_rates(date, date)",
}
# The body each read had before 0286 (0182's, 0184's or 0185's), and 0286's.
BODY_BEFORE = {
    "money": "bdfaa4744c8ac591314a48f4f343b52f",
    "people": "65601b04ab14a5cc8f4ad022639ebc60",
    "activity": "e1c1d3054c6324d66e9f2b66155d2934",
    "jobs": "72019f1f345661acc1416e1f500b9ac0",
    "internal_list": "21c4db89271eef97b0a0c916f5eaad0c",
    "export_log": "680f17b00756c61160170d379d2e7d45",
    "provider_spend": "5a562451cf1637c5b34278ab21d8073b",
    "balances": "0667330504c2ca25f04dce15e2b9fd01",
    "costs": "b7b9c959bc0bc7e1ec58129f8c6fc657",
    "model_activity": "f381a88523135b59a1bbdb5eb0ad4519",
    "fx_rates": "4b397d7db5e9455f0da14b0407ae95f5",
}
BODY_0286 = {
    "money": "fb746360b009cb268d1c21c6f1cafd81",
    "people": "9c827a21d69674cd151f9930f42a2c25",
    "activity": "d1aa77de08911be8de2b39bcccbdd61e",
    "jobs": "c9cfde92b42c8631055eb1e75529e4b4",
    "internal_list": "2cd77faa71acacf437276b8f3c8c78ba",
    "export_log": "c16a8953e52362f86df9e3a672697e8f",
    "provider_spend": "7b80321989b44156fbf3f14d0c03952f",
    "balances": "ab57e481f1152b7ceea6284b8d5740e2",
    "costs": "04857eb1dffa422180a28dc31ae50fed",
    "model_activity": "3373846051d429d5acbe8ed8841403d1",
    "fx_rates": "3461dfda5ae8116b15c13ddb044556f1",
}
MIGRATION = MIGRATIONS / "0286_owner_reads_second_factor.sql"
ROLLBACK = REPO / "docs" / "sql" / "rollback_0286_owner_reads_second_factor.sql"
MD5 = "select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = %s::regprocedure"


def _now() -> int:
    return int(time.time())


def _fresh_aal2() -> dict:
    return {"aal": "aal2", "amr": [{"method": "password", "timestamp": _now() - 3600 * 12},
                                   {"method": "totp", "timestamp": _now() - 60}]}


def _stale_aal2() -> dict:
    # recent_mfa_minutes defaults to 480: a code typed nine hours ago is stale.
    return {"aal": "aal2", "amr": [{"method": "totp", "timestamp": _now() - 9 * 3600}]}


def _aal1() -> dict:
    return {"aal": "aal1", "amr": [{"method": "password", "timestamp": _now() - 30}]}


def _as(su: Session, who, extra: dict) -> Session:
    """Switch the open transaction to `who` as PostgREST would serve them, with these aal / amr claims."""
    su.conn.execute("reset role")
    claims = {"role": "authenticated", "sub": who.uid, "email": who.email, **extra}
    su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
    su.conn.execute("set local role authenticated")
    return su


def _back(su: Session) -> Session:
    su.conn.execute("reset role")
    su.conn.execute("select set_config('request.jwt.claims', '', true)")
    return su


def _gate(su: Session, on: bool, *, factor_for=None) -> None:
    _back(su)
    su.rows("update public.owner_security_settings set admin_aal2_required = %s returning 1", [on])
    if factor_for is not None:
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [factor_for.uid])


def _read_all(s: Session) -> dict:
    return {name: s.run(q, p) for name, (q, p) in READS.items()}


@pytest.mark.parametrize("session", ["aal1", "stale_aal2"])
def test_with_the_gate_on_a_password_only_or_stale_owner_session_reads_nothing(conn, sc, session):
    with as_superuser(conn, commit=False) as su:
        _gate(su, True, factor_for=sc.operator)
        s = _as(su, sc.operator, _aal1() if session == "aal1" else _stale_aal2())
        assert s.value("select public.admin_aal_ok()") is False, "lab precondition: 0107 itself refuses this session"
        outs = _read_all(s)
    for name, out in outs.items():
        assert not out.ok, f"{session} owner session read {name} with the second-factor gate on: {out!r}"
        assert out.sqlstate == "NS401" and out.error == "mfa_required", (name, out)


def test_with_the_gate_on_a_fresh_second_factor_reads_every_section(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _gate(su, True, factor_for=sc.operator)
        s = _as(su, sc.operator, _fresh_aal2())
        assert s.value("select public.admin_aal_ok()") is True
        outs = _read_all(s)
    for name, out in outs.items():
        assert out.ok, (name, out)


@pytest.mark.parametrize("session", ["aal1", "stale_aal2", "no_aal_claim"])
def test_with_the_gate_off_every_owner_session_still_reads(conn, sc, session):
    # The default and 0107's break-glass: admin_aal2_required false answers admin_aal_ok() true to everyone.
    extra = {"aal1": _aal1(), "stale_aal2": _stale_aal2(), "no_aal_claim": {}}[session]
    with as_superuser(conn, commit=False) as su:
        _gate(su, False, factor_for=sc.operator)
        outs = _read_all(_as(su, sc.operator, extra))
    for name, out in outs.items():
        assert out.ok, (session, name, out)


def test_an_owner_with_no_verified_factor_is_not_locked_out_by_the_gate(conn, sc):
    # 0107: "a code cannot be asked of someone who has none". The reads keep that promise rather than inventing a stricter one.
    with as_superuser(conn, commit=False) as su:
        _gate(su, True)
        outs = _read_all(_as(su, sc.operator, _aal1()))
    for name, out in outs.items():
        assert out.ok, (name, out)


@pytest.mark.parametrize("gate", [True, False])
def test_a_non_owner_is_refused_as_before_and_learns_nothing_about_the_gate(conn, sc, gate):
    # The owner check stays first: a customer or a platform admin with a fresh aal2 gets 42501 'not available', never NS401.
    admin = user("oa286-admin", "oa286-admin@example.test")
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now()) returning 1", [admin.uid, admin.email])
        su.rows("insert into public.app_members (user_id, email, role) values (%s, %s, 'admin') returning 1", [admin.uid, admin.email])
        _gate(su, gate, factor_for=sc.bob.actor)
        bob = _read_all(_as(su, sc.bob.actor, _fresh_aal2()))
        adm = _read_all(_as(su, admin, _fresh_aal2()))
    for name in READS:
        for who, out in (("bob", bob[name]), ("admin", adm[name])):
            assert not out.ok and out.sqlstate == "42501" and out.error == "not available", (who, name, out)


def test_0286_is_live_with_the_earlier_owner_definer_search_path_and_grants(conn):
    with as_superuser(conn, commit=False) as su:
        sec_db.take_off_0291(su)  # 0291 sits on 0286's owner_analytics_money, which 0286's replay and rollback pin (rolled back)
        for name, sig in SIGS.items():
            assert su.value(MD5, [sig]) == BODY_0286[name], name
            owner, definer, config = su.rows("select pg_get_userbyid(proowner), prosecdef, proconfig from pg_proc "
                                             "where oid = %s::regprocedure", [sig])[0]
            assert owner == "postgres" and definer and "search_path=public, pg_temp" in config, (name, owner, definer, config)
            for role, allowed in (("authenticated", True), ("anon", False), ("service_role", False)):
                assert su.value("select has_function_privilege(%s, %s, 'execute')", [role, sig]) is allowed, (name, role)


def test_the_guard_refuses_a_drifted_body_by_name_and_the_rollback_round_trips(conn):
    migration = MIGRATION.read_text(encoding="utf-8")
    rollback = ROLLBACK.read_text(encoding="utf-8").replace("begin;", "", 1).replace("commit;", "")
    with as_superuser(conn, commit=False) as su:
        sec_db.take_off_0291(su)  # 0291 sits on 0286's owner_analytics_money, which 0286's replay and rollback pin (rolled back)
        assert su.run(migration).ok, "a replay of 0286 over itself must apply"
        out = su.run(rollback)
        assert out.ok, out
        for name, sig in SIGS.items():
            assert su.value(MD5, [sig]) == BODY_BEFORE[name], name
        assert su.run(rollback).ok, "the rollback over the earlier bodies is a no-op"
        assert su.run(migration).ok
        for name, sig in SIGS.items():
            assert su.value(MD5, [sig]) == BODY_0286[name], name

        # A body changed by hand (here: jobs, one comment added) is refused by the migration and by the rollback, by name.
        body = su.value("select pg_get_functiondef(%s::regprocedure)", [SIGS["jobs"]])
        assert su.run(body.replace("v_internal := array(", "v_internal := /* by hand */ array(", 1)).ok
        drifted = su.run(migration)
        assert not drifted.ok and "owner_analytics_jobs" in drifted.error and "neither 0182" in drifted.error, drifted
        back = su.run(rollback)
        assert not back.ok and "owner_analytics_jobs" in back.error and "neither 0286" in back.error, back
        # Nothing was changed by either refusal: money is still 0286's.
        assert su.value(MD5, [SIGS["money"]]) == BODY_0286["money"]


def test_a_drifted_0184_body_is_refused_by_name_as_0184s(conn):
    # Lens M1 widened the guard to bodies from 0184 and 0185: a hand-edited balances is named, with its own file, and nothing moves.
    migration = MIGRATION.read_text(encoding="utf-8")
    rollback = ROLLBACK.read_text(encoding="utf-8").replace("begin;", "", 1).replace("commit;", "")
    with as_superuser(conn, commit=False) as su:
        sec_db.take_off_0291(su)  # 0291 sits on 0286's owner_analytics_money, which 0286's replay and rollback pin (rolled back)
        body = su.value("select pg_get_functiondef(%s::regprocedure)", [SIGS["balances"]])
        assert su.run(body.replace("return query", "return query /* by hand */", 1)).ok
        drifted = su.run(migration)
        assert not drifted.ok and "owner_analytics_balances" in drifted.error and "neither 0184" in drifted.error, drifted
        back = su.run(rollback)
        assert not back.ok and "owner_analytics_balances" in back.error and "neither 0286" in back.error, back
        assert su.value(MD5, [SIGS["fx_rates"]]) == BODY_0286["fx_rates"]
