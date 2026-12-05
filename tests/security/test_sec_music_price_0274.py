"""Migration 0274, in a real database: a music track is quoted and charged its own price (exempt from job_minimum), held at that price
raised to job_minimum, and Lyria 3.5 sells at 24 credits a track to every plan. Every other capability is quoted and held as before.

The lab plays the owner, a member and the worker on the real google-lyria-3.5 row, synced from schemas/model_registry.json exactly as
the code sends it (model_registry.sync_rows), its terms cleared by the owner (0227), a probe recorded and the row put on beta: the
state the owner describes as live. The price row is 0274's own (8 credits a request, margin 2.0). job_minimum is 30, the value the
repository's docs record as live (docs/ADS_FACTORY.md, docs/HIRES_EXPORT.md). Three lab models stand for the other capabilities:
an image, a clip and a voice, each priced below job_minimum (so the floor is visible) and one image above it.

What would break, and which test says so:
  0274 is not the live body, or its price / entitlement are not written            test_the_live_bodies_price_and_entitlement_are_0274s
  a track is quoted at job_minimum instead of its price                            test_a_track_is_quoted_24_and_names_a_hold_of_30,
    (red on 0265's body: 30)                                                       test_every_other_capability_is_quoted_and_held_as_before
  the hold is the price (reserve_credits refuses it) or quoted_credits the hold    test_a_track_holds_30_quotes_24_charges_24_and_gives_6_back
    (an overcharge)
  a refused or failed track keeps credits                                          test_a_failed_track_gives_the_whole_30_back
  a charge above the price passes                                                  test_no_charge_above_the_price
  a duplicate submit holds twice                                                   test_a_duplicate_submit_holds_once
  25 credits available start a track that needs a hold of 30                       test_a_hold_of_30_needs_30_available
  a hold of 24 would be refused by reserve_credits (why the hold is not the price)  test_reserve_credits_refuses_a_hold_below_job_minimum
  another capability's quote or hold moved (compared with 0265/0231's bodies)       test_every_other_capability_is_quoted_and_held_as_before
  a plan without premium audio is refused Lyria                                     test_a_plan_without_premium_audio_makes_a_track
  rollback leaves 0274 behind, replays, drift                                       test_rollback_refuses_while_a_track_holds_then_restores,
                                                                                   test_replay_is_a_no_op_and_a_drifted_body_is_refused
  the lab chain cannot take 0274 off / put it back around 0228, 0265 and 0231       test_the_lab_chain_takes_0274_off_with_0228_and_0231

Runs in its own scratch database (it commits). Nothing calls a provider.
"""
import hashlib
import hmac
import json
import os
import re
import sys
import time
import uuid
from pathlib import Path

import psycopg
import pytest

import sec_db

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from modules import model_registry as reg  # noqa: E402

ORG = "aaaaaaaa-0000-0000-0000-000000000274"
ORG_POOR = "aaaaaaaa-0000-0000-0000-000000002740"
U_A = str(uuid.UUID(int=0x274A))
U_P = str(uuid.UUID(int=0x274B))
U_OWN = str(uuid.UUID(int=0x274F))
#: A lab-only key (never a real one).
KEY = "lab-only-geo-claim-key-0274-not-a-secret-xxxxxxxx"
TERMS = "2026-11-20"   # command-center/lib/age.ts AGE_TERMS_VERSION (sec_adult_attestation_0192.TERMS)
LYRIA = "google-lyria-3.5"
UNIT = "model_google_lyria_3_5_request"
SONG = {"prompt": "a calm solo piano piece"}
PRICE, HOLD, MINIMUM = 24.0, 30.0, 30.0
CP = "public.creative_price(uuid, text, text, jsonb)"
CCJ = "public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)"

