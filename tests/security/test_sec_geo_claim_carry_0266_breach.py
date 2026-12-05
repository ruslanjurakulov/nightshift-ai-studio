"""Breach findings on 0266 (BR0244-1 to BR0244-4, round 2's BR-0266R2-1 and BR-0266R2-2, round 3's BR-0266R3-1 to -3), each a
test that failed while its hole was open and passes since the fix; and round 2's pins of what an attack did not get through.

Runs on test_sec_geo_claim_carry_0266's scratch database and helpers (imported as they are).
"""
from __future__ import annotations

import json
import re
import subprocess
import uuid

import psycopg
import pytest

import sec_db
from test_sec_geo_claim_carry_0266 import (  # noqa: F401
    G_KEY, G_SETTINGS, carried, db, finish_job, fresh, keyframe_take, org, run_start, start, steps,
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
            c.execute(sec_db.migration_0266_body())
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


def test_br0266_r2_1_superseded_the_first_check_takes_a_statement_by_statement_apply(db):
    """BR-0266R2-1 asked the first check to refuse any apply that is not one transaction (a lock_timeout of 5s set by the session
    passed the old check). The Supabase integration applies a merged file as separate statements (0264 went in as 36), so that
    refusal would have blocked the live apply: the file is now safe statement by statement instead (every check first, the rest
    idempotent: test_0266_applied_as_separate_statements_*), and its first check passes on an autocommit connection whatever the
    session's lock_timeout. (The rollback, applied by hand in the SQL editor, keeps its one-transaction mark: the test below.)"""
    # 0273 (the vendor balance guard) puts one marked hunk in 0266's start_workflow_run, which 0266's first check refuses as "neither
    # 0226's nor 0266's": off for this check, on again after.
    with psycopg.connect(db.dsn, autocommit=True) as c:
        sec_db.take_off_0273(c)
    try:
        passed = _statement_by_statement(db, _first_do(sec_db.MIGRATION_0266.read_text(encoding="utf-8"), "0266"), "0266")
    finally:
        with psycopg.connect(db.dsn, autocommit=True) as c:
            sec_db.put_back_0273(c)
    assert passed == {None: True, "5s": True}, passed


def test_br0266_r2_1_the_rollback_refuses_a_statement_by_statement_run_too(db):
    """The rollback's twin: run without its begin (autocommit), its first check refuses before any body is put back."""
    passed = _statement_by_statement(db, _first_do(sec_db.ROLLBACK_0266.read_text(encoding="utf-8"), "rollback 0266"),
                                     "run rollback 0266 as one transaction")
    assert passed == {None: False, "5s": False}, passed


def test_br0266_r2_1_one_transaction_still_applies_and_rolls_back(db):
    """Control for the two above: in one transaction the file and its rollback each pass their own mark (nothing committed)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(sec_db.migration_0266_body())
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
            c.execute(sec_db.migration_0266_body())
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
            c.execute(sec_db.migration_0266_body())
        assert "0266 found a table public.creative_geo_carry_marks that is not this file's" in str(e.value), e.value
        c.rollback()


def test_br0266_r2_2_an_exact_marks_table_is_taken(db):
    """Control: a marks table exactly as this file makes it (a replay: closed, row security on) is taken again. A bare
    `create table` would also carry Supabase's default grants to anon and authenticated, which the first check refuses
    (BR-0266R4-1), so the copy is closed the way the file closes it."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(_MARKS)
        c.execute("alter table public.creative_geo_carry_marks enable row level security; "
                  "revoke all on table public.creative_geo_carry_marks from public, anon, authenticated, service_role")
        c.execute(sec_db.migration_0266_body())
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
            c.execute(sec_db.migration_0266_body())
        assert "0266 found a table public.creative_geo_carry " in str(e.value) and said in str(e.value), e.value
        c.rollback()


# ── round 3 (head 65b3d0c6f) ──────────────────────────────────────────────

_CARRY = ("create table public.creative_geo_carry (id bigint generated always as identity primary key, "
          "film_segment_id uuid unique references public.film_segments (id) on delete cascade, "
          "workflow_run_id uuid unique references public.workflow_runs (id) on delete cascade, country text not null, "
          "recorded_at timestamptz not null default now(), recorded_by uuid not null, "
          "constraint creative_geo_carry_one_start check (num_nonnulls(film_segment_id, workflow_run_id) = 1), "
          "constraint creative_geo_carry_country_shape check (country ~ '^[A-Z]{2}$'))")


def _gate_md5(c) -> str:
    return c.execute("select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), "
                     "'[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.creative_jobs_geo_gate()'::regprocedure").fetchone()[0]


def _as_member(c, uid, step_key=None):
    if step_key:
        c.execute("select set_config('nightshift.workflow_step_key', %s, true)", [step_key])
    c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "authenticated", "sub": uid})])
    c.execute("set local role authenticated")


