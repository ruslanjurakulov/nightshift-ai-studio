"""Breach on migration 0274 (music exempt from job_minimum: Lyria 3.5 quoted 24, held greatest(24, job_minimum) = 30, captured 24,
6 released). An attacker with a normal member's session, at the edge of the balance, racing, and forging every client input.

Held (each pinned so that a later change that breaks it fails here by name):
  two or more creates at the edge of the balance (exactly 30, 29, 24) hold at most once, never negative  test_edge_of_balance_*
  the same idempotency key raced holds once                                                             test_same_key_raced_*
  finish twice / cancel after finish / finish after fail move no credit twice                           test_settles_once
  p_params / p_max_credits / a routed mode cannot lower the hold or raise the charge                    test_client_inputs_*
  a non-music capability on a model that also lists music keeps job_minimum                             test_non_music_*
  Lyria (entitlement now NULL) stays off the API and connected apps                                    test_lyria_stays_web_only
  a dated price row is not org-specific; a dated row in force is the sale price for every org           test_dated_price_*

Fixed by 0274 (each was a strict xfail; the test now pins the fix):
  BR-S6P-01  a failed track's notification said "credits returned: 24" while 30 were released: it names the reservation  test_br_s6p_01_*
  BR-S6P-02  operator_margin_report counted a failed track's released credits as 24: it sums the release rows           test_br_s6p_02_*
  BR-S6P-03  start_workflow_run accepted a music step with 24..29 available: it compares available with the run's peak
             hold (workflow_quote_steps' needs) and refuses NS402 before step 1 is held                                 test_br_s6p_03_*
  BR-S6P-04  the rollback's "refuses while a music job holds credits" was check-then-act: it now locks credit_accounts and
             credit_reservations in SHARE mode first, so a create in flight makes it wait and give up (lock_timeout),
             changing nothing                                                                                          test_br_s6p_04_*

Lab only: a scratch database built by sec_db (every migration), the fixture of test_sec_music_price_0274.py. Nothing calls a provider.
"""
from __future__ import annotations

import json
import threading
import uuid

import psycopg
import pytest

import sec_db
from test_sec_music_price_0274 import (  # noqa: F401  (db is the fixture)
    HOLD, LYRIA, ORG, PRICE, SONG, U_A, U_OWN, UNIT, account, as_role, claim, create, db, finish, hold_of, job, key, raised, sign,
    strip_tx,
)

ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0274_music_price_exempt_from_minimum.sql"
MIGRATION = sec_db.REPO / "supabase" / "migrations" / "0274_music_price_exempt_from_minimum.sql"
CREATE = "select public.create_creative_job(%s, %s, %s, %s::jsonb, %s, %s, %s::numeric)"


def new_org(db, credits, tag):
    org = str(uuid.uuid4())
    uid = str(uuid.uuid4())
    db.su("insert into auth.users (id, email) values (%s, %s)", [uid, f"{tag}@x.io"])
    db.su("insert into public.organizations (id, name, slug) values (%s, %s, %s)", [org, tag, f"org-br274-{tag}-{org[:6]}"])
    db.su("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, %s, 'owner')", [org, uid, f"{tag}@x.io"])
    if credits:
        db.su("select public.grant_credits(%s, %s, 'test')", [org, credits])
    db.act("authenticated", uid, "select public.record_adult_attestation(true, %s, 'email_signup')", ["2026-11-20"])
    return org, uid


def race(db, org, uid, keys, mode="exact", max_credits=PRICE):
    """Each key in its own connection, all released at once by a barrier, each committing. Returns (ok jobs, sqlstates)."""
    bar = threading.Barrier(len(keys))
    out, errs = [], []

    def one(k):
        try:
            with psycopg.connect(db.dsn, autocommit=False) as c:
                as_role(c, "authenticated", uid, {"x-nightshift-geo": sign("UZ", uid)})
                bar.wait(10)
                r = c.execute(CREATE, [org, "music", LYRIA, json.dumps(SONG), mode, k, max_credits]).fetchone()[0]
                c.commit()
                out.append(r)
        except psycopg.Error as e:
            errs.append(e.sqlstate)

    ts = [threading.Thread(target=one, args=(k,)) for k in keys]
    [t.start() for t in ts]
    [t.join(30) for t in ts]
    return out, errs


