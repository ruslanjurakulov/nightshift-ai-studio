"""Migration 0289, the edges its main suite (test_sec_owner_writes_aal_0289.py) does not reach.

What would break without these (each against the real migration chain, every world rolled back):

  * 0289 copied six bodies by hand: a slip in one of them (a validation dropped, a bound moved, a different error) would
    change what a fresh-aal2 owner can store. Every edge value here is run against 0289's body AND the earlier body the
    rollback puts back, and the two answers must be identical; the expected answer is pinned as well.
  * the gate is asked before validation, so with the gate on at aal1 every bad argument must answer NS401 'mfa_required'
    and nothing else: a validation error would tell a password-only session which values would be accepted, and a
    detail or hint would carry the bounds.
  * 0107's recent_mfa_minutes window: a code exactly at the limit is fresh, one second past it is stale. An off-by-one in
    either direction would lock out an owner who just typed a code or admit one whose code expired.
  * the gate is read on every call: switching admin_aal2_required (or the window) inside one session takes effect on
    the next call, with no cached verdict in either direction.
  * a refused call leaves the stored setting byte for byte as it was; an accepted one stores the new value and who set it.
"""

from __future__ import annotations

import json
import re
import uuid
from contextlib import contextmanager

import psycopg
import pytest
from psycopg import sql

import sec_db
from sec_db import Session

ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0289_spend_controls_second_factor.sql"

LONG = "a" * 10_000
UNICODE = "модель-ғ-🎬"


