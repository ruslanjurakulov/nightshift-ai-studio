"""Breach on migration 0275 (Brain M1: a failure never costs a Nightshift AI turn).

Attacks by a signed-in member holding their own account, run inside one rolled-back transaction each (the lab only). BR-M1-01 and
BR-M1-02 were strict xfails until the fix round; they now pin the fix.

What would break, and which test says so:
* BR-M1-01: a ceiling checked only against calls ALREADY forgiven let a member reserve as many pending calls as the charged limit
  allowed, then finish all of them vendor_error by RPC, landing the forgiven count near twice the ceiling. The ceiling now counts the
  calls in flight too (ai_chat_ceiling_by).
* BR-M1-02: re-running 0199 after 0275 puts 0199's ai_chat_reserve_turn back (no ceiling, no 0226 seat rule, no 0232 holds); 0275
  and its rollback then refuse, and the REPLAY note says recovery is by hand.
* An ok answer cannot be turned into a forgiven vendor_error afterwards (re-finish, a label, a finish/label race), and a label never
  changes what is charged.
* The ceiling is keyed on the person alone: another session, workspace, channel or request id does not reset it.
* A pending call cannot be aged by any caller, and the label cannot reach another person's call (same refusal as a missing one).
* research_attempt's reason is from a closed set and stays its author's.
"""

from __future__ import annotations

import json
import uuid

import psycopg
import pytest
from psycopg import sql

import sec_brain_m1_0275 as m1
import sec_db
import test_sec_series_tables as st
from sec_db import ANON, as_superuser

MODEL = "anthropic-claude-sonnet-5-5"
TURN = "select public.ai_chat_reserve_turn(%s, %s, %s, %s)"
FINISH = "select public.ai_chat_finish_turn(%s, %s, %s, %s, null, null, null, null, null, null)"
FINISH_OK = "select public.ai_chat_finish_turn(%s, 'ok', 10, 20, 'the answer', null, null, null, null, null)"
LABEL = "select public.ai_chat_call_failure(%s, %s)"
QUOTA = "select public.ai_chat_quota(%s)"
RESEARCH = "select public.ai_chat_research_attempt(%s, %s, %s)"
FORGIVEN = "select public.ai_chat_forgiven_by(%s)"
ROWS_24H = "select count(*) from public.ai_chat_calls where user_id = %s and created_at > now() - interval '24 hours'"
CHARGED = ("select count(*) from public.ai_chat_calls c where c.user_id = %s and c.created_at > now() - interval '24 hours' "
           "and public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)")


# ── acting as each caller inside one rolled-back transaction (test_sec_brain_m1_0275's pattern) ─────────────────────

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
    become(s, who)
    try:
        with s.conn.transaction():
            s.conn.execute(q, p)
    except psycopg.Error as e:
        return (e.diag.message_primary, e.sqlstate, e.diag.message_detail)
    finally:
        become(s, None)
    raise AssertionError(f"not refused: {q} {p}")


def try_reserve(s, who, q, p):
    """The reserve's answer, or the refusal's (message, sqlstate) — without failing the test either way."""
    become(s, who)
    try:
        with s.conn.transaction():
            return ("ok", s.conn.execute(q, p).fetchone()[0])
    except psycopg.Error as e:
        return ("refused", (e.diag.message_primary, e.sqlstate))
    finally:
        become(s, None)


def roomy(su, *orgs, per_user=1000, global_daily=1000000):
    for org in orgs:
        plan = su.value("select public.org_plan_internal(%s)", [org])
        su.rows("insert into public.ai_chat_plan_caps (plan_id, per_day) values (%s, 1000) "
                "on conflict (plan_id) do update set per_day = 1000 returning 1", [plan])
    su.rows("update public.ai_chat_settings set per_user_daily = %s, global_daily = %s where id returning 1", [per_user, global_daily])


def session_for(su, tenant, org=None, channel=None):
    sid = su.value("insert into public.ai_chat_sessions (org_id, channel_id, created_by, model) values (%s, %s, %s, %s) returning id",
                   [org or tenant.org, channel if channel is not None else tenant.channel, tenant.actor.uid, MODEL])
    su.rows("insert into public.ai_chat_messages (session_id, created_by, role, content) values (%s, %s, 'user', 'first') returning 1",
            [sid, tenant.actor.uid])
    return str(sid)


