"""Migration 0266 end to end: a film and a workflow on Google models, started with a UZ claim, run to their end through the real
calls (film_claim_segment, film_take_job for every take, a retried take, the settle; start_workflow_run, then advance_workflow_run ->
workflow_advance_locked for every step, until the run completes), with no claim after the start. And a start the gate would refuse
later is refused before anything is spent: the account, the holds, the ledger and every row are compared before and after.

test_sec_geo_claim_carry_0266.py pins each rule on its own (one take, one step, the carry rule on a synthetic row). What it does not
show, and this file does:
  a whole film on Google models settles, a retried take included          test_a_uz_film_makes_every_take_*
  a whole workflow on Google models completes through the real advance     test_a_uz_workflow_completes_*
  a step that waited for credits still carries the country at its retry    test_a_uz_workflow_step_that_waited_*
  a refused start leaves no job, hold, ledger line, take, step or mark     test_a_refused_*_spends_nothing
  a refused start does not burn its quote: the same quote starts with UZ   test_a_refused_film_start_*_same_quote_*
  the record goes 30 days after the film settled / the run completed       (inside the two end-to-end tests)

Before 0266 the two end-to-end tests fail at the first take or step made without a visitor (NS400 country_unverified), and the
refusal tests fail on the hold the start took; sec_db.take_off_0266 shows it (test_*_before_0266_*).

Runs on test_sec_geo_claim_carry_0266's scratch database and helpers, imported as they are.
"""

from __future__ import annotations

import json
import time
import uuid
from decimal import Decimal

import psycopg
import pytest

import sec_db
from test_sec_geo_claim_carry_0266 import (  # noqa: F401 — the 0266 lab's fixtures and helpers, reused as they are
    G_CLIP, G_KEY, G_SETTINGS, carried, db, err, finish_job, fresh, org, run_start, sign, start, steps, take_job, workflow,
)


def marks(db):
    return db.su("select count(*) from public.creative_geo_carry_marks where txid <> 1")[0][0]


def ground(db, o):
    """Everything a start could spend or write for this organization: the account, every hold, every ledger line, and the rows."""
    one = lambda q: db.su(q, [o.org])[0][0]  # noqa: E731
    return {
        "account": db.account(o.org),
        "holds": db.holds(o.org),
        "ledger": db.su("select kind, amount from public.credit_transactions where org_id = %s order by id", [o.org]),
        "jobs": one("select count(*) from public.creative_jobs where org_id = %s"),
        "segments": one("select count(*) from public.film_segments where org_id = %s"),
        "takes": one("select count(*) from public.film_takes where org_id = %s"),
        "runs": one("select count(*) from public.workflow_runs where org_id = %s"),
        "steps": one("select count(*) from public.workflow_run_steps where org_id = %s"),
        "films": db.su("select id, status, pause_reason from public.films where org_id = %s order by id", [o.org]),
        "records": db.su("select count(*) from public.creative_geo_carry")[0][0]
        if db.su("select to_regclass('public.creative_geo_carry') is not null")[0][0] else 0,
    }


def open_holds(db, o):
    return [h for h in db.holds(o.org) if h[2] == "open"]


# ── films ───────────────────────────────────────────────────────────────────

def _scene_ids(db, fid):
    return {r[1]: str(r[0]) for r in db.su("select id, position from public.film_scenes where film_id = %s", [fid])}


def _make_with_job(db, o, tid, kind, last_frame=True):
    """What the worker does for one take: begin it, make its creative job (film_take_job, service key, no visitor and no claim),
    then hand in the result (a clip with the last frame the next scene starts from)."""
    db.begin(tid)
    job = take_job(db, tid)
    assert job["ok"] is True and job["job_id"], (kind, job)
    mime = {"keyframe": ("image", "image/png"), "narration": ("audio", "audio/mpeg")}.get(kind, ("video", "video/mp4"))
    lf = db.asset(o.org) if (kind == "clip" and last_frame) else None
    db.svc("select public.film_take_succeeded(%s::uuid, 'w-1', null, %s::uuid, %s::uuid, %s)",
           [tid, db.output(o.org, tid, *mime), lf, f"task-{tid}"])
    return job["job_id"]


