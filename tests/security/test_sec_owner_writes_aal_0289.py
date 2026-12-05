"""Migration 0289 (ledger BR-1286-03): the platform's money, price, spend-control and credential writes ask 0107's
second-factor gate.

What would break without these (each run against the real migration chain):

  * with owner_security_settings.admin_aal2_required on, a platform owner or admin who proved only a password (aal1), or
    whose code is older than recent_mfa_minutes, mints credits (grant_credits), moves an API balance, seals an operator
    channel token, changes the friend-invite reward, Nightshift AI's model / limits / plan caps / pilot list or the inbox's
    YouTube quota ceiling, or writes the credit price list, the API price list, provider billing settings, a provider
    top-up or a model's availability through the REST API (Breach on #1285: grant_credits(<other org>, 100000000) at aal1);
  * the same person with a fresh code, or with the gate off, or with no verified factor at all (0107's lockout rule) is
    turned away;
  * the worker and the SQL editor (credits_trusted_caller: the service key, or no JWT) lose grant_credits or
    api_adjust_balance, or the seven functions that never admitted them start to;
  * a signed-in non-admin's refusal changes (it must stay 42501, asked before the gate, so it learns nothing of it);
  * the guard lets a drifted body or policy through, a statement-by-statement apply with a failing guard changes anything,
    or the rollback does not put back the exact earlier bodies and policies.

Every world is built in one rolled-back transaction.
"""

from __future__ import annotations

import hashlib
import json
import re
import time
from contextlib import contextmanager

import pytest
from psycopg import sql

import sec_db
from sec_db import SERVICE, Session, as_superuser, user
from sec_scenario import DEFAULT_ORG

MIGRATION = sec_db.REPO / "supabase" / "migrations" / "0289_owner_writes_second_factor.sql"
ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0289_owner_writes_second_factor.sql"

TOKEN = "1//0gOPERATORrefreshTOKEN" + "a" * 20
META = json.dumps({"youtube_channel_id": "UCchronos", "youtube_channel_title": "Chronos", "scopes": [
    "https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"]})

# The bodies (md5 of prosrc, white space folded) and policies (md5 of qual|with_check as pg_policies prints them with public on
# the search_path) before and after 0289. The "before" values are the live project's, read on 2026-12-05.
BODIES = {
    "public.grant_credits(uuid, numeric, text)": ("63108088b6f70a8e1d7fbb8e416aa3ab", "874bdfa750d62a3609fc042b36503eb6"),
    "public.api_adjust_balance(uuid, bigint, text)": ("1730db1120c9d2932c0b2045b64c003a", "10ade931c61bad96ed4f2de632206d8e"),
    "public.store_operator_channel_token(text, text, jsonb)": ("2c2aa8e7eac6858711d98a509669f192", "7a04ea0edb84b1dbf231efeedf375165"),
    "public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)":
        ("c43dfde36e2359e72e446382579f1613", "d4d46f3010032df296ea36740459b0c1"),
    "public.ai_chat_set_limits(integer, integer, integer, integer)": ("d588b81289e4e6a355746f33f74a9ae5", "ee9b02b1fc8bd4bf22697aa51a49f6c7"),
    "public.ai_chat_set_model(text)": ("7afce65df91232dcf83d6264e37148d9", "3f6ed9d94cbc9e3ccb7f4148872bdf3b"),
    "public.ai_chat_set_pilot(uuid, boolean)": ("f1a6ebbb896c8a186dc74c2afd529988", "7e88cd31bfeaefa7b1b0340fae635920"),
    "public.ai_chat_set_plan_cap(text, integer)": ("c186c4f59d5f45cc72a5d423f185913f", "ea06f29efa70627a028c51f415ad5d2c"),
    "public.set_inbox_quota_ceiling(integer)": ("a4abbea48673384196de2986c06923b1", "76f170ab1c14d617b3a4e8fbe4ecb7e9"),
}
POLICIES = {
    ("credit_prices", "credit_prices_insert"): ("aa75f6b05341b409b12694ad86090c67", "4df6b0db3c5305d729f52d53008ee9c9"),
    ("credit_prices", "credit_prices_update"): ("8b1673a9b6fc93d81bb07c76fb96e8cc", "bef684f347b392f2f4536584c6917115"),
    ("credit_prices", "credit_prices_delete"): ("b985f9fc32f14cba9f5fccb1ce0726c8", "7ac383595f7e569ec4b768790fdfa0e7"),
    ("api_prices", "api_prices_update"): ("8b1673a9b6fc93d81bb07c76fb96e8cc", "bef684f347b392f2f4536584c6917115"),
    ("provider_billing_settings", "provider_billing_settings_write"): ("aa75f6b05341b409b12694ad86090c67", "4df6b0db3c5305d729f52d53008ee9c9"),
    ("provider_billing_settings", "provider_billing_settings_update"): ("8b1673a9b6fc93d81bb07c76fb96e8cc", "bef684f347b392f2f4536584c6917115"),
    ("provider_topups", "provider_topups_insert"): ("aa75f6b05341b409b12694ad86090c67", "4df6b0db3c5305d729f52d53008ee9c9"),
    ("model_registry", "model_registry_admin_update"): ("4412351e3301e86e412ecdd86f4641d3", "bef684f347b392f2f4536584c6917115"),
}

