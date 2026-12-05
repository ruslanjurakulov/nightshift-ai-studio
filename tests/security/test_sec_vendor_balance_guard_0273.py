"""The vendor balance guard (0273), attacked in a real database.

What must hold, with a real registry, price list, credit ledger, API key, connected app, job queue and Film Studio:

* the state reader: for a vendor with an enabled floor, the newest snapshot read from the vendor's API decides ok / low / empty; no
  snapshot, a null or non-finite amount, one older than the floor's max_age or dated in the future is UNKNOWN; a vendor with no floor
  is UNCHECKED; a row the owner typed (source manual) never counts; the worst metric wins;
* a vendor known to be empty or low is refused with `provider_unavailable` BEFORE any hold, at every door that holds credits: the
  Studio's quote and create, the API, the connected apps, the router (which picks a healthy vendor, or names no_model_available),
  Film's quote and start, Film's take job, and the worker's last gate before the vendor (which ends a queued job and gives its hold
  back); nothing is held, reserved or charged for a refusal;
* unknown and unchecked proceed, are recorded on the job (never as "ok"), and unknown tells the operator, once an hour per vendor;
* the operator is told in alert_events rows that name the vendor and the reading, never an organization, a person or a prompt; the
  customer is told the model is temporarily unavailable, never anything about the vendor's money;
* no member reads the floors, the state reader or a job's vendor state;
* the migration replays without a change, refuses a body that is not the one it patches, and its rollback puts the three bodies back
  byte for byte, after which it applies again.

Runs in its own scratch databases (it commits).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
import uuid
from decimal import Decimal

import psycopg
import pytest

import sec_db
from test_sec_films_money import ASSEMBLY_RATE, JOB_MINIMUM
from test_sec_films_money import MODELS as FILM_MODELS
from test_sec_films_money import SETTINGS as FILM_SETTINGS
from test_sec_films_money import Db as FilmDb

MIGRATION = sec_db.MIGRATION_0273
ROLLBACK = sec_db.ROLLBACK_0273
ORG_A = "aaaaaaaa-0000-0000-0000-000000000273"
ORG_B = "bbbbbbbb-0000-0000-0000-000000000273"
UA = str(uuid.UUID(int=0x273A))
UB = str(uuid.UUID(int=0x273B))
UADMIN = str(uuid.UUID(int=0x273C))
KEY_A = hashlib.sha256(b"vendor-guard-key-a").hexdigest()
RESOURCE = "https://nightshift-ai.studio/api/mcp"
PROMPT = {"prompt": "a lighthouse at dawn"}

# id -> (provider, credits per image, quality tier). Every one is sold on the web, through the API and to connected apps.
MODELS = {
    "img-rw": ("runway", 2, 3),
    "img-el": ("elevenlabs", 3, 3),
    "img-gg": ("google", 5, 3),
}
REFUSED = ("low", "empty")
#: Words a customer must never read about the vendor behind a model (BR-L-021). "Credits" alone is the person's own (a refusal says
#: "nothing was held or charged", a stopped job "the credits were released"), so only the vendor's are listed.
MONEY_WORDS = re.compile(r"fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|credits? (ran|run) out", re.I)


def unit(m):
    return f"model_{m.replace('-', '_')}_image"


def claims(role, uid=None):
    c = {"role": role}
    if uid:
        c["sub"] = uid
    return json.dumps(c)


class Db:
    def __init__(self, dsn):
        self.dsn = dsn

    def su(self, q, p=None):
        with psycopg.connect(self.dsn, autocommit=True) as c:
            cur = c.execute(q, p)
            return cur.fetchall() if cur.description else None

    def act(self, role, uid, q, p=None):
        with psycopg.connect(self.dsn, autocommit=False) as c:
            try:
                c.execute("select set_config('request.jwt.claims', %s, true)", [claims(role, uid)])
                c.execute(f"set local role {role}")
                cur = c.execute(q, p)
                rows = cur.fetchall() if cur.description else None
                c.commit()
                return rows
            except psycopg.Error:
                c.rollback()
                raise


def setup(d: Db) -> None:
    d.su("insert into auth.users (id, email) values (%s,'a@vb.io'),(%s,'b@vb.io'),(%s,'admin@vb.io')", [UA, UB, UADMIN])
    d.su("insert into public.app_members (user_id, email, role) values (%s,'admin@vb.io','admin')", [UADMIN])
    d.su("insert into public.organizations (id, name, slug) values (%s,'A','org-a-vb'),(%s,'B','org-b-vb')", [ORG_A, ORG_B])
    d.su("insert into public.org_members (org_id, user_id, email, role) values (%s,%s,'a@vb.io','owner'),(%s,%s,'b@vb.io','owner')",
         [ORG_A, UA, ORG_B, UB])
    d.su("select public.grant_credits(%s, 1000, 'test')", [ORG_A])
    d.su("select public.grant_credits(%s, 1000, 'test')", [ORG_B])
    d.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")
    rows = [{"id": m, "display_name": m.upper(), "provider": prov, "adapter": "image.acme", "capabilities": ["t2i"],
             "credit_unit": unit(m), "entitlement": "any",
             "spec": {"vendor_model": "acme-" + m, "output": "image", "quality_tier": q, "speed_tier": 3, "mcp_oauth_exposure": True}}
            for m, (prov, _c, q) in MODELS.items()]
    d.su("select public.sync_model_registry(%s::jsonb)", [json.dumps(rows)])
    for m, (_p, c, _q) in MODELS.items():
        d.su("select public.record_model_probe(%s, 'image.acme', %s, 't2i', true, null, null, 10, 100, 'lab')", [m, "acme-" + m])
        d.su("update public.model_registry set availability='beta' where id=%s", [m])
        d.su("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, %s, 0)", [unit(m), c])
    d.su("insert into public.credit_prices (unit, credits_per_unit, margin) values ('job_minimum', 1, 0) "
         "on conflict (unit) do update set credits_per_unit = 1, margin = 0")
    d.su("insert into public.api_settings (org_id, activated_at, activated_by, terms_version) values (%s, now(), %s, 'v1')", [ORG_A, UA])
    d.su("insert into public.api_accounts (org_id, balance_cents, paid_total_cents) values (%s, 0, 100000)", [ORG_A])
    d.su("insert into public.api_keys (org_id, name, key_hash, created_by, scopes) values (%s, 'k', %s, %s, %s)",
         [ORG_A, KEY_A, UA, ["creative:quote", "creative:create", "creative:read"]])


@pytest.fixture(scope="module")
def db():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_vendor_guard_{uuid.uuid4().hex[:8]}"
    d = Db(sec_db.build(admin, name))
    setup(d)
    try:
        yield d
    finally:
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


@pytest.fixture(autouse=True)
def clean(db):
    """Every test starts with the migration's seeds (Runway guarded with no floor set; ElevenLabs' row off until BR-L-229's Scout
    check), no balance reading, no guard alert and no open job."""
    db.su("delete from public.provider_balances")
    db.su("delete from public.provider_balance_floors")
    db.su("insert into public.provider_balance_floors (provider, metric, low_below, enabled) values "
          "('elevenlabs','credits',null,false), ('runway','credits',null,true)")
    db.su("delete from public.alert_events where kind like 'provider.balance%%'")
    db.su("delete from public.web_rate_counters")
    drain(db)
    yield
    drain(db)


# ── helpers ─────────────────────────────────────────────────────────────────

def err(fn):
    with pytest.raises(psycopg.Error) as e:
        fn()
    return e.value.sqlstate, str(e.value).splitlines()[0], (e.value.diag.message_detail or "")


def svc(db, q, p=None):
    return db.act("service_role", None, q, p)


def bal(db, provider, remaining, age="0 seconds", source="api", metric="credits"):
    """One balance reading, as modules/provider_balance.py writes it (or the owner, for source manual)."""
    db.su("insert into public.provider_balances (provider, metric, remaining, unit, source, checked_at) "
          "values (%s, %s, %s, %s, %s, now() - %s::interval)", [provider, metric, remaining, metric, source, age])


def guard(db, provider, low_below=None):
    """Switch ``provider``'s floor on (ElevenLabs' is seeded off), with ``low_below`` as its floor."""
    db.su("update public.provider_balance_floors set enabled = true, low_below = %s where provider = %s", [low_below, provider])


def put_state(db, provider, state):
    """Make ``provider``'s reading read as ``state``. Its floor is switched on first; neither seed sets a low floor, so low sets one."""
    db.su("update public.provider_balance_floors set enabled = true where provider = %s and not enabled", [provider])
    if state == "low":
        db.su("update public.provider_balance_floors set low_below = 100 where provider = %s", [provider])
        bal(db, provider, 50)
    elif state == "empty":
        bal(db, provider, 0)
    elif state == "ok":
        bal(db, provider, 1_000_000)
    elif state == "unknown-no-row":
        pass
    elif state == "unknown-null":
        bal(db, provider, None)
    elif state == "unknown-stale":
        bal(db, provider, 1_000_000, age="31 hours")
    else:
        raise AssertionError(state)