def clean_slate(su, tenant):
    """The person's calls of the last day moved out of the window, so each test counts from zero whatever others committed."""
    su.rows("update public.ai_chat_calls set created_at = created_at - interval '2 days' where user_id = %s returning 1",
            [tenant.actor.uid])
    assert su.value(ROWS_24H, [tenant.actor.uid]) == 0


# ── BR-M1-01: the ceiling does not count calls in flight ───────────────────────────────────────────────────────────

LIMIT = 5


def test_br_m1_01_reserving_in_flight_then_failing_them_all_cannot_pass_the_forgiven_ceiling(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, per_user=LIMIT)
        clean_slate(su, a)
        sid = session_for(su, a)
        # Step 1: forgiven up to one short of the ceiling, the serial way the existing pins allow.
        for _ in range(LIMIT - 1):
            call = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
            assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        assert su.value(FORGIVEN, [a.actor.uid]) == LIMIT - 1
        # Step 2: the ceiling check passes (LIMIT-1 < LIMIT), and so does the next and the next: each pending call is "charged" while
        # in flight, so only the charged limit stops the reserves.
        held = []
        while True:
            kind, out = try_reserve(su, a.actor, TURN, [sid, "", True, None])
            if kind != "ok":
                break
            held.append(out["call_id"])
        # Step 3: every one of them finished by hand as a failure with no output.
        for call in held:
            assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        got = su.value(FORGIVEN, [a.actor.uid])
        rows = su.value(ROWS_24H, [a.actor.uid])
        assert got <= LIMIT, (f"forgiven={got} ceiling={LIMIT}: {len(held)} reserves in flight all passed the ceiling; "
                              f"{rows} rows of this person count against the platform's global daily limit")


def test_br_m1_01_measure_rows_one_person_puts_on_the_global_limit_in_a_day(conn, sc):
    """The measurement behind BR-M1-01, pinned on the fixed bound: with the calls in flight counted in the ceiling
    (ai_chat_ceiling_by), one account writes at most 2 * per_user_daily - 1 rows a day this way, and no more than per_user_daily of
    them are forgiven. If the in-flight count were lost, the forgiven rows would reach about twice the ceiling and this fails."""
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, per_user=LIMIT)
        clean_slate(su, a)
        sid = session_for(su, a)
        written = 0
        for _round in range(4 * LIMIT):
            held = []
            while True:
                kind, out = try_reserve(su, a.actor, TURN, [sid, "", True, None])
                if kind != "ok":
                    break
                held.append(out["call_id"])
            if not held:
                break
            written += len(held)
            for call in held:
                assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        # Then the charged turns on top.
        while True:
            kind, out = try_reserve(su, a.actor, TURN, [sid, "", True, None])
            if kind != "ok":
                break
            written += 1
            assert as_(su, a.actor, FINISH_OK, [out["call_id"]]).ok
        assert su.value(ROWS_24H, [a.actor.uid]) == written
        assert written <= 2 * LIMIT - 1, written
        assert su.value(FORGIVEN, [a.actor.uid]) <= LIMIT
        assert su.value(CHARGED, [a.actor.uid]) <= LIMIT


