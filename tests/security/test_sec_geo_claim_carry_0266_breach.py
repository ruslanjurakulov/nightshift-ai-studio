"""Breach findings on 0266 (BR0244-1 to BR0244-4, and round 2's BR-0266R2-1 and BR-0266R2-2), each a test that failed while its
hole was open and passes since the fix.

Runs on test_sec_geo_claim_carry_0266's scratch database and helpers (imported as they are).
"""
from __future__ import annotations

import json
import re

import psycopg
import pytest

import sec_db
from test_sec_geo_claim_carry_0266 import (  # noqa: F401
    G_KEY, carried, db, finish_job, fresh, org, run_start, steps,
)


def test_br0266_1_a_fresher_ru_claim_of_the_starter_is_not_overridden_by_the_carried_uz(db):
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


def test_br0266_2_the_step_key_marker_cannot_be_named_by_the_caller_even_over_raw_sql(db):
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


def test_br0266_3_a_run_nobody_advances_does_not_keep_its_country_forever(db):
    """LOW (retention). The prune deletes a run's record only after completed/failed/cancelled + 30 days. A run nobody advances
    again stays 'running' (confirmation_expired is written only at an advance), so its country is kept forever although the
    gate stopped honouring it after 24 hours. Expected: also prune a record whose start is past its deadline by 30 days."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    db.su("update public.workflow_runs set created_at = now() - interval '90 days' where id = %s", [run])
    db.su("select public.creative_geo_carry_prune()")
    assert carried(db, run=run) == [], "a 90-day-old run's recorded country survived the prune"


def test_br0266_4_a_lookalike_creative_geo_carry_is_not_taken_over(db):
    """LOW (drift guard). The pre-flight compares only column NAMES; `create table if not exists` then keeps a lookalike with no
    unique(film_segment_id / workflow_run_id), no foreign keys (no cascade, orphans never pruned), no one-start or country check,
    and its policies. Expected: 0266 refuses a table it did not make (constraints compared too)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute("create table public.creative_geo_carry (id bigint generated always as identity primary key, film_segment_id uuid, "
                  "workflow_run_id uuid, country text not null, recorded_at timestamptz not null default now(), recorded_by uuid not null)")
        c.execute("create policy anyone on public.creative_geo_carry for all using (true) with check (true)")
        try:
            c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
            applied = True
        except psycopg.Error:
            applied = False
        c.rollback()
    assert not applied, "0266 applied onto a lookalike creative_geo_carry without its unique, foreign keys and checks"


# ── round 2 (head 570b8ee2c) ──────────────────────────────────────────────

def _first_do(text: str, what: str) -> str:
    """A file's first DO block (the pre-flight that holds the one-transaction check), as psql would send it on its own."""
    m = re.search(r"^do \$\$.*?^end \$\$;", text, flags=re.S | re.M)
    assert m, f"{what}'s first DO block not found"
    return m.group(0)


def _statement_by_statement(db, block: str, refusal: str) -> dict:
    """The block run on an autocommit connection after its file's `set local lock_timeout = '5s'` (a WARNING there, changing
    nothing), with lock_timeout unset and with it already 5s for the session. True: the guard let it through."""
    passed = {}
    for preset in (None, "5s"):
        opts = f"-c lock_timeout={preset}" if preset else ""
        with psycopg.connect(db.dsn, autocommit=True, options=opts) as c:
            c.execute("set local lock_timeout = '5s'")      # WARNING: SET LOCAL can only be used in transaction blocks
            try:
                c.execute(block)
                passed[preset] = True
            except psycopg.Error as e:
                assert refusal in str(e), e
                passed[preset] = False
    return passed


def test_br0266_r2_1_the_one_transaction_guard_is_fooled_by_a_session_lock_timeout_of_5s(db):
    """LOW (apply safety). The guard was `set local lock_timeout = '5s'` then `current_setting('lock_timeout') <> '5s'` -> raise.
    Applied statement by statement (psql -f without --single-transaction, autocommit), SET LOCAL is only a WARNING and changes
    nothing, so the check read the SESSION value: a session, role or PGOPTIONS that already set lock_timeout = '5s' (a common
    migration setting) passed the guard and the file applied piecemeal, one commit per statement. Expected: the guard refuses any
    apply that is not one transaction, whatever the session's settings."""
    passed = _statement_by_statement(db, _first_do(sec_db.MIGRATION_0266.read_text(encoding="utf-8"), "0266"),
                                     "apply 0266 as one transaction")
    assert passed[None] is False, "control: with no preset the guard must refuse a statement-by-statement apply"
    assert passed["5s"] is False, "the one-transaction guard passed an autocommit apply because the session already had lock_timeout=5s"