def test_a_uz_film_makes_every_take_retries_one_and_settles_and_its_record_goes_30_days_after(db):
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    quoted = Decimal(str(q["total"]))
    db.claimed("UZ", o.admin)
    try:
        seg = db.start(o.admin, fid, q["quote_id"])
    finally:
        db.headers = None
    assert seg["ok"] is True, seg
    # The hold is the quote, to the credit.
    assert [h[1] for h in open_holds(db, o)] == [quoted], (db.holds(o.org), quoted)
    assert db.claim()["id"] == seg["id"]

    made = {}
    retried = None
    pos = _scene_ids(db, fid)
    first_clip_scene = pos[min(pos)]
    for _ in range(12):
        planned = [t for t in db.takes(seg["id"]) if t[4] == "planned"]
        if not planned:
            break
        t = planned[0]
        tid, kind, scene = str(t[0]), t[1], (str(t[2]) if t[2] else None)
        if kind == "clip" and scene == first_clip_scene and retried is None:
            # The vendor fails the first clip once (a transient error): the worker's retry is a new take of the same segment,
            # made later in the same run with no visitor, and it must carry the same country (still inside the deadline).
            db.begin(tid)
            first = take_job(db, tid)
            assert first["ok"] is True, first
            out = db.fail(tid, "provider_error")
            retried = out.get("retry_take_id")
            assert retried, out
            continue
        made[tid] = _make_with_job(db, o, tid, kind)
    assert retried and retried in made, (retried, made)
    assert {k for k in (t[1] for t in db.takes(seg["id"]) if t[4] == "completed")} >= {"keyframe", "clip"}
    # Every Google job this film made names the model its take was priced with, and no mark is left behind.
    models = dict(db.su("select film_take_id::text, requested_model from public.creative_jobs where film_take_id = any(%s::uuid[])",
                        [list(made)]))
    assert G_KEY in models.values() and G_CLIP in models.values(), models
    assert marks(db) == 0

    db.svc("select public.film_begin_assembly(%s, 'w-1')", [seg["id"]])
    db.svc("select public.film_record_assembly(%s, 'w-1', true, %s::uuid)",
           [seg["id"], db.asset(o.org, "video", "video/mp4", duration=18.4)])
    out = db.settle(seg["id"], "completed")
    assert out["settled"] is True and out["status"] == "settled", out
    captured = Decimal(str(out["captured_credits"]))
    # Money: captured never more than held, nothing left open, the balance moved by exactly the capture.
    assert 0 < captured <= quoted, (captured, quoted)
    assert open_holds(db, o) == []
    assert db.account(o.org) == (Decimal(1000) - captured, 0)
    assert db.film_row(fid)[0] == "ready"

    # The record: kept while the segment is fresh, gone 30 days after it settled.
    assert carried(db, seg=seg["id"]) == [("UZ", o.admin)]
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, seg=seg["id"]) == [("UZ", o.admin)]
    db.su("update public.film_segments set settled_at = now() - interval '29 days', deadline_at = now() - interval '29 days' "
          "where id = %s", [seg["id"]])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, seg=seg["id"]) == [("UZ", o.admin)]
    db.su("update public.film_segments set settled_at = now() - interval '31 days', deadline_at = now() - interval '31 days' "
          "where id = %s", [seg["id"]])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, seg=seg["id"]) == []


