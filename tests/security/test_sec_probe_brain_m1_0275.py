"""Probe on migration 0275 (a failure never costs a Nightshift AI turn, and says why): what Forge's lab
(test_sec_brain_m1_0275.py) does not race or does not compare across functions.

What would break, and which test says so:
* the last turn a forgiven failure made room for taken twice by concurrent presses (0275 changed what ai_chat_reserve_turn counts;
  its lock must still serialise the count it now takes off);
* one call labelled twice by two concurrent finishes (two codes, the second over the first);
* ai_chat_research_attempt telling a Free-trial person their unanswered first send was not charged (`charged: false`) while
  ai_chat_trial_left counted it (rule 5). Was a strict xfail; the fix round made ai_chat_call_charged charge not_sent,
  vendor_refused and refused, so the lookup and the trial read one predicate.
"""

from __future__ import annotations

import threading

import psycopg

import pytest

import test_sec_brain_m1_0275 as forge
from sec_db import acting, as_superuser
from test_sec_series_tables import _dsn

RESERVE = "select public.ai_chat_reserve_turn(%s, %s)"


def _plan(su, org):
    return su.value("select public.org_plan_internal(%s)", [org])


def test_the_turn_a_forgiven_failure_freed_is_taken_once_under_a_race(conn, sc):
    b = sc.bob
    dsn = _dsn(conn)
    with as_superuser(conn, commit=True) as su:
        kept = [str(r[0]) for r in su.rows("select id from public.ai_chat_calls where org_id = %s", [b.org])]
        plan = _plan(su, b.org)
        had = su.value("select per_day from public.ai_chat_plan_caps where plan_id = %s", [plan])
        settings = su.rows("select per_user_daily, global_daily from public.ai_chat_settings where id")[0]
        forge.roomy(su, b.org)
        sid = b.ai_chat_session
        # Two vendor failures with no output: rows on the table, forgiven by 0275.
        forge.turn(su, b, sid, "vendor_error", tokens_out=0)
        forge.turn(su, b, sid, "vendor_error", tokens_out=None)
        charged = su.value("select public.ai_chat_used(%s)", [b.org])
        rows = su.value("select count(*) from public.ai_chat_calls where org_id = %s and created_at > now() - interval '24 hours'", [b.org])
        assert rows >= charged + 2
        # Exactly one charged turn left on the workspace's cap, made room for by the forgiveness alone.
        su.rows("update public.ai_chat_plan_caps set per_day = %s where plan_id = %s returning 1", [charged + 1, plan])
    results: list = []
    barrier = threading.Barrier(4)

    def one():
        with psycopg.connect(dsn, autocommit=False) as c:
            barrier.wait()
            with acting(c, b.actor, commit=True) as s:
                results.append(s.run(RESERVE, [sid, "m1 race"]))

    try:
        threads = [threading.Thread(target=one) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert sum(r.ok for r in results) == 1, results
        assert all(r.error == "chat_daily_cap" for r in results if not r.ok), results
    finally:
        with as_superuser(conn, commit=True) as su:
            su.rows("delete from public.ai_chat_messages where session_id = %s and content in ('m1 race', '') returning 1", [sid])
            su.rows("delete from public.ai_chat_calls where org_id = %s and not (id = any(%s::uuid[])) returning 1", [b.org, kept])
            if had is None:
                su.rows("delete from public.ai_chat_plan_caps where plan_id = %s returning 1", [plan])
            else:
                su.rows("update public.ai_chat_plan_caps set per_day = %s where plan_id = %s returning 1", [had, plan])
            su.rows("update public.ai_chat_settings set per_user_daily = %s, global_daily = %s where id returning 1", list(settings))


def test_two_concurrent_labels_of_one_call_set_one_code(conn, sc):
    a = sc.alice
    dsn = _dsn(conn)
    with as_superuser(conn, commit=True) as su:
        settings = su.rows("select per_user_daily, global_daily from public.ai_chat_settings where id")[0]
        forge.roomy(su, a.org)
        sid = forge.session_for(su, a)
        call, _ = forge.turn(su, a, sid, "vendor_error", tokens_out=0)
    results: dict = {}
    barrier = threading.Barrier(2)

    def one(code):
        with psycopg.connect(dsn, autocommit=False) as c:
            barrier.wait()
            with acting(c, a.actor, commit=True) as s:
                results[code] = s.run(forge.LABEL, [call, code])

    try:
        threads = [threading.Thread(target=one, args=(code,)) for code in ("timeout", "vendor_unavailable")]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        ok = [code for code, r in results.items() if r.ok]
        assert len(ok) == 1, results
        lost = [r for r in results.values() if not r.ok][0]
        assert "call_already_labeled" in lost.error, lost
        with as_superuser(conn, commit=False) as su:
            assert su.value("select error_code from public.ai_chat_calls where id = %s", [call]) == ok[0]
    finally:
        with as_superuser(conn, commit=True) as su:
            su.rows("delete from public.ai_chat_calls where session_id = %s returning 1", [sid])
            su.rows("delete from public.ai_chat_messages where session_id = %s returning 1", [sid])
            su.rows("delete from public.ai_chat_sessions where id = %s returning 1", [sid])
            su.rows("update public.ai_chat_settings set per_user_daily = %s, global_daily = %s where id returning 1", list(settings))


@pytest.mark.parametrize("outcome", ["not_sent", "vendor_refused", "refused"])
def test_research_never_says_not_charged_for_a_first_send_the_free_trial_counted(conn, sc, outcome):
    a = sc.alice
    rid = f"m1-probe-trial-{outcome}"
    with as_superuser(conn, commit=False) as su:
        forge.roomy(su, a.org)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        forge.one_trial_message_left(su, a)
        sid = forge.session_for(su, a)
        forge.turn(su, a, sid, outcome, request_id=rid)
        # The trial counted it (Breach on 0199, kept by 0275) ...
        assert forge.val(su, a.actor, forge.QUOTA, [a.org])["trial_left"] == 0
        got = forge.val(su, a.actor, forge.RESEARCH, [a.org, a.channel, rid])
        assert got["state"] == "unanswered"
        # ... so the lookup must not say it was not charged.
        assert got["charged"] is not False, got