def drain(db):
    """End every job still queued or running (the races leave some), so the worker's claim picks the job a test made and the
    rollback's open-hold check sees only the race's job."""
    db.su("select public.creative_end_locked(id, 'cancelled', 'lab', 'lab') from public.creative_jobs "
          "where status not in ('completed', 'failed', 'cancelled', 'expired')")


def reservations(db, org):
    return db.su("select amount::float, status from public.credit_reservations where org_id = %s order by created_at", [org])


# ── races at the edge of the balance ────────────────────────────────────────

@pytest.mark.parametrize("have,ok", [(30, 1), (59, 1), (60, 2), (29, 0), (24, 0)])
def test_edge_of_balance_concurrent_creates_hold_at_most_what_is_there(db, have, ok):
    org, uid = new_org(db, have, f"edge{have}")
    out, errs = race(db, org, uid, [key(f"edge{have}-{i}") for i in range(4)])
    assert len(out) == ok and all(e == "NS402" for e in errs), (out, errs)
    bal, res = account(db, org)
    assert (bal, res) == (float(have), HOLD * ok)
    assert bal - res >= 0
    assert reservations(db, org) == [(HOLD, "open")] * ok
    for r in out:
        assert r["job"]["quoted_credits"] == PRICE
    drain(db)
    assert account(db, org) == (float(have), 0.0)


def test_same_key_raced_holds_once(db):
    org, uid = new_org(db, 100, "samekey")
    k = key("same")
    out, errs = race(db, org, uid, [k] * 5)
    assert errs == [] and len(out) == 5, (out, errs)
    assert len({r["job"]["id"] for r in out}) == 1 and sum(not r["replay"] for r in out) == 1
    assert account(db, org) == (100.0, HOLD) and reservations(db, org) == [(HOLD, "open")]
    drain(db)


# ── settling ────────────────────────────────────────────────────────────────

