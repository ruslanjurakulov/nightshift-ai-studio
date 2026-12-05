"""Breach round 4 on 0266 (head 189dc5d32): the apply model, the rebuilt film_take_job (0264's body plus the carry hunk) and the
resume's claim. Each test here that fails is an open hole (BR-0266R4-n); the rest pin what an attack did not get through.

Runs on test_sec_geo_claim_carry_0266's scratch database and helpers (imported as they are).
"""
from __future__ import annotations

import json

import psycopg
import pytest

import sec_db
from test_sec_geo_claim_carry_0266 import (  # noqa: F401
    G_SETTINGS, carried, db, err, fresh, keyframe_take, org, take_job,
)
from test_sec_geo_claim_carry_0266_breach import _core, _integration_apply


def _statements() -> list[str]:
    return [x for x in sec_db.split_sql(sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
            if _core(x) not in ("begin;", "commit;")]


def _apply_until(db, last: str) -> list[str]:
    """The integration's apply (separate autocommit statements) stopped right after the first statement whose text starts with
    `last` (a dropped connection, a deploy cancelled, a lock wait given up): what ran."""
    ran: list[str] = []
    with psycopg.connect(db.dsn, autocommit=True) as c:
        for stmt in _statements():
            c.execute(stmt)
            ran.append(stmt)
            if _core(stmt).startswith(last):
                return ran
    raise AssertionError(f"no statement starts with {last!r}")


def _as(db, uid, q, p=None):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "authenticated", "sub": uid})])
        c.execute("set local role authenticated")
        c.execute(q, p)
        c.commit()


@pytest.fixture
def off_0266(db):
    """0266 taken off (its rollback, committed), and put back whole in one transaction after the test, whatever it left."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(sec_db.rollback_0266_body())
        c.commit()
    try:
        yield
    finally:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            for fn in ("creative_geo_refusal(text, text)", "creative_geo_carried(public.creative_jobs)",
                       "creative_geo_carry_frozen()", "creative_geo_carry_prune()"):
                if c.execute("select to_regprocedure(%s) is not null", ["public." + fn]).fetchone()[0]:
                    c.execute(f"alter function public.{fn} owner to postgres")
            c.execute(sec_db.migration_0266_body())
            c.commit()


def test_br0266_r4_1_a_split_apply_stopped_after_create_table_lets_a_member_plant_the_country_that_survives_the_rerun(db, off_0266):
    """MEDIUM (needs a split apply and a member in its window). When 0266 is applied statement by statement (the header's own model: 'SAFE STATEMENT BY STATEMENT', the integration
    applied 0264 as 36 statements). `create table if not exists public.creative_geo_carry` commits on its own, and Supabase's default
    privileges grant ALL on it to anon and authenticated with row security OFF until two statements later. A member who writes a row
    in that window (a stop there, or the race on a run that does not stop) keeps it: the rerun's first DO block asks the table's
    shape, not its grants or its rows, and nothing removes a row the starts never wrote. Their segment, started on a Google model
    with NO claim before 0266's start_film was live, then carries the country they typed and every take is made.
    Expected: the take is refused country_unverified (the first check refuses a carry or marks table holding a row no start wrote,
    or the table is created closed in the same statement, e.g. inside one DO block)."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    seg = db.start(o.admin, fid, q["quote_id"])        # 0215's start_film: no claim asked, the whole film held
    assert seg["ok"] is True, seg
    _apply_until(db, "create table if not exists public.creative_geo_carry (")
    granted = db.su("select has_table_privilege('authenticated', 'public.creative_geo_carry', 'INSERT'), "
                    "relrowsecurity from pg_class where oid = 'public.creative_geo_carry'::regclass")[0]
    assert granted == (True, False), granted               # the window: open to every signed-up person, no row security
    _as(db, o.admin, "insert into public.creative_geo_carry (film_segment_id, country, recorded_by) values (%s, 'UZ', %s)",
        [seg["id"], o.admin])
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))   # the rerun the header prescribes
    assert not ran[-1].startswith("ERROR"), ran[-1]
    assert carried(db, seg=seg["id"]) == [("UZ", o.admin)], "the planted row did not survive (the hole is closed)"
    assert db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    try:
        made = take_job(db, tid)
    except psycopg.Error as e:
        made = e
    assert isinstance(made, psycopg.Error) and made.sqlstate == "NS400" and "country_unverified" in str(made), \
        f"a Google take started with no claim was made on the country a member wrote during a split apply: {made}"


def _lab_role(db, name):
    db.su(f"do $r$ begin if not exists (select 1 from pg_roles where rolname = '{name}') then create role {name} nologin; end if; end $r$")
    db.su(f"grant create, usage on schema public to {name}")