def test_br_m1_01_on_free_the_trial_is_never_used_by_hand_failures_and_the_bound_is_per_day(conn, sc):
    """The accepted gap (a vendor_error finished by RPC is forgiven on the trial), measured: no vendor is called that way, the trial
    stays where it was, and the number of stored messages a day is the person's ceiling (plus what the trial lets them hold in flight).
    It renews every 24 hours: the lifetime trial does not bound it."""
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, per_user=LIMIT)
        clean_slate(su, a)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        su.rows("update public.ai_chat_settings set trial_messages = 100 where id returning 1")
        counted = 100 - su.value("select public.ai_chat_trial_left(%s)", [a.org])
        su.rows("update public.ai_chat_settings set trial_messages = %s where id returning 1", [counted + 1])
        assert su.value("select public.ai_chat_trial_left(%s)", [a.org]) == 1
        sid = session_for(su, a)
        stored = 0
        for day in range(2):
            while True:
                kind, out = try_reserve(su, a.actor, TURN, [sid, f"stored {day}-{stored}", False, None])
                if kind != "ok":
                    assert out[0] == "chat_model_failing", out
                    break
                stored += 1
                assert as_(su, a.actor, FINISH, [out["call_id"], "vendor_error", None, 0]).ok
            assert su.value("select public.ai_chat_trial_left(%s)", [a.org]) == 1
            # A day passes (the lab moves the rows; no caller can).
            su.rows("update public.ai_chat_calls set created_at = created_at - interval '25 hours' where user_id = %s returning 1",
                    [a.actor.uid])
        # With one trial message only one is held in flight at a time: the ceiling holds on Free, per day.
        assert stored == 2 * LIMIT, stored


# ── Target 1: an ok answer is never turned into a forgiven failure afterwards ──────────────────────────────────────

def test_an_ok_call_cannot_be_refinished_as_a_failure_nor_a_failure_as_ok(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        call = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH_OK, [call]).ok
        for outcome, tout in (("vendor_error", 0), ("vendor_error", None), ("not_sent", None), ("not_configured", None)):
            assert refused(su, a.actor, FINISH, [call, outcome, None, tout])[:2] == ("call_not_found", "NS404")
        assert refused(su, a.actor, LABEL, [call, "timeout"])[:2] == ("call_not_failed", "NS409")
        assert su.value("select outcome || ':' || tokens_out || ':' || coalesce(error_code, '-') from public.ai_chat_calls where id = %s",
                        [call]) == "ok:20:-"
        assert su.value(CHARGED + " and c.id = %s", [a.actor.uid, call]) == 1
        # And the other way: a forgiven failure cannot later be made ok (an answer stored under a free call).
        bad = val(su, a.actor, TURN, [sid, "again", False, None])["call_id"]
        assert as_(su, a.actor, FINISH, [bad, "vendor_error", None, 0]).ok
        assert refused(su, a.actor, FINISH_OK, [bad])[:2] == ("call_not_found", "NS404")
        assert su.value("select count(*) from public.ai_chat_messages where session_id = %s and role = 'assistant'", [sid]) == 1


def test_a_label_never_changes_what_is_charged_and_negative_tokens_buy_nothing_more_than_zero(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        billed = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH, [billed, "vendor_error", 10, 7]).ok
        for code in m1.CODES[:1]:
            assert val(su, a.actor, LABEL, [billed, code])["charged"] is True
        assert su.value("select public.ai_chat_call_charged(outcome, tokens_out, created_at) from public.ai_chat_calls where id = %s",
                        [billed]) is True
        # A negative count is stored as 0 (0199's clamp): the same as reporting none, never a credit.
        neg = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH, [neg, "vendor_error", -5, -999]).ok
        assert su.value("select tokens_out from public.ai_chat_calls where id = %s", [neg]) == 0


def test_finish_and_label_serialise_on_the_row(conn, sc):
    """A label racing the finish: whichever comes first, the label only lands on a vendor_error and only sets error_code."""
    a = sc.alice
    # The pending call written as the reserve writes it, so nothing of the lab's settings is committed by this test.
    with as_superuser(conn, commit=True) as su:
        sid = session_for(su, a)
        call = str(su.value("insert into public.ai_chat_calls (org_id, user_id, session_id, model) values (%s, %s, %s, %s) returning id",
                            [a.org, a.actor.uid, sid, MODEL]))
    dsn = st._dsn(conn)
    try:
        with psycopg.connect(dsn, autocommit=False) as c1, psycopg.connect(dsn, autocommit=False) as c2:
            for c in (c1, c2):
                c.execute("select set_config('request.jwt.claims', %s, false)", [json.dumps(a.actor.claims())])
                c.execute(sql.SQL("set role {}").format(sql.Identifier(a.actor.role)))
                c.execute("set statement_timeout = '3s'")
                c.commit()
            c1.execute(FINISH_OK, [call])  # holds the row
            pending_label = None
            try:
                c2.execute(LABEL, [call, "timeout"])
            except psycopg.Error as e:
                pending_label = e
                c2.rollback()
            # Blocked on the row lock until the finish commits: the timeout is the evidence it waited rather than read stale.
            assert pending_label is not None and pending_label.sqlstate == "57014", pending_label
            c1.commit()
            with pytest.raises(psycopg.Error) as e:
                c2.execute(LABEL, [call, "timeout"])
            assert e.value.diag.message_primary == "call_not_failed"
            c2.rollback()
    finally:
        with as_superuser(conn, commit=True) as su:
            su.rows("delete from public.ai_chat_calls where id = %s returning 1", [call])
            su.rows("delete from public.ai_chat_messages where session_id = %s returning 1", [sid])
            su.rows("delete from public.ai_chat_sessions where id = %s returning 1", [sid])


