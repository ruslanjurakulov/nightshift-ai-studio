"""Breach findings on 0244 (BR0244-1 to BR0244-4), each a test that failed while its hole was open and passes since the fix.

Runs on test_sec_geo_claim_carry_0244's scratch database and helpers (imported as they are).
"""
from __future__ import annotations

import json

import psycopg

import sec_db
from test_sec_geo_claim_carry_0244 import (  # noqa: F401
    G_KEY, carried, db, finish_job, fresh, org, run_start, steps,
)


def test_br0244_1_a_fresher_ru_claim_of_the_starter_is_not_overridden_by_the_carried_uz(db):
    """MEDIUM. The gate asks the carried country FIRST and the request's own signed claim only when nothing is carried, so a
    starter whose own web request is signed RU (our server, fresh, bound to them) still gets a Google step made at the advance,
    on a 23-hour-old UZ record. Expected: a trusted, fresher claim of the same person wins (or either refusing refuses)."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    finish_job(db, steps(db, run)[0][2])
    db.claimed("RU", o.editor)
    try:
        db.one("authenticated", o.editor, "select public.advance_workflow_run(%s)", [run])
    finally:
        db.headers = None
    s1 = steps(db, run)[1]
    assert s1[1] != "running" and s1[2] is None, f"step 2 ran on a Google model while its starter's own claim said RU: {s1}"


def test_br0244_2_the_step_key_marker_cannot_be_named_by_the_caller_even_over_raw_sql(db):
    """LOW (defence in depth). creative_geo_carried trusts nightshift.workflow_step_key, a custom GUC any role may set. PostgREST
    cannot set it, but any connection as `authenticated` (SET, set_config, or options=-c in the connection string) makes a Google
    job with NO claim on the starter's carried UZ, outside workflow_advance_locked (and poisons the step: the advance then sees a
    replay and fails it). Expected: the marker is something only the definer can write (e.g. a row in a closed table keyed by
    txid_current()), not a GUC."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    key = f"wf:{run}:1"
    with psycopg.connect(db.dsn, autocommit=False, options=f"-c nightshift.workflow_step_key={key}") as c:
        c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "authenticated", "sub": o.editor})])
        c.execute("set local role authenticated")
        try:
            c.execute("select public.create_creative_job(%s, 't2i', %s, %s::jsonb, 'exact', %s, 1000)",
                      [o.org, G_KEY, json.dumps({"prompt": "x"}), key])
            made = True
        except psycopg.Error:
            made = False
        c.rollback()
    assert not made, "a caller-set GUC carried the run's country into a direct create_creative_job with no claim"


def test_br0244_3_a_run_nobody_advances_does_not_keep_its_country_forever(db):
    """LOW (retention). The prune deletes a run's record only after completed/failed/cancelled + 30 days. A run nobody advances
    again stays 'running' (confirmation_expired is written only at an advance), so its country is kept forever although the
    gate stopped honouring it after 24 hours. Expected: also prune a record whose start is past its deadline by 30 days."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    db.su("update public.workflow_runs set created_at = now() - interval '90 days' where id = %s", [run])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, run=run) == [], "a 90-day-old run's recorded country survived the prune"


def test_br0244_4_a_lookalike_creative_geo_carry_is_not_taken_over(db):
    """LOW (drift guard). The pre-flight compares only column NAMES; `create table if not exists` then keeps a lookalike with no
    unique(film_segment_id / workflow_run_id), no foreign keys (no cascade, orphans never pruned), no one-start or country check,
    and its policies. Expected: 0244 refuses a table it did not make (constraints compared too)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0244_body())
        c.execute("create table public.creative_geo_carry (id bigint generated always as identity primary key, film_segment_id uuid, "
                  "workflow_run_id uuid, country text not null, recorded_at timestamptz not null default now(), recorded_by uuid not null)")
        c.execute("create policy anyone on public.creative_geo_carry for all using (true) with check (true)")
        try:
            c.execute(sec_db.MIGRATION_0244.read_text(encoding="utf-8"))
            applied = True
        except psycopg.Error:
            applied = False
        c.rollback()
    assert not applied, "0244 applied onto a lookalike creative_geo_carry without its unique, foreign keys and checks"
