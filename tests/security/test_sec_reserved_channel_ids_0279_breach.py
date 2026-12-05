"""Breach on migration 0279 (reserved channel ids): the paths the first lab file did not walk.

The attacker holds an ordinary account and tries to end up with a channel whose id is a page of the site (/ru, /privacy):
as anon, as a viewer, an editor and an administrator of their own organization, as a member of ANOTHER organization, by
a direct insert or rename through PostgREST, through the service role's upsert, and with spellings that a lowercase
comparison alone would miss. Then the helper itself (anon, a shadowing search_path) and the file's lock budget.

Every attack here was refused when it was written; the file pins each refusal so a later migration cannot quietly
reopen it. Everything runs on the shared, rolled-back scenario (conftest ``conn`` / ``sc``), except the lock test, which
needs a second connection and so commits nothing but its own lock.
"""

from __future__ import annotations

import time
from typing import Optional

import psycopg
import pytest

import sec_db
from sec_db import ANON, SERVICE, acting, as_superuser
from sec_scenario import seat_invitee

MIGRATION = sec_db.REPO / "supabase" / "migrations" / "0279_reserved_channel_ids.sql"
CREATE = "select public.create_channel(%s, %s, %s, 'travel', '{}'::jsonb, '{}'::jsonb, null, false)"
CONSTRAINT = "channels_channel_id_not_reserved"


def refusal(s, query, params=None) -> tuple[Optional[str], str]:
    try:
        with s.conn.transaction():
            s.conn.execute(query, params)
    except psycopg.Error as e:
        return e.sqlstate, (e.diag.message_primary or "")
    return None, ""


def count(s, channel) -> int:
    s.conn.execute("reset role")
    return s.value("select count(*) from public.channels where channel_id = %s", [channel])


# ── create_channel, by every role an account can hold ───────────────────────

def test_anon_can_neither_create_a_channel_nor_call_the_helper(conn, sc):
    with acting(conn, ANON) as s:
        assert refusal(s, CREATE, ["ru", sc.alice.org, "x"])[0] == "42501"
        assert refusal(s, "select public.is_reserved_channel_id('ru')")[0] == "42501"


@pytest.mark.parametrize("role", ["viewer", "editor", "admin"])
def test_every_member_role_is_refused_a_reserved_id(conn, sc, role):
    with acting(conn, sc.invitee) as s:
        seat_invitee(s, sc)
        s.conn.execute("reset role")
        s.conn.execute("update public.org_members set role = %s where org_id = %s and user_id = %s",
                       [role, sc.alice.org, sc.invitee.uid])
        s.conn.execute("set local role authenticated")
        state, message = refusal(s, CREATE, ["privacy", sc.alice.org, "Mine"])
        # A viewer is stopped by the membership check before the id is looked at; editor and admin by the new refusal.
        assert state in (("42501",) if role == "viewer" else ("22023",)), (role, state, message)
        if role != "viewer":
            assert message.startswith('reserved_channel_id: "privacy"'), message
        assert count(s, "privacy") == 0


def test_a_member_of_another_organization_cannot_create_one_there(conn, sc):
    with acting(conn, sc.bob.actor) as s:
        assert refusal(s, CREATE, ["ru", sc.alice.org, "x"])[0] == "42501"
        assert count(s, "ru") == 0


def test_spellings_that_are_not_the_word_never_reach_the_table_through_create_channel(conn, sc):
    # Case, white space, a zero-width space, Cyrillic homoglyphs, fullwidth letters, a hidden hyphen: all refused by the
    # 0086 shape check, which is ASCII-only, so none of them becomes a channel that looks like /ru.
    spellings = ["RU", "Ru", "ru ", " ru", "ru\t", "ru​", "ру", "rу", "ｒｕ",
                 "ru-", "-ru", "r--u", "ru--", "PRIVACY", "privacy ", "prіvacy"]
    with acting(conn, sc.alice.actor) as s:
        for spelling in spellings:
            state, message = refusal(s, CREATE, [spelling, sc.alice.org, "x"])
            assert state == "22023", (spelling, state, message)
        s.conn.execute("reset role")
        assert s.value("select count(*) from public.channels where channel_id = any(%s)", [spellings]) == 0