class World:
    def __init__(self, conn):
        self.conn = conn
        self.s = Session(conn)

    def su(self, query, params=None):
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', '', true)")
        return self.s.rows(query, params)

    def suv(self, query, params=None):
        rows = self.su(query, params)
        return rows[0][0] if rows else None

    def as_(self, who, claims: dict) -> "World":
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({**who.claims(), **claims})])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
        return self

    def call(self, query: str, params=None) -> dict:
        """The whole answer a caller sees: state, message, detail and hint, so a leak in any of them is visible."""
        try:
            with self.conn.transaction():
                cur = self.conn.execute(query, params)
                return {"ok": True, "rows": cur.fetchall()}
        except psycopg.Error as e:
            d = e.diag
            return {"ok": False, "sqlstate": e.sqlstate, "message": d.message_primary, "detail": d.message_detail,
                    "hint": d.message_hint}

    def gate(self, on: bool, minutes: int | None = None):
        self.su("update public.owner_security_settings set admin_aal2_required = %s returning 1", [on])
        if minutes is not None:
            self.su("update public.owner_security_settings set recent_mfa_minutes = %s returning 1", [minutes])

    def factor(self, who):
        self.su("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [who.uid])

    def db_now(self) -> int:
        """The transaction's own clock (now() is frozen at its start), so an age computed from it is exact."""
        return int(self.suv("select floor(extract(epoch from now()))::bigint"))

    def aal1(self) -> dict:
        return {"aal": "aal1", "amr": [{"method": "password", "timestamp": self.db_now() - 30}]}

    def aal2(self, age_seconds: int = 60) -> dict:
        t = self.db_now()
        return {"aal": "aal2", "amr": [{"method": "password", "timestamp": t - 7200},
                                        {"method": "totp", "timestamp": t - age_seconds}]}

    def stored(self) -> dict:
        """Every setting the six write, read as the database owner."""
        return {
            "ai_chat_settings": self.su("select model, max_input_chars, per_user_daily, global_daily, sessions_per_user_daily, "
                                        "updated_by, updated_at from public.ai_chat_settings"),
            "ai_chat_plan_caps": self.su("select plan_id, per_day, updated_by from public.ai_chat_plan_caps order by plan_id"),
            "ai_chat_pilot_orgs": self.su("select org_id, added_by from public.ai_chat_pilot_orgs order by org_id"),
            "inbox_settings": self.su("select daily_quota_ceiling, org_share_percent, updated_by, updated_at "
                                      "from public.inbox_settings"),
        }

    def seed(self):
        self.su("update public.model_registry set capabilities = array_append(capabilities, 'describe') "
                "where id = 'lab-hidden-1' and not ('describe' = any (capabilities)) returning 1")


@contextmanager
def world(conn, *, before_0289: bool = False):
    with conn.transaction(force_rollback=True):
        conn.execute("select set_config('request.jwt.claims', '', true)")
        w = World(conn)
        if before_0289:
            conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        w.seed()
        yield w
        conn.execute("reset role")


# ── edge values: (function, call, expected) — expected is "ok" or (sqlstate, message) ──────────────────────────────────
# `{org}` is a workspace that exists, `{ghost}` a uuid that is none.

EDGES = [
    # set_inbox_quota_ceiling: 0..10000 (0081)
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(0)", "ok"),
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(10000)", "ok"),
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(-1)", ("NS400", "invalid_ceiling")),
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(10001)", ("NS400", "invalid_ceiling")),
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(null)", ("NS400", "invalid_ceiling")),
    ("set_inbox_quota_ceiling", "select public.set_inbox_quota_ceiling(2147483647)", ("NS400", "invalid_ceiling")),
    # set_inbox_org_share: 1..100 (0090)
    ("set_inbox_org_share", "select public.set_inbox_org_share(1)", "ok"),
    ("set_inbox_org_share", "select public.set_inbox_org_share(100)", "ok"),
    ("set_inbox_org_share", "select public.set_inbox_org_share(0)", ("NS400", "invalid_share")),
    ("set_inbox_org_share", "select public.set_inbox_org_share(101)", ("NS400", "invalid_share")),
    ("set_inbox_org_share", "select public.set_inbox_org_share(-2147483648)", ("NS400", "invalid_share")),
    ("set_inbox_org_share", "select public.set_inbox_org_share(null)", ("NS400", "invalid_share")),
    # ai_chat_set_plan_cap: a known plan, 0..10000 (0199)
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('free', 0)", "ok"),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('free', 10000)", "ok"),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('free', -1)", ("NS400", "invalid_params")),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('free', 10001)", ("NS400", "invalid_params")),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('free', null)", ("NS400", "invalid_params")),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap(null, 5)", ("NS400", "invalid_params")),
    ("ai_chat_set_plan_cap", "select public.ai_chat_set_plan_cap('no-such-plan', 5)", ("NS400", "invalid_params")),
    ("ai_chat_set_plan_cap", f"select public.ai_chat_set_plan_cap('{UNICODE}', 5)", ("NS400", "invalid_params")),
    # ai_chat_set_model: a text model the registry knows (0199)
    ("ai_chat_set_model", "select public.ai_chat_set_model('lab-hidden-1')", "ok"),
    ("ai_chat_set_model", "select public.ai_chat_set_model('no-such-model')", ("NS400", "invalid_params")),
    ("ai_chat_set_model", "select public.ai_chat_set_model(null)", ("NS400", "invalid_params")),
    ("ai_chat_set_model", "select public.ai_chat_set_model('')", ("NS400", "invalid_params")),
    ("ai_chat_set_model", "select public.ai_chat_set_model('LAB-HIDDEN-1')", ("NS400", "invalid_params")),
    ("ai_chat_set_model", f"select public.ai_chat_set_model('{UNICODE}')", ("NS400", "invalid_params")),
    ("ai_chat_set_model", f"select public.ai_chat_set_model('{LONG}')", ("NS400", "invalid_params")),
    ("ai_chat_set_model", "select public.ai_chat_set_model('lab-hidden-1''; drop table public.ai_chat_settings; --')",
     ("NS400", "invalid_params")),
    ("ai_chat_set_model", "select public.ai_chat_set_model('{nodescribe}')", ("NS400", "invalid_params")),
    # ai_chat_set_pilot: a workspace that exists (0199); a null switch means off
    ("ai_chat_set_pilot", "select public.ai_chat_set_pilot('{org}', true)", "ok"),
    ("ai_chat_set_pilot", "select public.ai_chat_set_pilot('{org}', null)", "ok"),
    ("ai_chat_set_pilot", "select public.ai_chat_set_pilot(null, true)", ("NS400", "invalid_params")),
    ("ai_chat_set_pilot", "select public.ai_chat_set_pilot('{ghost}', true)", ("NS400", "invalid_params")),
    ("ai_chat_set_pilot", "select public.ai_chat_set_pilot('{ghost}', false)", ("NS400", "invalid_params")),
    # ai_chat_set_limits: no checks of its own, the table's CHECKs (0199) refuse; null keeps the stored value
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(100, 0, 0, 0)", "ok"),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(4000, 100000, 1000000, 10000)", "ok"),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(null, null, null, null)", "ok"),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(99, null, null, null)", ("23514", None)),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(4001, null, null, null)", ("23514", None)),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(null, -1, null, null)", ("23514", None)),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(null, null, 1000001, null)", ("23514", None)),
    ("ai_chat_set_limits", "select public.ai_chat_set_limits(null, null, null, 10001)", ("23514", None)),
]
BAD = [e for e in EDGES if e[2] != "ok"]


