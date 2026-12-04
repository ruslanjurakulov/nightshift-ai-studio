"""Named attacks and pins on migration 0275 (a failure on our side or the vendor's never costs a Nightshift AI turn, and says why).

What would break, and which test says so:
* a vendor failure with no output still taking the person's turn from the workspace's cap, the Free trial or their own daily limit,
  or, the other way, a failure that reported output (billed) handed back for free;
* the platform's own daily limit forgiving anything (it counts every row: the platform's brake, Atlas's decision);
* a call orphaned by a crashed request staying charged for good, or forgiven before any request could still be holding it (the
  interval is the database's own clock against the column default, 600 s; one second short of it is still charged);
* a member reserving and finishing their own calls by RPC without end once they are forgiven: the per-person ceiling, counted on
  user_id alone, so a fresh conversation or another workspace does not reset it;
* the failure code written by anyone but the call's own person, twice, on a call that did not fail, or long after the finish;
* the research lookup answering "pending" for an orphan for good, or "unanswered" with no cause;
* the file applying over a body somebody changed, or its rollback not putting the earlier bodies back verbatim.
"""

from __future__ import annotations

import difflib
import json
import re

import psycopg
import pytest
from psycopg import sql

import sec_brain_m1_0275 as m1
import sec_db
import test_sec_series_tables as st
from sec_db import ANON, as_superuser

MIGRATION = sec_db.MIGRATION_0275
ROLLBACK = sec_db.ROLLBACK_0275
MODEL = "anthropic-claude-sonnet-5-5"

TURN = "select public.ai_chat_reserve_turn(%s, %s, %s, %s)"
FINISH = "select public.ai_chat_finish_turn(%s, %s, %s, %s, null, null, null, null, null, null)"
LABEL = "select public.ai_chat_call_failure(%s, %s)"
QUOTA = "select public.ai_chat_quota(%s)"
RESEARCH = "select public.ai_chat_research_attempt(%s, %s, %s)"


# ── one rolled-back transaction, acting as each caller in turn (test_sec_film_lease_0232's pattern) ──────────────────

def become(s, who):
    s.conn.execute("reset role")
    if who is None:
        s.conn.execute("select set_config('request.jwt.claims', '', true)")
        return s
    s.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(who.claims())])
    s.conn.execute("select set_config('request.jwt.claim.role', %s, true)", [who.role])
    s.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(who.role)))
    return s


def as_(s, who, q, p=None):
    become(s, who)
    try:
        return s.run(q, p)
    finally:
        become(s, None)


def val(s, who, q, p=None):
    out = as_(s, who, q, p)
    assert out.ok, out
    return out.rows[0][0]


def refused(s, who, q, p):
    """(message, sqlstate, detail) of a refused call; fails the test when it was not refused."""
    become(s, who)
    try:
        with s.conn.transaction():
            s.conn.execute(q, p)
    except psycopg.Error as e:
        return (e.diag.message_primary, e.sqlstate, e.diag.message_detail)
    finally:
        become(s, None)
    raise AssertionError(f"not refused: {q} {p}")


def roomy(su, *orgs, per_user=1000, global_daily=1000000):
    """Every cap out of the way but the one a test is about: the tenants' plans at 1000 a day, the person's and the platform's high."""
    for org in orgs:
        plan = su.value("select public.org_plan_internal(%s)", [org])
        su.rows("insert into public.ai_chat_plan_caps (plan_id, per_day) values (%s, 1000) "
                "on conflict (plan_id) do update set per_day = 1000 returning 1", [plan])
    su.rows("update public.ai_chat_settings set per_user_daily = %s, global_daily = %s where id returning 1", [per_user, global_daily])


def session_for(su, tenant, org=None, channel=None):
    """A fresh conversation of the tenant's person (with its first message, as ai_chat_start and a first turn leave it)."""
    sid = su.value("insert into public.ai_chat_sessions (org_id, channel_id, created_by, model) values (%s, %s, %s, %s) returning id",
                   [org or tenant.org, channel if channel is not None else tenant.channel, tenant.actor.uid, MODEL])
    su.rows("insert into public.ai_chat_messages (session_id, created_by, role, content) values (%s, %s, 'user', 'first') returning 1",
            [sid, tenant.actor.uid])
    return str(sid)


