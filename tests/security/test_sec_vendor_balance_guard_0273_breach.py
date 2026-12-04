"""Breach on 0273 (the vendor balance guard): what test_sec_vendor_balance_guard_0273.py does not cover.

Two findings, fixed in the same pull request (docs/security/LEDGER.md BR-L-219 and BR-L-220): the reader now takes the newest row that
is a MEASUREMENT (an amount that is a finite number, a finite time no later than five minutes from now), and applies max_age to it.

* B-0273-1 (low/medium, availability): a provider_balances row whose checked_at is +/-infinity makes provider_balance_state raise
  22008 ("cannot subtract infinite timestamps") instead of answering `unknown`. That generic error escapes creative_price, so the
  Studio's quote and create for the vendor's models, the ROUTER for every capability where one of them is a candidate (route_model
  only skips NS400), the API (HTTP 500 internal_error) and the advance gate all fail, for every workspace, until the row is deleted.
  The value is accepted by the column (timestamptz, no check).
* B-0273-2 (low, rule 5 / fail-open): the newest `api` row decides even when it is not a measurement. A newer row with a null amount,
  or one dated in the future (clock skew, a bad writer; 'infinity' aside, a year-4000 date pins it for ever), turns a FRESH, valid
  "empty" reading into `unknown`, and jobs are held and sent to a vendor the platform measured as empty minutes ago.

The rest are regressions that pass today and pin what the attacks could not do (fake readings, spoofed alerts, direct job inserts,
replays, alias ids, concurrent creates, leaks of the job's vendor state through member/API reads).
"""

from __future__ import annotations

import json
import threading
import uuid

import psycopg
import pytest

import test_sec_vendor_balance_guard_0273 as g
from test_sec_vendor_balance_guard_0273 import clean, db  # noqa: F401  (the builder's lab and its per-test reset)

PROMPT = json.dumps(g.PROMPT)


def api_route_quote(d, mode="cheap"):
    return d.act("anon", None, "select public.api_creative_quote(%s,'t2i',null,%s::jsonb,%s,null)", [g.KEY_A, PROMPT, mode])[0][0]


def bal_at(d, provider, remaining, checked_at):
    d.su("insert into public.provider_balances (provider, metric, remaining, unit, source, checked_at) "
         "values (%s, 'credits', %s, 'credits', 'api', %s::timestamptz)", [provider, remaining, checked_at])


# ═══ B-0273-1: a non-finite checked_at is a generic error everywhere, never "unknown" ═════════════════════════════════════════

@pytest.mark.parametrize("checked_at", ["infinity", "-infinity"])
def test_breach_an_infinite_reading_time_is_unknown_never_a_generic_error_for_every_route(db, checked_at):
    bal_at(db, "runway", 0, checked_at)
    try:
        s = g.state(db, "runway")
    except psycopg.Error as e:  # today: 22008 cannot subtract infinite timestamps
        pytest.fail(f"provider_balance_state raised {e.sqlstate} on checked_at={checked_at}: it must read 'unknown'")
    assert s["state"] == "unknown", s
    # Unknown proceeds: the vendor's own model is quoted, and the router still answers for the capability.
    assert g.quote(db, "img-rw")["model"] == "img-rw"
    assert g.rquote(db, "cheap")["routed_model"], "one bad row must not break routing for every model of the capability"
    res = api_route_quote(db)
    assert res["ok"] is True and res["status"] == 200, res


# ═══ B-0273-2: a newer non-measurement must not hide a fresh known-empty reading ═════════════════════════════════════════════

@pytest.mark.parametrize("newer", ["null", "future", "year4000"])
def test_breach_a_newer_non_measurement_does_not_reopen_a_vendor_measured_empty(db, newer):
    g.bal(db, "runway", 0, age="10 minutes")              # fresh, valid: the vendor said zero ten minutes ago
    if newer == "null":
        g.bal(db, "runway", None)                          # a read that returned no amount (parse_elevenlabs can write one)
    elif newer == "future":
        g.bal(db, "runway", 1_000_000, age="-2 hours")     # a skewed or bad writer's row, dated two hours ahead
    else:
        bal_at(db, "runway", 1_000_000, "4000-01-01")      # a row that would otherwise be "newest" for ever
    before = g.footprint(db)
    assert g.state(db, "runway")["state"] == "empty", \
        "the newest MEASUREMENT within max_age is empty; a row that measures nothing must not turn it into 'unknown' (proceeds)"
    g.refused(lambda: g.create(db, "img-rw"))
    assert g.footprint(db) == before
    # A later real measurement still wins over the skipped row: the vendor was topped up.
    g.bal(db, "runway", 1_000_000)
    assert g.state(db, "runway")["state"] == "ok"


# ═══ Regressions: what an attacker could not do ════════════════════════════════════════════════════════════════════════════

FAKE_READINGS = [
    "insert into public.provider_balances (provider, metric, remaining, unit, source) values ('runway','credits',1e9,'credits','api')",
    "insert into public.provider_balances (provider, metric, remaining, unit, source) values ('elevenlabs','credits',0,'credits','api')",
    "insert into public.provider_balances (provider, metric, remaining, unit, source, checked_at) "
    "values ('runway','credits',1e9,'credits','api', now() + interval '1 minute')",
]