# A call per gated function, with arguments that succeed for a platform owner. `{org}` is another workspace.
OWNER_CALLS = {
    "grant_credits": "select public.grant_credits('{org}', 100000000, 'lab 0289')",
    "api_adjust_balance": "select public.api_adjust_balance('{org}', 500, 'lab 0289')",
    "store_operator_channel_token": "select public.store_operator_channel_token('default', %s, %s::jsonb)",
    "set_friend_invite_settings": "select public.set_friend_invite_settings(true, 3, 50, 10, null)",
    "ai_chat_set_limits": "select public.ai_chat_set_limits(1000, 5, 50, 3)",
    "ai_chat_set_model": "select public.ai_chat_set_model('lab-hidden-1')",
    "ai_chat_set_pilot": "select public.ai_chat_set_pilot('{org}', true)",
    "ai_chat_set_plan_cap": "select public.ai_chat_set_plan_cap('free', 7)",
    "set_inbox_quota_ceiling": "select public.set_inbox_quota_ceiling(123)",
}
# Functions a platform ADMIN (not the owner) may call; ai_chat_set_* are 0182's owner-only (owner_analytics_is_owner()).
ADMIN_CALLS = {k: v for k, v in OWNER_CALLS.items() if not k.startswith("ai_chat_")}
TRUSTED = ("grant_credits", "api_adjust_balance")  # the two that admit credits_trusted_caller()

# A write per gated policy. `ok_rows` is how many rows the write touches when it is allowed; a refused INSERT is 42501, a
# refused UPDATE or DELETE touches no row (RLS filters it out).
WRITES = {
    "credit_prices_insert": ("insert into public.credit_prices (unit, credits_per_unit) values ('lab_0289_new', 1)", "insert"),
    "credit_prices_update": ("update public.credit_prices set note = 'lab 0289' where unit = 'lab_0289_seed'", "update"),
    "credit_prices_delete": ("delete from public.credit_prices where unit = 'lab_0289_seed'", "update"),
    "api_prices_update": ("update public.api_prices set note = 'lab 0289' where unit = 'video_minute'", "update"),
    "provider_billing_settings_write": ("insert into public.provider_billing_settings (provider) values ('lab0289')", "insert"),
    "provider_billing_settings_update":
        ("update public.provider_billing_settings set low_balance_days = 9 where provider = 'elevenlabs'", "update"),
    "provider_topups_insert": ("insert into public.provider_topups (provider, amount_usd) values ('elevenlabs', 5)", "insert"),
    "model_registry_admin_update": ("update public.model_registry set display_name = 'lab 0289' where id = 'lab-sold-1'", "update"),
}


def now() -> int:
    return int(time.time())


def aal1() -> dict:
    return {"aal": "aal1", "amr": [{"method": "password", "timestamp": now() - 30}]}


def aal2(minutes_ago: float = 1) -> dict:
    return {"aal": "aal2", "amr": [{"method": "password", "timestamp": now() - 3600},
                                    {"method": "totp", "timestamp": now() - int(minutes_ago * 60)}]}