def test_br0266_r2_1_the_rollback_refuses_a_statement_by_statement_run_too(db):
    """The rollback's twin: run without its begin (autocommit), its first check refuses before any body is put back."""
    passed = _statement_by_statement(db, _first_do(sec_db.ROLLBACK_0266.read_text(encoding="utf-8"), "rollback 0266"),
                                     "run rollback 0266 as one transaction")
    assert passed == {None: False, "5s": False}, passed


def test_br0266_r2_1_one_transaction_still_applies_and_rolls_back(db):
    """Control for the two above: in one transaction the file and its rollback each pass their own mark (nothing committed)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        c.rollback()


def test_br0266_r2_2_a_lookalike_creative_geo_carry_marks_is_taken_over(db):
    """INFO/LOW (drift guard, BR0244-4's twin). The marks table's pre-flight compared column NAMES and the absence of a policy only:
    a lookalike with other column types, no creative_geo_carry_marks_one check and a rule that turns every DELETE into nothing was
    kept by `create table if not exists`, and the end state did not look at constraints or rules either. With that rule a mark
    outlives its insert for the rest of its transaction (still keyed by its txid, so no cross-transaction carry was found). Expected:
    0266 refuses a marks table it did not make, as it now refuses a lookalike creative_geo_carry."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute("create table public.creative_geo_carry_marks (txid numeric, film_take_id uuid, workflow_run_id uuid, step_index bigint)")
        c.execute("create rule keep_marks as on delete to public.creative_geo_carry_marks do instead nothing")
        try:
            c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
            applied = True
            kept = c.execute("select count(*) from pg_rules where tablename = 'creative_geo_carry_marks'").fetchone()[0]
        except psycopg.Error:
            applied, kept = False, 0
        c.rollback()
    assert not applied, f"0266 applied onto a lookalike creative_geo_carry_marks (rules kept: {kept}, no check constraint)"


_MARKS = ("create table public.creative_geo_carry_marks (txid bigint not null, film_take_id uuid, workflow_run_id uuid, step_index integer, "
          "constraint creative_geo_carry_marks_one check (num_nonnulls(film_take_id, workflow_run_id) = 1 "
          "and (workflow_run_id is null) = (step_index is null)))")


@pytest.mark.parametrize("change", [
    "create rule keep_marks as on delete to public.creative_geo_carry_marks do instead nothing",
    "create function public.lab_noop_0266() returns trigger language plpgsql as $f$ begin return new; end $f$; "
    "create trigger extra before insert on public.creative_geo_carry_marks for each row execute function public.lab_noop_0266()",
    "alter table public.creative_geo_carry_marks alter column step_index type bigint",
    "alter table public.creative_geo_carry_marks alter column txid drop not null",
    "alter table public.creative_geo_carry_marks drop constraint creative_geo_carry_marks_one",
    "create policy anyone on public.creative_geo_carry_marks for all using (true) with check (true)",
], ids=["do-instead-rule", "extra-trigger", "retyped-column", "nullable-txid", "no-check", "policy"])
def test_br0266_r2_2_each_lookalike_trait_of_the_marks_table_is_refused(db, change):
    """One trait at a time on an otherwise exact copy of the marks table: each is refused by the pre-flight, by name."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(_MARKS)
        c.execute(change)
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        assert "0266 found a table public.creative_geo_carry_marks that is not this file's" in str(e.value), e.value
        c.rollback()


def test_br0266_r2_2_an_exact_marks_table_is_taken(db):
    """Control: a marks table exactly as this file makes it (a replay) is taken again."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(_MARKS)
        c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        c.rollback()


@pytest.mark.parametrize("change, said", [
    ("create rule keep_rows as on update to public.creative_geo_carry do instead nothing", "with a rule or a trigger"),
    ("create function public.lab_noop_0266() returns trigger language plpgsql as $f$ begin return new; end $f$; "
     "create trigger extra before insert on public.creative_geo_carry for each row execute function public.lab_noop_0266()",
     "with a rule or a trigger"),
    ("alter table public.creative_geo_carry drop constraint creative_geo_carry_country_shape; "
     "alter table public.creative_geo_carry alter column country type varchar(2); "
     "alter table public.creative_geo_carry add constraint creative_geo_carry_country_shape check (country ~ '^[A-Z]{2}$')",
     "(its kind or its columns)"),
], ids=["do-instead-rule", "extra-trigger", "retyped-column"])
def test_br0266_r2_2_a_lookalike_creative_geo_carry_with_a_rule_trigger_or_type_is_refused(db, change, said):
    """BR0244-4 compared columns by name and constraints; a DO INSTEAD rule (an update that does nothing, past the frozen trigger's
    refusal), a trigger of someone else's or a retyped column was kept. Each is refused now, on 0266's own table (a replay)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(change)
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        assert "0266 found a table public.creative_geo_carry " in str(e.value) and said in str(e.value), e.value
        c.rollback()