def _psql_f(db):
    # The documented manual apply (0266's header): one transaction, stop at the first error. The file itself carries no
    # begin/commit, because an explicit one would break the CLI's implicit per-file transaction.
    return subprocess.run(["psql", "-X", "-1", "-v", "ON_ERROR_STOP=1", db.dsn, "-f", str(sec_db.MIGRATION_0266)],
                          capture_output=True, text=True)


def _lookalike_marks(db) -> str:
    """0266 off, and a marks table it did not make (its first check refuses it); the gate's md5 before."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute("create table public.creative_geo_carry_marks (txid numeric, film_take_id uuid, workflow_run_id uuid, step_index bigint)")
        c.commit()
        return _gate_md5(c)


def _restore_0266(db) -> None:
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())          # drops whatever marks table is there, lookalike included
        c.execute(sec_db.migration_0266_body())
        c.commit()


def _after(db):
    with psycopg.connect(db.dsn, autocommit=True) as c:
        return _gate_md5(c), c.execute("select to_regclass('public.creative_geo_carry') is not null").fetchone()[0]


def test_br0266_r3_1_the_documented_psql_1_on_error_stop_apply_applies_nothing_past_a_refused_check(db):
    """BR-0266R3-1, mitigated: the documented manual apply, `psql -1 -v ON_ERROR_STOP=1 -f` (0266's header), is one transaction that
    stops at the first error, so a refused first check (here: a lookalike marks table) leaves the earlier gate and makes no table.
    The file carries no begin/commit of its own: an explicit one would break the CLI's implicit per-file transaction."""
    before = _lookalike_marks(db)
    try:
        out = _psql_f(db)
        assert "creative_geo_carry_marks that is not this file's" in out.stderr, out.stderr[-800:]
        assert out.returncode != 0
        after, table = _after(db)
    finally:
        _restore_0266(db)
    assert (after, table) == (before, False), f"psql -1 applied past the refused check: gate {before} -> {after}, table made: {table}"


def test_br0266_r3_1_known_plain_psql_f_defaults_still_run_the_statements_after_a_refused_check(db):
    """BR-0266R3-1, accepted (wontfix): plain `psql -f` with its defaults (autocommit, ON_ERROR_STOP off) prints the first check's
    refusal and runs every later statement on its own, so 0266's bodies go live past it. The file cannot stop that without an
    explicit begin/commit, which breaks the Supabase CLI's implicit per-file transaction (the path merged files take). Pinned so a
    change here is seen: the documented apply above and the CLI each refuse the whole file instead."""
    before = _lookalike_marks(db)
    try:
        out = subprocess.run(["psql", "-X", db.dsn, "-f", str(sec_db.MIGRATION_0266)], capture_output=True, text=True)
        assert "creative_geo_carry_marks that is not this file's" in out.stderr, out.stderr[-800:]
        after, table = _after(db)
    finally:
        _restore_0266(db)
    now = dict((g, n) for g, _w, n in sec_db.BODIES_0266)["public.creative_jobs_geo_gate()"]
    assert (before != now, after, table) == (True, now, True), (before, after, table)


def test_br0266_r3_1_the_documented_apply_applies_the_whole_file_where_the_checks_pass(db):
    """Control: with nothing to refuse, `psql -1 -v ON_ERROR_STOP=1 -f` applies all of it."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.commit()
    out = _psql_f(db)
    assert out.returncode == 0 and "ERROR" not in out.stderr, out.stderr[-800:]
    with psycopg.connect(db.dsn, autocommit=True) as c:
        assert _gate_md5(c) == dict((g, n) for g, _w, n in sec_db.BODIES_0266)["public.creative_jobs_geo_gate()"]


def test_br0266_r3_2_a_lookalike_marks_table_with_an_inheritance_child_reopens_br0244_2(db):
    """LOW (drift guard; precondition: a lookalike made before the apply). The pre-flight and end state ask the marks table for
    its kind, typed columns, check, rules, triggers and policy, not for pg_inherits. A child table (`inherits
    (creative_geo_carry_marks)`) is a separate table with its own grants and no row security; creative_geo_carried reads
    `public.creative_geo_carry_marks` without ONLY, so a row a member inserts into the child for txid_current() is a mark. With
    that, a member's DIRECT create_creative_job (no claim, the step key, 0231's GUC) is carried on the run's UZ: BR0244-2 again.
    Expected: 0266 refuses a marks table that has a parent or child (or reads it with ONLY)."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    finish_job(db, steps(db, run)[0][2])
    made = None
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.execute(_MARKS)
        c.execute("create table public.lab_marks_child () inherits (public.creative_geo_carry_marks)")
        c.execute("grant insert on public.lab_marks_child to authenticated")
        try:
            c.execute(sec_db.migration_0266_body())
            applied = True
        except psycopg.Error:
            applied = False
        if applied:
            # the rollback above dropped the run's record with its table: the start's row, as start_workflow_run wrote it
            c.execute("insert into public.creative_geo_carry (workflow_run_id, country, recorded_by) values (%s, 'UZ', %s)",
                      [run, o.editor])
            _as_member(c, o.editor, f"wf:{run}:1")
            c.execute("insert into public.lab_marks_child (txid, workflow_run_id, step_index) values (txid_current(), %s, 1)", [run])
            try:
                made = c.execute("select public.create_creative_job(%s, 't2i', %s, %s::jsonb, 'exact', %s, 1000)",
                                 [o.org, G_KEY, json.dumps({"prompt": "x"}), f"wf:{run}:1"]).fetchone()[0]["job"]["id"]
            except psycopg.Error:
                made = None
        c.rollback()
    assert not applied, f"0266 applied onto a marks table with an inheritance child; a member's own mark carried a direct create: {made}"