def turn(su, tenant, sid, outcome, tokens_out=0, request_id=None):
    """One real turn as the tenant's person: reserved, then finished with this outcome. Returns (call id, the reserve's answer)."""
    r = val(su, tenant.actor, TURN, [sid, "", True, request_id])
    if outcome is not None:
        assert as_(su, tenant.actor, FINISH, [r["call_id"], outcome, None if outcome == "not_sent" else 10,
                                              None if outcome == "not_sent" else tokens_out]).ok
    return r["call_id"], r


def one_trial_message_left(su, tenant):
    """The workspace on Free with exactly one trial message left, whatever earlier tests committed to its metering."""
    su.rows("update public.ai_chat_settings set trial_messages = 100 where id returning 1")
    counted = 100 - su.value("select public.ai_chat_trial_left(%s)", [tenant.org])
    su.rows("update public.ai_chat_settings set trial_messages = %s where id returning 1", [counted + 1])
    assert su.value("select public.ai_chat_trial_left(%s)", [tenant.org]) == 1


def used(su, tenant):
    return val(su, tenant.actor, QUOTA, [tenant.org])["used"]


def md5_of(c, sig):
    return c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = to_regprocedure(%s)",
                     [sig]).fetchone()[0]


# ── forgiveness ─────────────────────────────────────────────────────────────────