def test_br0266_r4_2_a_new_function_owned_by_another_role_is_refused_only_at_the_end_so_a_split_apply_leaves_the_gate_calling_it(db, off_0266):
    """LOW (drift guard; needs a database role, not an API one). The first DO block asks the owner of the six bodies 0266 REPLACES
    (Lens) but not of the four it creates with `create or replace`: a creative_geo_refusal(text, text) already there and owned by
    another role is replaced in place (create or replace keeps the owner), the gate is then replaced to call it, and only the end
    state refuses, after a split apply committed all of it. That role then rewrites the one copy of the allow and block rule as
    it likes: a Google job with no claim is made. Before 0266 (0230's self-contained gate) and after a whole apply it is refused.
    Expected: the first check refuses a creative_geo_refusal, creative_geo_carried, creative_geo_carry_frozen or
    creative_geo_carry_prune that exists and is not owned by postgres, so nothing is replaced."""
    _lab_role(db, "lab_rule_owner_0266")
    db.su("create function public.creative_geo_refusal(p_model text, p_country text) returns jsonb language sql as $f$ select null::jsonb $f$")
    db.su("alter function public.creative_geo_refusal(text, text) owner to lab_rule_owner_0266")
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
    assert ran[-1].startswith("ERROR"), "the split apply passed its end state with a foreign-owned rule"
    with psycopg.connect(db.dsn, autocommit=True) as c:
        live = sec_db._cut_md5(c, "public.creative_jobs_geo_gate()")
        owner = c.execute("select pg_get_userbyid(proowner) from pg_proc where oid = 'public.creative_geo_refusal(text, text)'::regprocedure").fetchone()[0]
        c.execute("set role lab_rule_owner_0266")
        c.execute("create or replace function public.creative_geo_refusal(p_model text, p_country text) returns jsonb "
                  "language sql as $f$ select null::jsonb $f$")
        c.execute("reset role")
    o = org(db)
    try:
        with psycopg.connect(db.dsn, autocommit=False) as c:
            c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": "authenticated", "sub": o.admin})])
            c.execute("set local role authenticated")
            c.execute("select public.create_creative_job(%s, 't2i', %s, %s::jsonb, 'exact', %s, 1000)",
                      [o.org, "google-lab-key", json.dumps({"prompt": "x"}), f"r4-2-{str(o.org)[:12]}"])
            c.rollback()
        made = True
    except psycopg.Error as e:
        made = e
    gate_0266 = dict((sig, now_) for sig, _was, now_ in sec_db.BODIES_0266)["public.creative_jobs_geo_gate()"]
    assert live != gate_0266 and made is not True, \
        f"a split apply left 0266's gate ({live}) calling a rule owned by {owner}, which made a Google job with no claim: {made}"


def test_br0266_r4_3_a_carry_table_owned_by_another_role_is_refused_only_at_the_end_so_a_split_apply_hands_it_the_country(db, off_0266):
    """LOW, the same gap for a table: the first DO block asks creative_geo_carry's kind, columns, constraints, rules, triggers,
    policies and inheritance, but not its owner (only the end state does). A table of exactly this shape owned by another role
    passes the first check; a split apply then makes it live under 0266's gate and refuses at its end. Its owner opens it (a grant
    and a policy), a member writes their own segment's country, and a Google take started with no claim is made.
    Expected: the first check refuses either table when it exists and is not owned by postgres."""
    _lab_role(db, "lab_table_owner_0266")
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    seg = db.start(o.admin, fid, db.quote(o.editor, fid)["quote_id"])     # 0215's start_film: no claim asked
    assert seg["ok"] is True, seg
    _apply_until(db, "create table if not exists public.creative_geo_carry (")
    db.su("alter table public.creative_geo_carry owner to lab_table_owner_0266")
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
    assert ran[-1].startswith("ERROR") and "end state" in ran[-1], ran[-1]
    with psycopg.connect(db.dsn, autocommit=True) as c:
        c.execute("set role lab_table_owner_0266")
        c.execute("grant insert on public.creative_geo_carry to authenticated")
        c.execute("grant usage on sequence public.creative_geo_carry_id_seq to authenticated")
        c.execute("create policy lab_open on public.creative_geo_carry for insert to authenticated with check (true)")
    _as(db, o.admin, "insert into public.creative_geo_carry (film_segment_id, country, recorded_by) values (%s, 'UZ', %s)",
        [seg["id"], o.admin])
    assert db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    try:
        made = take_job(db, tid)
    except psycopg.Error as e:
        made = e
    with psycopg.connect(db.dsn, autocommit=True) as c:
        c.execute("drop policy if exists lab_open on public.creative_geo_carry")
        c.execute("alter table public.creative_geo_carry owner to postgres")
    assert isinstance(made, psycopg.Error) and "country_unverified" in str(made), \
        f"a Google take with no claim at its start was made on a country written into a carry table another role owns: {made}"
