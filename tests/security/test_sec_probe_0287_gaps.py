"""0287 (Probe on #1286): the cases the PR's own lab files leave open.

* The SQL editor (or an integration) may wrap the file in a transaction of its own; rolled back, it must leave 0124's body exactly.
* A database without 0124's advance_creative_job is refused by the guard with the remedy, and nothing is created.
* A Studio/API job (no film_take_id) of an organization whose Film Studio is off is still sent: 0287 is film takes only.
* The switch toggled across claims with the real worker: on (a clip sent), off (only polled), on again with the switch going off
  between the worker's own read and 'submitting' — the take ends film_studio_off in that claim, nothing more is sent, the earlier
  takes are captured once and the rest of the hold is returned.
"""

from __future__ import annotations

import json
import threading
from decimal import Decimal

import psycopg
import pytest

import sec_db
from modules import creative_worker as cw

from test_sec_film_e2e_lab import _age_lease, a, adapters, db, lab, settled_money_holds  # noqa: F401 — fixtures reused
from test_sec_film_switch_at_submit_0287 import SIG, _body_0124, _patched, _src, restored  # noqa: F401

KEYFRAME, CLIP = Decimal(3), Decimal(20)


def _switch(d, org, on):
    d.su("select public.set_org_film_studio_enabled(%s, %s)", [org, on])


# ── the file inside someone else's transaction ────────────────────────────────

def test_0287_applied_inside_an_outer_transaction_that_rolls_back_leaves_0124s_body_and_its_acl(db, restored):
    db.su(sec_db.ROLLBACK_0287.read_text(encoding="utf-8"))
    assert _src(db) == _body_0124()
    acl = db.su("select proacl::text from pg_proc where oid = %s::regprocedure", [SIG])[0][0]
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.MIGRATION_0287.read_text(encoding="utf-8"))
        # Inside the transaction the file did its whole job (and its 'set local lock_timeout' took effect)...
        assert c.execute("select prosrc from pg_proc where oid = %s::regprocedure", [SIG]).fetchone()[0] == _patched(_body_0124())
        assert c.execute("show lock_timeout").fetchone()[0] == "5s"
        c.rollback()
        # ...and the rollback takes all of it back, the session setting included.
        assert c.execute("show lock_timeout").fetchone()[0] != "5s"
    assert _src(db) == _body_0124()
    assert db.su("select proacl::text from pg_proc where oid = %s::regprocedure", [SIG])[0][0] == acl
    # Committed inside an outer transaction, it is the same end state as applied bare.
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.MIGRATION_0287.read_text(encoding="utf-8"))
        c.commit()
    assert _src(db) == _patched(_body_0124())


# ── the guard ─────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("missing, says", [
    ("drop function public.advance_creative_job(uuid, text, text, text, jsonb)", "0287 needs 0036 and 0124"),
    ("drop function public.model_switch_job_model(public.creative_jobs) cascade", "0287 needs 0036 and 0124"),
    ("drop function public.film_studio_on_for(uuid) cascade", "0287 needs 0198"),
])
def test_0287_on_a_database_missing_a_prerequisite_refuses_with_the_remedy_and_creates_nothing(db, restored, missing, says):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(missing)
        before = c.execute("select count(*), md5(string_agg(p.oid::text || p.prosrc, ',' order by p.oid)) from pg_proc p "
                           "join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'").fetchone()
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.MIGRATION_0287.read_text(encoding="utf-8"))
        assert says in str(e.value) and "apply" in str(e.value), str(e.value)
        c.execute("rollback to savepoint s")
        after = c.execute("select count(*), md5(string_agg(p.oid::text || p.prosrc, ',' order by p.oid)) from pg_proc p "
                          "join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'").fetchone()
        assert after == before
        c.rollback()
    assert _src(db) == _patched(_body_0124())


# ── a job that is not a film take, in a switched-off organization ─────────────