def _q(w: World, sc, query: str) -> str:
    nodescribe = w.suv("select id from public.model_registry where not ('describe' = any (capabilities)) "
                       "and id ~ '^[a-z0-9][a-z0-9._-]{0,63}$' order by id limit 1")
    assert nodescribe, "the lab needs a registry model that is not a text model"
    return query.format(org=sc.bob.org, ghost=uuid.uuid4(), nodescribe=nodescribe)


def _shape(out: dict) -> tuple:
    """What a caller learns, without values that differ by design between two runs (timestamps, uuids)."""
    if out["ok"]:
        return ("ok",)
    detail = re.sub(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00", "<ts>", out["detail"] or "")
    return (out["sqlstate"], out["message"], detail, out["hint"])


def _edge_id(e):
    return f"{e[0]}:{e[1].split('(', 1)[1][:40]}"


@pytest.mark.parametrize("edge", EDGES, ids=[_edge_id(e) for e in EDGES])
def test_each_functions_own_validation_is_unchanged_at_fresh_aal2(conn, sc, edge):
    name, query, expected = edge
    answers = {}
    for before in (True, False):
        with world(conn, before_0289=before) as w:
            w.gate(True)
            w.factor(sc.operator)
            q = _q(w, sc, query)
            # The earlier body asks no factor; give both the same fresh session so only the body differs.
            out = w.as_(sc.operator, w.aal2(60)).call(q)
            answers["0289" if not before else "before"] = out
    assert _shape(answers["0289"]) == _shape(answers["before"]), (name, answers)
    got = answers["0289"]
    if expected == "ok":
        assert got["ok"], (name, got)
    else:
        assert not got["ok"] and got["sqlstate"] == expected[0], (name, got)
        if expected[1] is not None:
            assert got["message"] == expected[1], (name, got)


@pytest.mark.parametrize("edge", BAD, ids=[_edge_id(e) for e in BAD])
def test_gate_on_aal1_a_bad_argument_answers_mfa_required_and_nothing_about_the_value(conn, sc, edge):
    # The gate comes before validation: a password-only session must not learn which values would pass (no NS400, no
    # check-constraint name, no bounds in a detail or hint), and nothing is stored.
    name, query, _ = edge
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        q = _q(w, sc, query)
        before = w.stored()
        out = w.as_(sc.operator, w.aal1()).call(q)
        after = w.stored()
    assert not out["ok"] and out["sqlstate"] == "NS401" and out["message"] == "mfa_required", (name, out)
    assert out["detail"] is None and out["hint"] is None, (name, out)
    assert after == before, name


@pytest.mark.parametrize("edge", BAD, ids=[_edge_id(e) for e in BAD])
def test_a_non_admin_with_a_bad_argument_still_gets_42501_not_the_gate_or_the_validation(conn, sc, edge):
    name, query, _ = edge
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.bob.actor)
        q = _q(w, sc, query)
        out = w.as_(sc.bob.actor, w.aal1()).call(q)
    assert not out["ok"] and out["sqlstate"] == "42501", (name, out)
    assert out["detail"] is None and out["hint"] is None, (name, out)


# ── the recent_mfa_minutes window ─────────────────────────────────────────────────────────────────────────────────────

GOOD = {
    "ai_chat_set_limits": "select public.ai_chat_set_limits(1000, 5, 50, 3)",
    "ai_chat_set_model": "select public.ai_chat_set_model('lab-hidden-1')",
    "ai_chat_set_pilot": "select public.ai_chat_set_pilot('{org}', true)",
    "ai_chat_set_plan_cap": "select public.ai_chat_set_plan_cap('free', 7)",
    "set_inbox_quota_ceiling": "select public.set_inbox_quota_ceiling(123)",
    "set_inbox_org_share": "select public.set_inbox_org_share(40)",
}