class World:
    """One rolled-back transaction in which the caller can change."""

    def __init__(self, conn):
        self.conn = conn
        self.s = Session(conn)

    def su(self, query, params=None):
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', '', true)")
        return self.s.rows(query, params)

    def as_(self, who, claims: dict) -> Session:
        self.conn.execute("reset role")
        c = {**who.claims(), **claims}
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(c)])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
        return self.s

    def no_jwt(self) -> Session:
        """The SQL editor, a seed or a migration: the database owner with no API claims (credits_trusted_caller)."""
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', '', true)")
        return self.s

    def gate(self, on: bool):
        self.su("update public.owner_security_settings set admin_aal2_required = %s returning 1", [on])

    def factor(self, who):
        self.su("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [who.uid])

    def platform_admin(self, name="lab0289admin"):
        who = user(name, f"{name}@op.test")
        self.su("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now()) returning 1", [who.uid, who.email])
        self.su("insert into public.app_members (user_id, email, role) values (%s, %s, 'admin') returning 1", [who.uid, who.email])
        return who

    def seed_price(self):
        self.su("insert into public.credit_prices (unit, credits_per_unit) values ('lab_0289_seed', 2) returning 1")
        # ai_chat_set_model takes a text model the registry knows ('describe'); the scenario's hidden model becomes one here.
        self.su("update public.model_registry set capabilities = array_append(capabilities, 'describe') "
                "where id = 'lab-hidden-1' returning 1")


@contextmanager
def world(conn):
    with conn.transaction(force_rollback=True):
        conn.execute("select set_config('request.jwt.claims', '', true)")
        w = World(conn)
        w.seed_price()
        yield w
        conn.execute("reset role")


def call(s: Session, sc, name: str, calls=OWNER_CALLS):
    params = [TOKEN, META] if name == "store_operator_channel_token" else None
    return s.run(calls[name].format(org=sc.bob.org), params)


def write_refused(out, kind) -> bool:
    if kind == "insert":
        return not out.ok and out.sqlstate == "42501"
    return out.ok and out.rowcount == 0


def write_allowed(out, kind) -> bool:
    return out.ok and out.rowcount == 1


# ── the hole (BR-1286-03), moved here from Breach's tests/security/test_sec_breach_owner_reads_aal_0286.py ─────────────

def test_gate_on_aal1_owner_cannot_mint_credits_through_grant_credits(conn, sc):
    # B1286-3 (older than 0286, same gate): 0107 left grant_credits() on is_platform_admin() alone ("observed, not capped").
    # With the gate on, the stolen-password session the gate exists for still minted up to 100,000,000 credits into any
    # workspace, outside owner_grant_credits' caps and second-factor check.
    with as_superuser(conn, commit=False) as su:
        own = su.value("select public.default_org_id()")
        target = su.value("select id from public.organizations where id <> %s order by created_at limit 1", [own])
        su.rows("update public.owner_security_settings set admin_aal2_required = true returning 1")
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [sc.operator.uid])
        before = su.value("select coalesce((select balance from public.credit_accounts where org_id = %s), 0)", [target])
        claims = {"role": "authenticated", "sub": sc.operator.uid, "email": sc.operator.email, **aal1()}
        su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        su.conn.execute("set local role authenticated")
        assert su.value("select public.admin_aal_ok()") is False, "lab precondition: 0107 refuses this session"
        mint = su.run("select public.grant_credits(%s, 100000000, 'breach aal1')", [target])
        su.conn.execute("reset role")
        su.conn.execute("select set_config('request.jwt.claims', '', true)")
        after = su.value("select coalesce((select balance from public.credit_accounts where org_id = %s), 0)", [target])
    assert not mint.ok and mint.sqlstate == "NS401", (
        f"B1286-3: with the second-factor gate on, a password-only owner minted credits: {mint!r}")
    assert "mfa_required" in mint.error
    assert after == before


# ── every gated function: refused at aal1 and stale, allowed otherwise ────────────────────────────────────────────────

@pytest.mark.parametrize("name", sorted(OWNER_CALLS))
@pytest.mark.parametrize("session", ["aal1", "stale"])
def test_gate_on_owner_without_a_fresh_code_is_refused_by_every_gated_function(conn, sc, name, session):
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        claims = aal1() if session == "aal1" else aal2(9 * 60)  # 0107's default window is 480 minutes
        out = call(w.as_(sc.operator, claims), sc, name)
    assert not out.ok and out.sqlstate == "NS401" and "mfa_required" in out.error, (name, session, out)