def test_a_studio_job_of_an_org_whose_film_studio_is_off_is_still_sent(db, a):
    _switch(db, a.org, False)
    was = db.su("select film_studio_enabled from public.film_studio_settings")[0][0]
    db.su("update public.film_studio_settings set film_studio_enabled = false")
    try:
        assert db.su("select public.film_studio_on_for(%s)", [a.org])[0][0] is False
        job = db.one("authenticated", a.editor, "select public.create_creative_job(%s,'t2i','img-key',%s::jsonb,'exact',%s,null)",
                     [a.org, json.dumps({"prompt": "a lighthouse, Ünïcödé ✓"}), db.key()])
        assert job.get("ok", True) is not False, job
        jid = str(job["job"]["id"])
        claimed = [str(r[0]) for r in db.act("service_role", None, "select id from public.claim_creative_job('w-studio')")]
        assert jid in claimed, (jid, claimed)
        assert db.su("select film_take_id is null, status from public.creative_jobs where id = %s", [jid])[0] == (True, "running")
        assert db.svc("select public.advance_creative_job(%s, 'w-studio', 'submitting')", [jid]) is True
        assert db.su("select submit_started_at is not null from public.creative_jobs where id = %s", [jid])[0][0] is True
    finally:
        db.su("update public.film_studio_settings set film_studio_enabled = %s", [was])
        _switch(db, a.org, True)


# ── on -> off -> on, then off between the worker's read and 'submitting' ──────

def test_switch_on_off_on_then_off_at_submitting_ends_the_take_off_in_that_claim_and_returns_the_rest(lab, a):
    fid, seg = lab.started(a)
    lab.d.su("update public.film_segments set max_attempts = 5 where id = %s", [seg["id"]])
    before = lab.d.account(a.org)[0]

    # Claim 1, ON: key frame delivered, scene 1's clip sent and left at the vendor.
    stop1 = threading.Event()
    first = adapters()

    def pend1(ad, task):
        stop1.set()
        return cw.ProviderPoll(cw.PENDING)

    first["vid-clip"].on_poll = pend1
    assert lab.worker(first, "w-1", stop=stop1).run_once().result == "left"
    assert len(first["vid-clip"].submits) == 1

    # Claim 2, OFF: the stored task is only polled; nothing is sent.
    _age_lease(lab, seg["id"])
    _switch(lab.d, a.org, False)
    stop2 = threading.Event()
    second = adapters()

    def pend2(ad, task):
        stop2.set()
        return cw.ProviderPoll(cw.PENDING)

    second["vid-clip"].on_poll = pend2
    assert lab.worker(second, "w-2", stop=stop2).run_once().result == "left"
    assert all(not ad.submits for ad in second.values())

    # Claim 3, ON at the claim and at the worker's own read; OFF between that read and 'submitting' for scene 2's clip.
    _age_lease(lab, seg["id"])
    _switch(lab.d, a.org, True)
    real = lab.rest.advance_job
    flipped = []

    def off_then_advance(job, worker_id, step, task=None, route=None):
        if step == "submitting" and not flipped:
            flipped.append(job)
            _switch(lab.d, a.org, False)
        return real(job, worker_id, step, task, route)

    lab.rest.advance_job = off_then_advance
    third = adapters()
    out = lab.worker(third, "w-3").run_once()
    rows = lab.take_rows(seg["id"])
    assert flipped, ("the worker never reached a second 'submitting'", rows)
    assert (out.result, out.reason) == ("settled", "film_studio_off"), (out, rows)
    assert all(not ad.submits for ad in third.values()), rows
    assert lab.d.su("select status, submit_started_at is null, provider_task_id is null from public.creative_jobs where id = %s",
                    [flipped[0]]) == [("failed", True, True)]
    # The refused take ends with the switch's word, never a provider error; no retry of it is begun, nothing is left planned.
    refused = [r for r in rows if r[6] == "film_studio_off"]
    assert len(refused) == 1 and refused[0][3] == "superseded" and refused[0][5] == "retried_not_charged", rows
    assert not any(r[3] in ("running", "planned") for r in rows), rows
    assert [r[3] for r in rows if r[0] == "keyframe"] == ["completed"] and \
        sum(1 for r in rows if r[0] == "clip" and r[3] == "completed") == 1, rows
    _, captured = settled_money_holds(lab, a, seg["id"], before)
    assert captured == KEYFRAME + CLIP  # what was delivered, once; the refused clip charged 0
    assert [h for h in lab.d.holds(a.org) if h[2] == "open"] == []
    assert lab.assembled == []
    # On again: the settled segment is not claimed again and nothing more is sent or captured.
    _switch(lab.d, a.org, True)
    lab.rest.advance_job = real
    fourth = adapters()
    assert lab.worker(fourth, "w-4").run_once() is None
    assert all(not ad.submits for ad in fourth.values())
    assert len(lab.d.ledger(a.org, "capture")) == 1