@pytest.mark.parametrize("name", sorted(GOOD))
@pytest.mark.parametrize("minutes", [5, 480, 1440])
def test_a_code_exactly_at_the_window_is_accepted_and_one_second_older_is_refused(conn, sc, name, minutes):
    # 0107: refused when the age is greater than recent_mfa_minutes * 60. The amr timestamp is computed from the
    # transaction's own now(), so the age is exact to the second.
    for age, accepted in ((minutes * 60 - 1, True), (minutes * 60, True), (minutes * 60 + 1, False)):
        with world(conn) as w:
            w.gate(True, minutes)
            w.factor(sc.operator)
            q = _q(w, sc, GOOD[name])  # before as_(): _q reads as the database owner, which resets the caller
            before = w.stored()
            out = w.as_(sc.operator, w.aal2(age)).call(q)
            after = w.stored()
        if accepted:
            assert out["ok"], (name, minutes, age, out)
            assert after != before, (name, minutes, age)
        else:
            assert not out["ok"] and out["sqlstate"] == "NS401", (name, minutes, age, out)
            assert after == before, (name, minutes, age)


@pytest.mark.parametrize("name", sorted(GOOD))
def test_aal2_with_no_code_timestamp_is_not_refused_as_stale(conn, sc, name):
    # Pins 0107's rule as 0289 inherits it: an aal2 token whose amr names no authenticator has no age, so the window
    # cannot refuse it. If 0107 is ever tightened this test is the one to change, deliberately.
    with world(conn) as w:
        w.gate(True, 5)
        w.factor(sc.operator)
        q = _q(w, sc, GOOD[name])
        claims = {"aal": "aal2", "amr": [{"method": "password", "timestamp": w.db_now() - 86400}]}
        out = w.as_(sc.operator, claims).call(q)
    assert out["ok"], (name, out)


# ── the gate switched within one session ──────────────────────────────────────────────────────────────────────────────

INBOX_STEPS = [(False, 11), (True, 12), (False, 13), (True, 14), (False, 15)]


@pytest.mark.parametrize("fn,column", [("set_inbox_quota_ceiling", "daily_quota_ceiling"),
                                       ("set_inbox_org_share", "org_share_percent")])
def test_switching_the_gate_off_and_on_in_one_session_takes_effect_on_the_next_call(conn, sc, fn, column):
    with world(conn) as w:
        w.factor(sc.operator)
        stored = w.suv(f"select {column} from public.inbox_settings")
        for on, value in INBOX_STEPS:
            w.gate(on)
            out = w.as_(sc.operator, w.aal1()).call(f"select public.{fn}(%s)", [value])
            now_stored = w.suv(f"select {column} from public.inbox_settings")
            if on:
                assert not out["ok"] and out["sqlstate"] == "NS401", (fn, on, value, out)
                assert now_stored == stored, (fn, on, value)
            else:
                assert out["ok"], (fn, on, value, out)
                assert now_stored == value, (fn, on, value)
                stored = value


def test_switching_the_gate_in_one_session_holds_for_the_owner_only_functions_too(conn, sc):
    with world(conn) as w:
        w.factor(sc.operator)
        for on, cap in [(False, 21), (True, 22), (False, 23), (True, 24)]:
            w.gate(on)
            out = w.as_(sc.operator, w.aal1()).call("select public.ai_chat_set_plan_cap('free', %s)", [cap])
            got = w.suv("select per_day from public.ai_chat_plan_caps where plan_id = 'free'")
            if on:
                assert not out["ok"] and out["sqlstate"] == "NS401", (on, cap, out)
                assert got == cap - 1, (on, cap, got)
            else:
                assert out["ok"] and got == cap, (on, cap, out, got)