#: Lab models for the other capabilities: id -> (capability, unit suffix, credits per unit, spec extras, params).
OTHERS = {
    "lab-img-low": ("t2i", "image", 5, {"output": "image", "aspect_ratios": ["1:1"]}, {"prompt": "a red kite"}),
    "lab-img-high": ("t2i", "image", 40, {"output": "image", "aspect_ratios": ["1:1"]}, {"prompt": "a red kite"}),
    "lab-clip": ("t2v", "second", 2, {"output": "video", "durations_s": [5]}, {"prompt": "waves", "duration_s": 5}),
    "lab-voice": ("tts", "character", 0.05, {"output": "audio"}, {"prompt": "x" * 100}),
}


def unit_of(mid, suffix):
    return "model_" + mid.replace("-", "_") + "_" + suffix


def claims(role, uid=None):
    c = {"role": role}
    if uid:
        c["sub"] = uid
    return json.dumps(c)


def sign(country, uid=U_A):
    body = f"v1.{country}.{uid}.{int(time.time() + 120)}"
    return body + "." + hmac.new(KEY.encode(), body.encode(), hashlib.sha256).hexdigest()


def strip_tx(path):
    return "\n".join(ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() not in ("begin;", "commit;"))


def as_role(c, role, uid=None, headers=None):
    c.execute("select set_config('request.jwt.claims', %s, true)", [claims(role, uid)])
    if headers is not None:
        c.execute("select set_config('request.headers', %s, true)", [json.dumps(headers)])
    c.execute(f"set local role {role}")


class Db:
    def __init__(self, dsn):
        self.dsn = dsn

    def su(self, q, p=None):
        with psycopg.connect(self.dsn, autocommit=True) as c:
            cur = c.execute(q, p)
            return cur.fetchall() if cur.description else None

    def act(self, role, uid, q, p=None, headers=None):
        with psycopg.connect(self.dsn, autocommit=False) as c:
            try:
                as_role(c, role, uid, headers)
                cur = c.execute(q, p)
                rows = cur.fetchall() if cur.description else None
                c.commit()
                return rows
            except psycopg.Error:
                c.rollback()
                raise


@pytest.fixture(scope="module")
def db():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_music274_{uuid.uuid4().hex[:8]}"
    d = Db(sec_db.build(admin, name))
    d.su("insert into auth.users (id, email) values (%s,'a@x.io'), (%s,'p@x.io'), (%s,'own@x.io')", [U_A, U_P, U_OWN])
    d.su("insert into public.organizations (id, name, slug) values (%s,'M','org-music-0274'), (%s,'P','org-music-0274-poor')",
         [ORG, ORG_POOR])
    d.su("insert into public.org_members (org_id, user_id, email, role) values (%s,%s,'a@x.io','owner'), (%s,%s,'p@x.io','owner')",
         [ORG, U_A, ORG_POOR, U_P])
    d.su("insert into public.app_members (user_id, email, role) values (%s,'own@x.io','owner')", [U_OWN])
    d.su("select public.grant_credits(%s, 1000, 'test')", [ORG])
    d.su("select public.grant_credits(%s, 25, 'test')", [ORG_POOR])
    d.su("select vault.create_secret(%s, 'nightshift_geo_claim_key', 'lab')", [KEY])
    d.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")
    for uid in (U_A, U_P):
        d.act("authenticated", uid, "select public.record_adult_attestation(true, %s, 'email_signup')", [TERMS])
    # The real Lyria row, as the code syncs it (the whole file's row for it), then the owner's own steps to beta.
    (row,) = [r for r in reg.sync_rows(list(reg.load().values())) if r["id"] == LYRIA]
    others = [{"id": m, "display_name": m, "provider": "acme", "adapter": extra["output"] + ".lab", "capabilities": [cap],
               "credit_unit": unit_of(m, sfx), "entitlement": None,
               "spec": {"vendor_model": "lab-" + m, "api_exposure": "any", "limits": {"max_prompt_chars": 2000},
                        "pricing": {"unit": sfx}, **extra}}
              for m, (cap, sfx, _, extra, _) in OTHERS.items()]
    d.su("select public.sync_model_registry(%s::jsonb)", [json.dumps([row, *others])])
    gate = row["spec"]["terms_gate"]
    d.act("authenticated", U_OWN, "select public.owner_accept_model_terms(%s, %s, %s)", [LYRIA, gate, LYRIA])
    d.su("select public.record_model_probe(%s, %s, %s, 'music', true, null, null, 10, 100, 'security-lab')",
         [LYRIA, row["adapter"], row["spec"]["vendor_model"]])
    for m, (cap, _sfx, _r, extra, _p) in OTHERS.items():
        d.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')",
             [m, extra["output"] + ".lab", "lab-" + m, cap])
    d.su("update public.model_registry set availability = 'beta' where id = any (%s)", [[LYRIA, *OTHERS]])
    prices = ", ".join(f"('{unit_of(m, sfx)}', {r}, 0)" for m, (_, sfx, r, _, _) in OTHERS.items())
    d.su(f"insert into public.credit_prices (unit, credits_per_unit, margin) values {prices}, ('job_minimum', {MINIMUM}, 0) "
         "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit, margin = excluded.margin")
    try:
        yield d
    finally:
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


