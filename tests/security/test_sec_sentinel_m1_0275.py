"""Sentinel's regression pins on migration 0275's fix round (Lens L-M1, L-M3, L-L6; Breach BR-M1-01).

What would break, and which test says so:
* T1 (L-M3): a member finishing their own calls not_sent, refused or vendor_refused by RPC writing more than per_user_daily rows a
  day, or being stopped by the forgiven-call ceiling (chat_model_failing, "the model is failing") instead of their daily limit.
  These three are charged to the person, as 0232 counted them.
* T2 (L-M1): the research lookup saying "this didn't use a turn" (charged false) for a first send the Free trial counted, or the
  other way round. One predicate decides both.
* T6 (L-L6): a film plan beginning, and reserving turns, for a person already at their ceiling on forgiven calls, whose every turn
  would then be refused. The plan step's own lease (ai_chat_plan_begin) is refused the same way before it is written.
Each test runs in one rolled-back transaction (the lab only).
"""

from __future__ import annotations

import pytest

import test_sec_breach_m1_0275 as b
import test_sec_film_lease_0232 as fl
from sec_db import as_superuser

KEPT = ("not_sent", "refused", "vendor_refused")


def _drain(su, a, sid, outcome):
    """Reserve and finish with this outcome until refused. Returns (rows written, the refusal)."""
    n = 0
    while True:
        kind, out = b.try_reserve(su, a.actor, b.TURN, [sid, f"m {n}", False, None])
        if kind != "ok":
            return n, out
        n += 1
        assert b.as_(su, a.actor, b.FINISH, [out["call_id"], outcome, None, None]).ok


@pytest.mark.parametrize("outcome", KEPT)
def test_t1_hand_finished_not_sent_and_refusals_meet_the_daily_limit_not_the_failure_ceiling(conn, sc, outcome):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        b.roomy(su, a.org, per_user=b.LIMIT)
        b.clean_slate(su, a)
        n, why = _drain(su, a, b.session_for(su, a), outcome)
        assert n <= b.LIMIT, n
        assert why == ("chat_daily_cap", "NS429"), why
        assert su.value(b.FORGIVEN, [a.actor.uid]) == 0
        assert su.value(b.ROWS_24H, [a.actor.uid]) == n


@pytest.mark.parametrize("outcome", KEPT)
def test_t2_research_says_charged_exactly_when_the_free_trial_went_down(conn, sc, outcome):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        b.roomy(su, a.org)
        su.rows("update public.subscriptions set status = 'canceled' where org_id = %s returning 1", [a.org])
        # Two trial messages left, whatever earlier tests committed to the workspace's metering.
        su.rows("update public.ai_chat_settings set trial_messages = 100 where id returning 1")
        counted = 100 - su.value("select public.ai_chat_trial_left(%s)", [a.org])
        su.rows("update public.ai_chat_settings set trial_messages = %s where id returning 1", [counted + 2])
        sid = b.session_for(su, a)
        before = su.value("select public.ai_chat_trial_left(%s)", [a.org])
        rid = f"sentinel-m1-{outcome.replace('_', '-')}"
        call = b.val(su, a.actor, b.TURN, [sid, "", True, rid])["call_id"]
        assert b.as_(su, a.actor, b.FINISH, [call, outcome, None, None]).ok
        after = su.value("select public.ai_chat_trial_left(%s)", [a.org])
        got = b.val(su, a.actor, b.RESEARCH, [a.org, a.channel, rid])
        assert after == before - 1, (before, after)
        assert got["charged"] is True and got["charged"] == (after < before), got


def _at_the_ceiling(su, a):
    """The person's forgiven calls in 24 hours made exactly per_user_daily, by failures with no output."""
    sid = b.session_for(su, a)
    for _ in range(b.LIMIT):
        call = b.val(su, a.actor, b.TURN, [sid, "", True, None])["call_id"]
        assert b.as_(su, a.actor, b.FINISH, [call, "vendor_error", None, 0]).ok
    assert su.value(b.FORGIVEN, [a.actor.uid]) == b.LIMIT


def test_t6_film_plan_begin_at_the_ceiling_refuses_and_reserves_nothing(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        b.roomy(su, a.org, per_user=b.LIMIT)
        su.rows("update public.ai_chat_settings set sessions_per_user_daily = 10000 where id returning 1")
        b.clean_slate(su, a)
        film = fl.film(su, a.actor, a.org, 60)
        sid = fl.conversation(su, a.actor, a.org)
        # The conversation's own lease is begun while the person is under the ceiling; the failures come after.
        assert fl.as_(su, a.actor, fl.PLAN_BEGIN, [sid]).ok
        _at_the_ceiling(su, a)
        msg, detail = fl.refusal(su, a.actor, fl.FILM_BEGIN, [sid, film, 2])
        assert msg == "chat_model_failing", (msg, detail)
        assert detail.startswith(f"failed={b.LIMIT} in_flight=0 limit={b.LIMIT} until="), detail
        fl.become(su, None)
        assert su.value("select count(*) from public.ai_chat_film_plan_leases where film_id = %s", [film]) == 0
        # And a new plan step is refused before its lease is written.
        other = fl.conversation(su, a.actor, a.org)
        assert fl.refusal(su, a.actor, fl.PLAN_BEGIN, [other])[0] == "chat_model_failing"
        fl.become(su, None)
        assert su.value("select count(*) from public.ai_chat_plan_leases where session_id = %s", [other]) == 0


def test_t6_one_under_the_ceiling_the_film_plan_still_begins(conn, sc):
    a = sc.alice
    with as_superuser(conn, commit=False) as su:
        b.roomy(su, a.org, per_user=b.LIMIT + 3)
        su.rows("update public.ai_chat_settings set sessions_per_user_daily = 10000 where id returning 1")
        b.clean_slate(su, a)
        film = fl.film(su, a.actor, a.org, 60)
        sid = fl.conversation(su, a.actor, a.org)
        assert fl.as_(su, a.actor, fl.PLAN_BEGIN, [sid]).ok
        _at_the_ceiling(su, a)  # LIMIT forgiven, LIMIT + 3 allowed
        assert fl.refusal(su, a.actor, fl.FILM_BEGIN, [sid, film, 2]) is None