# ── the table, without create_channel ──────────────────────────────────────

def test_a_signed_in_member_cannot_insert_or_rename_a_channel_directly(conn, sc):
    with acting(conn, sc.alice.actor) as s:
        state, _ = refusal(s, "insert into public.channels (channel_id, name, niche, status, org_id) "
                              "values ('ru', 'x', 'n', 'PAUSED', %s)", [sc.alice.org])
        assert state == "42501", state
        state, _ = refusal(s, "update public.channels set channel_id = 'ru' where channel_id = %s", [sc.alice.channel])
        assert state == "42501", state
        assert count(s, "ru") == 0


def test_the_service_roles_upsert_cannot_bring_a_reserved_id_in(conn, sc):
    # modules/supabase_sync.py upserts channel rows; on conflict do update must not become a way round the CHECK either.
    upsert = ("insert into public.channels (channel_id, name, niche, status, org_id) values (%s, 'x', 'n', 'PAUSED', %s) "
              "on conflict (channel_id) do update set name = excluded.name")
    with acting(conn, SERVICE) as s:
        for word in ("ru", "Uz", "PRICING"):
            state, message = refusal(s, upsert, [word, sc.alice.org])
            assert state == "23514" and CONSTRAINT in message, (word, state, message)
        state, message = refusal(s, "update public.channels set channel_id = 'docs' where channel_id = %s",
                                 [sc.alice.channel])
        assert state == "23514" and CONSTRAINT in message, (state, message)


def test_no_definer_function_writes_channel_id_except_create_channel(conn):
    # The CHECK holds every writer anyway; this pins the inventory the review relied on: the definer functions that
    # update a channel (set_channel_status, set_channel_dna, ...) never SET channel_id, and only create_channel inserts.
    with as_superuser(conn, commit=False) as su:
        inserters = su.rows(
            "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
            r"where n.nspname = 'public' and p.prosrc ~* 'insert\s+into\s+(public\.)?channels\s*\(' order by 1")
        assert [w[0] for w in inserters] == ["create_channel"], inserters
        renamers = su.rows(
            "select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace, "
            r"regexp_matches(p.prosrc, 'update\s+(?:public\.)?channels\s+(?:\w+\s+)?set\s+((?:(?!\mwhere\M)[^;])*)', 'gi') m "
            r"where n.nspname = 'public' and m[1] ~* '(^|,)\s*channel_id\s*='")
        assert renamers == [], renamers


# ── the helper ──────────────────────────────────────────────────────────────

def test_a_caller_search_path_cannot_shadow_the_helper_or_what_it_calls(conn, sc):
    # The CHECK runs is_reserved_channel_id as the writer. A writer who could put a lower() or a text = operator of
    # their own ahead of pg_catalog would turn the list off for their own writes. The function pins its search_path
    # and the CHECK names it schema-qualified, so a hostile session search_path changes nothing.
    with as_superuser(conn, commit=False) as su:
        su.conn.execute("create schema breach_0279")
        su.conn.execute("create function breach_0279.lower(text) returns text language sql immutable as $$ select 'x' $$")
        su.conn.execute("create function breach_0279.is_reserved_channel_id(text) returns boolean language sql "
                        "immutable as $$ select false $$")
        su.conn.execute("grant usage on schema breach_0279 to service_role")
        su.conn.execute("grant execute on all functions in schema breach_0279 to service_role")
        su.conn.execute("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)")
        su.conn.execute("set local role service_role")
        su.conn.execute("set local search_path = breach_0279, public, pg_catalog")
        state, message = refusal(su, "insert into public.channels (channel_id, name, niche, status, org_id) "
                                     "values ('ru', 'x', 'n', 'PAUSED', %s)", [sc.alice.org])
        assert state == "23514" and CONSTRAINT in message, (state, message)
        assert su.value("select public.is_reserved_channel_id('RU')") is True
        assert su.value("select proconfig::text from pg_proc where oid = 'public.is_reserved_channel_id(text)'::regprocedure") \
            == "{\"search_path=pg_catalog, pg_temp\"}"