def state(db, provider):
    return svc(db, "select public.provider_balance_state(%s)", [provider])[0][0]


def quote(db, model, uid=UA, org=ORG_A):
    return db.act("authenticated", uid, "select public.quote_creative_job(%s,'t2i',%s,%s::jsonb)", [org, model, json.dumps(PROMPT)])[0][0]


def create(db, model, maxc=100, uid=UA, org=ORG_A, mode="exact", idem=None):
    return db.act("authenticated", uid, "select public.create_creative_job(%s,'t2i',%s,%s::jsonb,%s,%s,%s::numeric)",
                  [org, model, json.dumps(PROMPT), mode, idem, maxc])[0][0]


def rquote(db, mode, uid=UA, org=ORG_A):
    return db.act("authenticated", uid, "select public.quote_creative_route(%s,'t2i',%s,%s::jsonb)", [org, mode, json.dumps(PROMPT)])[0][0]


def footprint(db, org=ORG_A):
    return (db.su("select count(*) from public.creative_jobs where org_id=%s", [org])[0][0],
            db.su("select count(*), coalesce(sum(amount),0)::float from public.credit_reservations where org_id=%s and status='open'",
                  [org])[0],
            db.su("select balance::float, reserved::float from public.credit_accounts where org_id=%s", [org])[0])


def job(db, job_id):
    cols = ("status", "error_code", "error", "charged_credits", "requested_model", "routed_model", "vendor_balance_state",
            "submit_started_at", "credit_ref")
    row = db.su(f"select {', '.join(cols)} from public.creative_jobs where id=%s", [job_id])[0]
    return dict(zip(cols, row))


def reservation(db, ref):
    r = db.su("select status from public.credit_reservations where job_id=%s", [ref])
    return r[0][0] if r else None


def drain(db):
    for (jid,) in db.su("select id::text from public.creative_jobs where status in ('queued','running','provider_pending','processing')"):
        db.su("select public.creative_end_locked(%s::uuid, 'failed', 'test_cleanup', 'cleanup')", [jid])


def alerts(db, kind=None):
    q = "select kind, severity, channel_id, title, body from public.alert_events where kind like 'provider.balance%%'"
    if kind:
        q += " and kind = %s"
    return db.su(q + " order by at, id", [kind] if kind else None)


def refused(fn):
    st, word, detail = err(fn)
    assert (st, word) == ("NS400", "provider_unavailable"), (st, word, detail)
    assert not MONEY_WORDS.search(detail), detail
    return detail


def api_quote(db, model):
    return db.act("anon", None, "select public.api_creative_quote(%s,'t2i',%s,%s::jsonb,null)", [KEY_A, model, json.dumps(PROMPT)])[0][0]


def api_create(db, model, idem, maxc=100):
    return db.act("anon", None, "select public.api_creative_create(%s,'t2i',%s,%s::jsonb,'exact',%s,%s,%s,null)",
                  [KEY_A, model, json.dumps(PROMPT), maxc, idem, hashlib.sha256(idem.encode()).hexdigest()])[0][0]


def connection(d: Db, uid, org):
    """A live access token of a connected app with studio:create (0093's exchange, as 0191's lab makes one)."""
    cid = d.su("insert into public.oauth_clients (client_name, redirect_uris, ip_hash) values "
               "('lab', array['https://claude.ai/api/mcp/auth_callback'], %s) returning client_id::text",
               [hashlib.sha256(uuid.uuid4().bytes).hexdigest()])[0][0]
    grant = d.su("insert into public.oauth_grants (user_id, org_id, client_id, scopes, resource, monthly_limit_credits, activated_at) "
                 "values (%s,%s,%s,%s,%s,500,now()) returning id::text",
                 [uid, org, cid, ["videos:read", "videos:create", "studio:create"], RESOURCE])[0][0]
    h = hashlib.sha256(("at-" + uuid.uuid4().hex).encode()).hexdigest()
    d.su("insert into public.oauth_tokens (token_hash, grant_id, kind, expires_at) values (%s,%s,'access',now() + interval '1 hour')",
         [h, grant])
    return h


def oauth_quote(db, tok, model):
    return db.act("anon", None, "select public.oauth_creative_quote(%s,'t2i',%s,%s::jsonb,null)", [tok, model, json.dumps(PROMPT)])[0][0]


def oauth_create(db, tok, quote_id, idem):
    return db.act("anon", None, "select public.oauth_creative_create(%s,%s,%s,null)", [tok, quote_id, idem])[0][0]


# ═══ THE STATE READER ══════════════════════════════════════════════════════════════════════════════════════════════════════════

def test_each_state_is_read_from_the_vendors_own_newest_reading(db):
    assert state(db, "google")["state"] == "unchecked", "no floor: no balance API behind it, the guard has nothing to say"
    assert state(db, "runway")["state"] == "unknown", "a floor and no reading is unknown, never ok"
    bal(db, "runway", None)
    assert state(db, "runway")["state"] == "unknown", "a read that returned no amount is not a measurement"
    db.su("delete from public.provider_balances")
    bal(db, "runway", 500, age="31 hours")
    s = state(db, "runway")
    assert s["state"] == "unknown" and s["remaining"] == 500 and s["age_s"] >= 31 * 3600, s
    bal(db, "runway", 500)
    s = state(db, "runway")
    assert (s["state"], s["remaining"], s["low_below"], s["metric"]) == ("ok", 500, None, "credits"), "no threshold: only empty refuses"
    bal(db, "runway", 0)
    assert state(db, "runway")["state"] == "empty"
    bal(db, "runway", -3)
    assert state(db, "runway")["state"] == "empty"
    bal(db, "elevenlabs", 0)
    assert state(db, "elevenlabs")["state"] == "unchecked", "BR-L-229: ElevenLabs' floor is seeded off, so its recorded 0 refuses nothing"
    guard(db, "elevenlabs", 15000)
    bal(db, "elevenlabs", 14_999)
    s = state(db, "elevenlabs")
    assert (s["state"], s["low_below"]) == ("low", 15000), s
    bal(db, "elevenlabs", 15_000)
    assert state(db, "elevenlabs")["state"] == "ok", "at the floor is not below it"


