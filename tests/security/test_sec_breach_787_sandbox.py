"""Breach, PR #787 (Paddle sandbox: grant credits only to allow-listed test workspaces), the database half.

The webhook (supabase/functions/_shared/paddle.ts) now refuses every sandbox grant to a workspace that is not in
PADDLE_TEST_ORG_IDS. What it does NOT do is tell the database that a grant it let through was a sandbox one: the
allow-listed test workspace's purchase is booked exactly as a live one (add_purchased_credits + a 'processed'
transaction.completed payment_events row with the test card's amount and no " · discounted" mark; the vitest half,
command-center/tests/security-breach-787-sandbox.test.ts, pins that the record is byte-for-byte a production one).

BR-787-01  A sandbox (public test card) payment earns a REAL referrer real credits. 0165's referral_payment_paid() reads
           only payment_events (paddle, transaction.completed, processed, amount > 0, not discounted), so when the owner
           of an allow-listed test workspace joined somebody's referral link (the natural way to test the referral
           programme end to end in sandbox), the test-card payment qualifies and, after the hold, the referrer is paid
           200 production credits that nobody paid for. It also uses up the workspace's "first payment ever", and the
           same unmarked row is counted as revenue by 0182's owner analytics and 0063's margin report.
           Fix: record the environment with the event (a column via an additive migration, or at least a marker in the
           detail that referral_payment_paid and the revenue reports exclude), and have referral_payment_paid refuse it.

The premise for BR-787-02 (the handler half is in the vitest file): a NEW subscription recorded as past_due puts its
paid plan on the workspace (org_plan_internal counts active, trialing AND past_due), so "past_due takes something
away" is only true of a subscription that already exists.

Passing properties checked here: a refund can only take credits back (never add, never a negative amount), and a
refund of a purchase that was never booked moves nothing.
"""

from __future__ import annotations

import uuid

import pytest

from sec_db import SERVICE
from test_sec_breach_referral_0165 import (  # the 0165 lab helpers, one rolled-back transaction per test
    CREDITS,
    MIN,
    as_owner,
    balance,
    call,
    claim,
    due,
    friend,
    new_user,
    ok,
    referrer,
    settings,
    workspace,
    world,
)
import test_sec_breach_referral_0165 as ref0165


@pytest.fixture(autouse=True)
def _scenario(sc):
    ref0165.SC = sc


def purchase_as_the_webhook_books_it(s, org, credits=MIN, amount_minor=1000, environment="sandbox"):
    """Exactly the two calls paddle-webhook makes for a purchase it credits (createRestStore.addPurchasedCredits, then
    recordEvent). Since migration 0291 the webhook records the event with the PADDLE_WEBHOOK_ENV it runs under
    (record_payment_event_env); before it, nothing in either call said sandbox, which is what made BR-787-01 possible."""
    txn = f"txn_{uuid.uuid4().hex[:26]}"
    ok(call(s, SERVICE, "select public.add_purchased_credits(%s, %s, %s, %s)",
            [org, credits, txn, f"Paddle {txn}: 1× starter"]))
    ok(call(s, SERVICE, "select public.record_payment_event_env(%s, 'paddle', %s, 'transaction.completed', now(), "
                        "'processed', %s, %s, %s, null, %s, 'USD', %s)",
            [environment, f"evt_{uuid.uuid4().hex[:26]}", f"credited {credits} credits", org, txn, credits, amount_minor]))
    return txn


def sandbox_purchase_as_the_webhook_books_it(s, org, credits=MIN, amount_minor=1000):
    return purchase_as_the_webhook_books_it(s, org, credits, amount_minor, "sandbox")


# ── BR-787-01 (FAILS until fixed) ───────────────────────────────────────────

def test_BR_787_01_a_sandbox_test_card_payment_does_not_pay_a_real_referrer(conn):
    with world(conn) as s:
        settings(s)
        real_referrer, ref_org, token = referrer(s)
        # The operator's test account joined a real person's link, and its workspace is in PADDLE_TEST_ORG_IDS.
        test_account, test_org = friend(s, token)
        before = balance(s, ref_org)

        txn = sandbox_purchase_as_the_webhook_books_it(s, test_org)
        claim(s, real_referrer)
        due(s, test_account)
        claim(s, real_referrer)

        as_owner(s)
        rewards = s.value("select count(*) from public.referral_rewards where purchase_external_id = %s", [txn])
        gained = balance(s, ref_org) - before
        assert rewards == 0 and gained == 0, (
            f"a sandbox test-card payment ({txn}) qualified as a referral payment: {rewards} reward row(s), the real "
            f"referrer's workspace gained {gained} production credits (reward {CREDITS}) — payment_events does not say "
            "the event came from Paddle's sandbox, so referral_payment_paid() counts it as money")