def test_br0266_r3_3_a_lookalike_creative_geo_carry_with_an_inheritance_child_lets_a_member_write_the_country(db):
    """LOW (drift guard; precondition: a lookalike made before the apply). The same gap on creative_geo_carry: an exact copy of
    0266's table with a child granted INSERT to authenticated passes every check (relkind, columns, constraints by name, rules,
    triggers, policy, owner, privileges of the parent). creative_geo_carried joins `public.creative_geo_carry` without ONLY, so a
    country a member writes into the child for their own run is what a later Google step carries: the step ran with no claim,
    on a country nobody's web request signed. Control: without the member's row the same advance is refused. Expected: 0266
    refuses a carry table that has a parent or child (or reads it with ONLY)."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    finish_job(db, steps(db, run)[0][2])
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())     # the run's real record goes with the table: only the member's row remains
        c.execute(_CARRY)
        c.execute("create table public.lab_carry_child () inherits (public.creative_geo_carry)")
        c.execute("grant insert on public.lab_carry_child to authenticated")
        try:
            c.execute(sec_db.migration_0266_body())
            applied = True
        except psycopg.Error:
            applied = False
        step = None
        if applied:
            c.execute("savepoint control")
            _as_member(c, o.editor)
            c.execute("select public.advance_workflow_run(%s)", [run])
            c.execute("reset role")
            control = c.execute("select status, job_id is not null from public.workflow_run_steps where run_id = %s and step_index = 1",
                                [run]).fetchone()
            assert control != ("running", True), f"control: with no record the step must not run: {control}"
            c.execute("rollback to savepoint control")
            _as_member(c, o.editor)
            c.execute("insert into public.lab_carry_child (id, workflow_run_id, country, recorded_by) values (424242, %s, 'UZ', %s)",
                      [run, o.editor])
            c.execute("select public.advance_workflow_run(%s)", [run])
            c.execute("reset role")
            step = c.execute("select status, job_id is not null from public.workflow_run_steps where run_id = %s and step_index = 1",
                             [run]).fetchone()
        c.rollback()
    assert not applied, f"0266 applied onto a carry table with an inheritance child; a member-written country ran step 2: {step}"


# ── round 2's pins of what held (passing since 570b8ee2c) ─────────────────

_CREATE = "select public.create_creative_job(%s, 't2i', %s, %s::jsonb, 'exact', %s, 1000)"


@pytest.mark.parametrize("role", ["anon", "authenticated", "service_role"])
def test_br0266_held_the_marks_table_and_the_carry_rule_are_closed_to_every_api_role(db, role):
    """Reading, writing, deleting or truncating the marks, or asking creative_geo_carried, is refused to every API role (the
    service role too): only film_take_job and workflow_advance_locked write a mark."""
    o = org(db)
    who = o.admin if role == "authenticated" else None
    for q in ("select count(*) from public.creative_geo_carry_marks",
              "insert into public.creative_geo_carry_marks (txid, film_take_id) values (txid_current(), gen_random_uuid())",
              "delete from public.creative_geo_carry_marks", "truncate public.creative_geo_carry_marks",
              "select public.creative_geo_carried(null::public.creative_jobs)"):
        with pytest.raises(psycopg.Error) as e:
            db.act(role, who, q)
        assert e.value.sqlstate == "42501", (role, q, e.value)


def test_br0266_held_a_live_mark_carries_nothing_for_an_unrelated_create_in_its_transaction_or_a_parallel_one(db):
    """A take's mark alive in a transaction (written as the owner, its only writer) does not carry the take's UZ into a member's
    own create_creative_job of the same Google model in that transaction, nor into a parallel transaction's."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = start(db, o, fid, "UZ")
    assert seg["ok"] is True and db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    with psycopg.connect(db.dsn, autocommit=False) as c, psycopg.connect(db.dsn, autocommit=False) as other:
        c.execute("insert into public.creative_geo_carry_marks (txid, film_take_id) values (txid_current(), %s)", [tid])
        c.execute("savepoint s1")
        _as_member(c, o.admin)
        with pytest.raises(psycopg.Error) as e:
            c.execute(_CREATE, [o.org, G_KEY, json.dumps({"prompt": "x"}), f"r2-{uuid.uuid4().hex[:12]}"])
        assert e.value.sqlstate == "NS400" and "country_unverified" in str(e.value)
        c.execute("rollback to savepoint s1")
        _as_member(other, o.admin)
        with pytest.raises(psycopg.Error) as e2:
            other.execute(_CREATE, [o.org, G_KEY, json.dumps({"prompt": "x"}), f"r2-{uuid.uuid4().hex[:12]}"])
        assert e2.value.sqlstate == "NS400"
        other.rollback()
        c.rollback()


