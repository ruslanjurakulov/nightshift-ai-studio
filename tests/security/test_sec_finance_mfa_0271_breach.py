"""Breach, PR #1015 (migration 0271): with 0107's admin second-factor gate ON, can a platform administrator who HAS a verified
factor but holds only a password (aal1) session still mint money or move prices?

0271 puts admin_aal_ok() in front of grant_credits() and the credit_prices insert/update/delete policies, and docs/security/LEDGER.md
BR-S-026 now says the gate covers "direct credit grants and base price writes", naming only provider billing settings and top-up rows
as left open. The tests in the first block are the doors that are NOT named and are still open to the same aal1 token through the
REST API: they fail until each one asks admin_aal_ok() (or the ledger names them as residual and the tests are re-scoped by a decision).

The second block pins what held: claim forgery, switching the gate off from aal1, the MFA oracle for a non-admin, upsert, and the
gate-off / trusted paths. Every test runs in one rolled-back transaction with the claims PostgREST would hand the database.
"""

from __future__ import annotations

import json
import time
from contextlib import contextmanager
from decimal import Decimal

import pytest
from psycopg import sql

from sec_db import SERVICE, Session

# ── plumbing (the same model as test_sec_owner_safety.py) ───────────────────


def now() -> int:
    return int(time.time())


def aal2(minutes_ago: float = 1) -> dict:
    return {"aal": "aal2", "amr": [{"method": "password", "timestamp": now() - 3600 * 12},
                                    {"method": "totp", "timestamp": now() - int(minutes_ago * 60)}]}


class Tx:
    def __init__(self, conn):
        self.conn = conn
        self.s = Session(conn)

    def sup(self, query, params=None):
        self.conn.execute("reset role")
        return self.s.rows(query, params)

    def as_(self, who, extra=None, aal="aal1", drop_aal=False):
        self.conn.execute("reset role")
        c = who.claims()
        if not drop_aal:
            c["aal"] = aal
        c.update(extra or {})
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(c)])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
        return self.s

    def raw_claims(self, who, claims: dict):
        """Exactly these claims (no defaults added): for the forgery shapes."""
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
        return self.s


@contextmanager
def tx(conn):
    with conn.transaction(force_rollback=True):
        conn.execute("select set_config('request.jwt.claims', '', true)")
        yield Tx(conn)
        conn.execute("reset role")


def gate_on(t: Tx):
    t.sup("update public.owner_security_settings set admin_aal2_required = true returning 1")


