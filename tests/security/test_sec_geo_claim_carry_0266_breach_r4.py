"""Breach round 4 on 0266 (head 189dc5d32): the apply model, the rebuilt film_take_job (0264's body plus the carry hunk) and the
resume's claim. BR-0266R4-1 to -3 failed at 850235086 and pass since the fix; the rest pin what an attack did not get through.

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
    """The integration's apply (separate autocommit statements) stopped right after the first statement whose text holds `last`
    (a dropped connection, a deploy cancelled, a lock wait given up): what ran."""
    ran: list[str] = []
    with psycopg.connect(db.dsn, autocommit=True) as c:
        for stmt in _statements():
            c.execute(stmt)
            ran.append(stmt)
            if last in _core(stmt):
                return ran
    raise AssertionError(f"no statement holds {last!r}")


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
    """MEDIUM, fixed. When 0266 was applied statement by statement, `create table if not exists public.creative_geo_carry` committed
    on its own, and Supabase's default privileges granted ALL on it to anon and authenticated with row security OFF until two
    statements later: a member who wrote a row in that window kept it (the rerun's first check asked the shape, not grants or rows)
    and their segment, started with NO claim before 0266's start_film was live, carried the country they typed.
    Now: each table is created, closed and revoked in ONE statement (no window), and the first check refuses a table holding an API
    grant, or a carried country while no start of 0266's could have written it."""
    o = org(db)
    fid = db.film(o, settings=G_SETTINGS)
    q = db.quote(o.editor, fid)
    seg = db.start(o.admin, fid, q["quote_id"])        # 0215's start_film: no claim asked, the whole film held
    assert seg["ok"] is True, seg
    _apply_until(db, "create table if not exists public.creative_geo_carry (")
    shut = db.su("select has_table_privilege('authenticated', 'public.creative_geo_carry', 'INSERT'), "
                 "has_table_privilege('anon', 'public.creative_geo_carry', 'INSERT'), "
                 "relrowsecurity from pg_class where oid = 'public.creative_geo_carry'::regclass")[0]
    assert shut == (False, False, True), f"the carry table was left open after the statement that made it: {shut}"
    with pytest.raises(psycopg.Error) as e:
        _as(db, o.admin, "insert into public.creative_geo_carry (film_segment_id, country, recorded_by) values (%s, 'UZ', %s)",
            [seg["id"], o.admin])
    assert e.value.sqlstate == "42501", e.value
    # What a stopped apply of the old file could have left: the row planted in its open window (written here as the owner).
    db.su("insert into public.creative_geo_carry (film_segment_id, country, recorded_by) values (%s, 'UZ', %s)", [seg["id"], o.admin])
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))   # the rerun the header prescribes
    assert ran[-1].startswith("ERROR") and "no start of this file could have written them" in ran[-1], ran[-1]
    assert [_core(x) for x in ran[:-1]] == ["set local lock_timeout = '5s';"], "the first check must refuse before anything"
    db.su("delete from public.creative_geo_carry where film_segment_id = %s", [seg["id"]])
    # And a table opened since (a grant to an API role) is refused too.
    db.su("grant select on public.creative_geo_carry to authenticated")
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
    assert ran[-1].startswith("ERROR") and "granted to public, anon or authenticated" in ran[-1], ran[-1]
    db.su("revoke all on public.creative_geo_carry from authenticated")
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
    assert not ran[-1].startswith("ERROR"), ran[-1]
    assert db.claim()["id"] == seg["id"]
    tid = keyframe_take(db, seg["id"])
    db.begin(tid)
    try:
        made = take_job(db, tid)
    except psycopg.Error as e:
        made = e
    assert isinstance(made, psycopg.Error) and made.sqlstate == "NS400" and "country_unverified" in str(made), \
        f"a Google take started with no claim was made on a country written during a split apply: {made}"


def test_br0266_r4_1_a_stray_mark_is_refused_by_the_first_check(db, off_0266):
    """A mark lives inside one transaction (written and deleted around one insert): one found at apply time is not a mark."""
    _apply_until(db, "create table if not exists public.creative_geo_carry_marks (")
    db.su("insert into public.creative_geo_carry_marks (txid, film_take_id) values (1, gen_random_uuid())")
    ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
    db.su("delete from public.creative_geo_carry_marks")
    assert ran[-1].startswith("ERROR") and "only ever holds a row inside one transaction" in ran[-1], ran[-1]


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
    # Fixed: refused by the first check, before any body is replaced.
    assert "creative_geo_refusal (lab_rule_owner_0266) owned by someone other than postgres" in ran[-1], ran[-1]
    assert [_core(x) for x in ran[:-1]] == ["set local lock_timeout = '5s';"], ran[:-1]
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
    """LOW, fixed: the first check asked creative_geo_carry's shape but not its owner (only the end state did), so a table of this
    shape owned by another role passed it, a split apply made it live under 0266's gate, and its owner could open it to members.
    Now the first check refuses either table (and the sequence) when another role owns it, before anything is replaced."""
    _lab_role(db, "lab_table_owner_0266")
    before = None
    with psycopg.connect(db.dsn, autocommit=True) as c:
        before = sec_db._cut_md5(c, "public.creative_jobs_geo_gate()")
    _apply_until(db, "create table if not exists public.creative_geo_carry (")
    db.su("alter table public.creative_geo_carry owner to lab_table_owner_0266")
    try:
        ran = _integration_apply(db, sec_db.MIGRATION_0266.read_text(encoding="utf-8"))
        assert ran[-1].startswith("ERROR") and "public.creative_geo_carry owned by someone other than postgres" in ran[-1], ran[-1]
        assert [_core(x) for x in ran[:-1]] == ["set local lock_timeout = '5s';"], ran[:-1]
        with psycopg.connect(db.dsn, autocommit=True) as c:
            assert sec_db._cut_md5(c, "public.creative_jobs_geo_gate()") == before, "the gate was replaced before the refusal"
    finally:
        db.su("alter table public.creative_geo_carry owner to postgres")
