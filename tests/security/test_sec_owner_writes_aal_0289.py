"""Migration 0289 (ledger BR-1286-03's spend-control part, BR-1289-04): the platform's spend controls ask 0107's second-factor
gate.

What would break without these (each run against the real migration chain):

  * with owner_security_settings.admin_aal2_required on, a platform owner or admin who proved only a password (aal1), or
    whose code is older than recent_mfa_minutes, changes Nightshift AI's model, limits, plan caps or pilot list
    (ai_chat_set_*, 0199), the inbox's daily YouTube quota ceiling (set_inbox_quota_ceiling, 0081) or one workspace's share
    of it (set_inbox_org_share, 0090);
  * the same person with a fresh code, or with the gate off, or with no verified factor at all (0107's lockout rule) is
    turned away, or the service key starts being admitted where it never was;
  * a signed-in non-admin's refusal changes (it must stay 42501, asked before the gate, so it learns nothing of it);
  * the guard lets a drifted body or a non-definer through, a statement-by-statement apply with a failing guard changes
    anything, or the rollback does not put back the exact earlier bodies.

The money and catalogue writes are 0271 (#1015); the operator channel's credential is 0292. Every world is rolled back.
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

MIGRATION = sec_db.REPO / "supabase" / "migrations" / "0289_spend_controls_second_factor.sql"
ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0289_spend_controls_second_factor.sql"

# md5 of prosrc, white space folded, before and after 0289. The "before" values are the live project's, read on 2026-12-05.
BODIES = {
    "public.ai_chat_set_limits(integer, integer, integer, integer)": ("d588b81289e4e6a355746f33f74a9ae5", "ee9b02b1fc8bd4bf22697aa51a49f6c7"),
    "public.ai_chat_set_model(text)": ("7afce65df91232dcf83d6264e37148d9", "3f6ed9d94cbc9e3ccb7f4148872bdf3b"),
    "public.ai_chat_set_pilot(uuid, boolean)": ("f1a6ebbb896c8a186dc74c2afd529988", "7e88cd31bfeaefa7b1b0340fae635920"),
    "public.ai_chat_set_plan_cap(text, integer)": ("c186c4f59d5f45cc72a5d423f185913f", "ea06f29efa70627a028c51f415ad5d2c"),
    "public.set_inbox_quota_ceiling(integer)": ("a4abbea48673384196de2986c06923b1", "76f170ab1c14d617b3a4e8fbe4ecb7e9"),
    "public.set_inbox_org_share(integer)": ("9b17b3f30b4c7130687b71020949c210", "256b5debe38a766ed46f1295c6011c1f"),
}

# A call per gated function, with arguments that succeed for the platform owner. `{org}` is another workspace.
OWNER_CALLS = {
    "ai_chat_set_limits": "select public.ai_chat_set_limits(1000, 5, 50, 3)",
    "ai_chat_set_model": "select public.ai_chat_set_model('lab-hidden-1')",
    "ai_chat_set_pilot": "select public.ai_chat_set_pilot('{org}', true)",
    "ai_chat_set_plan_cap": "select public.ai_chat_set_plan_cap('free', 7)",
    "set_inbox_quota_ceiling": "select public.set_inbox_quota_ceiling(123)",
    "set_inbox_org_share": "select public.set_inbox_org_share(40)",
}
# A platform ADMIN (not the owner) may call these; ai_chat_set_* are 0182's owner-only (owner_analytics_is_owner()).
ADMIN_CALLS = {k: v for k, v in OWNER_CALLS.items() if not k.startswith("ai_chat_")}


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
        """The SQL editor, a seed or a migration: the database owner with no API claims."""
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

    def seed(self):
        # ai_chat_set_model takes a text model the registry knows ('describe'); the scenario's hidden model becomes one here.
        self.su("update public.model_registry set capabilities = array_append(capabilities, 'describe') "
                "where id = 'lab-hidden-1' returning 1")


@contextmanager
def world(conn):
    with conn.transaction(force_rollback=True):
        conn.execute("select set_config('request.jwt.claims', '', true)")
        w = World(conn)
        w.seed()
        yield w
        conn.execute("reset role")


def call(s: Session, sc, name: str, calls=OWNER_CALLS):
    return s.run(calls[name].format(org=sc.bob.org))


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
        out = call(w.as_(sc.operator, aal2(5) if state == "fresh aal2" else aal1()), sc, name)
    assert out.ok, (name, state, out)


@pytest.mark.parametrize("name", sorted(ADMIN_CALLS))
def test_admin_with_a_fresh_code_is_not_refused(conn, sc, name):
    with world(conn) as w:
        w.gate(True)
        adm = w.platform_admin()
        w.factor(adm)
        out = call(w.as_(adm, aal2(5)), sc, name, ADMIN_CALLS)
    assert out.ok, (name, out)


@pytest.mark.parametrize("name", sorted(OWNER_CALLS))
def test_a_non_admin_is_still_refused_with_42501_before_the_gate_is_asked(conn, sc, name):
    # Bob owns a workspace, Dana belongs to the operator's: neither is on the platform roster. With the gate on and a factor
    # on the account the answer is still 42501, never NS401 (which would tell them the gate exists and they passed the role).
    for who in (sc.bob.actor, sc.dana):
        with world(conn) as w:
            w.gate(True)
            w.factor(who)
            out = call(w.as_(who, aal1()), sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, who.name, out)


@pytest.mark.parametrize("name", sorted(OWNER_CALLS))
def test_the_service_key_and_no_jwt_are_refused_as_before_not_waved_through(conn, sc, name):
    # None of the six admitted the service key or a call with no JWT; with no uid admin_aal_ok() is true, so only the first
    # refusal (or the missing grant) can keep them out, and it must still.
    with world(conn) as w:
        w.gate(True)
        out = call(w.as_(SERVICE, {}), sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, out)
        out = call(w.no_jwt(), sc, name)
        assert not out.ok and out.sqlstate == "42501", (name, out)


def test_the_gate_is_asked_after_the_existing_refusal_in_every_body(conn):
    with as_superuser(conn, commit=False) as su:
        for sig in BODIES:
            src = su.value("select prosrc from pg_proc where oid = to_regprocedure(%s)", [sig])
            assert src.index("errcode = '42501'") < src.index("admin_aal_ok()"), sig
            assert src.count("raise exception 'mfa_required' using errcode = 'NS401';") == 1, sig


# ── the file itself: md5 guard, statement-by-statement apply, rollback ────────────────────────────────────────────────

def _md5s(s: Session):
    return {sig: s.value("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                         "where oid = to_regprocedure(%s)", [sig]) for sig in BODIES}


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


def test_the_lab_holds_0289s_bodies(conn):
    with as_superuser(conn, commit=False) as su:
        assert _md5s(su) == {k: v[1] for k, v in BODIES.items()}


def test_the_rollback_puts_back_the_live_bodies_and_0289_applies_again_statement_by_statement(conn, sc):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        assert _md5s(su) == {k: v[0] for k, v in BODIES.items()}
        # The hole is back after the rollback (that is what it undoes) ...
        su.rows("update public.owner_security_settings set admin_aal2_required = true returning 1")
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [sc.operator.uid])
        su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({**sc.operator.claims(), **aal1()})])
        su.conn.execute("set local role authenticated")
        assert su.run("select public.set_inbox_quota_ceiling(77)").ok
        su.conn.execute("reset role")
        su.conn.execute("select set_config('request.jwt.claims', '', true)")
        # ... a second rollback is a no-op, and 0289 applies again, statement by statement, and twice.
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        for _ in range(2):
            for st in statements(MIGRATION.read_text(encoding="utf-8")):
                su.conn.execute(st)
        assert _md5s(su) == {k: v[1] for k, v in BODIES.items()}
        assert su.value("select array_agg(proacl::text order by oid) from pg_proc where proname in "
                        "('set_inbox_org_share', 'ai_chat_set_model')") == ["{postgres=X/postgres,authenticated=X/postgres}"] * 2


@pytest.mark.parametrize("drift", ["body", "not_definer", "search_path", "owner"])
def test_a_drifted_function_stops_a_statement_by_statement_apply_before_anything_changes(conn, drift):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        if drift == "body":
            src = su.value("select pg_get_functiondef('public.set_inbox_quota_ceiling(integer)'::regprocedure)")
            su.conn.execute(src.replace("begin\n", "begin\n  -- drifted\n", 1))
            name = "set_inbox_quota_ceiling"
        elif drift == "not_definer":
            # create or replace keeps SECURITY INVOKER if it finds it: block 0 must refuse it.
            su.conn.execute("alter function public.ai_chat_set_model(text) security invoker")
            name = "ai_chat_set_model"
        elif drift == "search_path":
            su.conn.execute("alter function public.set_inbox_org_share(integer) set search_path = public")
            name = "set_inbox_org_share"
        else:
            su.conn.execute("alter function public.ai_chat_set_pilot(uuid, boolean) owner to service_role")
            name = "ai_chat_set_pilot"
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


def test_only_block_zero_can_refuse_and_the_files_hold_no_backslash(conn):
    parts = statements(MIGRATION.read_text(encoding="utf-8"))
    kinds = []
    for st in parts[1:]:
        body = re.sub(r"--[^\n]*\n", "", st).lstrip().lower()
        kinds.append(body.split()[0] + " " + body.split()[1])
    assert set(kinds) <= {"create or", "revoke all", "grant execute", "do $$"}, set(kinds)
    assert kinds[-1] == "do $$" and kinds.count("do $$") == 1
    for f in (MIGRATION, ROLLBACK):
        text = f.read_text(encoding="utf-8")
        assert chr(92) not in text
        assert not re.search(r"(?im)^\s*(begin|commit)\s*;", text)


def test_the_hashes_here_are_the_files_own(conn):
    text = MIGRATION.read_text(encoding="utf-8")
    for sig, (_old, new) in BODIES.items():
        name = sig.split("(")[0]
        m = re.search(rf"create or replace function {re.escape(name)}\(.*?as \$\$(.*?)\$\$;", text, re.S)
        assert m, sig
        assert hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", m.group(1)).encode()).hexdigest() == new, sig