@pytest.mark.parametrize("name", sorted(ADMIN_CALLS))
@pytest.mark.parametrize("session", ["aal1", "stale"])
def test_gate_on_admin_without_a_fresh_code_is_refused_too(conn, sc, name, session):
    with world(conn) as w:
        w.gate(True)
        adm = w.platform_admin()
        w.factor(adm)
        claims = aal1() if session == "aal1" else aal2(9 * 60)
        out = call(w.as_(adm, claims), sc, name, ADMIN_CALLS)
    assert not out.ok and out.sqlstate == "NS401", (name, session, out)


@pytest.mark.parametrize("name", sorted(OWNER_CALLS))
@pytest.mark.parametrize("state", ["fresh aal2", "gate off", "no factor"])
def test_owner_with_a_fresh_code_or_the_gate_off_or_no_factor_is_not_refused(conn, sc, name, state):
    with world(conn) as w:
        w.gate(state != "gate off")
        if state != "no factor":
            w.factor(sc.operator)
        claims = aal2(5) if state == "fresh aal2" else aal1()
        out = call(w.as_(sc.operator, claims), sc, name)
        if name == "store_operator_channel_token":
            w.su("delete from vault.secrets returning 1")
    assert out.ok, (name, state, out)


@pytest.mark.parametrize("name", sorted(ADMIN_CALLS))
def test_admin_with_a_fresh_code_is_not_refused(conn, sc, name):
    with world(conn) as w:
        w.gate(True)
        adm = w.platform_admin()
        w.factor(adm)
        out = call(w.as_(adm, aal2(5)), sc, name, ADMIN_CALLS)
        if name == "store_operator_channel_token":
            w.su("delete from vault.secrets returning 1")
    assert out.ok, (name, out)


@pytest.mark.parametrize("name", sorted(OWNER_CALLS))
def test_a_non_admin_is_still_refused_with_42501_before_the_gate_is_asked(conn, sc, name):
    # Bob owns a workspace, Dana belongs to the operator's: neither is on the platform roster. With the gate on and a factor
    # on the account, the answer is still 42501, never NS401 (which would tell them the gate exists and they passed the role).
    for who in (sc.bob.actor, sc.dana):
        with world(conn) as w:
            w.gate(True)
            w.factor(who)
            out = call(w.as_(who, aal1()), sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, who.name, out)


def test_the_gate_is_asked_after_the_existing_refusal_in_every_body(conn):
    with as_superuser(conn, commit=False) as su:
        for sig in BODIES:
            src = su.value("select prosrc from pg_proc where oid = to_regprocedure(%s)", [sig])
            first = src.index("errcode = '42501'")
            gate = src.index("admin_aal_ok()")
            assert first < gate, sig
            assert src.count("raise exception 'mfa_required' using errcode = 'NS401';") == 1, sig


# ── trusted callers ───────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("name", TRUSTED)
def test_service_key_and_no_jwt_still_grant_and_adjust_with_the_gate_on(conn, sc, name):
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        assert call(w.as_(SERVICE, {}), sc, name).ok, name
        assert call(w.no_jwt(), sc, name).ok, name


@pytest.mark.parametrize("name", sorted(set(OWNER_CALLS) - set(TRUSTED)))
def test_the_other_seven_are_not_widened_to_a_trusted_caller(conn, sc, name):
    # They never admitted the service key or a call with no JWT; 0289 must not start to (no uid: admin_aal_ok() is true).
    with world(conn) as w:
        w.gate(False)
        out = call(w.no_jwt(), sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, out)
        w.conn.execute("set local role service_role")
        out = call(w.s, sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, out)


# ── every gated policy ────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("policy", sorted(WRITES))
@pytest.mark.parametrize("session", ["aal1", "stale"])
def test_gate_on_owner_or_admin_without_a_fresh_code_cannot_write_the_table(conn, sc, policy, session):
    q, kind = WRITES[policy]
    for who in ("owner", "admin"):
        with world(conn) as w:
            w.gate(True)
            actor = sc.operator if who == "owner" else w.platform_admin()
            w.factor(actor)
            out = w.as_(actor, aal1() if session == "aal1" else aal2(9 * 60)).run(q)
        assert write_refused(out, kind), (policy, who, session, out)