def test_narrowing_the_window_in_one_session_turns_the_same_code_stale_and_widening_it_back_admits_it(conn, sc):
    with world(conn) as w:
        w.factor(sc.operator)
        w.gate(True, 480)
        claims = w.aal2(10 * 60)  # one code, ten minutes old, kept for the whole session
        for minutes, value, accepted in [(480, 31, True), (5, 32, False), (10, 33, True), (9, 34, False), (1440, 35, True)]:
            w.gate(True, minutes)
            out = w.as_(sc.operator, claims).call("select public.set_inbox_quota_ceiling(%s)", [value])
            assert out["ok"] is accepted, (minutes, value, out)
            if not accepted:
                assert out["sqlstate"] == "NS401", out
        assert w.suv("select daily_quota_ceiling from public.inbox_settings") == 35


# ── what is stored after a refused and an accepted call ───────────────────────────────────────────────────────────────

def _changed(name: str, before: dict, after: dict, uid: str, sc) -> None:
    if name == "ai_chat_set_limits":
        row = after["ai_chat_settings"][0]
        assert row[1:5] == (1000, 5, 50, 3) and str(row[5]) == uid, row
    elif name == "ai_chat_set_model":
        row = after["ai_chat_settings"][0]
        assert row[0] == "lab-hidden-1" and str(row[5]) == uid, row
    elif name == "ai_chat_set_pilot":
        assert (str(sc.bob.org), uid) in [(str(a), str(b)) for a, b in after["ai_chat_pilot_orgs"]], after
    elif name == "ai_chat_set_plan_cap":
        assert ("free", 7, uid) in [(p, d, str(u)) for p, d, u in after["ai_chat_plan_caps"]], after
    elif name == "set_inbox_quota_ceiling":
        row = after["inbox_settings"][0]
        assert row[0] == 123 and str(row[2]) == uid, row
    else:
        row = after["inbox_settings"][0]
        assert row[1] == 40 and str(row[2]) == uid, row
    # Only the setting it owns moves.
    owns = {"ai_chat_set_limits": "ai_chat_settings", "ai_chat_set_model": "ai_chat_settings",
            "ai_chat_set_pilot": "ai_chat_pilot_orgs", "ai_chat_set_plan_cap": "ai_chat_plan_caps",
            "set_inbox_quota_ceiling": "inbox_settings", "set_inbox_org_share": "inbox_settings"}[name]
    for table in before:
        if table != owns:
            assert before[table] == after[table], (name, table)


@pytest.mark.parametrize("name", sorted(GOOD))
def test_a_refused_call_stores_nothing_and_the_same_call_with_a_fresh_code_stores_it(conn, sc, name):
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        q = _q(w, sc, GOOD[name])
        # Make sure the accepted call is a real change, not a write of the value already there.
        if name == "ai_chat_set_pilot":
            w.su("delete from public.ai_chat_pilot_orgs where org_id = %s returning 1", [sc.bob.org])
        start = w.stored()
        for claims in (w.aal1(), w.aal2(480 * 60 + 1)):
            out = w.as_(sc.operator, claims).call(q)
            assert not out["ok"] and out["sqlstate"] == "NS401", (name, out)
            assert w.stored() == start, name
        out = w.as_(sc.operator, w.aal2(60)).call(q)
        assert out["ok"], (name, out)
        after = w.stored()
        assert after != start, name
        _changed(name, start, after, sc.operator.uid, sc)


def test_a_refused_pilot_switch_off_keeps_the_workspace_in_the_pilot(conn, sc):
    # The delete branch of ai_chat_set_pilot: refusing it must not remove an existing pilot either.
    with world(conn) as w:
        w.gate(True)
        w.factor(sc.operator)
        w.su("insert into public.ai_chat_pilot_orgs (org_id) values (%s) on conflict (org_id) do nothing returning 1",
             [sc.bob.org])
        out = w.as_(sc.operator, w.aal1()).call("select public.ai_chat_set_pilot(%s, false)", [sc.bob.org])
        assert not out["ok"] and out["sqlstate"] == "NS401", out
        assert w.suv("select count(*) from public.ai_chat_pilot_orgs where org_id = %s", [sc.bob.org]) == 1
        out = w.as_(sc.operator, w.aal2(60)).call("select public.ai_chat_set_pilot(%s, false)", [sc.bob.org])
        assert out["ok"], out
        assert w.suv("select count(*) from public.ai_chat_pilot_orgs where org_id = %s", [sc.bob.org]) == 0