def test_a_uz_film_take_retried_after_the_deadline_is_refused_and_holds_nothing_more(db):
    """The retry carries the country only inside the segment's deadline (the film's money deadline): one planned after it is
    refused country_unverified, and the refusal adds no hold of its own."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = start(db, o, fid, "UZ")
    assert seg["ok"] is True and db.claim()["id"] == seg["id"]
    key = next(t for t in db.takes(seg["id"]) if t[1] == "keyframe")
    db.begin(str(key[0]))
    assert take_job(db, str(key[0]))["ok"] is True
    retry = db.fail(str(key[0]), "provider_error")["retry_take_id"]
    db.begin(retry)
    holds = db.holds(o.org)
    db.su("update public.film_segments set deadline_at = now() - interval '1 second' where id = %s", [seg["id"]])
    assert err(lambda: take_job(db, retry)) == ("NS400", "country_unverified")
    assert db.holds(o.org) == holds and marks(db) == 0


# ── workflows ───────────────────────────────────────────────────────────────

def _advance(db, who, run, country=None):
    db.claimed(country, who) if country else None
    try:
        return db.one("authenticated", who, "select public.advance_workflow_run(%s)", [run])
    finally:
        db.headers = None


def test_a_uz_workflow_completes_both_google_steps_through_the_real_advance_and_its_record_goes_30_days_after(db):
    o = org(db)
    before = db.account(o.org)
    run, out = run_start(db, o, "UZ")
    assert steps(db, run)[0][1] == "running", steps(db, run)
    finish_job(db, steps(db, run)[0][2])
    # A later advance from another member's page (the owner, no claim of the starter's): workflow_advance_locked, as the starter.
    _advance(db, o.owner, run)
    s1 = steps(db, run)[1]
    assert s1[1] == "running" and s1[2], steps(db, run)
    assert marks(db) == 0
    finish_job(db, s1[2])
    _advance(db, o.editor, run)
    r = db.su("select status, finished_at is not null, charged_credits, max_credits from public.workflow_runs where id = %s", [run])[0]
    assert r[0] == "completed" and r[1], r
    assert [s[1] for s in steps(db, run)] == ["completed", "completed"]
    # Money: captured no more than confirmed, nothing left open, the balance moved by exactly what the run charged.
    assert Decimal(r[2]) <= Decimal(r[3]) and Decimal(r[2]) > 0, r
    assert open_holds(db, o) == []
    assert db.account(o.org) == (before[0] - Decimal(r[2]), 0)
    models = [m for (m,) in db.su("select j.requested_model from public.workflow_run_steps s join public.creative_jobs j "
                                  "on j.id = s.job_id where s.run_id = %s order by s.step_index", [run])]
    assert models == [G_KEY, G_KEY]

    assert carried(db, run=run) == [("UZ", o.editor)]
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, run=run) == [("UZ", o.editor)]  # completed today: kept
    db.su("update public.workflow_runs set finished_at = now() - interval '29 days', created_at = now() - interval '29 days 1 hour' "
          "where id = %s", [run])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, run=run) == [("UZ", o.editor)]
    db.su("update public.workflow_runs set finished_at = now() - interval '31 days', created_at = now() - interval '31 days 1 hour' "
          "where id = %s", [run])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, run=run) == []


def test_a_uz_workflow_step_that_waited_for_credits_still_carries_the_country_at_its_retry(db):
    """BR-L-011: step 2 short of credits waits (pending, insufficient_credits), holding nothing; credits added, the next advance
    (still no claim) makes it with the carried country, and the mark the waiting attempt wrote went with its rollback."""
    o = org(db)
    wf, total = workflow(db, o)
    run, _ = run_start(db, o, "UZ", wf, total)
    finish_job(db, steps(db, run)[0][2])
    bal, res = db.account(o.org)
    # Everything spendable held elsewhere (a hold through the credit functions, as another job's would be).
    db.su("select public.reserve_credits(%s, 'probe-drain', %s)", [o.org, bal - res])
    holds = db.holds(o.org)
    _advance(db, o.editor, run)
    s1 = steps(db, run)[1]
    assert s1[1] == "pending" and s1[2] is None and s1[3] == "insufficient_credits", steps(db, run)
    assert db.holds(o.org) == holds and marks(db) == 0
    assert db.su("select status from public.workflow_runs where id = %s", [run])[0][0] == "running"
    db.su("select public.release_credits('probe-drain')")
    _advance(db, o.editor, run)
    s1 = steps(db, run)[1]
    assert s1[1] == "running" and s1[2] and s1[3] is None, steps(db, run)
    finish_job(db, s1[2])
    _advance(db, o.editor, run)
    assert db.su("select status from public.workflow_runs where id = %s", [run])[0][0] == "completed"


# ── refusals before any spend ───────────────────────────────────────────────

@pytest.mark.parametrize("country", [None, "RU", "forged", "expired"])
def test_a_refused_film_start_spends_nothing(db, country):
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    before = ground(db, o)
    if country == "forged":
        db.headers = {"x-nightshift-geo": sign("UZ", o.admin, key="another-key-that-is-long-enough-to-sign-xxxxxxxx")}
    elif country == "expired":
        db.claimed("UZ", o.admin, exp=time.time() - 1)
    else:
        db.claimed(country, o.admin)
    try:
        out = db.start(o.admin, fid, q["quote_id"])
    finally:
        db.headers = None
    assert out["ok"] is False and out["code"] == "NS400", out
    assert ground(db, o) == before
    assert marks(db) == 0


def test_a_refused_film_start_leaves_the_same_quote_and_key_to_start_with_a_uz_claim(db):
    """The panel's retry after country_unverified sends the same quote (no re-quote) once the claim is there: the refusal must
    not have used up the quote or answered the idempotency key with the refusal for ever."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    key = db.key()
    out = db.one("authenticated", o.admin, "select public.start_film(%s::uuid, %s, %s)", [fid, q["quote_id"], key])
    assert out["ok"] is False and out["reason"] == "country_unverified", out
    db.claimed("UZ", o.admin)
    try:
        again = db.one("authenticated", o.admin, "select public.start_film(%s::uuid, %s, %s)", [fid, q["quote_id"], key])
    finally:
        db.headers = None
    assert again["ok"] is True, again
    assert carried(db, seg=again["id"]) == [("UZ", o.admin)]
    assert [h[1] for h in open_holds(db, o)] == [Decimal(str(q["total"]))]