def test_the_helper_is_cheap_on_a_hostile_argument(conn, sc):
    # Exposed to every signed-in browser as an RPC: a 10 MB argument is one lower() and a 30-element compare.
    with acting(conn, sc.alice.actor) as s:
        t0 = time.monotonic()
        assert s.value("select public.is_reserved_channel_id(repeat('R', 10000000))") is False
        assert time.monotonic() - t0 < 2.0


# ── the lock budget ─────────────────────────────────────────────────────────

def test_the_file_gives_up_after_lock_timeout_instead_of_queueing_behind_a_writer(conn, sc):
    """Section 3 asks for SHARE ROW EXCLUSIVE on public.channels before it scans. Held up by an open transaction that
    wrote a channel, the file (applied as one transaction, the way it says) must fail with 55P03 after lock_timeout
    (5 s), not wait indefinitely: a queued lock request stalls every later write of channels behind it. A transaction
    that only reads the table does not hold a replay up at all."""
    other = psycopg.connect(sec_db.admin_dsn(), dbname=conn.info.dbname, autocommit=False)
    try:
        other.execute("select count(*) from public.channels")                  # a reader: ACCESS SHARE
        with as_superuser(conn, commit=False) as su:
            t0 = time.monotonic()
            state, message = refusal(su, MIGRATION.read_text(encoding="utf-8"))
            assert state is None and time.monotonic() - t0 < 4.0, (state, message)
        other.execute("update public.channels set name = name where channel_id = %s", [sc.alice.channel])  # a writer
        with as_superuser(conn, commit=False) as su:
            t0 = time.monotonic()
            state, message = refusal(su, MIGRATION.read_text(encoding="utf-8"))
            waited = time.monotonic() - t0
            assert state == "55P03", (state, message)
            assert 4.0 < waited < 8.0, waited
    finally:
        other.rollback()
        other.close()


def test_applied_statement_by_statement_the_file_still_bounds_its_lock_wait(conn, sc):
    """FAILING until fixed (Low). The file's only lock budget is `set local lock_timeout = '5s'`. Run the way psql runs a
    file without --single-transaction (each statement its own transaction), that SET LOCAL is a no-op with a WARNING, and
    section 3 then queues for SHARE ROW EXCLUSIVE (and, on a first apply, ACCESS EXCLUSIVE) for as long as any open
    transaction holds the table: measured in the lab, a plain `select count(*) from public.channels` stalled 8 s (until
    its own statement_timeout) behind a first apply waiting on a 15 s reader. The header asks for one transaction, but
    nothing enforces it. Remedy: refuse in the first DO block when current_setting('lock_timeout') is 0, naming
    --single-transaction; this test then passes (P0001 at once, or 55P03 after 5 s)."""
    text = MIGRATION.read_text(encoding="utf-8")
    head, sep, rest = text.partition("set local lock_timeout = '5s';")
    assert sep, "0279 no longer sets lock_timeout the way this test expects"
    other = psycopg.connect(sec_db.admin_dsn(), dbname=conn.info.dbname, autocommit=False)
    runner = psycopg.connect(sec_db.admin_dsn(), dbname=conn.info.dbname, autocommit=True)
    try:
        other.execute("update public.channels set name = name where channel_id = %s", [sc.alice.channel])
        runner.execute("set statement_timeout = '12s'")    # the lab's own safety net, not the file's
        runner.execute(head + sep)                          # psql: its own statement, outside any transaction block
        t0 = time.monotonic()
        try:
            runner.execute(rest)
            state = None
        except psycopg.Error as e:
            state = e.sqlstate
        waited = time.monotonic() - t0
        assert state in ("55P03", "P0001") and waited < 8.0, (
            f"0279 waited {waited:.1f}s for its lock and ended with {state} (57014 is the lab's statement_timeout): "
            "applied outside one transaction its lock_timeout is silently not in force")
    finally:
        other.rollback()
        other.close()
        runner.close()