# ── Target 2: nothing resets the ceiling ──────────────────────────────────────────────────────────────────────────

def test_the_ceiling_holds_across_a_new_channel_session_and_a_fresh_request_id(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, per_user=LIMIT)
        clean_slate(su, a)
        sid = session_for(su, a)
        for i in range(LIMIT):
            call = val(su, a.actor, TURN, [sid, "", True, f"breach-m1-rid-{i:04d}"])["call_id"]
            assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        no_channel = session_for(su, a, channel="")
        for where, rid in ((sid, "breach-m1-rid-0000"), (sid, f"breach-m1-{uuid.uuid4().hex[:12]}"), (no_channel, None),
                           (session_for(su, a), None)):
            got = refused(su, a.actor, TURN, [where, "", True, rid])
            # A reused request id is a duplicate before the ceiling is reached; anything else meets the ceiling.
            assert got[0] in ("chat_model_failing", "duplicate_request"), got
        # The forgiven rows age out on the database's clock only: 24 hours, not a new conversation.
        assert su.value(FORGIVEN, [a.actor.uid]) == LIMIT


# ── Target 3: no early forgiveness ────────────────────────────────────────────────────────────────────────────────

def test_no_api_role_can_write_or_read_the_calls_table_or_call_the_predicate(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        call = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        for who in (a.actor, ANON):
            for q in ("update public.ai_chat_calls set created_at = '2000-01-01' where id = %s",
                      "update public.ai_chat_calls set outcome = 'vendor_error', tokens_out = 0 where id = %s",
                      "delete from public.ai_chat_calls where id = %s"):
                out = as_(su, who, q, [call])
                assert not out.ok and out.sqlstate == "42501", (q, out)
            out = as_(su, who, "insert into public.ai_chat_calls (org_id, user_id, session_id, model, created_at, outcome) "
                               "values (%s, %s, %s, 'm', '2000-01-01', 'pending')", [a.org, a.actor.uid, sid])
            assert not out.ok and out.sqlstate == "42501", out
        out = as_(su, a.actor, "select public.ai_chat_call_charged('pending', null, '2000-01-01'::timestamptz)")
        assert not out.ok and out.sqlstate == "42501", out
        # A JWT claim of service_role does not open it either: the role is what counts.
        su.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({**a.actor.claims(), "role": "service_role"})])
        su.conn.execute(sql.SQL("set local role {}").format(sql.Identifier(a.actor.role)))
        try:
            out = su.run("select public.ai_chat_forgiven_by(%s)", [a.actor.uid])
        finally:
            become(su, None)
        assert not out.ok and out.sqlstate == "42501", out
        # A young pending call is charged right now, and plan_begin's sweep only touches an EXPIRED lease's calls.
        assert su.value("select public.ai_chat_call_charged(outcome, tokens_out, created_at) from public.ai_chat_calls where id = %s",
                        [call]) is True


# ── Target 4: no IDOR, and "not yours" reads as "missing" ────────────────────────────────────────────────────────────

