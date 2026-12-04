"""The vendor balance guard (0273), probed at its edges in a real database (Probe, PR #1271).

The builder's lab pins the states with comfortable margins (31 hours stale, 14 999 under a 15 000 floor). What breaks in production is
the edge: a reading exactly max_age old, a clock five minutes ahead, a floor of 0, a fraction under the floor, a NULL floor read as
0. And a refusal is only "before the hold" if every ledger stays still, not just the job count: the credit account, every
reservation row (any status), the API account and the connected app's monthly usage. An unknown balance must proceed on every door,
be recorded as unknown on the job, never as a number, and tell the operator once an hour.

Reuses the builder's lab (`db`, `clean`, `film`), so it runs in the same scratch databases.
"""

from __future__ import annotations

import json
import uuid

import psycopg
import pytest

import test_sec_vendor_balance_guard_0273 as g
from test_sec_vendor_balance_guard_0273 import clean, db, film  # noqa: F401  (the builder's labs and its per-test reset)


def state_at(db, provider, remaining, *, checked_at_sql="now()", low_below="keep", max_age=None, enabled=True):
    """The guard's state for ONE reading, inserted and read inside one transaction, so now() is the same instant on both sides of a
    boundary comparison (a reading 'exactly max_age old' is otherwise a race against the wall clock). Rolled back afterwards."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        try:
            c.execute("delete from public.provider_balances where provider = %s", [provider])
            sets, params = ["enabled = %s"], [enabled]
            if low_below != "keep":
                sets.append("low_below = %s")
                params.append(low_below)
            if max_age is not None:
                sets.append("max_age = %s::interval")
                params.append(max_age)
            c.execute(f"update public.provider_balance_floors set {', '.join(sets)} where provider = %s", params + [provider])
            c.execute("insert into public.provider_balances (provider, metric, remaining, unit, source, checked_at) "
                      f"values (%s, 'credits', %s, 'credits', 'api', {checked_at_sql})", [provider, remaining])
            return c.execute("select public.provider_balance_state(%s)", [provider]).fetchone()[0]
        finally:
            c.rollback()


def ledgers(db, org=g.ORG_A):
    """Everything a refusal before the hold must leave untouched, not only the open reservations."""
    return {
        "jobs": db.su("select count(*) from public.creative_jobs where org_id = %s", [org])[0][0],
        "reservations_any_status": db.su("select count(*) from public.credit_reservations where org_id = %s", [org])[0][0],
        "account": db.su("select balance::text, reserved::text from public.credit_accounts where org_id = %s", [org])[0],
        "transactions": db.su("select count(*) from public.credit_transactions where org_id = %s", [org])[0][0],
        "api_account": db.su("select balance_cents, paid_total_cents from public.api_accounts where org_id = %s", [org]),
    }


# ═══ STATE BOUNDARIES ══════════════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("remaining, expected", [
    (100, "ok"),            # exactly at the floor is not below it
    (100.000001, "ok"),
    (99.999999, "low"),     # a fraction under the floor refuses
    (1, "low"),
    (0, "empty"),           # 0 is empty, worse than low, never "low"
    (-0.0, "empty"),
    (-250, "empty"),        # an overdrawn account is empty, not a bigger number
])
def test_a_floor_of_100_reads_each_side_of_its_edge(db, remaining, expected):
    s = state_at(db, "runway", remaining, low_below=100)
    assert (s["state"], s["low_below"]) == (expected, 100), s


@pytest.mark.parametrize("remaining, expected", [(1e-9, "ok"), (0, "empty"), (-1e-9, "empty"), (1, "ok")])
def test_a_floor_of_zero_refuses_only_empty_and_is_not_read_as_no_floor(db, remaining, expected):
    s = state_at(db, "runway", remaining, low_below=0)
    assert (s["state"], s["low_below"]) == (expected, 0), s


@pytest.mark.parametrize("remaining", [1e-12, 0.5, 1, 99, 14_999, 1e15])
def test_no_floor_set_never_reads_low_whatever_the_positive_amount(db, remaining):
    s = state_at(db, "runway", remaining, low_below=None)
    assert s["state"] == "ok" and s["low_below"] is None, "a NULL floor is 'no floor set', never 0 and never a threshold"


def test_a_reading_exactly_max_age_old_is_still_fresh_and_one_microsecond_more_is_unknown(db):
    at_edge = state_at(db, "runway", 0, checked_at_sql="now() - interval '30 hours'")
    assert at_edge["state"] == "empty", at_edge
    past = state_at(db, "runway", 0, checked_at_sql="now() - interval '30 hours' - interval '1 microsecond'")
    assert past["state"] == "unknown", "a stale empty is unknown: it proceeds, it is not refused"
    assert past["max_age_s"] == 30 * 3600


def test_a_floors_own_max_age_is_the_edge_not_the_default(db):
    assert state_at(db, "runway", 0, checked_at_sql="now() - interval '1 hour'", max_age="1 hour")["state"] == "empty"
    s = state_at(db, "runway", 0, checked_at_sql="now() - interval '61 minutes'", max_age="1 hour")
    assert s["state"] == "unknown" and s["max_age_s"] == 3600, s


def test_a_clock_up_to_five_minutes_ahead_is_a_measurement_and_beyond_is_not(db):
    assert state_at(db, "runway", 0, checked_at_sql="now() + interval '5 minutes'")["state"] == "empty"
    s = state_at(db, "runway", 0, checked_at_sql="now() + interval '5 minutes' + interval '1 microsecond'")
    assert s["state"] == "unknown" and s["remaining"] is None and s["checked_at"] is None, s


def test_no_reading_is_unknown_with_no_number_in_any_field(db):
    s = g.state(db, "runway")
    assert s["state"] == "unknown"
    for k in ("remaining", "checked_at", "age_s"):
        assert s[k] is None, (k, s)


@pytest.mark.parametrize("remaining", [0, -5, 1])
def test_a_disabled_floor_is_unchecked_whatever_the_reading_and_the_job_proceeds(db, remaining):
    db.su("update public.provider_balance_floors set enabled = false, low_below = 100 where provider = 'runway'")
    g.bal(db, "runway", remaining)
    s = g.state(db, "runway")
    assert s["state"] == "unchecked" and s["remaining"] is None, s
    out = g.create(db, "img-rw")
    assert g.job(db, out["job"]["id"])["vendor_balance_state"] == "unchecked"
    assert g.alerts(db) == [], "an unguarded vendor's 0 is not the guard's alert"


# ═══ REFUSED BEFORE ANY HOLD: EVERY LEDGER STAYS STILL ══════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("st", ["low", "empty"])
def test_studio_refusal_moves_no_ledger_not_even_a_released_reservation(db, st):
    g.put_state(db, "runway", st)
    before = ledgers(db)
    g.refused(lambda: g.quote(db, "img-rw"))
    g.refused(lambda: g.create(db, "img-rw", idem=f"probe-studio-{st}"))
    assert ledgers(db) == before


@pytest.mark.parametrize("st", ["low", "empty"])
def test_api_refusal_is_a_503_that_names_the_remedy_and_moves_no_ledger(db, st):
    g.put_state(db, "runway", st)
    before = ledgers(db)
    for res in (g.api_quote(db, "img-rw"), g.api_create(db, "img-rw", "probe-api-" + uuid.uuid4().hex[:8])):
        assert (res["ok"], res["status"], res["error"]["code"]) == (False, 503, "provider_unavailable"), res
        msg = res["error"]["message"]
        # Rule 6: the remedy, not the symptom. A 503 alone reads as "retry blindly"; the body says what the caller can do.
        assert "Choose another model" in msg and "try again later" in msg, msg
        assert "Nothing was held or charged" in msg, msg
        assert not g.MONEY_WORDS.search(json.dumps(res)), res
    assert ledgers(db) == before


def test_api_duplicate_submit_after_a_refusal_creates_exactly_one_job_once_the_vendor_recovers(db):
    """The refused create aborted its own transaction: the idempotency key must not be burnt, nor replay the refusal forever."""
    idem = "probe-api-dup-" + uuid.uuid4().hex[:8]
    jobs0 = ledgers(db)["jobs"]
    g.put_state(db, "runway", "empty")
    for _ in range(2):
        assert g.api_create(db, "img-rw", idem)["status"] == 503
    g.bal(db, "runway", 1_000_000)
    first = g.api_create(db, "img-rw", idem)
    second = g.api_create(db, "img-rw", idem)
    assert first["ok"] is True and second["ok"] is True, (first, second)
    assert ledgers(db)["jobs"] == jobs0 + 1, (first, second)


def test_studio_duplicate_submit_after_a_refusal_is_not_blocked_by_the_refused_key(db):
    idem = "probe-studio-dup-" + uuid.uuid4().hex[:8]
    g.put_state(db, "runway", "empty")
    g.refused(lambda: g.create(db, "img-rw", idem=idem))
    g.bal(db, "runway", 1_000_000)
    a = g.create(db, "img-rw", idem=idem)["job"]["id"]
    b = g.create(db, "img-rw", idem=idem)["job"]["id"]
    assert a == b
    assert g.job(db, a)["vendor_balance_state"] == "ok"
    assert db.su("select count(*) from public.credit_reservations where org_id = %s and status = 'open'", [g.ORG_A])[0][0] == 1


@pytest.mark.parametrize("st", ["low", "empty"])
def test_oauth_refusal_spends_none_of_the_connections_monthly_limit(db, st):
    tok = g.connection(db, g.UA, g.ORG_A)
    q = g.oauth_quote(db, tok, "img-rw")
    assert q["ok"] is True, q
    g.put_state(db, "runway", st)
    before = ledgers(db)
    res = g.oauth_create(db, tok, q["data"]["quote_id"], "probe-oa-" + uuid.uuid4().hex)
    assert (res["ok"], res["status"], res["error"]["code"]) == (False, 503, "provider_unavailable"), res
    assert "Choose another model" in res["error"]["message"], res
    assert ledgers(db) == before
    # The quote was not consumed by the refusal: once the vendor is fine again the same quote may be used.
    g.bal(db, "runway", 1_000_000)
    ok = g.oauth_create(db, tok, q["data"]["quote_id"], "probe-oa-" + uuid.uuid4().hex)
    assert ok["ok"] is True, ok


def test_a_workflow_names_every_refused_step_and_moves_no_ledger(db):
    steps = [{"capability": "t2i", "model": "img-rw", "params": {"prompt": "one"}},
             {"capability": "t2i", "model": "img-gg", "params": {"prompt": "two"}},
             {"capability": "t2i", "model": "img-rw", "params": {"prompt": "три — ʻuchʼ 🌅"}}]
    wf = db.act("authenticated", g.UA, "select public.save_workflow(%s::uuid, null, 'probe flow', '[]'::jsonb, %s::jsonb)",
                [g.ORG_A, json.dumps(steps)])[0][0]
    g.put_state(db, "runway", "low")
    before = ledgers(db)
    st, word, detail = g.err(lambda: db.act(
        "authenticated", g.UA, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, %s::numeric)",
        [str(uuid.uuid4()), wf["id"], wf["version"], 50]))
    assert (st, word) == ("NS400", "provider_unavailable"), (st, word, detail)
    assert detail.startswith("step(s) 1, 3 use a model"), detail
    assert "try again later or choose another model" in detail
    assert ledgers(db) == before
    assert db.su("select count(*) from public.workflow_runs where org_id = %s", [g.ORG_A])[0][0] == 0


def test_the_exempt_operator_org_is_refused_too_because_the_vendor_cannot_serve_it(db):
    """credits_exempt holds nothing, but the vendor account is just as empty: the guard is about the vendor, not the payer."""
    org = db.su("select public.default_org_id()::text")[0][0]
    if not db.su("select 1 from public.organizations where id = %s", [org]):
        db.su("insert into public.organizations (id, name, slug) values (%s, 'Operator', 'operator-probe')", [org])
    db.su("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, 'admin@vb.io', 'owner') "
          "on conflict do nothing", [org, g.UADMIN])
    g.put_state(db, "runway", "empty")
    before = db.su("select count(*) from public.creative_jobs where org_id = %s", [org])[0][0]
    g.refused(lambda: g.create(db, "img-rw", uid=g.UADMIN, org=org))
    assert db.su("select count(*) from public.creative_jobs where org_id = %s", [org])[0][0] == before
    g.bal(db, "runway", 1_000_000)
    out = g.create(db, "img-rw", uid=g.UADMIN, org=org)
    assert g.job(db, out["job"]["id"])["vendor_balance_state"] == "ok"


def test_a_film_take_refused_at_take_time_takes_no_new_reservation_and_moves_no_balance(film):
    for (sid,) in film.su("select id from public.film_segments where status in ('queued', 'running', 'draining')"):
        film.svc("select public.film_cancel_segment(%s, 'cancelled')", [sid])
    film.su("delete from public.provider_balances")
    o = film.new_org()
    fid = film.film(o, settings=g.FILM_SETTINGS)
    g.film_bal(film, 1_000_000)
    seg = film.quoted_start(o, fid)
    film.claim()
    kf = film.takes(seg["id"])[0]
    film.begin(kf[0])
    g.film_bal(film, 0)
    holds, account = film.holds(o.org), film.account(o.org)
    st, word, _d = g.err(lambda: film.svc("select public.film_take_job(%s, 'w-1')", [kf[0]]))
    assert (st, word) == ("NS400", "provider_unavailable")
    assert film.holds(o.org) == holds and film.account(o.org) == account, "the refused take neither holds nor captures"


# ═══ UNKNOWN PROCEEDS, IS RECORDED, AND ALERTS ONCE AN HOUR ══════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("stale", [False, True])
def test_unknown_proceeds_on_the_api_and_a_connected_app_recorded_unknown_with_one_alert(db, stale):
    if stale:
        g.bal(db, "runway", 0, age="31 hours")      # a stale EMPTY is unknown, never refused and never "ok"
    tok = g.connection(db, g.UA, g.ORG_A)
    seen = {r[0] for r in db.su("select id from public.creative_jobs where org_id = %s", [g.ORG_A])}
    a = g.api_create(db, "img-rw", "probe-unk-" + uuid.uuid4().hex[:8])
    assert a["ok"] is True, a
    q = g.oauth_quote(db, tok, "img-rw")
    o = g.oauth_create(db, tok, q["data"]["quote_id"], "probe-unk-oa-" + uuid.uuid4().hex)
    assert o["ok"] is True, o
    states = [r[1] for r in db.su("select id, vendor_balance_state from public.creative_jobs where org_id = %s", [g.ORG_A])
              if r[0] not in seen]
    assert states == ["unknown", "unknown"], states
    assert "vendor_balance_state" not in json.dumps(a) + json.dumps(o), "a member's answer never carries the vendor's state"
    rows = g.alerts(db, "provider.balance_unknown")
    assert len(rows) == 1, rows
    body = rows[0][4]
    assert "state=unknown" in body and "threshold=no floor set (only empty refuses)" in body, body
    if not stale:
        # Rule 5: never measured reads "unknown"/"never", never 0.
        assert "remaining=unknown" in body and "checked_at=never" in body and "age_s=unknown" in body, body
        assert "remaining=0" not in body


def test_the_unknown_alert_is_per_vendor_so_one_vendor_does_not_silence_another(db):
    g.guard(db, "elevenlabs")
    g.create(db, "img-rw")
    g.create(db, "img-el")
    g.create(db, "img-rw")
    titles = sorted(r[3] for r in g.alerts(db, "provider.balance_unknown"))
    assert len(titles) == 2 and "elevenlabs" in titles[0] and "runway" in titles[1], titles


def test_an_unknown_alert_59_minutes_old_still_suppresses_and_61_does_not(db):
    g.create(db, "img-rw")
    db.su("update public.alert_events set at = now() - interval '59 minutes' where kind = 'provider.balance_unknown'")
    g.create(db, "img-rw")
    assert len(g.alerts(db, "provider.balance_unknown")) == 1
    db.su("update public.alert_events set at = now() - interval '61 minutes' where kind = 'provider.balance_unknown'")
    g.create(db, "img-rw")
    assert len(g.alerts(db, "provider.balance_unknown")) == 2


def test_a_long_unicode_prompt_on_an_unknown_vendor_proceeds_and_never_reaches_the_alert(db):
    secret = "ʻOʻzbekiston маяк 🌅 " * 200
    out = db.act("authenticated", g.UA, "select public.create_creative_job(%s,'t2i','img-rw',%s::jsonb,'exact',null,100::numeric)",
                 [g.ORG_A, json.dumps({"prompt": secret[:2000]})])[0][0]
    assert g.job(db, out["job"]["id"])["vendor_balance_state"] == "unknown"
    rows = g.alerts(db, "provider.balance_unknown")
    assert len(rows) == 1 and "маяк" not in rows[0][3] + rows[0][4] and "🌅" not in rows[0][4], rows