def test_settles_once(db):
    drain(db)
    org, uid = new_org(db, 100, "settle")
    j1 = create(db, "music", LYRIA, SONG, key("s1"), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-br1", j1)
    finish(db, "w-br1", j1, True)
    after = account(db, org)
    assert after == (100.0 - PRICE, 0.0)
    finish(db, "w-br1", j1, True)                      # a second finish is answered with the row
    finish(db, "w-br1", j1, False)                     # a late failure for a completed job
    try:                                               # a cancel of a completed job (refused or answered, never a release)
        db.act("authenticated", uid, "select public.cancel_creative_job(%s)", [j1])
    except psycopg.Error:
        pass
    assert account(db, org) == after and hold_of(db, j1) == [(HOLD, "captured", PRICE)]
    # A failed track: everything back once; a late success charges nothing.
    j2 = create(db, "music", LYRIA, SONG, key("s2"), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-br2", j2)
    finish(db, "w-br2", j2, False)
    finish(db, "w-br2", j2, True)
    assert account(db, org) == after and job(db, j2)[1:] == (0.0, "failed")
    # A cancelled track: everything back once.
    j3 = create(db, "music", LYRIA, SONG, key("s3"), PRICE, uid=uid, org=org)["job"]["id"]
    db.act("authenticated", uid, "select public.cancel_creative_job(%s)", [j3])
    try:
        db.act("authenticated", uid, "select public.cancel_creative_job(%s)", [j3])
    except psycopg.Error:
        pass
    assert account(db, org) == after
    assert db.su("select coalesce(sum(amount), 0)::float from public.credit_transactions where org_id = %s and kind = 'release'",
                 [org])[0][0] == (HOLD - PRICE) + HOLD + HOLD


# ── forging the hold ────────────────────────────────────────────────────────

def test_client_inputs_cannot_lower_the_hold_or_raise_the_charge(db):
    drain(db)
    org, uid = new_org(db, 1000, "forge")
    # A `hold`/`credits`/`minimum` in the params is not read by the pricing (refused, or ignored by it).
    for extra in ({"hold": 1}, {"credits": 1}, {"minimum": 0}, {"quantity": 0.01}):
        try:
            r = create(db, "music", LYRIA, {**SONG, **extra}, key("fp"), PRICE, uid=uid, org=org)
        except psycopg.Error:
            continue
        jid = r["job"]["id"]
        assert hold_of(db, jid)[0][0] == HOLD and job(db, jid)[0] == PRICE, extra
    # The ceiling refuses a lower price, never lowers the hold; a higher one is not charged.
    assert raised(lambda: create(db, "music", LYRIA, SONG, key("fm"), PRICE - 1, uid=uid, org=org))[0] == "NS409"
    r = create(db, "music", LYRIA, SONG, key("fh"), 1000, uid=uid, org=org)
    assert hold_of(db, r["job"]["id"])[0][0] == HOLD and r["job"]["quoted_credits"] == PRICE
    # A routed mode: priced and held exactly as exact.
    for md in ("cheap", "auto"):
        try:
            got = db.act("authenticated", uid, CREATE, [org, "music", LYRIA, json.dumps(SONG), md, key("fr"), PRICE],
                         headers={"x-nightshift-geo": sign("UZ", uid)})[0][0]
        except psycopg.Error:
            continue
        assert hold_of(db, got["job"]["id"])[0][0] == HOLD and got["job"]["quoted_credits"] == PRICE
    # Every hold this org has is at least job_minimum, and no quoted_credits is above the price.
    assert all(a >= HOLD for a, _ in reservations(db, org))
    assert db.su("select max(quoted_credits)::float from public.creative_jobs where org_id = %s", [org])[0][0] == PRICE
    # The worker cannot capture more than the price.
    drain(db)
    jid = create(db, "music", LYRIA, SONG, key("fw"), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-brf", jid)
    assert raised(lambda: finish(db, "w-brf", jid, True, charge=PRICE + 1))[0] == "22023"
    drain(db)


def test_non_music_capability_on_a_model_that_also_lists_music_keeps_the_minimum(db):
    # The registry's guard takes an edited row off sale (hidden, unverified); the owner's steps put it back, as for a real row.
    db.su("update public.model_registry set capabilities = array['t2i', 'music'] where id = 'lab-img-low'")
    db.su("select public.record_model_probe('lab-img-low', 'image.lab', 'lab-lab-img-low', 't2i', true, null, null, 10, 100, 'security-lab')")
    db.su("update public.model_registry set availability = 'beta' where id = 'lab-img-low'")
    drain(db)
    try:
        org, uid = new_org(db, 100, "dual")
        r = create(db, "t2i", "lab-img-low", {"prompt": "a red kite"}, key("dual"), 1000, uid=uid, org=org)
        assert r["job"]["quoted_credits"] == 30 and hold_of(db, r["job"]["id"])[0][0] == 30
        q = db.act("authenticated", uid, "select public.quote_creative_job(%s, 't2i', 'lab-img-low', %s::jsonb)",
                   [org, json.dumps({"prompt": "a red kite"})])[0][0]
        assert "hold" not in json.dumps(q) or q.get("hold") is None
        # The music exemption is the capability's, and that model cannot be sold as music without a music price shape.
        assert raised(lambda: create(db, "music", "lab-img-low", SONG, key("dualm"), 1000, uid=uid, org=org))[0] == "NS400"
    finally:
        db.su("update public.model_registry set capabilities = array['t2i'] where id = 'lab-img-low'")
        db.su("select public.record_model_probe('lab-img-low', 'image.lab', 'lab-lab-img-low', 't2i', true, null, null, 10, 100, 'security-lab')")
        db.su("update public.model_registry set availability = 'beta' where id = 'lab-img-low'")
        drain(db)


def test_lyria_stays_web_only(db):
    rows = lambda s: db.act("authenticated", U_A, "select id from public.sellable_models('music', %s)", [s])  # noqa: E731
    assert (LYRIA,) in rows("web")
    assert rows("api") == [] and rows("mcp") == []
    caps = db.su("select public.oauth_creative_capabilities()")[0][0]
    assert "music" not in json.dumps(caps)


def test_dated_price_row_has_no_org_and_no_client_writes(db):
    cols = {r[0] for r in db.su("select column_name from information_schema.columns where table_schema = 'public' "
                                "and table_name = 'credit_price_schedule'")}
    assert "org_id" not in cols
    for role in ("anon", "authenticated"):
        assert db.su("select has_table_privilege(%s, 'public.credit_price_schedule', 'INSERT')", [role])[0][0] is False
    # A member cannot write the price list either (RLS: platform admin only; the update sees no row).
    assert db.act("authenticated", U_A, "update public.credit_prices set credits_per_unit = 1 where unit = %s returning 1", [UNIT]) == []
    assert db.su("select credits_per_unit::float from public.credit_prices where unit = %s", [UNIT]) in ([(8.0,)],)


# ── open findings ───────────────────────────────────────────────────────────

def _failed_track(db, tag):
    drain(db)
    org, uid = new_org(db, 100, tag)
    jid = create(db, "music", LYRIA, SONG, key(tag), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-" + tag, jid)
    finish(db, "w-" + tag, jid, False)
    assert account(db, org) == (100.0, 0.0)
    return org, uid, jid


def test_br_s6p_01_failed_track_notification_names_what_was_released(db):
    org, uid, jid = _failed_track(db, "br01")
    data = db.su("select data from public.notifications where kind = 'creative_job_failed' and ref = %s", [jid])
    assert data, "no notification"
    released = db.su("select coalesce(sum(amount), 0)::float from public.credit_transactions where org_id = %s and kind = 'release'",
                     [org])[0][0]
    assert released == HOLD
    assert float(data[0][0]["credits_returned"]) == released


def test_br_s6p_02_margin_report_counts_the_released_hold(db):
    org, _uid, _jid = _failed_track(db, "br02")
    rows = db.act("authenticated", U_OWN, "select credits_released::float from public.operator_margin_report(null, null) "
                  "where capability = 'music' and model = %s", [LYRIA])
    released = db.su("select coalesce(sum(amount), 0)::float from public.credit_transactions t join public.creative_jobs j "
                     "on j.credit_ref = t.job_id where j.capability = 'music' and j.status in ('failed', 'cancelled', 'expired') "
                     "and t.kind = 'release'")[0][0]
    assert rows and sum(r[0] for r in rows) == released


def test_br_s6p_03_a_workflow_with_a_track_is_refused_up_front_when_the_hold_cannot_be_taken(db):
    drain(db)
    org, uid = new_org(db, 50, "br03")
    geo = {"x-nightshift-geo": sign("UZ", uid)}
    steps = [{"capability": "music", "model": LYRIA, "params": SONG}, {"capability": "music", "model": LYRIA, "params": SONG}]
    wf = db.act("authenticated", uid, "select public.save_workflow(%s::uuid, null, 'two songs', '[]'::jsonb, %s::jsonb)",
                [org, json.dumps(steps)])[0][0]
    q = db.act("authenticated", uid, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    assert q["priced"] is True and float(q["total"]) == 2 * PRICE
    run = str(uuid.uuid4())
    try:
        db.act("authenticated", uid, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, %s::numeric)",
               [run, wf["id"], wf["version"], 2 * PRICE], headers=geo)
    except psycopg.Error as e:
        assert e.sqlstate == "NS402", e   # the fix: refused before anything runs, naming the shortfall
        return
    # Accepted with 50 for two tracks. Step 1 holds 30 and is charged 24, leaving 26: step 2 can never hold its 30.
    db.act("authenticated", uid, "select public.advance_workflow_run(%s::uuid)", [run], headers=geo)
    j1 = db.su("select job_id::text from public.workflow_run_steps where run_id = %s and step_index = 0", [run])[0][0]
    assert j1, "step 1 was not created"
    claim(db, "w-br03", j1)
    finish(db, "w-br03", j1, True)
    db.act("authenticated", uid, "select public.advance_workflow_run(%s::uuid)", [run], headers=geo)
    st = db.su("select step_index, status, job_id is not null from public.workflow_run_steps where run_id = %s order by 1", [run])
    rs = db.su("select status from public.workflow_runs where id = %s", [run])
    assert account(db, org) == (26.0, 0.0)
    pytest.fail(f"a run that could never hold its second track was started: run={rs} steps={st}")


class _Race:
    jid = None
    org = None
    rolled_back = False


def test_br_s6p_04_rollback_refuses_while_a_track_is_being_created(db):
    drain(db)
    org, uid = new_org(db, 100, "br04")
    _Race.org = org
    a = psycopg.connect(db.dsn, autocommit=False)
    b = psycopg.connect(db.dsn, autocommit=False)
    try:
        as_role(a, "authenticated", uid, {"x-nightshift-geo": sign("UZ", uid)})
        _Race.jid = a.execute(CREATE, [org, "music", LYRIA, json.dumps(SONG), "exact", key("br04"), PRICE]).fetchone()[0]["job"]["id"]
        # The owner pastes the rollback while that create has not committed yet: it waits on the create's locks and gives up at
        # lock_timeout, changing nothing (the fix); before it, it committed and the create's 0274-shaped hold committed after it.
        b.execute("set lock_timeout = '5s'")
        try:
            b.execute(strip_tx(ROLLBACK))
            b.commit()
            _Race.rolled_back = True
        except psycopg.errors.LockNotAvailable:
            b.rollback()
        a.commit()
    finally:
        a.close()
        b.close()
    assert not _Race.rolled_back, "the rollback committed while a track was being created"
    with psycopg.connect(db.dsn) as c0:
        assert sec_db.has_0274(c0), "the refused rollback changed something"
    # The create went through under 0274 (the file is still on): its hold of 30 settles at 24 like any other track.
    assert hold_of(db, _Race.jid)[0][:2] == (HOLD, "open")
    claim(db, "w-br04", _Race.jid)
    finish(db, "w-br04", _Race.jid, True)
    assert account(db, org) == (100.0 - PRICE, 0.0) and hold_of(db, _Race.jid) == [(HOLD, "captured", PRICE)]


def test_after_the_race_the_track_still_settles_at_24(db):
    """Whatever BR-S6P-04's rollback did, a track created under 0274 settles on its own quoted_credits: 24 captured, 6 released."""
    try:
        if _Race.jid is None:
            pytest.skip("the race did not run")
        if not _Race.rolled_back:
            pytest.skip("the rollback refused (BR-S6P-04 fixed): nothing to settle")
        assert hold_of(db, _Race.jid)[0][:2] == (HOLD, "open")
        claim(db, "w-br04", _Race.jid)
        finish(db, "w-br04", _Race.jid, True)
        assert account(db, _Race.org) == (100.0 - PRICE, 0.0)
        assert hold_of(db, _Race.jid) == [(HOLD, "captured", PRICE)]
    finally:
        # Put 0274 back for anything that runs after (the module's database is its own).
        if _Race.rolled_back:
            with psycopg.connect(db.dsn, autocommit=False) as c:
                c.execute(strip_tx(MIGRATION))
                c.commit()


@pytest.mark.parametrize("have,starts", [(53, False), (54, True)])
def test_a_workflow_needs_the_earlier_prices_plus_the_largest_hold_not_the_sum_of_holds(db, have, starts):
    """Steps are held one at a time, each after the earlier ones were charged: two tracks need 24 + 30 = 54 at the peak, not 60
    (refusing 54 would be a wrong number, CLAUDE.md #5) and not 48 (BR-S6P-03). The quote names that figure as `needs`."""
    drain(db)
    org, uid = new_org(db, have, f"wfneeds{have}")
    geo = {"x-nightshift-geo": sign("UZ", uid)}
    steps = [{"capability": "music", "model": LYRIA, "params": SONG}, {"capability": "music", "model": LYRIA, "params": SONG}]
    wf = db.act("authenticated", uid, "select public.save_workflow(%s::uuid, null, 'two songs', '[]'::jsonb, %s::jsonb)",
                [org, json.dumps(steps)])[0][0]
    q = db.act("authenticated", uid, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    assert (float(q["total"]), float(q["needs"])) == (2 * PRICE, PRICE + HOLD), q
    assert [float(s["hold"]) for s in q["steps"]] == [HOLD, HOLD], q
    run = str(uuid.uuid4())
    call = lambda: db.act("authenticated", uid, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, "  # noqa: E731
                          "%s::numeric)", [run, wf["id"], wf["version"], 2 * PRICE], headers=geo)
    if starts:
        call()
        assert db.su("select count(*) from public.workflow_runs where id = %s", [run])[0][0] == 1
    else:
        st, msg = raised(call)
        assert st == "NS402" and "needed=54" in msg, (st, msg)
        assert account(db, org) == (float(have), 0.0)
    drain(db)


def test_a_workflow_without_music_names_no_needs(db):
    org, uid = new_org(db, 100, "wfnomusic")
    steps = [{"capability": "t2i", "model": "lab-img-low", "params": {"prompt": "a red kite"}}] * 2
    wf = db.act("authenticated", uid, "select public.save_workflow(%s::uuid, null, 'two pictures', '[]'::jsonb, %s::jsonb)",
                [org, json.dumps(steps)])[0][0]
    q = db.act("authenticated", uid, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    assert q["priced"] is True and "needs" not in q and all("hold" not in s for s in q["steps"]), q


def test_the_rollback_refuses_while_a_running_workflow_has_a_music_step_to_come(db):
    """Lens (re-review): a run started under 0274 (its total and peak hold are 0274's) with a music step still pending would, after the
    rollback, meet a 30-credit quote for a step it confirmed at 24 and stop half paid for. The rollback names the run and changes
    nothing; once the run ends it goes through."""
    drain(db)
    org, uid = new_org(db, 200, "rbwf")
    geo = {"x-nightshift-geo": sign("UZ", uid)}
    steps = [{"capability": "t2i", "model": "lab-img-low", "params": {"prompt": "a red kite"}},
             {"capability": "music", "model": LYRIA, "params": SONG}]
    wf = db.act("authenticated", uid, "select public.save_workflow(%s::uuid, null, 'picture then song', '[]'::jsonb, %s::jsonb)",
                [org, json.dumps(steps)])[0][0]
    q = db.act("authenticated", uid, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    run = str(uuid.uuid4())
    db.act("authenticated", uid, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, %s::numeric)",
           [run, wf["id"], wf["version"], q["total"]], headers=geo)
    st = db.su("select step_index, status from public.workflow_run_steps where run_id = %s order by 1", [run])
    assert st == [(0, "running"), (1, "pending")], st
    try:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            state, msg = raised(lambda: c.execute(strip_tx(ROLLBACK)))
            assert state == "P0001" and "workflow runs have a music step still to come" in msg and run in msg, (state, msg)
            c.rollback()
        with psycopg.connect(db.dsn) as c0:
            assert sec_db.has_0274(c0), "the refused rollback changed something"
    finally:
        db.act("authenticated", uid, "select public.cancel_workflow_run(%s::uuid)", [run])
        drain(db)
    assert db.su("select status from public.workflow_runs where id = %s", [run])[0][0] != "running"
