"""Breach, PR #978: attacks on 0263 (owner_provider_spend: a failed_call row adds no units), its rollback and the one-off that
removes a film take's duplicate cost row.

Every test here passed when written: each pins a property an attack tried to break and could not. What would break:

* a caller who is not a platform admin (anon, the service key, a customer, a viewer of the operator's own organization, an anon
  token carrying the operator's uid) reading the platform's whole provider spend;
* a customer writing a creative_job_costs row (directly, or through record_creative_job_cost) to hide or inflate units, the only
  way a look-alike 'Failed_Call' or a padded ' failed_call ' price_source could ever reach the table;
* the service key no longer reading creative_job_costs: the workers' has_cost (modules/creative_worker.py) would read "no row"
  for every resumed call and write a second one;
* ``units`` reading a number that was not measured, or 0 where it is unknown, in a mixed group;
* p_days at its edges raising, or reaching past 180 days;
* a replay of 0263 over its own body failing, or leaving a stripped SECURITY DEFINER / search_path / anon grant in place;
* the rollback leaving 0106's grants or security other than 0106's;
* the one-off listing or deleting a row that is not a second copy of one call, or leaving the append-only trigger off.

Every world is built inside one transaction that is rolled back.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import psycopg
import pytest

from sec_db import ANON, REPO, SERVICE, Actor, acting, as_superuser

D = Decimal
SPEND = "select * from public.owner_provider_spend(%s)"
COLUMNS = ["day", "provider", "usd", "usd_priced", "unpriced_rows", "units", "unit", "runs"]
MIGRATION = REPO / "supabase" / "migrations" / "0263_provider_spend_failed_calls.sql"
ROLLBACK = REPO / "docs" / "sql" / "rollback_0263_provider_spend_failed_calls.sql"
ONEOFF = REPO / "docs" / "sql" / "oneoff_duplicate_film_cost_rows.sql"
BODY_0106 = "dc5aaeb7ce9899dee21104238a0fada5"
BODY_0263 = "670f40d507fc4012a63a9d686ee18404"
FOLDED = ("select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), "
          "'[[:space:]]+', ' ', 'g')) from pg_proc p where p.oid = 'public.owner_provider_spend(integer)'::regprocedure")
SECURITY = ("select p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'execute'), "
            "has_function_privilege('service_role', p.oid, 'execute'), has_function_privilege('authenticated', p.oid, 'execute') "
            "from pg_proc p where p.oid = 'public.owner_provider_spend(integer)'::regprocedure")


def _day(ago=0):
    return (datetime.now(timezone.utc) - timedelta(days=ago)).strftime("%Y-%m-%d")


def _sql(path):
    return "\n".join(ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() not in ("begin;", "commit;"))


def _job(su, org, *, payer="credits", capability="i2v", film=False):
    if film:
        # A film take's job (0198) needs a film, segment and take; the one-off reads only payer, film_take_id and capability, so
        # the lab writes those three directly, with the guards and foreign keys off for this one insert.
        su.conn.execute("set local session_replication_role = replica")
        try:
            return su.value(
                "insert into public.creative_jobs (org_id, capability, requested_model, routed_model, params, status, "
                "quoted_credits, charged_credits, payer, film_take_id, submit_started_at, finished_at) "
                "values (%s, %s, 'm', 'm', '{}', 'completed', 0, 0, 'film', gen_random_uuid(), now(), now()) returning id",
                [org, capability])
        finally:
            su.conn.execute("set local session_replication_role = origin")
    return su.value(
        "insert into public.creative_jobs (org_id, capability, requested_model, routed_model, params, status, "
        "quoted_credits, charged_credits, payer, submit_started_at, finished_at) "
        "values (%s, %s, 'm', 'm', '{}', 'failed', 1, 0, %s, now(), now()) returning id", [org, capability, payer])


def _cc(su, job, org, provider, *, unit="second", qty=None, usd=None, source=None, model=None, ago=0, at="09:00:00"):
    return su.value(
        "insert into public.creative_job_costs (job_id, org_id, provider, vendor_model, unit, quantity, usd_estimate, price_source, "
        "recorded_at) values (%s, %s, %s, %s, %s, %s, %s, %s, %s::timestamptz) returning id",
        [job, org, provider, model, unit, qty, usd, source, f"{_day(ago)} {at}+00"])


def spend(conn, who, prefix, days=30):
    with acting(conn, who) as s:
        out = s.run(SPEND, [days])
    assert out.ok, out
    return {(r[0], r[1]): dict(zip(COLUMNS, r)) for r in out.rows if r[1] and r[1].startswith(prefix)}


# ── who may call it ──────────────────────────────────────────────────────────


def test_anon_and_the_service_key_cannot_execute_it(conn):
    for who in (ANON, SERVICE):
        with acting(conn, who) as s:
            out = s.run(SPEND, [30])
        assert not out.ok and out.sqlstate == "42501", (who, out)


def test_an_anon_token_carrying_the_operators_uid_is_refused(conn, sc):
    forged = Actor("forged-anon", "anon", sc.operator.uid, sc.operator.email)
    with acting(conn, forged) as s:
        out = s.run(SPEND, [30])
    assert not out.ok and out.sqlstate == "42501", out


def test_every_signed_in_non_admin_is_refused_inside_the_function(conn, sc):
    for who in (sc.alice.actor, sc.bob.actor, sc.stranger, sc.dana):
        with acting(conn, who) as s:
            out = s.run(SPEND, [None])
        assert not out.ok and out.sqlstate == "42501" and "platform admin only" in (out.error or ""), (who.name, out)


# ── who may write what it reads ──────────────────────────────────────────────


def test_a_customer_cannot_write_a_cost_row_to_hide_or_inflate_units(conn, sc):
    with as_superuser(conn, commit=False) as su:
        job = _job(su, sc.alice.org)
    with acting(conn, sc.alice.actor) as s:
        direct = s.run("insert into public.creative_job_costs (job_id, org_id, provider, unit, quantity, price_source) "
                       "values (%s, %s, 'lab-forge', 'second', 0, 'failed_call')", [job, sc.alice.org])
        rpc = s.run("select public.record_creative_job_cost(%s, 'lab-forge', null, null, 'second', 999, null, 'Failed_Call')", [job])
        seen = s.run("select count(*) from public.creative_job_costs")
    assert not direct.ok and direct.sqlstate == "42501", direct
    assert not rpc.ok and rpc.sqlstate == "42501", rpc
    assert seen.ok and seen.rows[0][0] == 0   # RLS: a customer reads no cost row at all


def test_the_service_key_reads_a_jobs_cost_row_so_has_cost_never_writes_a_second(conn, sc):
    with as_superuser(conn, commit=False) as su:
        job = _job(su, sc.alice.org)
        with acting(conn, SERVICE, commit=True) as s:   # a savepoint released into the outer transaction, which is rolled back
            before = s.run("select id from public.creative_job_costs where job_id = %s limit 1", [job])
            wrote = s.run("select public.record_creative_job_cost(%s, 'lab-has', null, null, 'second', 10, null, ' failed_call ')",
                          [job])
            after = s.run("select id, price_source from public.creative_job_costs where job_id = %s limit 1", [job])
        assert before.ok and before.rows == []
        assert wrote.ok, wrote
        assert after.ok and len(after.rows) == 1 and after.rows[0][1] == "failed_call", after   # padded: stored trimmed
        r = spend(conn, sc.operator, "lab-has")[(_day(), "lab-has")]
    assert r["units"] is None and r["unpriced_rows"] == 1   # and it is read as the failed call it is


def test_anon_reads_no_cost_row(conn):
    with acting(conn, ANON) as s:
        out = s.run("select count(*) from public.creative_job_costs")
    assert not out.ok and out.sqlstate == "42501", out


# ── units: never a number that was not measured, never 0 for unknown ─────────


def test_failed_calls_of_quantity_zero_or_null_still_read_unknown_not_zero(conn, sc):
    with as_superuser(conn, commit=False) as su:
        for q in (0, None, 7):
            _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz1", qty=q, source="failed_call")
        r = spend(conn, sc.operator, "lab-bz")[(_day(), "lab-bz1")]
    assert r["units"] is None and r["usd"] is None and r["usd_priced"] is None and r["unpriced_rows"] == 3


def test_a_failed_call_with_another_unit_adds_nothing_and_leaves_the_measured_units(conn, sc):
    # Sentinel F3: the failed call adds no units, so its unit must not decide the day's (it once read NULL / 'mixed').
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz2", unit="second", qty=10, usd=D("0.40"), source="lab price")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz2", unit="image", qty=None, source="failed_call")
        r = spend(conn, sc.operator, "lab-bz")[(_day(), "lab-bz2")]
    assert (r["units"], r["unit"]) == (D("10"), "second")
    assert r["usd"] is None and r["usd_priced"] == D("0.40") and r["unpriced_rows"] == 1


def test_a_failed_call_with_no_unit_adds_nothing_and_leaves_the_measured_units(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz3", qty=4, usd=D("0.10"), source="lab price")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz3", unit=None, qty=5, source="failed_call")
        r = spend(conn, sc.operator, "lab-bz")[(_day(), "lab-bz3")]
    assert (r["units"], r["unit"]) == (D("4"), "second")


def test_a_failed_call_beside_an_unpriced_delivered_row_without_quantity_reads_unknown(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz4", qty=None)                   # delivered, quantity not reported
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz4", qty=6, usd=D("0.2"), source="lab price")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz4", qty=9, source="failed_call")
        r = spend(conn, sc.operator, "lab-bz")[(_day(), "lab-bz4")]
    assert r["units"] is None and r["unpriced_rows"] == 2 and r["usd"] is None


def test_a_failed_call_never_lends_its_seconds_to_another_day_or_provider(conn, sc):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz5", qty=3, usd=D("0.1"), source="lab price")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz5", qty=50, source="failed_call", ago=1)
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-bz6", qty=50, source="failed_call")
        out = spend(conn, sc.operator, "lab-bz")
    assert out[(_day(), "lab-bz5")]["units"] == D("3") and out[(_day(), "lab-bz5")]["usd"] == D("0.1")
    assert out[(_day(1), "lab-bz5")]["units"] is None
    assert out[(_day(), "lab-bz6")]["units"] is None


# ── p_days at its edges ──────────────────────────────────────────────────────


@pytest.mark.parametrize("days,today_in,old_in", [
    (None, True, False), (0, True, False), (-1, True, False), (-2147483648, True, False),
    (2147483647, True, True), (180, True, True), (181, True, True),
])
def test_p_days_is_clamped_to_one_through_180_and_never_raises(conn, sc, days, today_in, old_in):
    with as_superuser(conn, commit=False) as su:
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pd", qty=1, source="failed_call", at="00:00:01")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pd", qty=1, source="failed_call", ago=179, at="00:00:01")
        _cc(su, _job(su, sc.alice.org), sc.alice.org, "lab-pd", qty=1, source="failed_call", ago=180, at="23:59:59")
        out = spend(conn, sc.operator, "lab-pd", days)
    assert ((_day(), "lab-pd") in out) is today_in
    assert ((_day(179), "lab-pd") in out) is old_in
    assert (_day(180), "lab-pd") not in out   # never past 180 days, however large p_days is


# ── the drift guard and the rollback ─────────────────────────────────────────


def test_0263_replays_on_its_own_body_and_restores_a_stripped_security(conn):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute("alter function public.owner_provider_spend(integer) security invoker")
        su.conn.execute("alter function public.owner_provider_spend(integer) reset search_path")
        su.conn.execute("grant execute on function public.owner_provider_spend(integer) to anon, service_role")
        assert su.value(FOLDED) == BODY_0263   # the guard hashes the body only, so it lets the replay through
        su.conn.execute(_sql(MIGRATION))
        secdef, config, anon, service, authed = su.rows(SECURITY)[0]
        assert su.value(FOLDED) == BODY_0263
    assert secdef is True and config == ["search_path=public, pg_temp"], config
    assert (anon, service, authed) == (False, False, True)


def test_the_rollback_refuses_a_foreign_body(conn):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute("create or replace function public.owner_provider_spend(p_days integer default 30) "
                        "returns table (day text, provider text, usd numeric, usd_priced numeric, unpriced_rows bigint, "
                        "units numeric, unit text, runs bigint) language plpgsql security definer set search_path = public, pg_temp "
                        "as $f$ begin return; end $f$")
        with pytest.raises(psycopg.errors.RaiseException, match="neither 0106"):
            su.conn.execute(_sql(ROLLBACK))


def test_the_rollback_restores_0106s_security_and_grants(conn):
    with as_superuser(conn, commit=False) as su:
        su.conn.execute("grant execute on function public.owner_provider_spend(integer) to anon")
        su.conn.execute(_sql(ROLLBACK))
        assert su.value(FOLDED) == BODY_0106
        secdef, config, anon, service, authed = su.rows(SECURITY)[0]
    assert secdef is True and config == ["search_path=public, pg_temp"]
    assert (anon, service, authed) == (False, False, True)


# ── the one-off: only a second copy of one call ──────────────────────────────


def _oneoff_parts():
    text = ONEOFF.read_text(encoding="utf-8")
    read = re.search(r"^with c as \(.*?^ order by job_id, recorded_at;", text, re.S | re.M).group(0)
    block = re.search(r"^-- begin;\n(.*?)^-- commit;", text, re.S | re.M).group(1)
    delete = "\n".join(ln[3:] if ln.startswith("-- ") else ln[2:] for ln in block.splitlines() if ln.startswith("--"))
    return read, delete


PASTE = "ids bigint[] := '{}';"


def _paste(delete, ids):
    assert delete.count(PASTE) == 1, delete
    return delete.replace(PASTE, "ids bigint[] := '{%s}';" % ",".join(str(i) for i in ids))


def test_the_oneoffs_delete_refuses_a_paste_that_is_not_exactly_the_second_copies(conn, sc):
    """Sentinel B-obs2: step 2 once recomputed the predicate, so it deleted whatever was a candidate at that moment, not the
    rows the owner read in step 1. It now deletes only pasted ids, and refuses (raising, so the transaction is rolled
    back) an empty paste, an id pasted twice, or an id that is not a second copy now: a kept row, a failed call, another
    job's row."""
    _read, delete = _oneoff_parts()
    org = sc.alice.org
    with as_superuser(conn, commit=False) as su:
        clip = _job(su, org, film=True)
        kept = _cc(su, clip, org, "lab-op", qty=5, model="v1", at="09:00:00")
        dup = _cc(su, clip, org, "lab-op", qty=5, model="v1", at="09:00:05")
        failed = _cc(su, clip, org, "lab-op", qty=5, model="v1", source="failed_call", at="09:00:06")
        for ids, words in (([], "no id pasted"), ([dup, dup], "pasted twice"), ([dup, kept], "1 of the 2"),
                           ([failed], "0 of the 1")):
            su.conn.execute("savepoint paste")
            with pytest.raises(psycopg.errors.RaiseException, match=words):
                su.conn.execute(_paste(delete, ids))
            su.conn.execute("rollback to savepoint paste")
            assert {r[0] for r in su.rows("select id from public.creative_job_costs where job_id = %s", [clip])} == {
                kept, dup, failed}, ids
        su.conn.execute(_paste(delete, [dup]))
        left = {r[0] for r in su.rows("select id from public.creative_job_costs where job_id = %s", [clip])}
    assert left == {kept, failed}