@pytest.mark.parametrize("remaining", ["NaN", "Infinity", "-Infinity"])
def test_a_reading_that_is_not_a_finite_number_is_unknown(db, remaining):
    bal(db, "runway", remaining)
    s = state(db, "runway")
    assert s["state"] == "unknown" and s["remaining"] is None, s


def test_a_reading_dated_in_the_future_is_not_trusted(db):
    bal(db, "runway", 500, age="-1 hour")
    assert state(db, "runway")["state"] == "unknown"


def test_the_owners_typed_balance_never_counts(db):
    bal(db, "runway", 0, source="manual")
    assert state(db, "runway")["state"] == "unknown", "a typed zero does not refuse"
    bal(db, "runway", 500)
    bal(db, "runway", 0, source="manual")
    assert state(db, "runway")["state"] == "ok", "a typed zero after a real reading does not override it"
    bal(db, "runway", 0)
    bal(db, "runway", 1_000_000, source="manual")
    assert state(db, "runway")["state"] == "empty", "and a typed fortune does not make an empty account enough"


def test_the_worst_metric_wins_and_a_disabled_floor_is_unchecked(db):
    db.su("insert into public.provider_balance_floors (provider, metric, low_below) values ('runway', 'seconds', 10)")
    bal(db, "runway", 1_000_000)
    bal(db, "runway", 5, metric="seconds")
    s = state(db, "runway")
    assert (s["state"], s["metric"]) == ("low", "seconds"), s
    db.su("update public.provider_balance_floors set enabled = false where provider = 'runway'")
    assert state(db, "runway")["state"] == "unchecked"


def test_a_floor_rejects_a_negative_or_infinite_threshold_and_a_bad_name(db):
    for sql in ("insert into public.provider_balance_floors (provider, metric, low_below) values ('x', 'credits', -1)",
                "insert into public.provider_balance_floors (provider, metric, low_below) values ('x', 'credits', 'Infinity')",
                "insert into public.provider_balance_floors (provider, metric) values ('X Y', 'credits')",
                "insert into public.provider_balance_floors (provider, metric, max_age) values ('x', 'credits', '0 seconds')"):
        assert err(lambda: db.su(sql))[0] == "23514", sql


# ═══ EVERY DOOR THAT HOLDS ═════════════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("st", ["low", "empty"])
def test_the_studio_quote_and_create_refuse_a_known_low_vendor_and_hold_nothing(db, st):
    put_state(db, "runway", st)
    before = footprint(db)
    detail = refused(lambda: quote(db, "img-rw"))
    assert detail == "img-rw is temporarily unavailable from its provider: try again later or choose another model"
    refused(lambda: create(db, "img-rw", idem=f"vb-create-{st}"))
    refused(lambda: create(db, "img-rw"))
    assert footprint(db) == before, "no job, no hold, no reservation"
    assert create(db, "img-gg")["job"]["status"] == "queued", "another vendor is not affected, and nothing is substituted"


@pytest.mark.parametrize("st, recorded", [("ok", "ok"), ("unknown-no-row", "unknown"), ("unknown-null", "unknown"),
                                          ("unknown-stale", "unknown")])
def test_ok_and_unknown_proceed_and_the_job_records_which(db, st, recorded):
    put_state(db, "runway", st)
    before = footprint(db)
    out = create(db, "img-rw")
    j = job(db, out["job"]["id"])
    assert (j["status"], j["vendor_balance_state"]) == ("queued", recorded), j
    assert footprint(db)[1][0] == before[1][0] + 1, "the hold is taken as before"
    assert "vendor_balance_state" not in out["job"], "the member's answer does not carry the vendor's state"
    if recorded == "unknown":
        rows = alerts(db, "provider.balance_unknown")
        assert len(rows) == 1 and rows[0][1] == "warn" and rows[0][2] is None, rows
    else:
        assert alerts(db) == []


def test_unchecked_proceeds_and_is_recorded_as_unchecked_never_ok(db):
    out = create(db, "img-gg")
    assert job(db, out["job"]["id"])["vendor_balance_state"] == "unchecked"
    assert alerts(db) == [], "a vendor with no balance API is not an operator alert"


@pytest.mark.parametrize("st", ["low", "empty"])
def test_the_api_names_the_refusal_503_and_holds_nothing(db, st):
    put_state(db, "runway", st)
    before = footprint(db)
    for res in (api_quote(db, "img-rw"), api_create(db, "img-rw", f"vb-api-{st}-" + uuid.uuid4().hex[:8])):
        assert res["ok"] is False and res["status"] == 503 and res["error"]["code"] == "provider_unavailable", res
        assert not MONEY_WORDS.search(res["error"]["message"]), res
    assert footprint(db) == before
    assert api_quote(db, "img-gg")["ok"] is True


@pytest.mark.parametrize("st", ["low", "empty"])
def test_a_connected_app_is_refused_at_the_quote_and_at_create_and_holds_nothing(db, st):
    tok = connection(db, UA, ORG_A)
    q = oauth_quote(db, tok, "img-rw")
    assert q["ok"] is True, q
    put_state(db, "runway", st)
    before = footprint(db)
    res = oauth_create(db, tok, q["data"]["quote_id"], "vb-oa-" + uuid.uuid4().hex)
    assert res["ok"] is False and res["status"] == 503 and res["error"]["code"] == "provider_unavailable", res
    res = oauth_quote(db, tok, "img-rw")
    assert res["ok"] is False and res["status"] == 503 and res["error"]["code"] == "provider_unavailable", res
    assert not MONEY_WORDS.search(json.dumps(res)), res
    assert footprint(db) == before


def test_the_router_picks_a_healthy_vendor_and_names_the_refusal_when_none_is_left(db):
    assert rquote(db, "cheap")["routed_model"] == "img-rw"
    put_state(db, "runway", "empty")
    q = rquote(db, "cheap")
    assert q["routed_model"] == "img-el", "the cheapest model's vendor is empty: the next one is picked, nothing is held for it"
    out = create(db, q["routed_model"], q["credits"], mode="cheap", idem="vb-route-1")
    assert job(db, out["job"]["id"])["routed_model"] == "img-el"
    put_state(db, "elevenlabs", "low")
    assert rquote(db, "cheap")["routed_model"] == "img-gg"
    db.su("update public.model_registry set availability = 'disabled' where id = 'img-gg'")
    try:
        before = footprint(db)
        assert err(lambda: rquote(db, "auto"))[:2] == ("NS400", "no_model_available"), "a named refusal, never a generic error"
        assert footprint(db) == before
    finally:
        db.su("update public.model_registry set availability = 'beta' where id = 'img-gg'")