def raised(fn):
    with pytest.raises(psycopg.Error) as e:
        fn()
    return e.value.sqlstate, f"{str(e.value).splitlines()[0]} {e.value.diag.message_detail or ''}"


_n = [0]


def key(tag):
    _n[0] += 1
    return f"m274-{tag}-{_n[0]}-{uuid.uuid4().hex[:6]}"


def quote(db, cap, model, params, uid=U_A, org=ORG):
    return db.act("authenticated", uid, "select public.quote_creative_job(%s, %s, %s, %s::jsonb)",
                  [org, cap, model, json.dumps(params)])[0][0]


def create(db, cap, model, params, idem, max_credits, uid=U_A, org=ORG):
    return db.act("authenticated", uid, "select public.create_creative_job(%s, %s, %s, %s::jsonb, 'exact', %s, %s::numeric)",
                  [org, cap, model, json.dumps(params), idem, max_credits], headers={"x-nightshift-geo": sign("UZ", uid)})[0][0]


def account(db, org=ORG):
    return db.su("select balance::float, reserved::float from public.credit_accounts where org_id = %s", [org])[0]


def hold_of(db, jid):
    return db.su("select r.amount::float, r.status, coalesce(r.captured, 0)::float from public.credit_reservations r "
                 "join public.creative_jobs j on j.credit_ref = r.job_id where j.id = %s", [jid])


def job(db, jid):
    return db.su("select quoted_credits::float, coalesce(charged_credits, 0)::float, status from public.creative_jobs where id = %s",
                 [jid])[0]


def claim(db, worker, jid):
    got = db.act("service_role", None, "select id::text from public.claim_creative_job(%s)", [worker])
    assert got and got[0][0] == jid, got


def submit(db, worker, jid):
    """The worker's steps before a vendor answers: the hold starts, the task is sent (a completed job needs its task id)."""
    ref, org = db.su("select credit_ref, org_id::text from public.creative_jobs where id = %s", [jid])[0]
    if ref:
        db.act("service_role", None, "select public.start_credit_reservation(%s, %s)", [ref, org])
    db.act("service_role", None, "select public.advance_creative_job(%s, %s, 'submitting')", [jid, worker])
    db.act("service_role", None, "select public.advance_creative_job(%s, %s, 'submitted', %s)", [jid, worker, "task-" + jid[:8]])


def finish(db, worker, jid, ok, charge=None):
    if ok:
        if db.su("select provider_task_id is null from public.creative_jobs where id = %s", [jid])[0][0]:
            submit(db, worker, jid)
        return db.act("service_role", None, "select public.finish_creative_job(%s, %s, true, %s::numeric, '{\"files\":[]}'::jsonb)",
                      [jid, worker, charge])[0][0]
    return db.act("service_role", None, "select public.finish_creative_job(%s, %s, false, null, null, 'provider_error', 'lab')",
                  [jid, worker])[0][0]


