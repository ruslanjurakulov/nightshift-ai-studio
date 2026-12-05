"""Breach on #1289 (rescoped 0289), second round: what 0289's block-0 guard does not look at.

  * BR-1289-09  The guard pins the six exact signatures (body md5, owner, SECURITY DEFINER, search_path) and nothing beside
                them. Two states it lets through, applied statement by statement as the Supabase integration does, after
                which 0289 reports success and its end-state check passes while an aal1 owner still changes a spend control:
                (a) a sibling overload of one of the six names, granted to authenticated and without the gate (PostgREST
                    picks it by its parameter names, so `{"model": ...}` reaches it and `{"p_model": ...}` reaches 0289's);
                (b) public.admin_aal_ok(), the one function all six now trust, owned by a role other than postgres: that
                    role can replace it with `select true` at any time after 0289 and every gate opens. Block 0 checks only
                    that it exists.
                Either the guard refuses these by name before anything changes, or the end state holds no ungated
                overload and a postgres-owned gate; today neither.

Every world is rolled back (DDL included).
"""

from __future__ import annotations

import json
import re
import time
import uuid

from psycopg import sql

import sec_db
from sec_db import Session, as_superuser

MIGRATION = sec_db.REPO / "supabase" / "migrations" / "0289_spend_controls_second_factor.sql"
ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0289_spend_controls_second_factor.sql"

NAMES = ("ai_chat_set_limits", "ai_chat_set_model", "ai_chat_set_pilot", "ai_chat_set_plan_cap",
         "set_inbox_quota_ceiling", "set_inbox_org_share")


def _aal1() -> dict:
    return {"aal": "aal1", "amr": [{"method": "password", "timestamp": int(time.time()) - 30}]}


def _statements(text: str) -> list[str]:
    # The 0289 suite's splitter, so this file applies the migration exactly the way that suite does.
    from test_sec_owner_writes_aal_0289 import statements
    return statements(text)


def _apply_one_by_one(su: Session):
    applied, failure = 0, None
    for st in _statements(MIGRATION.read_text(encoding="utf-8")):
        out = Session(su.conn).run(st)
        if not out.ok:
            failure = out
            break
        applied += 1
    return applied, failure


def _as_aal1_owner(su: Session, sc):
    su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({**sc.operator.claims(), **_aal1()})])
    su.conn.execute("set local role authenticated")


def _back_to_su(su: Session):
    su.conn.execute("reset role")
    su.conn.execute("select set_config('request.jwt.claims', '', true)")


def test_br_1289_09a_a_planted_ungated_overload_is_refused_or_gone_after_0289(conn, sc):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        # 0199's own refusal, no second factor: what a stale hand-made copy in the live project would look like.
        su.conn.execute("""
            create function public.ai_chat_set_model(model text, note text default null) returns jsonb
              language plpgsql volatile security definer set search_path = public, pg_temp as $f$
            begin
              if not public.owner_analytics_is_owner() then
                raise exception 'owner only' using errcode = '42501';
              end if;
              update public.ai_chat_settings set model = ai_chat_set_model.model, updated_at = now() where id;
              return jsonb_build_object('model', ai_chat_set_model.model);
            end $f$""")
        su.conn.execute("revoke all on function public.ai_chat_set_model(text, text) from public")
        su.conn.execute("grant execute on function public.ai_chat_set_model(text, text) to authenticated")
        applied, failure = _apply_one_by_one(su)
        if failure is not None and applied == 0:
            assert "ai_chat_set_model" in failure.error, failure
            return
        # 0289 went through. With the gate on and a factor on the owner's account, an aal1 owner must not change the model.
        su.rows("update public.owner_security_settings set admin_aal2_required = true returning 1")
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [sc.operator.uid])
        ungated = su.value(
            "select coalesce(array_agg(oid::regprocedure::text order by oid), '{}') from pg_proc "
            "where pronamespace = 'public'::regnamespace and proname = any(%s) and position('admin_aal_ok()' in prosrc) = 0 "
            "and has_function_privilege('authenticated', oid, 'EXECUTE')", [list(NAMES)])
        _as_aal1_owner(su, sc)
        out = su.run("select public.ai_chat_set_model(model => 'breach-aal1-model')")
        _back_to_su(su)
        assert not ungated and not out.ok, (
            f"0289 applied (failure={failure}) yet ungated overloads remain {ungated}; an aal1 owner with the gate on "
            f"changed Nightshift AI's model through one: {out}")


def test_br_1289_09b_a_foreign_owned_admin_aal_ok_is_refused_by_the_guard(conn, sc):
    role = "breach_0289_" + uuid.uuid4().hex[:8]
    with as_superuser(conn, commit=False) as su:
        su.conn.execute(ROLLBACK.read_text(encoding="utf-8"))
        su.conn.execute(sql.SQL("create role {}").format(sql.Identifier(role)))
        su.conn.execute(sql.SQL("grant usage, create on schema public to {}").format(sql.Identifier(role)))
        su.conn.execute(sql.SQL("alter function public.admin_aal_ok() owner to {}").format(sql.Identifier(role)))
        applied, failure = _apply_one_by_one(su)
        if failure is not None and applied == 0:
            assert "admin_aal_ok" in failure.error, failure
            return
        # 0289 went through on a gate it does not control. Its owner opens all six afterwards, with no change to them.
        su.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(role)))
        su.conn.execute("create or replace function public.admin_aal_ok() returns boolean language sql stable as 'select true'")
        _back_to_su(su)
        su.rows("update public.owner_security_settings set admin_aal2_required = true returning 1")
        su.rows("insert into auth.mfa_factors (user_id, status) values (%s, 'verified') returning 1", [sc.operator.uid])
        _as_aal1_owner(su, sc)
        out = su.run("select public.set_inbox_quota_ceiling(9999)")
        _back_to_su(su)
        assert not out.ok, (
            f"0289 applied over admin_aal_ok() owned by {role!r} (failure={failure}); after that role replaced it, an aal1 "
            f"owner with the gate on set the inbox quota ceiling: {out}")