def test_a_failover_never_moves_a_job_onto_a_known_low_vendor(db):
    q = rquote(db, "cheap")
    jid = create(db, q["routed_model"], q["credits"], mode="cheap", idem="vb-fo-1")["job"]["id"]
    got = svc(db, "select id::text from public.claim_creative_job('w-vb')")
    assert got and got[0][0] == jid
    assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [jid])[0][0] is True
    put_state(db, "elevenlabs", "empty")
    moved = svc(db, "select public.reroute_creative_job(%s,'w-vb','unreachable')", [jid])[0][0]
    assert moved is None or moved["model"] != "img-el", moved


# ═══ THE LAST GATE BEFORE THE VENDOR ════════════════════════════════════════════════════════════════════════════════════════

@pytest.mark.parametrize("st", ["low", "empty"])
def test_a_queued_job_whose_vendor_turned_low_is_ended_unsent_and_its_hold_released(db, st):
    put_state(db, "runway", "ok")
    jid = create(db, "img-rw")["job"]["id"]
    got = svc(db, "select id::text, credit_ref, org_id::text from public.claim_creative_job('w-vb')")[0]
    assert got[0] == jid
    svc(db, "select public.start_credit_reservation(%s,%s)", [got[1], got[2]])
    put_state(db, "runway", st)
    db.su("delete from public.alert_events where kind like 'provider.balance%%'")  # the snapshot's own alert; this test counts the gate's
    assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [jid])[0][0] is False
    j = job(db, jid)
    assert (j["status"], j["error_code"], j["charged_credits"], j["submit_started_at"]) == ("failed", "provider_unavailable", 0, None)
    assert not MONEY_WORDS.search(j["error"]), j["error"]
    assert "nothing is charged" in j["error"] and "released" not in j["error"], "BR-L-230: no payer is named"
    assert reservation(db, got[1]) == "released"
    assert db.su("select reserved::float from public.credit_accounts where org_id=%s", [ORG_A])[0][0] == 0
    rows = alerts(db, "provider.balance_refused")
    assert len(rows) == 1 and rows[0][1] == ("critical" if st == "empty" else "warn"), rows
    # Asked again, nothing changes and the job stays ended; a stranger cannot use the gate.
    assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [jid])[0][0] is False
    assert job(db, jid)["status"] == "failed"


def test_the_gate_never_ends_a_job_whose_submit_began_nor_one_another_worker_holds(db):
    put_state(db, "runway", "ok")
    jid = create(db, "img-rw")["job"]["id"]
    svc(db, "select public.claim_creative_job('w-vb')")
    assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [jid])[0][0] is True
    put_state(db, "runway", "empty")
    assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [jid])[0][0] is False
    j = job(db, jid)
    assert (j["status"], j["error_code"]) == ("running", None) and j["submit_started_at"] is not None, "sent: it continues"
    put_state(db, "runway", "ok")
    jid2 = create(db, "img-rw")["job"]["id"]
    svc(db, "select public.claim_creative_job('w-vb')")
    put_state(db, "runway", "empty")
    assert svc(db, "select public.advance_creative_job(%s,'someone-else','submitting')", [jid2])[0][0] is False
    assert job(db, jid2)["status"] == "running", "a worker that does not hold the job cannot end it"


def test_the_gate_lets_unknown_and_unchecked_through(db):
    jid = create(db, "img-rw")["job"]["id"]          # unknown: no reading
    jid2 = create(db, "img-gg")["job"]["id"]         # unchecked
    for j_ in (jid, jid2):
        got = svc(db, "select id::text from public.claim_creative_job('w-vb')")
        assert got
    for j_ in (jid, jid2):
        assert svc(db, "select public.advance_creative_job(%s,'w-vb','submitting')", [j_])[0][0] is True


# ═══ THE OPERATOR'S ALERTS ════════════════════════════════════════════════════════════════════════════════════════════════

def test_a_burst_of_unverified_jobs_makes_one_alert_an_hour_with_no_customer_in_it(db):
    for _ in range(4):
        create(db, "img-rw")
    rows = alerts(db, "provider.balance_unknown")
    assert len(rows) == 1, rows
    _k, sev, channel, title, body = rows[0]
    assert (sev, channel) == ("warn", None)
    assert "runway" in title and "provider=runway" in body and "checked_at=never" in body
    for secret in (ORG_A, UA, "lighthouse", "img-rw", "a@vb.io"):
        assert secret not in title + body, secret
    # An hour later the next one may be written.
    db.su("update public.alert_events set at = now() - interval '61 minutes' where kind = 'provider.balance_unknown'")
    create(db, "img-rw")
    assert len(alerts(db, "provider.balance_unknown")) == 2


def test_a_reading_that_closes_the_guard_alerts_once_and_a_fine_one_does_not(db):
    bal(db, "runway", 500)
    guard(db, "elevenlabs", 15000)          # no reading yet: unknown, which a floor change does not alert
    bal(db, "elevenlabs", 20_000)
    assert alerts(db) == []
    bal(db, "runway", 0)
    bal(db, "runway", 0)
    rows = alerts(db, "provider.balance_refused")
    assert len(rows) == 1 and rows[0][1] == "critical" and "runway" in rows[0][3], rows
    assert "remaining=0" in rows[0][4] and "threshold=no floor set" in rows[0][4], rows[0][4]
    bal(db, "elevenlabs", 100)
    rows = alerts(db, "provider.balance_refused")
    assert len(rows) == 2 and rows[1][1] == "warn" and "threshold=15000" in rows[1][4], rows
    bal(db, "leonardo", 0, metric="api_tokens")
    assert len(alerts(db)) == 2, "a vendor without a floor is not the guard's (the bot's own zero alert covers it)"
    bal(db, "runway", 0, source="manual")
    assert len(alerts(db)) == 2


def test_an_alert_that_cannot_be_written_never_costs_the_reading(db):
    db.su("alter table public.alert_events add constraint vb_lab_no_alerts check (kind not like 'provider.balance%%') not valid")
    try:
        bal(db, "runway", 0)
        assert db.su("select count(*) from public.provider_balances where provider = 'runway'")[0][0] == 1
    finally:
        db.su("alter table public.alert_events drop constraint vb_lab_no_alerts")


def test_the_alert_helper_writes_only_its_two_kinds(db):
    for kind, st in (("provider.other", "empty"), ("provider.balance_refused", "ok"), ("provider.balance_unknown", "empty"),
                     ("provider.balance_refused", "unknown")):
        assert db.su("select public.provider_balance_alert(%s, %s::jsonb)",
                     [kind, json.dumps({"state": st, "provider": "runway", "metric": "credits"})])[0][0] is False
    assert db.su("select public.provider_balance_alert('provider.balance_refused', %s::jsonb)",
                 [json.dumps({"state": "empty", "provider": "Robert'); drop table x;--"})])[0][0] is False
    assert alerts(db) == []


# ═══ WHO MAY READ WHAT ════════════════════════════════════════════════════════════════════════════════════════════════════

