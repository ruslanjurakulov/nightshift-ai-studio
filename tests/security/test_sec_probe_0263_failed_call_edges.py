"""Probe, migration 0263: owner_provider_spend must read a failed call the way billing.ts and the operator bot read it.

What would break:

* a failed_call row that carries a usd_estimate (a legacy or hand-written row: record_creative_job_cost, 0037, accepts one) being
  summed as billed dollars, so the day's usd reads as a known figure while Billing (lib/billing.ts studioUse skips every
  failed_call row) and the bot (analysis._cost_line, test_a_failed_call_with_a_stray_usd_is_never_read_as_recorded) read it as
  unknown: the three readers of one row disagree about what was billed;
* a day that mixes one provider's failed calls and another's priced rows making the priced provider unknown;
* a failed call made just before midnight UTC lending its seconds or its unknown to the next day.

Every world is built inside one transaction that is rolled back.
"""

from __future__ import annotations

from decimal import Decimal

from sec_db import as_superuser
from test_sec_provider_spend_failed_calls_0263 import _day, _job, mine
from test_sec_breach_0263_provider_spend import _cc

D = Decimal


def test_a_failed_call_with_a_stray_usd_is_not_counted_as_billed(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pz1", qty=10, usd=D("0.50"), source="failed_call")
        r = mine(conn, sc.operator, "lab-pz")[(_day(), "lab-pz1")]
    assert r["units"] is None and r["unit"] is None
    # Billing and the bot never read a failed call's dollars as billed: the day is unknown, not USD 0.50.
    assert r["usd"] is None, r
    assert r["usd_priced"] in (None, D("0")), r


def test_one_providers_failed_calls_leave_another_providers_priced_day_known(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pm1", qty=20, source="failed_call")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pm1", qty=None, source="failed_call", unit="image")
        _cc(su, _job(su, sc.bob.org), sc.bob.org, "lab-pm2", qty=10, usd=D("0.40"), source="lab price")
        _cc(su, _job(su, sc.bob.org), sc.bob.org, "lab-pm2", qty=5, usd=D("0.20"), source="lab price")
        rows = mine(conn, sc.operator, "lab-pm")
    a, b = rows[(_day(), "lab-pm1")], rows[(_day(), "lab-pm2")]
    assert (a["usd"], a["usd_priced"], a["unpriced_rows"], a["units"], a["unit"], a["runs"]) == (None, None, 2, None, None, 2)
    assert (b["usd"], b["usd_priced"], b["unpriced_rows"], b["units"], b["unit"], b["runs"]) == (D("0.60"), D("0.60"), 0, D("15"), "second", 2)


def test_a_failed_call_at_23_59_utc_stays_on_its_own_day(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pd1", qty=30, source="failed_call", ago=1, at="23:59:59")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pd1", qty=10, usd=D("0.40"), source="lab price", at="00:00:00")
        rows = mine(conn, sc.operator, "lab-pd")
    yesterday, today = rows[(_day(1), "lab-pd1")], rows[(_day(), "lab-pd1")]
    assert (yesterday["usd"], yesterday["units"], yesterday["unpriced_rows"]) == (None, None, 1)
    assert (today["usd"], today["units"], today["unit"], today["unpriced_rows"]) == (D("0.40"), D("10"), "second", 0)