@pytest.mark.parametrize("policy", sorted(WRITES))
@pytest.mark.parametrize("state", ["fresh aal2", "gate off", "no factor"])
def test_owner_with_a_fresh_code_or_the_gate_off_or_no_factor_writes_the_table(conn, sc, policy, state):
    q, kind = WRITES[policy]
    with world(conn) as w:
        w.gate(state != "gate off")
        if state != "no factor":
            w.factor(sc.operator)
        out = w.as_(sc.operator, aal2(5) if state == "fresh aal2" else aal1()).run(q)
    assert write_allowed(out, kind), (policy, state, out)


@pytest.mark.parametrize("policy", sorted(WRITES))
def test_a_non_admin_still_cannot_write_the_table(conn, sc, policy):
    q, kind = WRITES[policy]
    with world(conn) as w:
        w.gate(False)
        out = w.as_(sc.bob.actor, aal1()).run(q)
    if policy == "model_registry_admin_update":
        # Bob does not even see a model's row he could update: zero rows either way.
        assert out.ok and out.rowcount == 0, out
    else:
        assert write_refused(out, kind) or (not out.ok and out.sqlstate == "42501"), (policy, out)


def test_the_service_key_still_writes_the_model_registry_with_the_gate_on(conn, sc):
    # The worker's sync (sync_model_registry, service key) bypasses row level security; the gate never reaches it.
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        out = w.as_(SERVICE, {}).run(WRITES["model_registry_admin_update"][0])
    assert out.ok and out.rowcount == 1, out


def test_the_owner_functions_of_0107_still_write_prices_at_aal2(conn, sc):
    # owner_set_credit_price is security definer: it runs as the table owner, so the new policy text is not what admits it.
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        out = w.as_(sc.operator, aal2(5)).run("select public.owner_set_credit_price('lab_0289_rpc', 3, 0)")
    assert out.ok and out.rows[0][0]["ok"] is True, out


# ── the token check, spelled without a backslash, still means 0115's ──────────────────────────────────────────────────

@pytest.mark.parametrize("bad", ["has space in it 123456", "tab" + chr(9) + "inside0123456", "unicode" + chr(233) + "0123456789"])
def test_the_operator_token_pattern_still_refuses_what_0115_refused(conn, sc, bad):
    with world(conn) as w:
        out = w.as_(sc.operator, aal1()).run("select public.store_operator_channel_token('default', %s, %s::jsonb)", [bad, META])
    assert not out.ok and out.sqlstate == "22023" and "invalid refresh token" in out.error, out


# ── the file itself: md5 guard, statement-by-statement apply, rollback ────────────────────────────────────────────────

