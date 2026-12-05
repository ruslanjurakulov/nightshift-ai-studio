"""Breach, second round on migration 0274: the readers and the workflow check it now replaces (notify_creative_job_ended,
operator_margin_report, workflow_quote_steps, start_workflow_run), attacked as a normal member, another organization's member and
the worker. Every target held; each test pins what would break, by name.

  the peak a run needs follows the step order (a picture before or after a track, a track between two)     test_r2_needs_follows_*
    and a run started with exactly that peak finishes every step without waiting on credits
  a step charged less than its price never makes a later track short                                        test_r2_a_step_charged_*
  a failed track whose hold a sweep had already released says 30 came back, once, and the margin report     test_r2_swept_hold_*
    counts that release once (one release row per reservation; no other writer of release rows)
  a completed track's 6 released by the capture are not counted as a released job                          test_r2_completed_track_*
  a non-music failure still says credits_returned = its quote (= its hold), as 0064 did                      test_r2_non_music_*
  another organization's member cannot quote or start a workflow (no `needs`/`available` leak); a member     test_r2_tenant_*
    cannot read the margin report

Lab only: the scratch database of test_sec_music_price_0274.py's `db` fixture (every migration, 0274 on). Nothing calls a provider.
"""
from __future__ import annotations

import json
import uuid

import pytest

from test_sec_breach_music_price_0274 import drain, new_org
from test_sec_music_price_0274 import (  # noqa: F401  (db is the fixture)
    HOLD, LYRIA, PRICE, SONG, U_OWN, account, claim, create, db, finish, key, raised, sign,
)

IMG_LOW = {"capability": "t2i", "model": "lab-img-low", "params": {"prompt": "a red kite"}}     # 5 a picture, raised to 30
IMG_HIGH = {"capability": "t2i", "model": "lab-img-high", "params": {"prompt": "a red kite"}}   # 40 a picture
TRACK = {"capability": "music", "model": LYRIA, "params": SONG}                                 # quoted 24, held 30


def _workflow(db, org, uid, steps, name):
    wf = db.act("authenticated", uid, "select public.save_workflow(%s::uuid, null, %s, '[]'::jsonb, %s::jsonb)",
                [org, name, json.dumps(steps)])[0][0]
    q = db.act("authenticated", uid, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]])[0][0]
    return wf, q


def _start(db, uid, wf, total, run=None):
    run = run or str(uuid.uuid4())
    db.act("authenticated", uid, "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, '{}'::jsonb, %s::numeric)",
           [run, wf["id"], wf["version"], total], headers={"x-nightshift-geo": sign("UZ", uid)})
    return run


def _drive(db, uid, run, charges=None):
    """The worker makes each step as it starts (charging its quote, or charges[i]); the member's page advances the run."""
    charges = charges or {}
    geo = {"x-nightshift-geo": sign("UZ", uid)}
    for _ in range(8):
        steps = db.su("select step_index, status, job_id::text, error_code from public.workflow_run_steps where run_id = %s "
                      "order by 1", [run])
        running = [s for s in steps if s[1] == "running"]
        if not running:
            break
        i, _st, jid, _err = running[0]
        claim(db, f"w-r2-{i}", jid)
        finish(db, f"w-r2-{i}", jid, True, charges.get(i))
        db.act("authenticated", uid, "select public.advance_workflow_run(%s::uuid)", [run], headers=geo)
    return (db.su("select status from public.workflow_runs where id = %s", [run])[0][0],
            db.su("select step_index, status, error_code from public.workflow_run_steps where run_id = %s order by 1", [run]))


# total, the peak (`needs`, None where it is the total)
ORDERS = {
    "picture_then_track": ([IMG_HIGH, TRACK], 64.0, 70.0),
    "track_then_picture": ([TRACK, IMG_HIGH], 64.0, None),
    "track_picture_track": ([TRACK, IMG_LOW, TRACK], 78.0, 84.0),
}


@pytest.mark.parametrize("order", list(ORDERS))
def test_r2_needs_follows_the_step_order_and_a_run_started_at_the_peak_finishes(db, order):
    steps, total, needs = ORDERS[order]
    peak = needs or total
    drain(db)
    org, uid = new_org(db, int(peak - 1), f"r2short{order[:5].replace('_', 'x')}")
    wf, q = _workflow(db, org, uid, steps, order)
    assert float(q["total"]) == total and (float(q["needs"]) if "needs" in q else None) == needs, q
    st, msg = raised(lambda: _start(db, uid, wf, total))
    assert st == "NS402" and f"needed={int(peak)}" in msg, (st, msg)
    assert account(db, org) == (peak - 1, 0.0)

    org, uid = new_org(db, int(peak), f"r2peak{order[:5].replace('_', 'x')}")
    wf, q = _workflow(db, org, uid, steps, order)
    run = _start(db, uid, wf, total)
    status, done = _drive(db, uid, run)
    assert status == "completed" and all(s[1] == "completed" for s in done), done
    assert account(db, org) == (peak - total, 0.0)
    drain(db)


def test_r2_a_step_charged_less_than_its_price_never_makes_a_later_track_short(db):
    drain(db)
    org, uid = new_org(db, int(PRICE + HOLD), "r2less")
    wf, q = _workflow(db, org, uid, [TRACK, TRACK], "less")
    run = _start(db, uid, wf, q["total"])
    status, done = _drive(db, uid, run, charges={0: 10})
    assert status == "completed", done
    assert account(db, org) == (PRICE + HOLD - 10 - PRICE, 0.0)