def test_br0266_held_a_take_the_gate_refuses_leaves_no_mark_after_its_exception(db):
    """film_take_job refused by the gate (past the segment's deadline) and caught by the caller's savepoint: no mark of it is
    left in the transaction for a later insert to find."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = start(db, o, fid, "UZ")
    assert db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    db.su("update public.film_segments set deadline_at = now() - interval '1 minute' where id = %s", [seg["id"]])
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("savepoint s1")
        c.execute("set local role service_role")
        with pytest.raises(psycopg.Error) as e:
            c.execute("select public.film_take_job(%s, 'w-1')", [tid])
        assert e.value.sqlstate == "NS400"
        c.execute("rollback to savepoint s1")
        c.execute("reset role")
        assert c.execute("select count(*) from public.creative_geo_carry_marks where txid = txid_current()").fetchone()[0] == 0
        c.rollback()


def test_br0266_held_a_take_is_carried_once_per_transaction_even_with_a_mark_written_again(db):
    """After film_take_job made the take's job its mark is gone, and the take holds a job: a second row for the same take in the
    same transaction is refused country_unverified, even with a mark put back by the owner."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = start(db, o, fid, "UZ")
    assert db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("set local role service_role")
        out = c.execute("select public.film_take_job(%s, 'w-1')", [tid]).fetchone()[0]
        assert out["ok"] is True
        c.execute("reset role")
        assert c.execute("select count(*) from public.creative_geo_carry_marks where txid = txid_current()").fetchone()[0] == 0
        c.execute("insert into public.creative_geo_carry_marks (txid, film_take_id) values (txid_current(), %s)", [tid])
        with pytest.raises(psycopg.Error) as e:
            c.execute("insert into public.creative_jobs (org_id, kind, capability, mode, requested_model, params, status, payer, "
                      "film_take_id, quoted_credits, requested_by) values (%s, 'generate', 't2i', 'exact', %s, '{}', 'running', "
                      "'film', %s, 0, %s)", [o.org, G_KEY, tid, o.admin])
        assert e.value.sqlstate == "NS400" and "country_unverified" in str(e.value)
        c.rollback()