def test_the_live_bodies_price_and_entitlement_are_0274s(db):
    with psycopg.connect(db.dsn) as c:
        assert sec_db.cut_md5(c, CP) == sec_db.CREATIVE_PRICE_CUT_0274
        assert sec_db.cut_md5(c, CCJ) == sec_db.CREATE_CREATIVE_JOB_CUT_0274
        assert sec_db.has_0274(c)
    assert db.su("select credits_per_unit::float, margin::float from public.credit_prices where unit = %s", [UNIT]) == [(8.0, 2.0)]
    assert db.su("select public.credits_per_unit_now(%s)::float", [UNIT]) == [(8.0,)]
    assert db.su("select entitlement from public.model_registry where id = %s", [LYRIA]) == [(None,)]
    assert db.su("select availability from public.model_registry where id = %s", [LYRIA]) == [("beta",)]


def test_a_track_is_quoted_24_and_names_a_hold_of_30(db):
    q = quote(db, "music", LYRIA, SONG)
    assert (float(q["credits"]), float(q["quantity"]), q["unit"]) == (PRICE, 1.0, UNIT), q
    # Exempt from the minimum: the quote says no floor applied, and names what is held while it runs.
    assert (float(q["minimum"]), float(q["hold"]), float(q["credits_per_unit"])) == (0.0, HOLD, PRICE), q
    # The Studio's model list (a member's own read) sells it at the same rate, to every plan.
    with psycopg.connect(db.dsn, autocommit=False) as c:
        as_role(c, "authenticated", U_A)
        rows = c.execute("select credits_per_unit::float, entitlement from public.sellable_models('music', 'web') where id = %s",
                         [LYRIA]).fetchall()
        c.rollback()
    assert rows == [(PRICE, None)], rows


def test_a_track_holds_30_quotes_24_charges_24_and_gives_6_back(db):
    before = account(db)
    out = create(db, "music", LYRIA, SONG, key("ok"), PRICE)
    jid = out["job"]["id"]
    assert out["replay"] is False
    assert job(db, jid) == (PRICE, 0.0, "queued")
    assert hold_of(db, jid) == [(HOLD, "open", 0.0)]
    assert account(db) == (before[0], before[1] + HOLD)
    # The ledger names the hold, never the quote, as the reservation.
    assert db.su("select amount::float from public.credit_transactions t join public.creative_jobs j on j.credit_ref = t.job_id "
                 "where j.id = %s and t.kind = 'reserve'", [jid]) == [(HOLD,)]
    claim(db, "m274-w1", jid)
    done = finish(db, "m274-w1", jid, True)
    assert done["status"] == "completed"
    assert job(db, jid) == (PRICE, PRICE, "completed")
    assert hold_of(db, jid) == [(HOLD, "captured", PRICE)]
    assert account(db) == (before[0] - PRICE, before[1])
    kinds = db.su("select t.kind, t.amount::float from public.credit_transactions t join public.creative_jobs j on j.credit_ref = t.job_id "
                  "where j.id = %s order by t.id", [jid])
    assert kinds == [("reserve", HOLD), ("capture", -PRICE), ("release", HOLD - PRICE)], kinds


def test_a_failed_track_gives_the_whole_30_back(db):
    before = account(db)
    jid = create(db, "music", LYRIA, SONG, key("fail"), PRICE)["job"]["id"]
    assert account(db) == (before[0], before[1] + HOLD)
    claim(db, "m274-w2", jid)
    finish(db, "m274-w2", jid, False)
    assert job(db, jid) == (PRICE, 0.0, "failed")
    assert hold_of(db, jid)[0][1:] == ("released", 0.0)
    assert account(db) == before
    # A track nobody runs (cancelled before the worker took it) gives everything back too.
    jid = create(db, "music", LYRIA, SONG, key("cancel"), PRICE)["job"]["id"]
    db.act("authenticated", U_A, "select public.cancel_creative_job(%s)", [jid])
    assert hold_of(db, jid)[0][1:] == ("released", 0.0)
    assert account(db) == before


