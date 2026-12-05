"""Breach on #1289 (migration 0289), the part that stays with 0289: set_inbox_org_share.

  * BR-1289-04  set_inbox_org_share (0090), the sibling of set_inbox_quota_ceiling, asked no second factor: with
                owner_security_settings.admin_aal2_required on, a password-only (aal1) platform owner or admin changed the
                share of the YouTube quota one workspace may spend. 0289 gates it (NS401 after the existing 42501).

The round's other findings went elsewhere: the money and catalogue writes (BR-1289-01, -05) to 0271 (#1015), the operator
channel's credential and the OAuth routes (BR-1289-08, -02, -07, -03, -06) to 0292
(tests/security/test_sec_breach_channel_creds_aal_0292.py on its own branch).
"""

from __future__ import annotations

import json
import time
from contextlib import contextmanager

import pytest
from psycopg import sql

import sec_db
from sec_db import Session, user



def _now() -> int:
    return int(time.time())


def aal1() -> dict:
    return {"aal": "aal1", "amr": [{"method": "password", "timestamp": _now() - 30}]}


def aal2(minutes_ago: float = 1) -> dict:
    return {"aal": "aal2", "amr": [{"method": "password", "timestamp": _now() - 3600},
                                    {"method": "totp", "timestamp": _now() - int(minutes_ago * 60)}]}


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

    def as_(self, who, claims: dict) -> Session:
        self.conn.execute("reset role")
        c = {**who.claims(), **claims}
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(c)])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
        return self.s

    def raw_claims(self, claims: str, role: str = "authenticated") -> Session:
        self.conn.execute("reset role")
        self.conn.execute("select set_config('request.jwt.claims', %s, true)", [claims])
        self.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(role)))
        return self.s

    def gate_on_with_factor(self, who):
        self.su("update public.owner_security_settings set admin_aal2_required = true returning 1")
        self.su("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [who.uid])

    def platform_admin(self, name="breach1289admin"):
        who = user(name, f"{name}@op.test")
        self.su("insert into auth.users (id, email, email_confirmed_at) values (%s, %s, now()) returning 1", [who.uid, who.email])
        self.su("insert into public.app_members (user_id, email, role) values (%s, %s, 'admin') returning 1", [who.uid, who.email])
        return who


@contextmanager
def world(conn):
    with conn.transaction(force_rollback=True):
        conn.execute("select set_config('request.jwt.claims', '', true)")
        yield World(conn)
        conn.execute("reset role")


def _actor(w: World, sc, who: str):
    return sc.operator if who == "owner" else w.platform_admin()


# ── BR-1289-04: set_inbox_org_share ──────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["owner", "admin"])
def test_gate_on_aal1_owner_or_admin_cannot_change_the_inbox_org_share(conn, sc, who):
    # BR-1289-04 (low, fixed by 0289). 0289 gates set_inbox_quota_ceiling and, since this finding, its 0090 sibling, the share of that YouTube quota one
    # workspace may spend (1..100 %).
    with world(conn) as w:
        actor = _actor(w, sc, who)
        w.gate_on_with_factor(actor)
        before = w.suv("select org_share_percent from public.inbox_settings")
        out = w.as_(actor, aal1()).run("select public.set_inbox_org_share(100)")
        after = w.suv("select org_share_percent from public.inbox_settings")
    assert not out.ok and out.sqlstate == "NS401", (
        f"BR-1289-04: a password-only platform {who} changed the inbox's per-workspace quota share: {out!r}")
    assert after == before


def test_a_non_admin_is_refused_by_set_inbox_org_share_with_42501(conn, sc):
    # Control for BR-1289-04's fix: the gate must come after the existing refusal (no NS401 oracle for a non-admin).
    with world(conn) as w:
        w.gate_on_with_factor(sc.bob.actor)
        out = w.as_(sc.bob.actor, aal1()).run("select public.set_inbox_org_share(100)")
    assert not out.ok and out.sqlstate == "42501", out