def test_br0266_held_a_step_key_and_0231s_guc_carry_nothing_and_an_advance_leaves_no_mark(db):
    """Another member's direct create with the step's key and the GUC 0231 uses has no mark, so carries nothing (BR0244-2 stays
    closed); a real advance by that member deletes its mark before it returns."""
    o = org(db)
    run, _ = run_start(db, o, "UZ")
    finish_job(db, steps(db, run)[0][2])
    with psycopg.connect(db.dsn, autocommit=False) as c:
        _as_member(c, o.editor, f"wf:{run}:1")
        with pytest.raises(psycopg.Error) as e:
            c.execute(_CREATE, [o.org, G_KEY, json.dumps({"prompt": "x"}), f"wf:{run}:1"])
        assert "country_unverified" in str(e.value)
        c.rollback()
    with psycopg.connect(db.dsn, autocommit=False) as c:
        _as_member(c, o.editor)
        c.execute("select public.advance_workflow_run(%s)", [run])
        c.execute("reset role")
        assert c.execute("select count(*) from public.creative_geo_carry_marks where txid = txid_current()").fetchone()[0] == 0
        c.rollback()


def test_br0266_held_main_film_functions_make_no_creative_job_and_only_two_write_a_mark(db):
    """0246, 0247, 0248, 0257 and 0258 never write creative_jobs (the only writers the carry trusts are film_take_job and
    workflow_advance_locked); a new writer would need its own review. Nothing else names the marks table."""
    bodies = db.su("select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' "
                   "and p.proname = any(%s)",
                   [["film_take_progress", "film_segment_assembly_progress", "film_realtime_hint", "film_take_typical_seconds",
                     "import_film_editor_cut", "film_record_editor_assembly", "get_film_editor_cut", "film_editor_cut_for",
                     "editor_film_mix_guard", "provision_org_film_studio", "set_film_studio_new_orgs_enabled"]])
    assert len(bodies) >= 10, bodies
    for name, src in bodies:
        assert not re.search(r"insert\s+into\s+public\.creative_jobs|create_creative_job|creative_geo_carry", src, re.I), name
    writers = {r[0] for r in db.su("select p.proname from pg_proc p where p.prosrc ilike '%%creative_geo_carry_marks%%'")}
    assert writers == {"film_take_job", "workflow_advance_locked", "creative_geo_carried"}, writers


# ── the Supabase integration's apply: separate statements, no transaction around them ──────────────

def _core(stmt: str) -> str:
    return re.sub(r"--[^\n]*", "", stmt).strip().lower()


def _integration_apply(db, text: str) -> list[str]:
    """0266 the way the Supabase integration applies a merged file (it applied 0264 as 36 statements): each statement sent on its own
    on an autocommit connection, the file's own begin; and commit; not honoured (dropped), stopping at the first error, which is
    returned with the statements that had run."""
    ran: list[str] = []
    with psycopg.connect(db.dsn, autocommit=True) as c:
        for stmt in sec_db.split_sql(text):
            if _core(stmt) in ("begin;", "commit;"):
                continue
            try:
                c.execute(stmt)
            except psycopg.Error as e:
                return ran + [f"ERROR: {e}"]
            ran.append(stmt)
    return ran