def test_a_failure_with_no_output_leaves_the_workspace_and_the_person_whole_while_the_platform_counts_it(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        before = used(su, a)
        f0 = su.value("select public.ai_chat_forgiven_by(%s)", [a.actor.uid])
        call, r = turn(su, a, sid, None)
        assert r["used"] == before + 1  # reserved: counted while it is in flight
        assert as_(su, a.actor, FINISH, [call, "vendor_error", 900, 0]).ok
        assert used(su, a) == before, "a failure with no output took the workspace's turn"
        # Unknown output is the same failure: it is ours, never the person's.
        call2, _ = turn(su, a, sid, "vendor_error", tokens_out=None)
        assert used(su, a) == before
        assert su.value("select public.ai_chat_forgiven_by(%s)", [a.actor.uid]) == f0 + 2
        # The person's own limit counts charged turns only: set it to every row they have today, and they can still take a turn.
        rows = su.value("select count(*) from public.ai_chat_calls where user_id = %s and created_at > now() - interval '24 hours'",
                        [a.actor.uid])
        su.rows("update public.ai_chat_settings set per_user_daily = %s where id returning 1", [rows])
        assert as_(su, a.actor, TURN, [sid, "", True, None]).ok
        # The platform's limit counts every row, forgiven or not: at exactly every row today, the next turn is refused.
        total = su.value("select count(*) from public.ai_chat_calls where created_at > now() - interval '24 hours'")
        su.rows("update public.ai_chat_settings set per_user_daily = 1000, global_daily = %s where id returning 1", [total])
        assert refused(su, a.actor, TURN, [sid, "", True, None])[:2] == ("chat_unavailable", "NS503")


def test_the_free_trial_is_handed_back_a_failed_turn_and_keeps_a_billed_one(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        assert su.value("select public.org_plan_internal(%s)", [a.org]) == "free"
        one_trial_message_left(su, a)
        sid = session_for(su, a)
        assert val(su, a.actor, QUOTA, [a.org])["trial_left"] == 1
        call, r = turn(su, a, sid, None)
        assert r["trial_left"] == 0
        assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        assert val(su, a.actor, QUOTA, [a.org])["trial_left"] == 1, "a failed turn used the Free trial"
        # A failure that reported output was billed: it uses the trial.
        turn(su, a, sid, "vendor_error", tokens_out=7)
        assert val(su, a.actor, QUOTA, [a.org])["trial_left"] == 0


@pytest.mark.parametrize("outcome", ["not_sent", "vendor_refused", "refused"])
def test_the_free_trial_still_counts_what_breach_on_0199_pinned(conn, sc, outcome):
    """A refusal on Free is a paid vendor call, and a not_sent made by hand stores a message (test_sec_breach_lens_0199.py): 0275
    forgives failures, not these."""
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        one_trial_message_left(su, a)
        turn(su, a, session_for(su, a), outcome)
        assert val(su, a.actor, QUOTA, [a.org])["trial_left"] == 0


def test_a_vendor_error_finished_by_hand_on_free_is_bounded_by_the_ceiling(conn, sc):
    """The other side of forgiving a failure: a member can finish their own call vendor_error by RPC, and the trial forgives it. No
    vendor is called that way (the server calls the vendor, not the member), so what it buys is stored messages, and the per-person
    ceiling stops it."""
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        limit, room = ceiling_for(su, a, a.org)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        one_trial_message_left(su, a)
        sid = session_for(su, a)
        for i in range(room):
            call = val(su, a.actor, TURN, [sid, f"stored {i}", False, None])["call_id"]
            assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        assert val(su, a.actor, QUOTA, [a.org])["trial_left"] == 1
        assert refused(su, a.actor, TURN, [sid, "one more", False, None])[0] == "chat_model_failing"


def test_a_failure_that_reported_output_is_charged_everywhere(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        before = used(su, a)
        f0 = su.value("select public.ai_chat_forgiven_by(%s)", [a.actor.uid])
        turn(su, a, sid, "vendor_error", tokens_out=1)
        assert used(su, a) == before + 1
        assert su.value("select public.ai_chat_forgiven_by(%s)", [a.actor.uid]) == f0
        # invalid_output and output_too_long: the vendor answered and was paid.
        turn(su, a, sid, "invalid_output", tokens_out=0)
        turn(su, a, sid, "output_too_long", tokens_out=0)
        assert used(su, a) == before + 3


@pytest.mark.parametrize("age_s,charged", [(m1.ORPHAN_AFTER_S - 1, True), (m1.ORPHAN_AFTER_S + 1, False)])
def test_an_orphaned_pending_call_is_forgiven_only_once_the_interval_has_passed_on_the_databases_clock(conn, sc, age_s, charged):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        before = used(su, a)
        sid = session_for(su, a)
        call, _ = turn(su, a, sid, None)
        assert used(su, a) == before + 1
        su.rows("update public.ai_chat_calls set created_at = now() - make_interval(secs => %s) where id = %s returning 1", [age_s, call])
        assert used(su, a) == before + (1 if charged else 0)
        assert su.value("select public.ai_chat_call_charged('pending', null, now() - make_interval(secs => %s))", [age_s]) is charged
        # A late finish judges it again by its outcome: an ok answer that arrives after all is charged.
        assert as_(su, a.actor, FINISH, [call, "ok", 10, 20]).ok
        assert used(su, a) == before + 1


def test_no_caller_can_age_a_call_or_choose_its_created_at(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        call, _ = turn(su, a, sid, None)
        for who in (a.actor, ANON):
            out = as_(su, who, "update public.ai_chat_calls set created_at = now() - interval '1 hour' where id = %s", [call])
            assert not out.ok and out.sqlstate == "42501", out
        # The reserve takes no time from anyone: it has no such argument, and the row's time is the column default.
        args = su.value("select pg_get_function_arguments('public.ai_chat_reserve_turn(uuid, text, boolean, text)'::regprocedure)")
        assert "created" not in args and "time" not in args, args
        assert su.value("select created_at = now() from public.ai_chat_calls where id = %s", [call]) is True
        # A time in the future is never an orphan: only the passing of the interval forgives a pending call.
        assert su.value("select public.ai_chat_call_charged('pending', null, now() + interval '1 hour')") is True


# ── the per-person ceiling on forgiven failures ───────────────────────────────────

CHARGED = ("select count(*) from public.ai_chat_calls c where c.user_id = %s and c.created_at > now() - interval '24 hours' "
           "and public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)")
FORGIVEN = "select public.ai_chat_forgiven_by(%s)"


def ceiling_for(su, tenant, *orgs, room=3):
    """A per-person limit that leaves exactly `room` forgiven calls before the ceiling, whatever other tests left committed, and
    more than the person's charged turns (so the charged limit is not the one that refuses)."""
    f0 = su.value(FORGIVEN, [tenant.actor.uid])
    limit = max(f0, su.value(CHARGED, [tenant.actor.uid]) + 1) + room
    roomy(su, *orgs, per_user=limit)
    return limit, limit - f0


def test_the_ceiling_on_forgiven_failures_holds_across_conversations_and_workspaces(conn, sc):
    a, b = sc.alice, sc.bob
    with as_superuser(conn, commit=False) as su:
        limit, room = ceiling_for(su, a, a.org, b.org)
        # Alice is an editor of Bob's workspace too: a second organization of the same person.
        su.rows("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, %s, 'editor') returning 1",
                [b.org, a.actor.uid, a.actor.email])
        first = session_for(su, a)
        fresh = session_for(su, a)
        elsewhere = session_for(su, a, org=b.org, channel=b.channel)
        # The forgiven failures spread over a conversation, a new one, and another workspace.
        places = [first, fresh, elsewhere] + [first] * (room - 3)
        for where in places:
            turn(su, a, where, "vendor_error")
        assert su.value(FORGIVEN, [a.actor.uid]) == limit
        # Every door is shut: the first conversation, a new one, and the other workspace (a new chat or org does not reset it).
        for where in (first, session_for(su, a), elsewhere, session_for(su, a, org=b.org, channel=b.channel)):
            msg, state, detail = refused(su, a.actor, TURN, [where, "", True, None])
            assert (msg, state) == ("chat_model_failing", "NS503"), (msg, state, detail)
            # Lens L-M2: what failed, what is in flight, the limit, and when the oldest counted row is a day old (the wait's end).
            m = re.fullmatch(rf"failed={limit} in_flight=0 limit={limit} until=(\d{{4}}-\d\d-\d\dT\d\d:\d\d:\d\dZ)", detail or "")
            assert m, detail
            oldest = su.value("select to_char((min(created_at) + interval '24 hours') at time zone 'UTC', "
                              "'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') from public.ai_chat_calls where user_id = %s "
                              "and created_at > now() - interval '24 hours' and not public.ai_chat_call_charged(outcome, tokens_out, created_at)",
                              [a.actor.uid])
            assert m.group(1) == oldest, (detail, oldest)
        # Another person is not held by Alice's ceiling.
        assert as_(su, b.actor, TURN, [b.ai_chat_session, "", True, None]).ok


def test_one_short_of_the_ceiling_a_turn_is_still_taken(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        limit, room = ceiling_for(su, a, a.org)
        sid = session_for(su, a)
        for _ in range(room - 1):
            turn(su, a, sid, "vendor_error")
        assert su.value(FORGIVEN, [a.actor.uid]) == limit - 1
        assert as_(su, a.actor, TURN, [sid, "", True, None]).ok


def test_the_ceiling_counts_every_forgiven_kind_a_member_can_make_by_hand(conn, sc):
    """The forgivable kinds only (Lens L-M3): not_configured, a vendor_error with no output, an orphan. not_sent, refused and
    vendor_refused are charged, so they meet the person's daily limit instead (test_sec_sentinel_m1_0275.py)."""
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        limit, room = ceiling_for(su, a, a.org)
        sid = session_for(su, a)
        turn(su, a, sid, "not_configured")
        orphan, _ = turn(su, a, sid, None)
        su.rows("update public.ai_chat_calls set created_at = now() - interval '11 minutes' where id = %s returning 1", [orphan])
        for _ in range(room - 2):
            turn(su, a, sid, "vendor_error")
        assert su.value(FORGIVEN, [a.actor.uid]) == limit
        assert refused(su, a.actor, TURN, [sid, "", True, None])[0] == "chat_model_failing"


def test_plan_begin_tells_the_person_their_charged_turns_left(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, per_user=1000)
        sid = session_for(su, a)
        turn(su, a, sid, "vendor_error")
        turn(su, a, sid, "vendor_error")
        charged = su.value(CHARGED, [a.actor.uid])
        begun = val(su, a.actor, "select public.ai_chat_plan_begin(%s, 0, 0)", [sid])
        assert begun["user_left"] == 1000 - charged, begun
        # Before 0275 the same answer counted every row: the two failures would have been taken off as well.
        assert su.value("select count(*) from public.ai_chat_calls where user_id = %s and created_at > now() - interval '24 hours'",
                        [a.actor.uid]) >= charged + 2


# ── the failure code ──────────────────────────────────────────────────────────────

def test_the_code_is_set_once_by_the_calls_own_person_on_a_vendor_error_within_the_window(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        call, _ = turn(su, a, sid, None)
        assert refused(su, a.actor, LABEL, [call, "timeout"])[:2] == ("call_not_failed", "NS409")  # still pending
        assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        assert refused(su, a.actor, LABEL, [call, "Timeout"])[0] == "invalid_params"
        assert refused(su, a.actor, LABEL, [call, None])[0] == "invalid_params"
        assert val(su, a.actor, LABEL, [call, "timeout"]) == {"call_id": call, "error_code": "timeout", "charged": False}
        assert refused(su, a.actor, LABEL, [call, "vendor_auth"])[:2] == ("call_already_labeled", "NS409")
        assert su.value("select error_code from public.ai_chat_calls where id = %s", [call]) == "timeout"
        # A billed failure says so.
        billed, _ = turn(su, a, sid, "vendor_error", tokens_out=3)
        assert val(su, a.actor, LABEL, [billed, "vendor_unavailable"])["charged"] is True
        # Not a vendor_error: refused by name.
        ok, _ = turn(su, a, sid, "ok", tokens_out=3)
        assert refused(su, a.actor, LABEL, [ok, "timeout"])[0] == "call_not_failed"
        # The window: within 15 minutes of the finish, never after.
        late, _ = turn(su, a, sid, "vendor_error")
        su.rows("update public.ai_chat_calls set finished_at = now() - interval '16 minutes' where id = %s returning 1", [late])
        assert refused(su, a.actor, LABEL, [late, "timeout"])[:2] == ("call_label_expired", "NS409")
        su.rows("update public.ai_chat_calls set finished_at = now() - interval '14 minutes' where id = %s returning 1", [late])
        assert as_(su, a.actor, LABEL, [late, "timeout"]).ok
        # The table's own check, for a writer that is not the function: a code only on vendor_error, only a known one.
        out = su.run("update public.ai_chat_calls set error_code = 'timeout' where id = %s", [ok])
        assert not out.ok and out.sqlstate == "23514", out
        out = su.run("update public.ai_chat_calls set error_code = 'made_up' where id = %s", [late])
        assert not out.ok and out.sqlstate == "23514", out


def test_another_person_cannot_label_a_call_and_learns_nothing_about_it(conn, sc):
    a, b = sc.alice, sc.bob
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        call, _ = turn(su, a, session_for(su, a), "vendor_error")
        assert refused(su, b.actor, LABEL, [call, "vendor_auth"])[:2] == ("call_not_found", "NS404")
        out = as_(su, ANON, LABEL, [call, "vendor_auth"])
        assert not out.ok and out.sqlstate == "42501", out
        for who in (b.actor, a.actor):
            out = as_(su, who, "select error_code from public.ai_chat_calls where id = %s", [call])
            assert not out.ok and out.sqlstate == "42501", out
        assert su.value("select error_code from public.ai_chat_calls where id = %s", [call]) is None
        # The internal helpers are nobody's to call.
        for q, p in (("select public.ai_chat_forgiven_by(%s)", [a.actor.uid]),
                     ("select public.ai_chat_call_charged('ok', 1, now())", None)):
            out = as_(su, b.actor, q, p)
            assert not out.ok and out.sqlstate == "42501", out


# ── the research lookup (0261's class of bug) ──────────────────────────────────

@pytest.mark.parametrize("setup,want", [
    ("fresh", {"state": "pending", "reason": None, "charged": True}),
    ("orphan", {"state": "unanswered", "reason": "interrupted", "charged": False}),
    ("almost", {"state": "pending", "reason": None, "charged": True}),
    ("timeout", {"state": "unanswered", "reason": "timeout", "charged": False}),
    ("vendor_error", {"state": "unanswered", "reason": "vendor_error", "charged": False}),
    ("billed", {"state": "unanswered", "reason": "vendor_unavailable", "charged": True}),
    # Lens L-M1 / L-M3: charged, as the person's limit and the Free trial count them; never "this didn't use a turn".
    ("not_sent", {"state": "unanswered", "reason": "not_sent", "charged": True}),
    ("refused", {"state": "unanswered", "reason": "refused", "charged": True}),
    ("vendor_refused", {"state": "unanswered", "reason": "vendor_refused", "charged": True}),
    ("answered", {"state": "answered", "reason": None, "charged": None}),
])
def test_research_attempt_says_why_a_first_send_has_no_answer(conn, sc, setup, want):
    a = sc.alice
    rid = f"m1-research-{setup}"
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        call, _ = turn(su, a, sid, None, request_id=rid)
        if setup == "orphan":
            su.rows("update public.ai_chat_calls set created_at = now() - interval '601 seconds' where id = %s returning 1", [call])
        if setup == "almost":
            su.rows("update public.ai_chat_calls set created_at = now() - interval '599 seconds' where id = %s returning 1", [call])
        if setup in ("timeout", "vendor_error", "billed"):
            assert as_(su, a.actor, FINISH, [call, "vendor_error", 10, 5 if setup == "billed" else 0]).ok
            if setup != "vendor_error":
                assert as_(su, a.actor, LABEL, [call, "vendor_unavailable" if setup == "billed" else "timeout"]).ok
        if setup in ("not_sent", "refused", "vendor_refused"):
            assert as_(su, a.actor, FINISH, [call, setup, None, None]).ok
        if setup == "answered":
            su.rows("insert into public.ai_chat_messages (session_id, created_by, role, content) values (%s, %s, 'assistant', 'hi') "
                    "returning 1", [sid, a.actor.uid])
        got = val(su, a.actor, RESEARCH, [a.org, a.channel, rid])
        assert got == {"session": sid, **want}, got
        # Still the author's alone.
        assert val(su, sc.bob.actor, RESEARCH, [a.org, a.channel, rid]) is None


# ── the file, its guard and its rollback ─────────────────────────────────────────

def test_the_lab_holds_0275s_bodies(conn):
    for sig, _was, now_ in m1.GUARD:
        assert md5_of(conn, sig) == now_, sig


def test_0275_refuses_a_body_it_was_not_written_on(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        c.execute("create or replace function public.ai_chat_used(p_org uuid) returns integer language sql stable "
                  "security definer set search_path = public, pg_temp as $$ select 0 $$")
        with pytest.raises(psycopg.Error) as e:
            c.execute(MIGRATION.read_text(encoding="utf-8"))
        assert "0275 found public.ai_chat_used(uuid) with an unknown body" in str(e.value), str(e.value)
        c.rollback()


def test_0275_refuses_a_research_body_somebody_changed(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        c.execute("create or replace function brain_private.ai_chat_research_attempt(p_org uuid, p_channel text, p_request_id text) "
                  "returns jsonb language sql stable security definer set search_path = '' as $$ select null::jsonb $$")
        with pytest.raises(psycopg.Error) as e:
            c.execute(MIGRATION.read_text(encoding="utf-8"))
        assert "0275 found brain_private.ai_chat_research_attempt(uuid, text, text) with an unknown body" in str(e.value), str(e.value)
        c.rollback()


SNAPSHOT = """
select md5(string_agg(p.oid::regprocedure::text || md5(p.prosrc) || coalesce(array_to_string(p.proacl, ','), ''), ',' order by p.oid))
  from pg_proc p where p.pronamespace in ('public'::regnamespace, 'brain_private'::regnamespace)
"""


def test_a_replay_changes_nothing(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        before = c.execute(SNAPSHOT).fetchone()[0]
        c.execute(MIGRATION.read_text(encoding="utf-8"))
        c.execute(MIGRATION.read_text(encoding="utf-8"))
        assert c.execute(SNAPSHOT).fetchone()[0] == before
        c.rollback()


def test_the_rollback_puts_the_earlier_bodies_back_with_their_grants_then_0275_applies_again(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        acl = lambda sig: c.execute("select proacl::text from pg_proc where oid = to_regprocedure(%s)", [sig]).fetchone()[0]  # noqa: E731
        grants = {sig: acl(sig) for sig, *_ in m1.GUARD}
        sec_db.take_off_0275(c)
        for sig, was, _now in m1.GUARD:
            assert md5_of(c, sig) == was, sig
            assert acl(sig) == grants[sig], sig
        for gone in ("public.ai_chat_call_failure(uuid, text)", "public.ai_chat_forgiven_by(uuid)", "public.ai_chat_ceiling_by(uuid)",
                     "public.ai_chat_call_charged(text, integer, timestamptz)"):
            assert c.execute("select to_regprocedure(%s) is null", [gone]).fetchone()[0], gone
        assert c.execute("select count(*) from information_schema.columns where table_schema = 'public' "
                         "and table_name = 'ai_chat_calls' and column_name = 'error_code'").fetchone()[0] == 0
        sec_db.put_back_0275(c)
        for sig, _was, now_ in m1.GUARD:
            assert md5_of(c, sig) == now_, sig
            assert acl(sig) == grants[sig], sig
        c.rollback()


def test_the_rollback_refuses_a_body_that_is_not_0275s(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        c.execute("create or replace function public.ai_chat_trial_left(p_org uuid) returns integer language sql stable "
                  "security definer set search_path = public, pg_temp as $$ select 0 $$")
        with pytest.raises(psycopg.Error) as e:
            c.execute("\n".join(ln for ln in ROLLBACK.read_text(encoding="utf-8").splitlines() if ln.strip() not in ("begin;", "commit;")))
        assert "rollback 0275: public.ai_chat_trial_left(uuid) is not 0275's body" in str(e.value), str(e.value)
        c.rollback()


def run_is_marked(b, j1, j2) -> bool:
    """An inserted run opens with a 0275 comment, or its unmarked first lines are a pure alignment shift (test_sec_film_lease_0232's
    run_is_marked, for this file's marker)."""
    run = b[j1:j2]
    k = next((i for i, ln in enumerate(run) if ln.strip().startswith("-- 0275")), None)
    if k is None:
        return False
    return k == 0 or run[:k] == b[j2:j2 + k]


def test_each_replaced_body_is_the_earlier_one_with_only_marked_0275_lines_added(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        src = lambda sig: c.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [sig]).fetchone()[0]  # noqa: E731
        now_ = {sig: src(sig) for sig, *_ in m1.GUARD}
        sec_db.take_off_0275(c)
        was = {sig: src(sig) for sig, *_ in m1.GUARD}
        c.rollback()
    for sig, *_ in m1.GUARD:
        a, b = was[sig].splitlines(), now_[sig].splitlines()
        ops = difflib.SequenceMatcher(a=a, b=b, autojunk=False).get_opcodes()
        assert all(op in ("equal", "insert") for op, *_ in ops), (sig, [o for o in ops if o[0] not in ("equal", "insert")])
        runs = [(j1, j2) for op, _i1, _i2, j1, j2 in ops if op == "insert"]
        assert runs and all(run_is_marked(b, j1, j2) for j1, j2 in runs), (sig, [b[j1:j2] for j1, j2 in runs])


def whole(name):
    """An earlier file as one statement batch inside this test's transaction (its own begin/commit, as 0261 has, taken out)."""
    text = (sec_db.MIGRATIONS / name).read_text(encoding="utf-8")
    return "\n".join(ln for ln in text.splitlines() if ln.strip() not in ("begin;", "commit;"))


@pytest.mark.parametrize("name,loud", [("0199_studio_ai_chat.sql", False), ("0261_ai_chat_research_attempt.sql", False),
                                       ("0232_ai_chat_film_plan_leases.sql", True)])
def test_the_replay_note_says_what_rerunning_an_earlier_file_does(conn, name, loud):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        before = {sig: md5_of(c, sig) for sig in m1.REPLACED}
        if loud:
            with pytest.raises(psycopg.Error) as e:
                c.execute(whole(name))
            assert "0232 found public." in str(e.value) and "unknown body" in str(e.value), str(e.value)
        else:
            c.execute(whole(name))
            assert {sig: md5_of(c, sig) for sig in m1.REPLACED} != before
        c.rollback()
    note = MIGRATION.read_text(encoding="utf-8").split("-- REPLAY.", 1)[1].split("-- REQUIRES", 1)[0]
    assert name[:4] in note



def test_neither_the_file_nor_its_rollback_holds_a_backslash():
    for path in (MIGRATION, ROLLBACK):
        assert "\\" not in path.read_text(encoding="utf-8"), path.name