def test_a_member_reads_no_floor_no_state_and_no_jobs_vendor_state(db):
    put_state(db, "runway", "ok")
    create(db, "img-rw")
    assert db.act("authenticated", UA, "select count(*) from public.provider_balance_floors")[0][0] == 0, "RLS: platform admins only"
    assert db.act("authenticated", UADMIN, "select count(*) from public.provider_balance_floors")[0][0] == 2
    for role, uid in (("authenticated", UA), ("anon", None)):
        for q in ("select public.provider_balance_state('runway')", "select public.model_vendor_balance_state('img-rw')",
                  "select public.provider_balance_alert('provider.balance_unknown', '{}'::jsonb)",
                  "select vendor_balance_state from public.creative_jobs limit 1",
                  "insert into public.provider_balance_floors (provider, metric) values ('acme', 'credits')",
                  "update public.provider_balance_floors set low_below = 0",
                  "delete from public.provider_balance_floors"):
            assert err(lambda: db.act(role, uid, q))[0] == "42501", (role, q)
    assert err(lambda: db.act("authenticated", UADMIN, "update public.provider_balance_floors set low_below = 0"))[0] == "42501", \
        "a platform admin reads the floors; changing one is the owner's, in the SQL editor"
    assert db.su("select count(*) from public.provider_balance_floors where low_below = 0")[0][0] == 0
    assert state(db, "runway")["state"] == "ok", "the service key reads it (the worker-side follow-up)"


def test_the_customers_words_never_name_the_vendors_money(db):
    put_state(db, "runway", "empty")
    texts = [refused(lambda: quote(db, "img-rw")),
             api_quote(db, "img-rw")["error"]["message"],
             db.su("select public.api_creative_refusal('NS400', 'provider_unavailable', 'x')")[0][0]["error"]["message"]]
    for t in texts:
        assert t and not MONEY_WORDS.search(t), t


# ═══ FILM STUDIO ══════════════════════════════════════════════════════════════════════════════════════════════════════════

FILM_ONLY = [m for m in FILM_MODELS if m[0] != "img-key"] + [
    ("img-key", "runway", "image.acme", ["t2i", "edit"], "model_img_key_image", 3,
     {"aspect_ratios": ["16:9", "9:16", "1:1"], "inputs": {"image_refs_max": 4, "ref_capabilities": ["t2i", "edit"]}}),
]


@pytest.fixture(scope="module")
def film():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_vendor_film_{uuid.uuid4().hex[:8]}"
    d = FilmDb(sec_db.build(admin, name))
    rows = [{"id": m, "display_name": m, "provider": prov, "adapter": a, "capabilities": caps, "credit_unit": u,
             "entitlement": "any", "spec": {"vendor_model": "acme-" + m, "output": a.split(".")[0], **spec}}
            for m, prov, a, caps, u, _rate, spec in FILM_ONLY]
    d.su("select public.sync_model_registry(%s::jsonb)", [json.dumps(rows)])
    for m, _prov, a, caps, u, rate, _spec in FILM_ONLY:
        d.su("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, %s, 0) "
             "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit, margin = 0", [u, rate])
        d.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')", [m, a, "acme-" + m, caps[-1]])
        d.su("update public.model_registry set availability = 'beta' where id = %s", [m])
    d.su("insert into public.credit_prices (unit, credits_per_unit, margin) values ('film_assembly_minute', %s, 0), "
         "('job_minimum', %s, 0) on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit",
         [ASSEMBLY_RATE, JOB_MINIMUM])
    assert d.su("select public.set_film_studio_enabled(true)")[0][0]["ok"] is True
    try:
        yield d
    finally:
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


def film_bal(film, remaining):
    film.su("insert into public.provider_balances (provider, metric, remaining, unit, source) values ('runway', 'credits', %s, 'credits', 'api')",
            [remaining])


def test_film_start_refuses_a_known_empty_key_frame_vendor_before_the_hold(film):
    film.su("delete from public.provider_balances")
    o = film.new_org()
    fid = film.film(o, settings=FILM_SETTINGS)
    film_bal(film, 0)
    q = film.quote(o.admin, fid)
    assert q["startable"] is False and "provider_unavailable" in {r["reason"] for r in q["refusals"]}, q
    assert not MONEY_WORDS.search(json.dumps(q["refusals"])), q["refusals"]
    # A quote stored while the vendor was fine, started after it ran empty: refused, nothing held.
    film_bal(film, 1_000_000)
    good = film.quote(o.admin, fid)
    assert good["startable"] is True, (good.get("refusals"), good.get("blocked_by"))
    film_bal(film, 0)
    before = film.account(o.org)
    out = film.start(o.admin, fid, good["quote_id"])
    assert (out.get("ok"), out.get("reason"), out.get("code")) == (False, "provider_unavailable", "NS400"), out
    assert film.holds(o.org) == [] and film.account(o.org) == before and film.film_row(fid)[0] == "draft"


def test_film_take_job_refuses_a_take_whose_vendor_ran_empty_and_the_take_is_not_charged(film):
    for (sid,) in film.su("select id from public.film_segments where status in ('queued', 'running', 'draining')"):
        film.svc("select public.film_cancel_segment(%s, 'cancelled')", [sid])
    film.su("delete from public.provider_balances")
    o = film.new_org()
    fid = film.film(o, settings=FILM_SETTINGS)
    film_bal(film, 1_000_000)
    seg = film.quoted_start(o, fid)
    film.claim()
    kf = film.takes(seg["id"])[0]
    assert kf[1] == "keyframe"
    film.begin(kf[0])
    film_bal(film, 0)
    st, word, _d = err(lambda: film.svc("select public.film_take_job(%s, 'w-1')", [kf[0]]))
    assert (st, word) == ("NS400", "provider_unavailable")
    assert film.su("select count(*) from public.creative_jobs where film_take_id = %s", [kf[0]])[0][0] == 0
    # The worker fails the take with the word (modules/film_orchestrator.py, FilmRefused -> film_take_failed): charged nothing.
    film.fail(kf[0], "provider_error", code="provider_unavailable")
    row = film.su("select status, charged_credits, error_code from public.film_takes where id = %s", [kf[0]])[0]
    assert row[0] in ("failed", "superseded") and (row[1] or 0) == 0 and row[2] == "provider_unavailable", row


# ═══ THE MIGRATION ════════════════════════════════════════════════════════════════════════════════════════════════════════

SIGS = {
    "public.creative_price(uuid, text, text, jsonb)": (sec_db.CREATIVE_PRICE_0228, sec_db.CREATIVE_PRICE_0273),
    "public.advance_creative_job(uuid, text, text, text, jsonb)": (sec_db.ADVANCE_CREATIVE_JOB_0124, sec_db.ADVANCE_CREATIVE_JOB_0273),
    "public.api_creative_refusal(text, text, text)": (sec_db.API_CREATIVE_REFUSAL_0192, sec_db.API_CREATIVE_REFUSAL_0273),
    "public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)": (sec_db.START_WORKFLOW_RUN_0266, sec_db.START_WORKFLOW_RUN_0273),
}
CP = "public.creative_price(uuid, text, text, jsonb)"
GATE_BLOCK = ("  if not public.model_is_available(mdl) then\n    perform public.creative_refuse('model_temporarily_off',\n"
              "      format('%s is temporarily unavailable', mdl));\n  end if;\n")