@pytest.mark.parametrize("country", [None, "RU", "forged", "expired"])
def test_a_refused_workflow_start_spends_nothing(db, country):
    o = org(db)
    wf, total = workflow(db, o)
    before = ground(db, o)
    run = str(uuid.uuid4())
    if country == "forged":
        db.headers = {"x-nightshift-geo": sign("UZ", o.editor, key="another-key-that-is-long-enough-to-sign-xxxxxxxx")}
    elif country == "expired":
        db.claimed("UZ", o.editor, exp=time.time() - 1)
    else:
        db.claimed(country, o.editor)
    try:
        code = err(lambda: db.one("authenticated", o.editor,
                                  "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, %s::jsonb, %s::numeric)",
                                  [run, wf["id"], wf["version"], json.dumps({"idea": "a lighthouse"}), total]))
    finally:
        db.headers = None
    assert code[0] == "NS400" and code[1] in ("country_unverified", "country_blocked"), code
    assert ground(db, o) == before
    assert marks(db) == 0
    # And the same run id starts once the claim is there (the refusal wrote no run under it).
    db.claimed("UZ", o.editor)
    try:
        ok = db.one("authenticated", o.editor,
                    "select public.start_workflow_run(%s::uuid, %s::uuid, %s::integer, %s::jsonb, %s::numeric)",
                    [run, wf["id"], wf["version"], json.dumps({"idea": "a lighthouse"}), total])
    finally:
        db.headers = None
    assert steps(db, run)[0][1] == "running", (ok, steps(db, run))


def test_a_resume_with_no_web_route_is_refused_country_unverified_and_spends_nothing(db):
    """A resume has no web route yet, so nothing sends a claim: start_film_resume on a film with a Google model is refused
    country_unverified before its hold, every time it is asked, and the film stays paused (fails closed, the accepted gap)."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = start(db, o, fid, "UZ")
    assert db.claim()["id"] == seg["id"]
    last = max(_scene_ids(db, fid))
    pos = {v: k for k, v in _scene_ids(db, fid).items()}
    for t in db.takes(seg["id"]):
        tid, kind, scene = str(t[0]), t[1], t[2]
        if kind == "clip" and pos[str(scene)] == last:
            db.begin(tid)
            retry = db.fail(tid, "provider_error")["retry_take_id"]
            db.begin(retry)
            db.fail(retry, "provider_error")
        else:
            db.make(o, tid, kind)
    db.settle(seg["id"], "takes_failed")
    assert db.film_row(fid)[0] == "paused"
    q = db.one("authenticated", o.admin, "select public.quote_film_resume(%s::uuid, %s::integer)", [fid, db.version(fid)])
    assert q["quote_id"], q
    before = ground(db, o)
    for _ in range(2):
        out = db.one("authenticated", o.admin, "select public.start_film_resume(%s::uuid, %s, %s)", [fid, q["quote_id"], db.key()])
        assert out["ok"] is False and out["reason"] == "country_unverified" and out["code"] == "NS400", out
        assert "nothing was held" in out["detail"]
        assert ground(db, o) == before
    assert marks(db) == 0


# ── before 0266: what these tests catch ─────────────────────────────────────

def test_before_0266_the_workers_first_google_take_is_refused_after_the_film_was_held(db):
    """With 0266 taken off (sec_db.take_off_0266), in one transaction rolled back: start_film takes the whole film's hold with no
    claim at all, and the take the worker then makes is refused country_unverified, the money already held."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    with psycopg.connect(db.dsn, autocommit=False) as c:
        sec_db.take_off_0266(c)
        assert not sec_db.has_0266(c)
        c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "authenticated", "sub": o.admin})])
        c.execute("set local role authenticated")
        seg = c.execute("select public.start_film(%s::uuid, %s, %s)", [fid, q["quote_id"], db.key()]).fetchone()[0]
        c.execute("reset role")
        assert seg["ok"] is True, seg  # before 0266: started (and held) with no country at all
        held = c.execute("select count(*) from public.credit_reservations where org_id = %s and status = 'open'", [o.org]).fetchone()[0]
        assert held == 1
        c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "service_role"})])
        got = c.execute("select public.film_claim_segment('w-1')").fetchone()[0]
        tid = next(str(x[0]) for x in c.execute("select id, kind from public.film_takes where segment_id = %s", [got["id"]]).fetchall()
                   if x[1] == "keyframe")
        c.execute("select public.film_begin_take(%s, 'w-1')", [tid])
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute("select public.film_take_job(%s, 'w-1')", [tid])
        assert e.value.sqlstate == "NS400" and "country_unverified" in str(e.value)
        c.rollback()