def enrolled(t: Tx, who, n=2):
    for _ in range(n):
        t.sup("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [who.uid])


def stolen_password(t: Tx, sc):
    """The attacker: the operator's password and the anon key, nothing else. Gate on, the operator enrolled, an aal1 token."""
    gate_on(t)
    enrolled(t, sc.operator)
    s = t.as_(sc.operator)
    assert s.value("select public.admin_aal_ok()") is False  # the precondition: the gate WOULD refuse this session
    return s


def api_balance(t: Tx, org) -> int:
    rows = t.sup("select balance_cents from public.api_accounts where org_id = %s", [org])
    return int(rows[0][0]) if rows else 0


# ── 1. open doors: money and prices an aal1 administrator still moves with the gate on ──────────────────────


def test_breach_aal1_admin_cannot_mint_api_balance_through_api_adjust_balance(conn, sc):
    # api_adjust_balance (0031) is grant_credits' twin for the public API's money (cents, bigint, no cap): it asks only
    # is_platform_admin() or credits_trusted_caller(). POST /rest/v1/rpc/api_adjust_balance with the aal1 token.
    with tx(conn) as t:
        before = api_balance(t, sc.bob.org)
        s = stolen_password(t, sc)  # last: Tx.sup resets the role, so every read as the owner comes before the caller is set
        out = s.run("select public.api_adjust_balance(%s, 100000000, 'breach: aal1 mint')", [sc.bob.org])
        after = api_balance(t, sc.bob.org)
        assert not out.ok and out.sqlstate == "42501", (
            f"aal1 administrator added API balance with the gate on: {before} -> {after} cents ({out})")
        assert after == before


def test_breach_aal1_admin_cannot_change_api_prices(conn, sc):
    # api_prices.cents is the public API's price list (video_minute, job_minimum, ...). 0031's api_prices_update policy is
    # is_platform_admin() only; 0271 added restrictive policies to credit_prices and not here. PATCH /rest/v1/api_prices.
    with tx(conn) as t:
        before = t.sup("select cents from public.api_prices where unit = 'video_minute'")[0][0]
        s = stolen_password(t, sc)
        out = s.run("update public.api_prices set cents = 0 where unit = 'video_minute'")
        after = t.sup("select cents from public.api_prices where unit = 'video_minute'")[0][0]
        assert after == before, f"aal1 administrator repriced the API's video_minute {before} -> {after} with the gate on ({out})"


def test_breach_aal1_admin_cannot_repoint_a_models_credit_unit(conn, sc):
    # creative_price() charges a model by credit_prices[model_registry.credit_unit]. The column is updatable by `authenticated`
    # under model_registry_admin_update (is_platform_admin() only), and model_registry_guard does not treat credit_unit as a
    # change that un-verifies the model. Pointing an expensive model at the cheapest unit is a price change 0271's policies never see.
    with tx(conn) as t:
        t.sup("insert into public.model_registry (id, display_name, provider, adapter, capabilities, credit_unit) "
              "values ('breach-expensive-model', 'Breach model', 'fal', 'video.fal', array['t2v'], "
              "'model_seedance_1_5_pro_second_720p_audio') returning 1")
        s = stolen_password(t, sc)
        out = s.run("update public.model_registry set credit_unit = 'download_720p_minute' where id = 'breach-expensive-model'")
        unit = t.sup("select credit_unit from public.model_registry where id = 'breach-expensive-model'")[0][0]
        assert unit == "model_seedance_1_5_pro_second_720p_audio", (
            f"aal1 administrator moved a model's price unit to {unit!r} with the gate on ({out})")


def test_breach_aal1_admin_cannot_raise_a_plans_monthly_credits(conn, sc):
    # grant_subscription_credits_for() mints plans.monthly_credits into every subscriber's balance at each renewal (and tops up the
    # current period when the allowance rises). plans_write (is_platform_admin() only) lets the aal1 token set it to 10,000,000.
    with tx(conn) as t:
        before = t.sup("select monthly_credits from public.plans where id = 'pro'")[0][0]
        s = stolen_password(t, sc)
        out = s.run("update public.plans set monthly_credits = 10000000 where id = 'pro'")
        after = t.sup("select monthly_credits from public.plans where id = 'pro'")[0][0]
        assert after == before, f"aal1 administrator set the pro plan's monthly credits {before} -> {after} with the gate on ({out})"


def test_breach_aal1_admin_cannot_raise_the_friend_invite_reward(conn, sc):
    # The same settings row has two writers: set_referral_settings (0165) goes through owner_guard and IS gated;
    # set_friend_invite_settings (0092) sets reward_credits (up to 100,000 credits per completed invite) and asks only
    # is_platform_admin(). The gated door has an ungated sibling.
    with tx(conn) as t:
        before = t.sup("select reward_credits, enabled from public.friend_invite_settings")[0]
        s = stolen_password(t, sc)
        out = s.run("select public.set_friend_invite_settings(true, 1, 100000, 10000, 1000)")
        after = t.sup("select reward_credits, enabled from public.friend_invite_settings")[0]
        assert not out.ok and after == before, (
            f"aal1 administrator changed the invite reward {before} -> {after} with the gate on ({out})")


# ── 2. what held (regression pins) ──────────────────────────────────────────


@pytest.mark.parametrize("shape", [
    {"aal": ["aal2"]},
    {"aal": {"v": "aal2"}},
    {"aal": "AAL2"},
    {"aal": " aal2"},
    {"aal": 2},
    {},  # no aal claim at all
    {"aal": None},
    {"aal": "aal1", "amr": [{"method": "totp", "timestamp": 9999999999}]},  # a fresh-looking amr does not lift aal1
], ids=["array", "object", "upper", "space", "number", "missing", "null", "aal1-with-totp-amr"])
def test_forged_aal_shapes_do_not_pass_the_legacy_finance_gate(conn, sc, shape):
    with tx(conn) as t:
        gate_on(t)
        enrolled(t, sc.operator)
        claims = sc.operator.claims()
        claims.pop("aal", None)
        claims.update(shape)
        s = t.raw_claims(sc.operator, claims)
        g = s.run("select public.grant_credits(%s, 1, 'forged aal')", [sc.bob.org])
        i = s.run("insert into public.credit_prices (unit, credits_per_unit) values ('breach_forged_unit', 1)")
        assert not g.ok and g.error == "mfa_required", (shape, g)
        assert not i.ok and i.sqlstate == "42501", (shape, i)


def test_upsert_and_on_conflict_update_of_a_price_are_refused_at_aal1(conn, sc):
    # PostgREST's Prefer: resolution=merge-duplicates is INSERT ... ON CONFLICT DO UPDATE: both the insert and the update
    # restrictive policies must hold.
    with tx(conn) as t:
        before = t.sup("select credits_per_unit from public.credit_prices where unit = 'download_720p_minute'")[0][0]
        s = stolen_password(t, sc)
        out = s.run("insert into public.credit_prices (unit, credits_per_unit) values ('download_720p_minute', 0.01) "
                    "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit")
        assert not out.ok and out.sqlstate == "42501", out
        assert t.sup("select credits_per_unit from public.credit_prices where unit = 'download_720p_minute'")[0][0] == before


def test_aal1_cannot_switch_the_gate_off_or_shed_its_factor(conn, sc):
    with tx(conn) as t:
        s = stolen_password(t, sc)
        assert not s.run("update public.owner_security_settings set admin_aal2_required = false").ok
        assert s.value("select public.disable_admin_mfa() ->> 'ok'") in ("false", None)
        # Shedding the factor would turn "verified factor, aal1" into "no factor" (never refused). The API roles hold no
        # privilege on auth.mfa_factors (as on Supabase; GoTrue's own unenroll of a verified factor needs aal2).
        assert not s.run("delete from auth.mfa_factors where user_id = auth.uid()").ok
        assert not s.run("update auth.mfa_factors set status = 'unverified' where user_id = auth.uid()").ok
        assert t.sup("select admin_aal2_required from public.owner_security_settings") == [(True,)]
        assert t.as_(sc.operator).value("select public.admin_aal_ok()") is False


def _non_admin_answers(t: Tx, who):
    s = t.as_(who)
    outs = (s.run("insert into public.credit_prices (unit, credits_per_unit) values ('breach_oracle', 1)"),
            s.run("insert into public.credit_prices (unit, credits_per_unit) values ('download_720p_minute', 1) "
                  "on conflict (unit) do update set credits_per_unit = 2"),
            s.run("update public.credit_prices set note = 'x' where unit = 'download_720p_minute'"),
            s.run("delete from public.credit_prices where unit = 'download_720p_minute'"),
            s.run("select public.grant_credits(%s, 1, 'oracle')", [who.uid]))
    return [(o.ok, o.sqlstate, o.error, o.rowcount if o.ok else None) for o in outs]


def test_a_non_admin_learns_nothing_about_the_gate_or_its_factor_from_the_finance_writes(conn, sc):
    # Postgres names a failing RESTRICTIVE policy in its error ("credit_prices_insert_mfa"), but only after the permissive
    # is_platform_admin() check passed: a non-admin gets the same generic answer with the gate off, on, enrolled or not.
    # (admin_aal_ok() itself is callable by any signed-in user since 0107 and reports the gate and the caller's own factor: that
    # is 0107's surface, not 0271's, and tells nobody anything about another account.)
    seen = []
    for gate, factor in ((False, False), (True, False), (True, True)):
        with tx(conn) as t:
            if gate:
                gate_on(t)
            if factor:
                enrolled(t, sc.bob.actor)
            seen.append(_non_admin_answers(t, sc.bob.actor))
    assert seen[0] == seen[1] == seen[2], seen
    assert all(not ok for ok, *_ in (seen[0][0], seen[0][1], seen[0][4]))
    assert seen[0][2][3] == seen[0][3][3] == 0


def test_with_the_gate_off_the_aal1_admin_keeps_grant_and_price_writes(conn, sc):
    with tx(conn) as t:
        enrolled(t, sc.operator)
        before = t.sup("select balance from public.credit_accounts where org_id = %s", [sc.bob.org])[0][0]
        s = t.as_(sc.operator)
        assert s.run("select public.grant_credits(%s, 1, 'gate off')", [sc.bob.org]).ok
        assert s.run("insert into public.credit_prices (unit, credits_per_unit) values ('breach_gate_off', 1) "
                     "on conflict (unit) do update set credits_per_unit = 2").ok
        assert s.run("insert into public.credit_prices (unit, credits_per_unit) values ('breach_gate_off', 1) "
                     "on conflict (unit) do update set credits_per_unit = 2").rowcount == 1
        assert s.run("update public.credit_prices set credits_per_unit = 3 where unit = 'breach_gate_off'").rowcount == 1
        assert s.run("delete from public.credit_prices where unit = 'breach_gate_off'").rowcount == 1
        assert t.sup("select balance from public.credit_accounts where org_id = %s", [sc.bob.org])[0][0] == before + Decimal(1)


def test_with_the_gate_on_the_service_role_and_the_table_owner_are_not_asked(conn, sc):
    # service_role holds only SELECT on credit_prices (0020), so its side is the grant and the read; the SQL editor (table owner)
    # bypasses RLS and keeps the break-glass price fix.
    with tx(conn) as t:
        gate_on(t)
        before = t.sup("select balance from public.credit_accounts where org_id = %s", [sc.bob.org])[0][0]
        s = t.as_(SERVICE)
        assert s.run("select public.grant_credits(%s, 1, 'service, gate on')", [sc.bob.org]).ok
        assert s.value("select count(*) from public.credit_prices") > 0
        assert t.sup("select balance from public.credit_accounts where org_id = %s", [sc.bob.org])[0][0] == before + Decimal(1)
        assert t.sup("insert into public.credit_prices (unit, credits_per_unit) values ('breach_sql_editor', 1) returning 1") == [(1,)]
        assert t.sup("delete from public.credit_prices where unit = 'breach_sql_editor' returning 1") == [(1,)]