#: The two creative_price files 0273 may follow (BR-L-221), each on its own branch until it merges. The lab reads the merged file when
#: there is one, else the copy kept beside this test (tests/security/fixtures_0273/), taken from those branches unchanged.
FIXTURES = sec_db.REPO / "tests" / "security" / "fixtures_0273"
F0265, F0272 = "0265_preview_price_by_image_size.sql", "0272_param_parity.sql"
BASES = {"0228": (), "0228+0265": (F0265,), "0228+0272": (F0272,), "all": (F0265, F0272)}


def md5s(conn):
    return {s: sec_db._md5_of(conn, s) for s in SIGS}


def prosrcs(conn):
    return {s: conn.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [s]).fetchone()[0] for s in SIGS}


def base_file(name):
    merged = sec_db.MIGRATIONS / name
    return merged if merged.exists() else FIXTURES / name


def scratch(prefix):
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set")
    name = f"{prefix}_{uuid.uuid4().hex[:8]}"
    return admin, name, sec_db.build(admin, name)


def assert_in_place(c):
    src = prosrcs(c)
    for s, body in src.items():
        assert body.count(sec_db.MARKER_0273) == 1, s
    cp = src[CP]
    assert GATE_BLOCK + "  " + sec_db.MARKER_0273 in cp, "right after the owner's switch"
    assert cp.index(sec_db.MARKER_0273) < cp.index("'entitlement_required'"), "before anything is priced"
    wf = src["public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)"]
    assert wf.index(sec_db.MARKER_0273) < wf.index("perform public.creative_refuse('unpriced'")
    assert wf.index("'acknowledgement_required'") < wf.index(sec_db.MARKER_0273), "after 0174's own word"


@pytest.mark.parametrize("base", list(BASES))
def test_applies_replays_and_rolls_back_on_every_creative_price_base(base):
    """BR-L-221: Atlas applies 0265, 0272 and 0273 by number, and either of the first two may be held back. 0273 places its hunk by
    anchor lines, so it applies, replays and rolls back on 0228's creative_price alone, with 0265's, with 0272's, and with both."""
    merged = [f for f in (F0265, F0272) if (sec_db.MIGRATIONS / f).exists()]
    if any(f != F0265 and f not in BASES[base] for f in merged):
        pytest.skip(f"{merged} merged: the lab's chain already carries it, so this base cannot be built from it")
    admin, name, dsn = scratch("ns_vendor_base")
    try:
        with psycopg.connect(dsn, autocommit=True) as c:
            c.execute(sec_db.rollback_0273_body())
            if F0265 in merged and F0265 not in BASES[base]:
                c.execute(sec_db.rollback_0265_body())   # 0265 is on main: this base is 0228's body without it
                merged.remove(F0265)
            if not merged:
                assert md5s(c) == {s: before for s, (before, _a) in SIGS.items()}, "0273 off: 0228/0124/0192/0226's bodies"
        sec_db.apply_files(dsn, [base_file(f) for f in BASES[base] if f not in merged])
        with psycopg.connect(dsn, autocommit=True) as c:
            before = prosrcs(c)
        sec_db.apply_files(dsn, [MIGRATION])
        with psycopg.connect(dsn, autocommit=True) as c:
            assert_in_place(c)
            after = prosrcs(c)
            if base == "0228":
                assert md5s(c) == {**{s: a for s, (_b, a) in SIGS.items()}, CP: sec_db.CREATIVE_PRICE_0273_ON_0228}
            assert c.execute("select public.provider_balance_state('runway') ->> 'state'").fetchone()[0] == "unknown"
        sec_db.apply_files(dsn, [MIGRATION])                       # a replay changes nothing
        with psycopg.connect(dsn, autocommit=True) as c:
            assert prosrcs(c) == after
        sec_db.apply_files(dsn, [ROLLBACK, ROLLBACK])               # and the rollback, twice, gives every body back byte for byte
        with psycopg.connect(dsn, autocommit=True) as c:
            assert prosrcs(c) == before
            assert c.execute("select to_regprocedure('public.provider_balance_state(text)')").fetchone()[0] is None
        sec_db.apply_files(dsn, [MIGRATION])                       # and it applies again
        with psycopg.connect(dsn, autocommit=True) as c:
            assert prosrcs(c) == after
    finally:
        sec_db.drop_database(admin, name)


def test_the_anchor_missing_stops_the_file_and_names_the_fix():
    admin, name, dsn = scratch("ns_vendor_drift")
    try:
        with psycopg.connect(dsn, autocommit=True) as c:
            c.execute(sec_db.rollback_0273_body())
            body = c.execute(f"select pg_get_functiondef('{CP}'::regprocedure)").fetchone()[0]
            c.execute(body.replace("if not public.model_is_available(mdl) then", "if not public.model_is_available(lower(mdl)) then", 1))
            before = prosrcs(c)
            with pytest.raises(psycopg.Error) as e:
                c.execute(MIGRATION.read_text(encoding="utf-8"))
            assert "differs from 0228/0265/0272 at the model_is_available gate" in str(e.value)
            assert "pg_get_functiondef" in str(e.value)
            c.execute("rollback")
            assert prosrcs(c) == before, "nothing of the file stays"
            assert c.execute("select to_regprocedure('public.provider_balance_state(text)')").fetchone()[0] is None
    finally:
        sec_db.drop_database(admin, name)