def test_BR_787_01_control_the_same_payment_recorded_as_production_still_pays_the_referrer(conn):
    """The positive control: without it, a referral flow that never pays anyone would pass the test above vacuously."""
    with world(conn) as s:
        settings(s)
        real_referrer, ref_org, token = referrer(s)
        test_account, test_org = friend(s, token)
        before = balance(s, ref_org)

        txn = purchase_as_the_webhook_books_it(s, test_org, environment="production")
        claim(s, real_referrer)
        due(s, test_account)
        claim(s, real_referrer)

        as_owner(s)
        assert s.value("select count(*) from public.referral_rewards where purchase_external_id = %s", [txn]) == 1
        assert balance(s, ref_org) - before == CREDITS


def test_BR_787_01_a_sandbox_payment_is_not_revenue_in_the_owner_analytics_or_the_customer_totals(conn):
    with world(conn) as s:
        settings(s)
        _, _, token = referrer(s)
        _, test_org = friend(s, token)
        sandbox = sandbox_purchase_as_the_webhook_books_it(s, test_org)
        live = purchase_as_the_webhook_books_it(s, test_org, environment="production")
        as_owner(s)
        s.conn.execute("reset role")
        sales = {r[0] for r in s.rows("select payment_ref from public.owner_analytics_sales_all()")}
        assert live in sales and sandbox not in sales, sales
        margin_paid = s.value("select prosrc from pg_proc where oid = 'public.operator_margin_report(date, date)'::regprocedure")
        assert "environment is distinct from 'sandbox'" in margin_paid
        for fn in ("public.operator_customer_totals()", "public.operator_customer_accounts(text, text, integer, integer)",
                   "public.owner_analytics_money(timestamptz, timestamptz)", "public.referral_payment_paid(text)"):
            src = s.value("select prosrc from pg_proc where oid = %s::regprocedure", [fn])
            assert "environment is distinct from 'sandbox'" in src, fn
        assert s.value("select environment from public.payment_events where transaction_id = %s", [sandbox]) == "sandbox"
        assert s.value("select environment from public.payment_events where transaction_id = %s", [live]) == "production"


def test_record_payment_event_env_is_the_platform_s_alone_and_names_only_two_environments(conn):
    with world(conn) as s:
        settings(s)
        _, org, _ = referrer(s)
        bad = call(s, SERVICE, "select public.record_payment_event_env('live', 'paddle', %s, 'transaction.completed', now(), "
                               "'processed')", [f"evt_{uuid.uuid4().hex[:20]}"])
        assert not bad.ok and bad.sqlstate == "22023", bad
        user_call = s.run("select has_function_privilege('authenticated', 'public.record_payment_event_env(text, text, text, "
                          "text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)', 'EXECUTE')")
        assert user_call.rows == [(False,)], user_call


# ── BR-787-02 premise (passes: documents why the handler hole matters) ──────

def test_BR_787_02_premise_a_new_past_due_subscription_puts_a_paid_plan_on_the_workspace(conn):
    with world(conn) as s:
        org = workspace(s, new_user(s, "subowner"))
        as_owner(s)
        default_plan = s.value("select id from public.plans where is_default limit 1")
        paid_plan = s.value("select id from public.plans where not is_default order by sort_order desc limit 1")
        assert s.value("select public.org_plan_internal(%s)", [org]) == default_plan

        ok(call(s, SERVICE, "select public.upsert_subscription(%s, %s, null, %s, null, 'past_due', now(), "
                            "now() + interval '30 days', false, null, now())",
                [org, f"sub_{uuid.uuid4().hex[:26]}", paid_plan]))
        as_owner(s)
        assert s.value("select public.org_plan_internal(%s)", [org]) == paid_plan, (
            "premise changed: a brand-new past_due subscription no longer grants its plan")


# ── refunds only take back (passes) ─────────────────────────────────────────

def test_a_refund_never_adds_credits_and_a_negative_amount_is_refused(conn):
    with world(conn) as s:
        settings(s)
        _, org, _ = referrer(s)
        txn = sandbox_purchase_as_the_webhook_books_it(s, org)
        start = balance(s, org)

        neg = call(s, SERVICE, "select public.refund_purchased_credits(%s, %s, %s, 'lab', 'refund')",
                   [txn, f"adj_{uuid.uuid4().hex[:20]}", -500])
        assert not neg.ok, f"a negative refund was accepted: {neg}"
        assert balance(s, org) == start

        ok(call(s, SERVICE, "select public.refund_purchased_credits(%s, %s, %s, 'lab', 'refund')",
                [txn, f"adj_{uuid.uuid4().hex[:20]}", 250]))
        assert balance(s, org) == start - 250


def test_a_refund_of_a_purchase_that_was_never_booked_moves_nothing(conn):
    with world(conn) as s:
        settings(s)
        _, org, _ = referrer(s)
        start = balance(s, org)
        out = call(s, SERVICE, "select public.refund_purchased_credits(%s, %s, null, 'lab', 'refund')",
                   [f"txn_{uuid.uuid4().hex[:26]}", f"adj_{uuid.uuid4().hex[:20]}"])
        as_owner(s)
        assert balance(s, org) == start, out