def test_nobody_but_the_service_key_writes_a_reading_to_unblock_or_to_block_other_workspaces(db):
    g.put_state(db, "runway", "empty")
    g.guard(db, "elevenlabs")                              # ElevenLabs' floor is seeded off (BR-L-229): on for this attack
    g.bal(db, "elevenlabs", 1_000_000)
    for role, uid in (("anon", None), ("authenticated", g.UA), ("authenticated", g.UADMIN)):
        for q in FAKE_READINGS:
            assert g.err(lambda: db.act(role, uid, q))[0] == "42501", (role, uid, q)
        # UPDATE / DELETE have no policy: they touch nothing (RLS), so the empty reading stays the newest.
        db.act(role, uid, "update public.provider_balances set remaining = 1e9, checked_at = now()")
        db.act(role, uid, "delete from public.provider_balances")
    assert g.state(db, "runway")["state"] == "empty"
    assert g.state(db, "elevenlabs")["state"] == "ok"
    assert db.su("select count(*) from public.provider_balances")[0][0] == 2


def test_a_member_cannot_spoof_the_guards_operator_alerts_nor_read_them(db):
    g.put_state(db, "runway", "empty")  # writes one provider.balance_refused row
    for role, uid in (("anon", None), ("authenticated", g.UA)):
        for kind in ("provider.balance_refused", "provider.balance_unknown"):
            assert g.err(lambda: db.act(role, uid, "insert into public.alert_events (kind, severity, channel_id, title, body) values "
                                        "(%s,'critical',null,'x','provider=runway metric=credits state=empty')", [kind]))[0] == "42501"
        assert db.act(role, uid, "select count(*) from public.alert_events where kind like 'provider.balance%%'")[0][0] == 0


def test_a_member_cannot_insert_a_job_row_around_the_price_or_preset_its_vendor_state(db):
    g.put_state(db, "runway", "empty")
    before = g.footprint(db)
    q = ("insert into public.creative_jobs (org_id, kind, capability, mode, requested_model, params, status, vendor_balance_state) "
         "values (%s, 'image', 't2i', 'exact', 'img-rw', '{}'::jsonb, 'queued', 'ok')")
    assert g.err(lambda: db.act("authenticated", g.UA, q, [g.ORG_A]))[0] == "42501"
    assert g.footprint(db) == before


def test_a_replayed_create_made_while_the_vendor_was_ok_returns_that_job_and_holds_nothing_more(db):
    g.put_state(db, "runway", "ok")
    first = g.create(db, "img-rw", idem="vb-breach-replay-1")
    idem = "vb-breach-api-" + uuid.uuid4().hex[:8]
    api_first = g.api_create(db, "img-rw", idem)
    assert api_first["ok"] is True, api_first
    g.put_state(db, "runway", "empty")
    after_empty = g.footprint(db)
    again = g.create(db, "img-rw", idem="vb-breach-replay-1")
    assert again["replay"] is True and again["job"]["id"] == first["job"]["id"]
    api_again = g.api_create(db, "img-rw", idem)
    assert api_again["ok"] is True and api_again["data"]["id"] == api_first["data"]["id"], api_again
    assert g.footprint(db) == after_empty, "a replay never holds a second time"
    assert "vendor_balance_state" not in json.dumps(api_again)


@pytest.mark.parametrize("alias", ["IMG-RW", " img-rw ", "Img-Rw"])
def test_an_alias_of_the_model_id_is_refused_with_the_same_word(db, alias):
    g.put_state(db, "runway", "empty")
    before = g.footprint(db)
    g.refused(lambda: g.quote(db, alias))
    g.refused(lambda: g.create(db, alias))
    res = db.act("anon", None, "select public.api_creative_quote(%s,'t2i',%s,%s::jsonb,'exact',null)", [g.KEY_A, alias, PROMPT])[0][0]
    assert res["status"] == 503 and res["error"]["code"] == "provider_unavailable", res
    assert api_route_quote(db)["data"]["quote"]["routed_model"] != "img-rw"
    assert g.footprint(db) == before


def test_concurrent_creates_from_two_workspaces_on_unknown_vendors_all_pass_with_one_alert_each(db):
    g.guard(db, "elevenlabs")                              # both vendors guarded, neither read: unknown
    out = []

    def go(i):
        uid, org = (g.UA, g.ORG_A) if i % 2 else (g.UB, g.ORG_B)
        try:
            out.append(("ok", g.create(db, "img-rw" if i % 3 else "img-el", uid=uid, org=org)["job"]["status"]))
        except psycopg.Error as e:
            out.append(("err", e.sqlstate, str(e).splitlines()[0]))

    threads = [threading.Thread(target=go, args=(i,)) for i in range(16)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    assert out == [("ok", "queued")] * 16, out
    titles = sorted(r[3] for r in g.alerts(db, "provider.balance_unknown"))
    assert titles == ["elevenlabs: balance unknown, jobs run unverified", "runway: balance unknown, jobs run unverified"], titles


def test_no_member_or_api_read_of_a_job_carries_its_vendor_state(db):
    g.put_state(db, "runway", "ok")
    idem = "vb-breach-read-" + uuid.uuid4().hex[:8]
    jid = g.api_create(db, "img-rw", idem)["data"]["id"]
    got = db.act("anon", None, "select public.api_creative_get(%s,%s::uuid,null)", [g.KEY_A, jid])[0][0]
    assert got["ok"] is True, got
    assert "vendor_balance_state" not in json.dumps(got)
    # Catalog: no function a member or anon may call serializes a whole creative_jobs row (to_jsonb(<row>) would carry the column).
    leaks = db.su(r"""
        select p.oid::regprocedure::text from pg_proc p
         where p.pronamespace = 'public'::regnamespace
           and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
           and (pg_get_function_result(p.oid) ~ 'creative_jobs'
                or exists (select 1 from regexp_matches(p.prosrc, '(?:to_jsonb|row_to_json)\(\s*([a-z_][a-z0-9_]*)\s*\)', 'g') m
                            where p.prosrc ~ ('\m' || m[1] || '\s+public\.creative_jobs\s*;')))""")
    assert leaks == [], leaks