def test_no_charge_above_the_price(db):
    # charged_credits <= quoted_credits is a CHECK, and finish refuses a charge above the quote although the hold is larger.
    assert db.su("select count(*) from pg_constraint where conrelid = 'public.creative_jobs'::regclass and contype = 'c' "
                 "and pg_get_constraintdef(oid) ~ 'charged_credits <= quoted_credits'")[0][0] == 1
    jid = create(db, "music", LYRIA, SONG, key("over"), PRICE)["job"]["id"]
    claim(db, "m274-w3", jid)
    try:
        st, msg = raised(lambda: finish(db, "m274-w3", jid, True, charge=HOLD))
        assert st == "22023" and re.search(r"a charge of 30(\.0+)? is not within the hold of 24(\.0+)?", msg), (st, msg)
        assert hold_of(db, jid)[0][1] == "open"
    finally:
        finish(db, "m274-w3", jid, False)
    assert db.su("select count(*) from public.creative_jobs where capability = 'music' and charged_credits > quoted_credits") == [(0,)]


def test_a_duplicate_submit_holds_once(db):
    before = account(db)
    k = key("dup")
    first = create(db, "music", LYRIA, SONG, k, PRICE)
    again = create(db, "music", LYRIA, SONG, k, PRICE)
    assert again["replay"] is True and again["job"]["id"] == first["job"]["id"]
    assert account(db) == (before[0], before[1] + HOLD)
    assert db.su("select count(*) from public.credit_reservations r join public.creative_jobs j on j.credit_ref = r.job_id "
                 "where j.idempotency_key = %s", [k]) == [(1,)]
    claim(db, "m274-w4", first["job"]["id"])
    finish(db, "m274-w4", first["job"]["id"], False)
    assert account(db) == before


def test_a_hold_of_30_needs_30_available(db):
    # 25 available covers the 24-credit price, not the 30-credit hold: refused before anything is held, with the hold's figure.
    q = quote(db, "music", LYRIA, SONG, uid=U_P, org=ORG_POOR)
    assert (float(q["credits"]), float(q["hold"]), float(q["available"])) == (PRICE, HOLD, 25.0), q
    st, msg = raised(lambda: create(db, "music", LYRIA, SONG, key("poor"), PRICE, uid=U_P, org=ORG_POOR))
    assert st == "NS402" and "available=25" in msg and "needed=30" in msg, (st, msg)
    assert account(db, ORG_POOR) == (25.0, 0.0)
    assert db.su("select count(*) from public.creative_jobs where org_id = %s", [ORG_POOR]) == [(0,)]