def test_the_oneoff_lists_and_deletes_only_the_second_copy_of_one_film_call(conn, sc):
    read, delete = _oneoff_parts()
    org = sc.alice.org
    with as_superuser(conn, commit=False) as su:
        clip = _job(su, org, film=True)
        kept = _cc(su, clip, org, "lab-oo", qty=5, model="v1", at="09:00:00")
        dup = _cc(su, clip, org, "lab-oo", qty=5, model="v1", at="09:00:05")
        # Not copies: a narration's two scenes, a credits job's two equal rows, two failed_call rows, two priced rows, a
        # different quantity, a different vendor model, and the same call in another film job.
        tts = _job(su, org, film=True, capability="tts")
        credits = _job(su, org)
        other = _job(su, org, film=True)
        keep = [
            _cc(su, tts, org, "lab-oo", unit="character", qty=40, model="t"),
            _cc(su, tts, org, "lab-oo", unit="character", qty=40, model="t", at="09:00:09"),
            _cc(su, credits, org, "lab-oo", qty=5, model="v1"),
            _cc(su, credits, org, "lab-oo", qty=5, model="v1", at="09:00:09"),
            _cc(su, other, org, "lab-oo", qty=5, model="v1"),
            _cc(su, other, org, "lab-oo", qty=5, model="v1", source="failed_call", at="09:00:09"),
            _cc(su, other, org, "lab-oo", qty=5, model="v1", source="failed_call", at="09:00:10"),
            _cc(su, other, org, "lab-oo", qty=5, model="v1", usd=D("0.5"), source="p", at="09:00:11"),
            _cc(su, other, org, "lab-oo", qty=5, model="v1", usd=D("0.5"), source="p", at="09:00:12"),
            _cc(su, other, org, "lab-oo", qty=6, model="v1", at="09:00:13"),
            _cc(su, other, org, "lab-oo", qty=5, model="v2", at="09:00:14"),
        ]
        listed = [r for r in su.rows(read) if r[2] in (clip, tts, credits, other)]
        assert [(r[0], r[1]) for r in listed] == [(dup, kept)], listed
        # Step 2 deletes the ids pasted from step 1 and nothing else (only this test's: the lab may hold film jobs of its own).
        su.conn.execute(_paste(delete, [dup]))
        left = {r[0] for r in su.rows("select id from public.creative_job_costs where job_id in (%s, %s, %s, %s)",
                                      [clip, tts, credits, other])}
        enabled = su.value("select tgenabled from pg_trigger where tgname = 'creative_job_costs_append_only'")
    assert left == {kept, *keep}
    assert enabled == "O"   # the append-only trigger is back on before the commit