def _failed_music_releases(db):
    """What really went back for every failed music job: each reservation's amount less what it captured."""
    return db.su("select coalesce(sum(r.amount - coalesce(r.captured, 0)), 0)::float from public.creative_jobs j "
                 "join public.credit_reservations r on r.job_id = j.credit_ref "
                 "where j.capability = 'music' and j.payer = 'credits' and j.status in ('failed', 'cancelled', 'expired')")[0][0]


def test_r2_swept_hold_is_reported_once_by_the_notification_and_the_margin_report(db):
    drain(db)
    org, uid = new_org(db, 100, "r2swept")
    jid = create(db, "music", LYRIA, SONG, key("r2swept"), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-r2swept", jid)
    # The sweep returns a hold that never started (the runner died before start_credit_reservation) while the job still runs.
    db.su("select public.expire_credit_reservations(%s, interval '0 seconds', interval '0 seconds')", [org])
    assert account(db, org) == (100.0, 0.0)
    finish(db, "w-r2swept", jid, False)   # creative_end_locked: release returns 0, nothing moves twice
    assert account(db, org) == (100.0, 0.0)
    ref = db.su("select credit_ref from public.creative_jobs where id = %s", [jid])[0][0]
    rows = db.su("select amount::float from public.credit_transactions where job_id = %s and kind = 'release'", [ref])
    assert rows == [(HOLD,)], rows
    data = db.su("select data from public.notifications where kind = 'creative_job_failed' and ref = %s", [jid])
    assert data and float(data[0][0]["credits_returned"]) == HOLD, data
    rep = db.act("authenticated", U_OWN, "select coalesce(sum(credits_released), 0)::float from public.operator_margin_report(null, null) "
                 "where capability = 'music'")[0][0]
    assert rep == _failed_music_releases(db), rep


def test_r2_completed_track_release_is_not_counted_as_a_released_job(db):
    drain(db)
    before = db.act("authenticated", U_OWN, "select coalesce(sum(credits_released), 0)::float, coalesce(sum(credits_sold), 0)::float "
                    "from public.operator_margin_report(null, null) where capability = 'music'")[0]
    org, uid = new_org(db, 100, "r2done")
    jid = create(db, "music", LYRIA, SONG, key("r2done"), PRICE, uid=uid, org=org)["job"]["id"]
    claim(db, "w-r2done", jid)
    finish(db, "w-r2done", jid, True)
    after = db.act("authenticated", U_OWN, "select coalesce(sum(credits_released), 0)::float, coalesce(sum(credits_sold), 0)::float "
                   "from public.operator_margin_report(null, null) where capability = 'music'")[0]
    assert (after[0] - before[0], after[1] - before[1]) == (0.0, PRICE), (before, after)
    data = db.su("select data from public.notifications where kind = 'creative_job_completed' and ref = %s", [jid])
    assert data and float(data[0][0]["credits_charged"]) == PRICE, data


def test_r2_non_music_failure_still_names_its_quote_as_returned(db):
    drain(db)
    org, uid = new_org(db, 100, "r2img")
    q = db.act("authenticated", uid, "select public.quote_creative_job(%s, 't2i', 'lab-img-low', %s::jsonb)",
               [org, json.dumps(IMG_LOW["params"])])[0][0]
    assert "hold" not in q and float(q["credits"]) == 30.0, q
    jid = create(db, "t2i", "lab-img-low", IMG_LOW["params"], key("r2img"), q["credits"], uid=uid, org=org)["job"]["id"]
    claim(db, "w-r2img", jid)
    finish(db, "w-r2img", jid, False)
    data = db.su("select data from public.notifications where kind = 'creative_job_failed' and ref = %s", [jid])
    quoted = db.su("select quoted_credits::float from public.creative_jobs where id = %s", [jid])[0][0]
    assert data and float(data[0][0]["credits_returned"]) == quoted == 30.0, data


def test_r2_tenant_another_org_cannot_quote_or_start_a_workflow_and_a_member_cannot_read_margins(db):
    drain(db)
    org_a, uid_a = new_org(db, 100, "r2tena")
    _org_b, uid_b = new_org(db, 100, "r2tenb")
    wf, q = _workflow(db, org_a, uid_a, [TRACK, TRACK], "tenant")
    assert "needs" in q
    st, _ = raised(lambda: db.act("authenticated", uid_b, "select public.quote_workflow(%s, '{}'::jsonb)", [wf["id"]]))
    assert st == "P0002"
    st, _ = raised(lambda: _start(db, uid_b, wf, q["total"]))
    assert st == "P0002"
    assert account(db, org_a) == (100.0, 0.0)
    st, _ = raised(lambda: db.act("authenticated", uid_a, "select * from public.operator_margin_report(null, null)"))
    assert st == "42501"
    for fn in ("public.workflow_quote_steps(public.workflows, jsonb)", "public.notify_creative_job_ended()"):
        assert db.su("select has_function_privilege('authenticated', %s, 'EXECUTE')", [fn])[0][0] is False, fn
    # Org B's member sees none of org A's holds (what credits_returned is read from).
    seen = db.act("authenticated", uid_b, "select count(*) from public.credit_reservations where org_id = %s", [org_a])
    assert seen == [(0,)], seen