def test_reserve_credits_refuses_a_hold_below_job_minimum(db):
    """Why the hold is not the price: a 24-credit hold is refused by reserve_credits (0226), so a music job held at its price
    would never start. 0274 holds greatest(price, job_minimum) instead."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        st, msg = raised(lambda: c.execute("select public.reserve_credits(%s, 'm274-direct', 24)", [ORG]))
        assert st == "22023" and "reservation below the platform minimum of 30" in msg, (st, msg)
        c.rollback()


def _other_quotes(c):
    out = {}
    for m, (cap, _sfx, _r, _x, params) in OTHERS.items():
        c.execute("savepoint q")
        as_role(c, "authenticated", U_A)
        out[m] = c.execute("select public.quote_creative_job(%s, %s, %s, %s::jsonb)", [ORG, cap, m, json.dumps(params)]).fetchone()[0]
        c.execute("rollback to savepoint q")
    return out


def test_every_other_capability_is_quoted_and_held_as_before(db):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        now = _other_quotes(c)
        c.execute(strip_tx(sec_db.ROLLBACK_0274))                      # 0265's creative_price and 0231's create_creative_job
        assert sec_db.cut_md5(c, CP) == sec_db.CREATIVE_PRICE_CUT_0265
        was = _other_quotes(c)
        # Red: on 0265's body, with the same price row and no entitlement, a track is quoted at job_minimum and names no hold.
        c.execute("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, 8, 2.0)", [UNIT])
        c.execute("update public.model_registry set entitlement = null where id = %s", [LYRIA])
        as_role(c, "authenticated", U_A)
        q = c.execute("select public.quote_creative_job(%s, 'music', %s, %s::jsonb)", [ORG, LYRIA, json.dumps(SONG)]).fetchone()[0]
        assert (float(q["credits"]), float(q["minimum"]), "hold" in q) == (MINIMUM, MINIMUM, False), q
        c.rollback()
    assert now == was, (now, was)
    expected = {"lab-img-low": 30.0, "lab-img-high": 40.0, "lab-clip": 30.0, "lab-voice": 30.0}
    for m, q in now.items():
        assert float(q["credits"]) == expected[m] and float(q["minimum"]) == MINIMUM and "hold" not in q, (m, q)
    # And held at exactly their quote, captured at it.
    for m, (cap, _sfx, _r, _x, params) in OTHERS.items():
        before = account(db)
        jid = create(db, cap, m, params, key("other"), expected[m])["job"]["id"]
        assert hold_of(db, jid) == [(expected[m], "open", 0.0)], m
        assert job(db, jid)[0] == expected[m], m
        claim(db, "m274-w5", jid)
        finish(db, "m274-w5", jid, True)
        assert account(db) == (before[0] - expected[m], before[1]), m


def test_a_plan_without_premium_audio_makes_a_track(db):
    # The poor org has no plan at all; ORG neither. Red: Lyria behind models_audio:premium is refused to both.
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("update public.model_registry set entitlement = 'models_audio:premium' where id = %s", [LYRIA])
        c.execute("savepoint s")
        as_role(c, "authenticated", U_A)
        st, msg = raised(lambda: c.execute("select public.quote_creative_job(%s, 'music', %s, %s::jsonb)",
                                           [ORG, LYRIA, json.dumps(SONG)]))
        assert st == "NS400" and "entitlement_required" in msg, (st, msg)
        c.execute("rollback to savepoint s")
        # Green: 0274 (replayed here) takes the entitlement off, as on a database synced before the file changed.
        c.execute(sec_db.MIGRATION_0274.read_text(encoding="utf-8"))
        assert c.execute("select entitlement from public.model_registry where id = %s", [LYRIA]).fetchall() == [(None,)]
        as_role(c, "authenticated", U_A)
        q = c.execute("select public.quote_creative_job(%s, 'music', %s, %s::jsonb)", [ORG, LYRIA, json.dumps(SONG)]).fetchone()[0]
        assert float(q["credits"]) == PRICE
        c.rollback()


def test_rollback_refuses_while_a_track_holds_then_restores(db):
    jid = create(db, "music", LYRIA, SONG, key("rb"), PRICE)["job"]["id"]
    try:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            st, msg = raised(lambda: c.execute(strip_tx(sec_db.ROLLBACK_0274)))
            assert st == "P0001" and "these music jobs hold credits" in msg and jid in msg, (st, msg)
            c.rollback()
    finally:
        claim(db, "m274-w6", jid)
        finish(db, "m274-w6", jid, False)
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(strip_tx(sec_db.ROLLBACK_0274))
        assert sec_db.cut_md5(c, CP) == sec_db.CREATIVE_PRICE_CUT_0265
        assert sec_db.cut_md5(c, CCJ) == sec_db.CREATE_CREATIVE_JOB_CUT_0231
        # Byte for byte 0265's and 0231's own bodies (and the four others' below).
        assert c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = to_regprocedure(%s)",
                         [CP]).fetchone()[0] == sec_db.CREATIVE_PRICE_0265
        for sig, (was, _now) in sec_db.BODIES_0274.items():
            assert sec_db.cut_md5(c, sig) == was, sig
        assert c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = to_regprocedure(%s)",
                         [CCJ]).fetchone()[0] == "88c83aa87050731c96ce8a0a5bb28b0a"
        assert c.execute("select count(*) from public.credit_prices where unit = %s", [UNIT]).fetchone()[0] == 0
        assert c.execute("select entitlement from public.model_registry where id = %s", [LYRIA]).fetchall() == [("models_audio:premium",)]
        c.execute(strip_tx(sec_db.ROLLBACK_0274))                      # twice: harmless
        c.execute(sec_db.MIGRATION_0274.read_text(encoding="utf-8"))  # and back
        assert sec_db.has_0274(c)
        c.rollback()


def test_replay_is_a_no_op_and_a_drifted_body_is_refused(db):
    mig = sec_db.MIGRATION_0274.read_text(encoding="utf-8")
    with psycopg.connect(db.dsn, autocommit=False) as c:
        src = c.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [CP]).fetchone()[0]
        c.execute(mig)
        assert c.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [CP]).fetchone()[0] == src
        c.rollback()
    for sig, word in ((CP, "creative_price"), (CCJ, "create_creative_job"),
                      *((s, s.split("(")[0].split(".")[1]) for s in sec_db.BODIES_0274)):
        with psycopg.connect(db.dsn, autocommit=False) as c:
            body = c.execute("select pg_get_functiondef(to_regprocedure(%s))", [sig]).fetchone()[0]
            c.execute(body.replace("begin\n", "begin\n  perform 1;\n", 1))
            st, msg = raised(lambda: c.execute(mig))
            assert st == "P0001" and f"0274 found a {word}()" in msg, (st, msg)
            c.rollback()
    # Without 0267 (sellable_models raising 22023 for music) the file refuses, naming 0267.
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("update public.model_registry set availability = 'hidden' where 'music' = any (capabilities)")
        c.execute(strip_tx(sec_db.ROLLBACK_0267))
        st, msg = raised(lambda: c.execute(mig))
        assert st == "P0001" and "0274 needs 0267" in msg, (st, msg)
        c.rollback()


def test_the_lab_chain_takes_0274_off_with_0228_and_0231(db):
    for name in ("ON_0156", "ON_0139", "ON_0124"):
        seq = list(getattr(sec_db, name))
        i = seq.index(sec_db.MIGRATION_0274.name)
        assert seq.index("0228_music_per_request_price.sql") < seq.index("0265_preview_price_by_image_size.sql") < i, name
        if "0231_cancel_audit.sql" in seq:
            assert seq.index("0231_cancel_audit.sql") < i and seq.index("0267_music_in_job_path_lists.sql") < i, name
    with psycopg.connect(db.dsn, autocommit=False) as c:
        # rollback_0228_body (and so rollback_0224_body) starts with 0274's rollback where it is on: run as text, as tests do. (0228's
        # own rollback then refuses here, where a synced row names music: that refusal is 0228's, unchanged.)
        c.execute(sec_db.rollback_0274_if_on())
        assert not sec_db.has_0274(c) and sec_db.has_0265(c)
        c.execute(sec_db.rollback_0274_if_on())                       # where 0274 is off: nothing
        sec_db.put_back_0228(c)
        assert sec_db.has_0274(c)                                     # 0274 back on 0265's body
        sec_db.take_off_0231(c)
        assert not sec_db.has_0274(c) and not sec_db.has_0231(c)
        sec_db.put_back_0231(c)
        assert sec_db.has_0231(c) and sec_db.has_0274(c)
        c.rollback()


def test_the_files_carry_no_backslash():
    for f in (sec_db.MIGRATION_0274, sec_db.ROLLBACK_0274):
        assert "\\" not in f.read_text(encoding="utf-8"), f.name
    assert re.search(r"@@0274_BACKSLASH@@", sec_db.MIGRATION_0274.read_text(encoding="utf-8"))