def test_the_file_refuses_a_deployment_where_members_read_every_job_column(db):
    """Lens L4: before 0225, members hold the table-wide SELECT, so the new column would be theirs. The file says to apply 0225."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("grant select on public.creative_jobs to authenticated")
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.migration_0273_body())
        assert "apply 0225 first" in str(e.value)
        c.rollback()


def _sql_lines(path):
    return [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("--")]


def test_migration_0273_carries_no_transaction_and_validates_without_access_exclusive(db):
    """The repository's rule (the Supabase integration applies merged migrations in its own transaction): no BEGIN / COMMIT in the
    file or its rollback, the prerequisite guard first. BR-L-231: the CHECK added NOT VALID and validated (the scan under SHARE
    UPDATE EXCLUSIVE); the service role gets select, insert, update and delete on the floors and nothing more."""
    for path in (MIGRATION, ROLLBACK):
        code = _sql_lines(path)
        assert not [ln for ln in code if re.fullmatch(r"(begin|commit|start transaction|rollback)\s*;", ln.strip(), re.I)], path.name
    code = _sql_lines(MIGRATION)
    assert code[0].strip() == "set local lock_timeout = '5s';" and code[1].strip() == "do $$", "the guard comes first"
    assert "0273 needs" in "\n".join(code[:6])
    text = MIGRATION.read_text(encoding="utf-8")
    # DB review: in the runner's one transaction a VALIDATE would scan under the ACCESS EXCLUSIVE lock the ALTERs already hold, for
    # rows that are all NULL; the check stays NOT VALID and binds every row written from now on.
    assert ") not valid;" in text and "validate constraint" not in text
    assert "grant all" not in text.lower()
    assert not re.search(r"^\s*create trigger", text, re.M | re.I), "a trigger is created or replaced, never dropped and made again"
    assert db.su("select convalidated from pg_constraint where conname = 'creative_jobs_vendor_balance_state_check'") == [(False,)]
    privs = {p for p in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER")
             if db.su("select has_table_privilege('service_role', 'public.provider_balance_floors', %s)", [p])[0][0]}
    assert privs == {"SELECT", "INSERT", "UPDATE", "DELETE"}


#: Everything 0273 makes or touches, read from the catalog: every public function's body, settings and grants, the triggers on the
#: four tables, the floors' policies, grants and rows, and the job column's constraint.
CATALOG = """
select jsonb_build_object(
  'functions', (select jsonb_object_agg(p.oid::regprocedure::text,
                                        jsonb_build_array(md5(p.prosrc), p.proacl::text, p.proconfig, p.provolatile, p.prosecdef))
                  from pg_proc p where p.pronamespace = 'public'::regnamespace),
  'triggers', (select jsonb_object_agg(t.tgrelid::regclass::text || '.' || t.tgname, pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text)
                 from pg_trigger t where not t.tgisinternal
                  and t.tgrelid in ('public.creative_jobs'::regclass, 'public.provider_balances'::regclass,
                                    to_regclass('public.provider_balance_floors'))),
  'policies', (select jsonb_agg(to_jsonb(x) order by x.policyname) from pg_policies x where x.tablename = 'provider_balance_floors'),
  'floors_acl', (select relacl::text from pg_class where oid = to_regclass('public.provider_balance_floors')),
  'floors', (select jsonb_agg(jsonb_build_array(provider, metric, low_below, max_age::text, enabled) order by provider, metric)
               from public.provider_balance_floors),
  'check', (select jsonb_agg(jsonb_build_array(pg_get_constraintdef(c.oid), c.convalidated)) from pg_constraint c
             where c.conname = 'creative_jobs_vendor_balance_state_check'),
  'column_acl', (select attacl::text from pg_attribute where attrelid = 'public.creative_jobs'::regclass
                                                        and attname = 'vendor_balance_state'))
"""


def test_applying_0273_twice_and_its_rollback_twice_is_one_run_each_and_never_an_error():
    """The integration may run a merged file again: the second run of 0273 is a no-op (no error, no second hunk, every body, grant,
    trigger, policy, constraint and seed byte-identical to one run), and so is the second run of its rollback. Each file is sent the
    way the integration and the SQL editor send it: whole, with no transaction of its own."""
    admin, name, dsn = scratch("ns_vendor_twice")
    try:
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            off = c.execute(CATALOG).fetchone()[0]
        sec_db.apply_files(dsn, [MIGRATION])
        with psycopg.connect(dsn, autocommit=True) as c:
            once = c.execute(CATALOG).fetchone()[0]
            assert_in_place(c)
        sec_db.apply_files(dsn, [MIGRATION])
        with psycopg.connect(dsn, autocommit=True) as c:
            assert c.execute(CATALOG).fetchone()[0] == once, "a second run of 0273 changed something"
            assert_in_place(c)
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            rolled = c.execute(CATALOG).fetchone()[0]
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            assert c.execute(CATALOG).fetchone()[0] == rolled, "a second run of the rollback changed something"
        assert rolled["functions"] == off["functions"], "the rollback gives every body back byte for byte"
    finally:
        sec_db.drop_database(admin, name)


@pytest.mark.parametrize("sig,fn", [(s, s.split("(")[0].removeprefix("public.")) for s in sec_db._SIGS_0273])
def test_a_replay_refuses_a_body_whose_0273_hunk_was_altered_and_names_it(sig, fn):
    """A body that carries 0273's marker but not the hunk this file writes was edited by hand: a replay must not skip it as done,
    nor patch it a second time. It stops, names the function, and leaves everything as it was."""
    admin, name, dsn = scratch("ns_vendor_altered")
    try:
        with psycopg.connect(dsn, autocommit=True) as c:
            body = c.execute("select pg_get_functiondef(to_regprocedure(%s))", [sig]).fetchone()[0]
            assert body.count("-- } 0273") == 1
            c.execute(body.replace("-- } 0273", "-- (a line typed here) } 0273", 1))
            before = c.execute(CATALOG).fetchone()[0]
            with pytest.raises(psycopg.Error) as e:
                c.execute(MIGRATION.read_text(encoding="utf-8"))
            assert f"0273: {fn} carries the 0273 marker but not 0273's hunk" in str(e.value), str(e.value)
            assert c.execute(CATALOG).fetchone()[0] == before, "nothing of the file stays"
    finally:
        sec_db.drop_database(admin, name)


# ═══ THE ROLLBACK REFUSES RATHER THAN BREAK A LIVE BODY (BR-L-222) ═════════════════════════════════════════════════════════

def test_rollback_refuses_a_body_carrying_the_hunk_it_cannot_take_out(db):
    for damage in (lambda d: d.replace("-- } 0273", "-- (the closing marker lost)", 1),
                   lambda d: d.replace("  -- } 0273\n", "  -- } 0273\n" + d[d.index("  -- 0273 vendor balance gate {"):
                                                                          d.index("  -- } 0273\n") + len("  -- } 0273\n")], 1)):
        with psycopg.connect(db.dsn, autocommit=False) as c:
            body = c.execute(f"select pg_get_functiondef('{CP}'::regprocedure)").fetchone()[0]
            c.execute(damage(body))
            c.execute("savepoint s")
            with pytest.raises(psycopg.Error) as e:
                c.execute(sec_db.rollback_0273_body())
            assert "rollback 0273" in str(e.value) and "creative_price" in str(e.value), str(e.value)
            c.execute("rollback to savepoint s")
            assert c.execute("select to_regprocedure('public.model_vendor_balance_state(text)') is not null").fetchone()[0], \
                "nothing is dropped: the body still calls it"
            c.rollback()
    put_state(db, "runway", "empty")
    refused(lambda: quote(db, "img-rw"))


def test_rollback_never_drops_a_helper_a_live_body_still_calls(db):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("create function public.lab_reads_vendor_state() returns jsonb language plpgsql as "
                  "$f$ begin return public.provider_balance_state('runway'); end $f$")
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.rollback_0273_body())
        assert "lab_reads_vendor_state" in str(e.value) and "nothing is dropped" in str(e.value)
        c.execute("rollback to savepoint s")
        assert c.execute("select public.lab_reads_vendor_state() ->> 'state'").fetchone()[0] == "unknown"
        c.rollback()


# ═══ NO JOB WAITS ON ANOTHER WORKSPACE (BR-L-223) ═══════════════════════════════════════════════════════════════════════════

def _open_create(db, uid, org):
    c = psycopg.connect(db.dsn, autocommit=False)
    c.execute("set lock_timeout = '1500ms'")
    c.execute("select set_config('request.jwt.claims', %s, true)", [claims("authenticated", uid)])
    c.execute("set local role authenticated")
    c.execute("select public.create_creative_job(%s,'t2i','img-rw',%s::jsonb,'exact',null,100::numeric)", [org, json.dumps(PROMPT)])
    return c


@pytest.mark.parametrize("alert_already_written", [True, False])
def test_an_unknown_vendor_job_never_waits_on_another_workspaces_open_transaction(db, alert_already_written):
    if alert_already_written:
        create(db, "img-rw")                         # this hour's alert is written and committed
        assert len(alerts(db, "provider.balance_unknown")) == 1
    holder = _open_create(db, UA, ORG_A)             # org A's create is left open (it may hold the alert's advisory lock)
    try:
        t0 = time.monotonic()
        other = _open_create(db, UB, ORG_B)          # org B on the same vendor must not wait for it
        assert time.monotonic() - t0 < 1.0
        other.commit()
        other.close()
        holder.commit()
    finally:
        holder.close()
    assert len(alerts(db, "provider.balance_unknown")) == 1, "still one alert for the hour"


def test_an_alert_that_cannot_be_written_never_fails_the_job(db):
    """Lens L2: the job trigger's unknown-alert is wrapped: the work goes on, the failure is a warning in the database log."""
    db.su("alter table public.alert_events add constraint vb_lab_no_guard_alerts check (kind not like 'provider.balance%%') not valid")
    try:
        before = footprint(db)
        out = create(db, "img-rw")
        assert out["job"]["status"] == "queued" and job(db, out["job"]["id"])["vendor_balance_state"] == "unknown"
        assert footprint(db)[0] == before[0] + 1
    finally:
        db.su("alter table public.alert_events drop constraint vb_lab_no_guard_alerts")