def _md5s(s: Session):
    s.conn.execute("select set_config('search_path', 'public, pg_temp', true)")
    bodies = {sig: s.value("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                           "where oid = to_regprocedure(%s)", [sig]) for sig in BODIES}
    pols = {k: s.value("select md5(coalesce(qual, '') || '|' || coalesce(with_check, '')) from pg_policies "
                       "where schemaname = 'public' and tablename = %s and policyname = %s", list(k)) for k in POLICIES}
    return bodies, pols


def statements(text: str) -> list[str]:
    """Top-level statements, the way an applier that runs them one by one sees them: split on ';' outside quotes, dollar
    quotes and comments."""
    out, cur, i, n = [], [], 0, len(text)
    while i < n:
        c = text[i]
        if text.startswith("--", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            cur.append(text[i:j])
            i = j
        elif c == "'":
            j = i + 1
            while True:
                j = text.index("'", j)
                if text.startswith("''", j):
                    j += 2
                    continue
                break
            cur.append(text[i:j + 1])
            i = j + 1
        elif c == "$" and (m := re.match(r"\$[A-Za-z_]*\$", text[i:])):
            tag = m.group(0)
            j = text.index(tag, i + len(tag)) + len(tag)
            cur.append(text[i:j])
            i = j
        elif c == ";":
            stmt = re.sub(r"^(\s*--[^\n]*\n)+", "", "".join(cur)).strip()
            if re.sub(r"--[^\n]*", "", stmt).strip():
                out.append(stmt + ";")
            cur, i = [], i + 1
        else:
            cur.append(c)
            i += 1
    assert not re.sub(r"--[^\n]*", "", "".join(cur)).strip(), "trailing text that is not a statement"
    return out


def test_the_lab_holds_0289s_bodies_and_policies(conn):
    with as_superuser(conn, commit=False) as su:
        bodies, pols = _md5s(su)
    assert bodies == {k: v[1] for k, v in BODIES.items()}
    assert pols == {k: v[1] for k, v in POLICIES.items()}


def test_the_rollback_puts_back_the_live_bodies_and_policies_and_0289_applies_again(conn, sc):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        bodies, pols = _md5s(su)
        assert bodies == {k: v[0] for k, v in BODIES.items()}
        assert pols == {k: v[0] for k, v in POLICIES.items()}
        # The hole is back after the rollback (that is what it undoes) ...
        su.rows("update public.owner_security_settings set admin_aal2_required = true returning 1")
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [sc.operator.uid])
        su.conn.execute("select set_config('request.jwt.claims', %s, true)",
                        [json.dumps({**sc.operator.claims(), **aal1()})])
        su.conn.execute("set local role authenticated")
        assert su.run("select public.grant_credits(%s, 1, 'x')", [sc.bob.org]).ok
        su.conn.execute("reset role")
        su.conn.execute("select set_config('request.jwt.claims', '', true)")
        # ... a second rollback is a no-op, and 0289 applies again, statement by statement, and twice.
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        for _ in range(2):
            for st in statements(MIGRATION.read_text(encoding="utf-8")):
                su.conn.execute(st)
        bodies, pols = _md5s(su)
        assert bodies == {k: v[1] for k, v in BODIES.items()}
        assert pols == {k: v[1] for k, v in POLICIES.items()}


@pytest.mark.parametrize("drift", ["body", "policy", "trusted_caller"])
def test_a_drifted_object_stops_a_statement_by_statement_apply_before_anything_changes(conn, drift):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        if drift == "body":
            # set_inbox_quota_ceiling with one extra comment line: not 0081's body, not 0289's.
            src = su.value("select pg_get_functiondef('public.set_inbox_quota_ceiling(integer)'::regprocedure)")
            su.conn.execute(src.replace("begin\n", "begin\n  -- drifted\n", 1))
            name = "set_inbox_quota_ceiling"
        elif drift == "policy":
            su.conn.execute("alter policy provider_topups_insert on public.provider_topups with check (public.is_platform_admin())")
            name = "provider_topups_insert"
        else:
            src = su.value("select pg_get_functiondef('public.credits_trusted_caller()'::regprocedure)")
            su.conn.execute(src.replace("= 'service_role'", "in ('service_role', 'authenticated')", 1))
            name = "credits_trusted_caller"
        before = _md5s(su)
        parts = statements(MIGRATION.read_text(encoding="utf-8"))
        assert parts[0].lstrip().lower().startswith("do $$"), "the guard must be the first statement"
        applied, failure = 0, None
        for st in parts:  # an applier with no wrapping transaction stops at the first error
            out = Session(su.conn).run(st)
            if not out.ok:
                failure = out
                break
            applied += 1
        assert applied == 0 and failure is not None and failure.sqlstate == "P0001", (applied, failure)
        assert name in failure.error and "0289" in failure.error, failure
        assert _md5s(su) == before


def test_only_block_zero_can_refuse(conn):
    # Every statement after the guard is a create or replace, a revoke/grant, an alter policy or the end-state check.
    parts = statements(MIGRATION.read_text(encoding="utf-8"))
    kinds = []
    for st in parts[1:]:
        body = re.sub(r"--[^\n]*\n", "", st).lstrip().lower()
        kinds.append(body.split()[0] + " " + body.split()[1])
    allowed = {"create or", "revoke all", "grant execute", "alter policy", "do $$"}
    assert set(kinds) <= allowed, set(kinds) - allowed
    assert kinds[-1] == "do $$" and kinds.count("do $$") == 1
    assert chr(92) not in MIGRATION.read_text(encoding="utf-8") and chr(92) not in ROLLBACK.read_text(encoding="utf-8")


def test_the_hashes_here_are_the_files_own(conn):
    # The body hashes this file pins are recomputed from the migration text (prosrc, white space folded).
    text = MIGRATION.read_text(encoding="utf-8")
    for sig, (_old, new) in BODIES.items():
        name = sig.split("(")[0]
        m = re.search(rf"create or replace function {re.escape(name)}\(.*?as \$\$(.*?)\$\$;", text, re.S)
        assert m, sig
        assert hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", m.group(1)).encode()).hexdigest() == new, sig
    assert DEFAULT_ORG  # the scenario's default organization holds the operator channel 'default'