def _end_state(c) -> dict:
    return {sig: c.execute("select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), "
                           "'[[:space:]]+', ' ', 'g')) from pg_proc where oid = to_regprocedure(%s)", [sig]).fetchone()[0]
            for sig, _w, _n in sec_db.BODIES_0266} | {
        "tables": c.execute("select to_regclass('public.creative_geo_carry') is not null, "
                            "to_regclass('public.creative_geo_carry_marks') is not null").fetchone()}


def test_0266_applied_as_separate_statements_on_top_of_0264_reaches_its_end_state(db):
    """The integration's path, on the lab's chain (0264 live, so film_take_job is 0264's body before): every statement runs on its
    own, the end-state block (the last DO) passes, every body is 0266's, both tables exist; and a second such apply (a re-run after
    a stop halfway) passes the same way."""
    text = sec_db.MIGRATION_0266.read_text(encoding="utf-8")
    statements = [x for x in sec_db.split_sql(text) if _core(x) not in ("begin;", "commit;")]
    assert len(statements) > 30, len(statements)
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.commit()
        assert sec_db._cut_md5(c, "public.film_take_job(uuid, text)") == "14e7f926fe36b5c7d045aeef96f0aae4", "0264's body first"
    try:
        for attempt in (1, 2):
            ran = _integration_apply(db, text)
            assert not ran[-1].startswith("ERROR"), (attempt, ran[-1])
            assert len(ran) == len(statements), (attempt, len(ran), len(statements))
            with psycopg.connect(db.dsn, autocommit=True) as c:
                got = _end_state(c)
            want = {sig: now_ for sig, _w, now_ in sec_db.BODIES_0266} | {"tables": (True, True)}
            assert got == want, (attempt, got)
    finally:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            c.execute(sec_db.migration_0266_body())
            c.commit()


def test_0266_applied_as_separate_statements_stops_at_the_first_check_and_changes_nothing(db):
    """The same path where the first check refuses (here: film_take_job is not 0264's body nor 0266's): it is the first statement
    that touches anything, so the stop leaves every body, table and grant as it was."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.commit()
        # A drifted film_take_job: 0264's body with one statement more (as a later file would leave it), which the fingerprint sees.
        src = c.execute("select pg_get_functiondef('public.film_take_job(uuid, text)'::regprocedure)").fetchone()[0]
        drifted, n = re.subn(r"^begin$", "begin\n  perform 1;", src, count=1, flags=re.M)
        assert n == 1
        c.execute(drifted)
        c.commit()
        before = _end_state(c)
        procs = c.execute("select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
                          "where n.nspname = 'public'").fetchone()[0]
    try:
        ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        assert ran[-1].startswith("ERROR") and "film_take_job" in ran[-1], ran[-1]
        # Before the refusal only the lock setting ran: the first DO block is the first statement that does anything.
        assert [_core(x) for x in ran[:-1]] == ["set local lock_timeout = '5s';"], ran[:-1]
        with psycopg.connect(db.dsn, autocommit=True) as c:
            assert _end_state(c) == before
            assert c.execute("select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
                             "where n.nspname = 'public'").fetchone()[0] == procs
    finally:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            c.execute(src)
            c.execute(sec_db.migration_0266_body())
            c.commit()


@pytest.mark.parametrize("change, said", [
    ("create role lab_owner_0266 nologin; alter function public.start_film(uuid, text, text) owner to lab_owner_0266",
     "owned by someone other than postgres"),
    ("alter table public.creative_jobs disable trigger creative_jobs_geo_gate", "found no enabled creative_jobs_geo_gate trigger"),
], ids=["foreign-owner", "gate-trigger-disabled"])
def test_lens_the_owner_and_the_gate_trigger_are_refused_by_the_first_check(db, change, said):
    """Lens (low): these were asked only by the end state, so an apply run statement by statement replaced every body and then
    refused. Now the first DO block refuses them, so the split apply stops before anything is replaced."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        sec_db.take_off_0273(c)  # 0273's hunk in start_workflow_run would be refused first, as "neither 0226's nor 0266's"
        c.execute(change)
        stmts = [x for x in sec_db.split_sql(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))]
        c.execute("savepoint s")
        c.execute(stmts[0])                      # set local lock_timeout
        with pytest.raises(psycopg.Error) as e:
            c.execute(stmts[1])                  # the first DO block
        assert said in str(e.value), e.value
        c.rollback()