# ═══ THE LAST GATE ACTS ONLY ON A JOB STILL UNSENT AND STILL THIS WORKER'S (BR-L-224, BR-L-230) ══════════════════════════════

def test_the_advance_gate_never_ends_a_job_another_worker_began_sending(db):
    put_state(db, "runway", "ok")
    jid = create(db, "img-rw")["job"]["id"]
    db.su("update public.creative_jobs set status='running', worker_id='A', started_at=now() where id=%s", [jid])
    stale = db.su("select row_to_json(j)::text from public.creative_jobs j where id=%s", [jid])[0][0]
    # Meanwhile the job was handed to worker B, which began the paid submit; then the vendor reads empty.
    db.su("update public.creative_jobs set worker_id='B', submit_started_at=now() where id=%s", [jid])
    put_state(db, "runway", "empty")
    for worker in ("A", "B"):
        ended = db.su("select public.vendor_balance_stop_unsent(json_populate_record(null::public.creative_jobs, %s::json), %s)",
                      [stale, worker])[0][0]
        assert ended is False, worker
    j = job(db, jid)
    assert (j["status"], j["error_code"]) == ("running", None) and j["submit_started_at"] is not None
    # The same row, still A's and unsent: ended, and its text names no payer.
    db.su("update public.creative_jobs set worker_id='A', submit_started_at=null where id=%s", [jid])
    assert db.su("select public.vendor_balance_stop_unsent(json_populate_record(null::public.creative_jobs, %s::json), 'A')",
                 [stale])[0][0] is True
    j = job(db, jid)
    assert (j["status"], j["error_code"]) == ("failed", "provider_unavailable")
    assert j["error"] == "this model is temporarily unavailable from its provider; nothing was submitted and nothing is charged"


def test_the_last_gate_still_ends_the_job_when_its_alert_cannot_be_written(db):
    """DB review on #1271: vendor_balance_stop_unsent's own alert is wrapped like the triggers' are: a failed alert write never undoes
    the stop (the job ends provider_unavailable, unsent, its hold released). Before the fix the error aborted advance_creative_job."""
    put_state(db, "runway", "ok")
    jid = create(db, "img-rw")["job"]["id"]
    db.su("update public.creative_jobs set status='running', worker_id='A', started_at=now() where id=%s", [jid])
    row = db.su("select row_to_json(j)::text from public.creative_jobs j where id=%s", [jid])[0][0]
    put_state(db, "runway", "empty")
    db.su("alter table public.alert_events add constraint vb_lab_no_refused_alerts check (kind <> 'provider.balance_refused') not valid")
    try:
        assert db.su("select public.vendor_balance_stop_unsent(json_populate_record(null::public.creative_jobs, %s::json), 'A')",
                     [row])[0][0] is True
    finally:
        db.su("alter table public.alert_events drop constraint vb_lab_no_refused_alerts")
    j = job(db, jid)
    assert (j["status"], j["error_code"], j["submit_started_at"]) == ("failed", "provider_unavailable", None)


# ═══ A FLOOR CHANGED BY HAND TELLS THE OPERATOR (BR-L-228) ═════════════════════════════════════════════════════════════════

def test_raising_a_floor_over_the_current_reading_alerts_the_operator(db):
    bal(db, "runway", 500)
    assert alerts(db) == []
    db.su("update public.provider_balance_floors set low_below = 1000 where provider = 'runway'")
    rows = alerts(db, "provider.balance_refused")
    assert len(rows) == 1 and rows[0][1] == "warn" and "threshold=1000" in rows[0][4], rows
    refused(lambda: quote(db, "img-rw"))
    db.su("update public.provider_balance_floors set low_below = 1001 where provider = 'runway'")
    assert len(alerts(db, "provider.balance_refused")) == 1, "one an hour"
    # Switching ElevenLabs' floor on over a recorded 0 says so too.
    bal(db, "elevenlabs", 0)
    assert len(alerts(db, "provider.balance_refused")) == 1, "a disabled floor alerts nothing"
    guard(db, "elevenlabs")
    assert len(alerts(db, "provider.balance_refused")) == 2


# ═══ A WORKFLOW STEP ON A REFUSED VENDOR IS NAMED (Lens M1) ════════════════════════════════════════════════════════════════

def test_a_workflow_with_a_step_on_a_refused_vendor_is_refused_by_name_before_unpriced(db):
    steps = [{"capability": "t2i", "model": "img-gg", "params": {"prompt": "a lighthouse"}},
             {"capability": "t2i", "model": "img-rw", "params": {"prompt": "a harbour"}}]
    wf = db.act("authenticated", UA, "select public.save_workflow(%s::uuid, null, 'vb flow', '[]'::jsonb, %s::jsonb)",
                [ORG_A, json.dumps(steps)])[0][0]
    put_state(db, "runway", "empty")
    q = db.act("authenticated", UA, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    assert q["priced"] is False and q["steps"][1]["reason"] == "provider_unavailable", q
    before = footprint(db)
    st, word, detail = err(lambda: db.act(
        "authenticated", UA, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, %s::numeric)",
        [str(uuid.uuid4()), wf["id"], wf["version"], 7]))
    assert (st, word) == ("NS400", "provider_unavailable"), (st, word, detail)
    assert detail.startswith("step(s) 2 use a model that is temporarily unavailable from its provider"), detail
    assert not MONEY_WORDS.search(detail)
    assert footprint(db) == before
    assert db.su("select count(*) from public.workflow_runs where org_id=%s", [ORG_A])[0][0] == 0


def test_the_lab_and_the_files_agree():
    text = MIGRATION.read_text(encoding="utf-8")
    rb = ROLLBACK.read_text(encoding="utf-8")
    assert sec_db.MARKER_0273 in text and "-- } 0273" in text
    assert "if not public.model_is_available(mdl) then" in text
    for sig in SIGS:
        assert sig.split("(")[0].removeprefix("public.") in rb
    assert "('elevenlabs', 'credits', null, false)" in text and "('runway', 'credits', null, true)" in text
    for f in (F0265, F0272):
        assert base_file(f).exists(), f