def test_labelling_another_persons_or_another_orgs_call_reads_exactly_as_a_missing_one(conn, sc):
    a, b = sc.alice, sc.bob
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, b.org)
        call = val(su, a.actor, TURN, [session_for(su, a), "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        # Bob is made an admin of Alice's workspace: still not his call.
        su.rows("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, %s, 'admin') returning 1",
                [a.org, b.actor.uid, b.actor.email])
        theirs = refused(su, b.actor, LABEL, [call, "timeout"])
        missing = refused(su, b.actor, LABEL, [str(uuid.uuid4()), "timeout"])
        assert theirs == missing == ("call_not_found", "NS404", None) or theirs[:2] == missing[:2] == ("call_not_found", "NS404")
        assert theirs == missing
        # Nor can he finish it, or read it through research_attempt by guessing its request id.
        assert refused(su, b.actor, FINISH, [call, "vendor_error", None, 0])[:2] == ("call_not_found", "NS404")
        assert su.value("select error_code from public.ai_chat_calls where id = %s", [call]) is None


# ── Target 6: the platform counts everything ─────────────────────────────────────────────────────────────────────

def test_the_global_cap_counts_forgiven_failures_orphans_and_hand_finished_rows(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org)
        sid = session_for(su, a)
        c1 = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH, [c1, "vendor_error", None, 0]).ok
        c2 = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        su.rows("update public.ai_chat_calls set created_at = now() - interval '700 seconds' where id = %s returning 1", [c2])
        c3 = val(su, a.actor, TURN, [sid, "", True, None])["call_id"]
        assert as_(su, a.actor, FINISH, [c3, "not_sent", None, None]).ok
        total = su.value("select count(*) from public.ai_chat_calls where created_at > now() - interval '24 hours'")
        su.rows("update public.ai_chat_settings set global_daily = %s where id returning 1", [total])
        assert refused(su, a.actor, TURN, [sid, "", True, None])[:2] == ("chat_unavailable", "NS503")
        su.rows("update public.ai_chat_settings set global_daily = %s where id returning 1", [total + 1])
        assert as_(su, a.actor, TURN, [sid, "", True, None]).ok


# ── Target 7: research_attempt ─────────────────────────────────────────────────────────────────────────────────────

def test_research_reason_is_a_closed_word_and_the_authors_alone(conn, sc):
    a, b = sc.alice, sc.bob
    closed = set(m1.CODES) | {"interrupted", "vendor_error", "invalid_output", "not_configured", "not_sent", "vendor_refused",
                              "refused", "output_too_long", None}
    with as_superuser(conn, commit=False) as su:
        roomy(su, a.org, b.org)
        su.rows("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, %s, 'admin') returning 1",
                [a.org, b.actor.uid, b.actor.email])
        sid = session_for(su, a)
        rid = "breach-m1-research-01"
        call = val(su, a.actor, TURN, [sid, "", True, rid])["call_id"]
        assert as_(su, a.actor, FINISH, [call, "vendor_error", None, 0]).ok
        # A free-form or hostile code never reaches the column, by the function or by the table's check.
        for code in ("x' or '1'='1", "<script>", "timeout ", "", "TIMEOUT"):
            assert refused(su, a.actor, LABEL, [call, code])[0] == "invalid_params", code
        out = su.run("update public.ai_chat_calls set error_code = 'anything at all' where id = %s", [call])
        assert not out.ok and out.sqlstate == "23514", out
        assert val(su, a.actor, LABEL, [call, "vendor_quota"])["error_code"] == "vendor_quota"
        got = val(su, a.actor, RESEARCH, [a.org, a.channel, rid])
        assert got["reason"] in closed and got["reason"] == "vendor_quota", got
        # Bob, an admin of the same workspace who knows the request id, learns nothing; nor does a stranger, nor anon.
        assert val(su, b.actor, RESEARCH, [a.org, a.channel, rid]) is None
        assert val(su, sc.stranger, RESEARCH, [a.org, a.channel, rid]) is None
        out = as_(su, ANON, RESEARCH, [a.org, a.channel, rid])
        assert not out.ok or out.rows[0][0] is None, out
        out = as_(su, b.actor, "select brain_private.ai_chat_research_attempt(%s, %s, %s)", [a.org, a.channel, rid])
        assert not out.ok or out.rows[0][0] is None, out


# ── Target 8: rollback and replay ─────────────────────────────────────────────────────────────────────────────────

def whole(name):
    text = (sec_db.MIGRATIONS / name).read_text(encoding="utf-8")
    return "\n".join(ln for ln in text.splitlines() if ln.strip() not in ("begin;", "commit;"))


def test_br_m1_02_after_rerunning_0199_0275_and_its_rollback_refuse_and_the_note_says_recovery_is_by_hand(conn):
    """Breach BR-M1-02: re-running 0199 reverts ai_chat_reserve_turn (and ai_chat_start, ai_chat_quota) to 0199's bodies. 0275 then
    refuses by name, its rollback refuses, and the REPLAY note says recovery is by hand, never "apply this file again"."""
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        try:
            c.execute(whole("0199_studio_ai_chat.sql"))
            c.execute("savepoint after_0199")
            with pytest.raises(psycopg.Error) as e:
                c.execute(sec_db.MIGRATION_0275.read_text(encoding="utf-8"))
            assert "0275 found public.ai_chat_reserve_turn(uuid, text, boolean, text) with an unknown body" in str(e.value), str(e.value)
            c.execute("rollback to savepoint after_0199")
            with pytest.raises(psycopg.Error) as e:
                c.execute("\n".join(ln for ln in sec_db.ROLLBACK_0275.read_text(encoding="utf-8").splitlines() if ln.strip() not in ("begin;", "commit;")))
            assert "rollback 0275:" in str(e.value) and "is not 0275's body" in str(e.value), str(e.value)
        finally:
            c.rollback()
    note = " ".join(ln.lstrip("- ").strip() for ln in
                    sec_db.MIGRATION_0275.read_text(encoding="utf-8").split("-- REPLAY.", 1)[1].split("-- REQUIRES", 1)[0].splitlines())
    assert "no migration or rollback restores" in note.lower(), note
    assert "by hand" in note


def test_br_m1_02_rerunning_0199_silently_drops_the_ceiling_and_the_seat_rule(conn):
    """What the silent re-run of 0199 leaves live, pinned so it is never mistaken for harmless: the reserve no longer has 0275's
    ceiling nor 0226's is_org_spender check. (This passes while the hole in operations exists; it documents the blast radius.)"""
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        try:
            c.execute(whole("0199_studio_ai_chat.sql"))
            src = c.execute("select prosrc from pg_proc where oid = to_regprocedure('public.ai_chat_reserve_turn(uuid, text, boolean, text)')"
                            ).fetchone()[0]
            assert "chat_model_failing" not in src and "is_org_spender" not in src
        finally:
            c.rollback()


@pytest.mark.parametrize("name", ["0261_ai_chat_research_attempt.sql"])
def test_rerunning_0261_then_0275_again_restores_every_body(conn, name):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        try:
            c.execute(whole(name))
            c.execute(sec_db.MIGRATION_0275.read_text(encoding="utf-8"))
            for sig, _was, now_ in m1.GUARD:
                got = c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                                "where oid = to_regprocedure(%s)", [sig]).fetchone()[0]
                assert got == now_, sig
        finally:
            c.rollback()


@pytest.mark.parametrize("name", ["0226_org_spender_everywhere.sql", "0232_ai_chat_film_plan_leases.sql"])
def test_rerunning_0226_or_0232_over_0275_fails_loudly(conn, name):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        try:
            with pytest.raises(psycopg.Error):
                c.execute(whole(name))
        finally:
            c.rollback()


def test_rollback_then_0232_then_0275_round_trip(conn):
    """The documented order for re-running 0232: take 0275 off, run 0232, put 0275 back."""
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        try:
            sec_db.take_off_0275(c)
            c.execute(whole("0232_ai_chat_film_plan_leases.sql"))
            c.execute(sec_db.MIGRATION_0275.read_text(encoding="utf-8"))
            for sig, _was, now_ in m1.GUARD:
                got = c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                                "where oid = to_regprocedure(%s)", [sig]).fetchone()[0]
                assert got == now_, sig
        finally:
            c.rollback()
