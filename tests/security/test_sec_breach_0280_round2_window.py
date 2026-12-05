"""Breach, PR #786 round 2 (migration 0280, the failed-job cap): the window's edges, retry_at, Retry-After and the renamed count.

Round 2 rounds retry_at UP to the next whole second, answers a failed_job_limit 429 with Retry-After = ceil(retry_at - now), and
renames the API's count to failed_jobs. Attacked here:

  * the edge of the 24-hour window, inside ONE transaction so that now() is fixed: a refusal exactly 24 hours old has left it, one
    a microsecond younger has not, and the retry_at named then is after now()
  * "retry at retry_at" as a property: with the clock moved to retry_at (every counted refusal shifted back by retry_at - now(),
    which is what the gate sees when time passes) the create is accepted, and one second earlier it is still refused, so retry_at
    is the EARLIEST whole second, for fractional and whole-second finish times alike
  * the API answer's sentence names the same rounded-up minute in any session time zone, including the 45- and 30-minute offsets
  * Retry-After (command-center/lib/api/http.ts toWire, compiled as is): only digits, never a retry before retry_at, and a
    retry_at that is not the database's exact shape (a CR/LF, a number) falls back to the generic value instead of reaching a header
  * the renamed count: the API answers failed_jobs (no stale `failed` key) with the caller's organization's count only

All PASS on c49d823a3: properties verified, kept as regression tests. Lab database only, fake orgs and fake keys.
"""

import json
import shutil
import subprocess
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import psycopg
import pytest

from test_sec_failed_job_cap import (  # noqa: E402  helpers only, no tests
    DETAIL_RE,
    api_create,
    api_org,
    counted_finish_times,
    fail,
    press,
    refused,
    utc,
)
from test_sec_workflows import claims, db  # noqa: F401  (db: this module's own scratch database)

REPO = Path(__file__).resolve().parents[2]
HTTP_TS = REPO / "command-center" / "lib" / "api" / "http.ts"


@pytest.fixture(scope="module", autouse=True)
def _many_runs_at_once(db):
    db.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")


def parse_z(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def in_one_tx(db, o, setup_sql, setup_args):
    """Run `setup_sql` as the superuser and then a Studio press as the owner, in ONE transaction (one now()), and roll back.
    Returns (now, job or None, (sqlstate, word, detail) or None)."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        try:
            now = c.execute("select now()").fetchone()[0]
            c.execute(setup_sql, setup_args)
            c.execute("select set_config('request.jwt.claims', %s, true)", [claims("authenticated", o.owner)])
            c.execute("set local role authenticated")
            try:
                job = c.execute("select public.create_creative_job(%s, 't2i', 'img-a', '{\"prompt\":\"x\"}'::jsonb, 'exact', %s, 4)",
                                [o.org, f"edge-{uuid.uuid4()}"]).fetchone()[0]
                return now, job, None
            except psycopg.Error as e:
                return now, None, (e.sqlstate, str(e).splitlines()[0], e.diag.message_detail or "")
        finally:
            c.rollback()


# ── the edge of the window, one now() ───────────────────────────────────────

def test_a_refusal_exactly_24_hours_old_has_left_the_window(db):
    o = db.new_org()
    fail(db, o, 5)
    oldest = db.su("select id from public.creative_jobs where org_id = %s and status = 'failed' order by finished_at, id limit 1",
                   [o.org])[0][0]
    _now, job, refusal = in_one_tx(db, o, "update public.creative_jobs set finished_at = now() - interval '24 hours' where id = %s",
                                   [oldest])
    assert refusal is None and job["job"]["status"] == "queued", refusal


def test_a_refusal_a_microsecond_inside_the_window_counts_and_retry_at_is_after_now(db):
    o = db.new_org()
    fail(db, o, 5)
    oldest = db.su("select id from public.creative_jobs where org_id = %s and status = 'failed' order by finished_at, id limit 1",
                   [o.org])[0][0]
    now, job, refusal = in_one_tx(
        db, o, "update public.creative_jobs set finished_at = now() - interval '24 hours' + interval '1 microsecond' where id = %s",
        [oldest])
    assert job is None and refusal[:2] == ("NS429", "failed_job_limit"), (job, refusal)
    m = DETAIL_RE.match(refusal[2])
    assert m and int(m.group(1)) == 5, refusal
    frees = now + timedelta(microseconds=1)
    assert parse_z(m.group(2)) >= frees, (m.group(2), frees)
    assert m.group(2) == utc(frees - timedelta(hours=24)), "not the earliest whole second at or after the moment the window frees"


@pytest.mark.parametrize("offset_us", [0, 1, 499_999, 500_000, 999_999])
def test_retry_at_is_the_earliest_whole_second_a_create_is_accepted(db, offset_us):
    """Moving the clock to retry_at = shifting every refusal back by retry_at - now(): accepted. One second earlier: refused."""
    o = db.new_org()
    fail(db, o, 5)
    db.su("update public.creative_jobs set finished_at = date_trunc('second', now()) - interval '3 hours' "
          "+ make_interval(secs => %s::double precision / 1e6) where org_id = %s and status = 'failed'", [offset_us, o.org])
    _n, retry_at = refused(lambda: press(db, o))
    assert retry_at == utc(counted_finish_times(db, o.org)[0])
    shift = ("update public.creative_jobs set finished_at = finished_at - (%s::timestamptz - now() - %s::interval) "
             "where org_id = %s and status = 'failed'")
    _now, job, refusal = in_one_tx(db, o, shift, [retry_at, "0 seconds", o.org])
    assert refusal is None and job["job"]["status"] == "queued", f"a retry AT retry_at {retry_at} was refused again: {refusal}"
    _now, job, refusal = in_one_tx(db, o, shift, [retry_at, "1 second", o.org])
    assert job is None and refusal[:2] == ("NS429", "failed_job_limit"), f"retry_at {retry_at} is not the earliest second"


# ── the API's sentence and its count ────────────────────────────────────────

@pytest.mark.parametrize("tz", ["UTC", "Asia/Kathmandu", "Pacific/Chatham", "Pacific/Marquesas", "Asia/Kolkata", "America/St_Johns"])
def test_the_api_sentence_names_the_same_rounded_up_minute_in_any_session_time_zone(db, tz):
    cases = {"2026-12-05T12:00:00Z": "2026-12-05 12:00", "2026-12-05T12:00:01Z": "2026-12-05 12:01",
             "2026-12-05T23:59:59Z": "2026-12-06 00:00", "2026-12-31T23:59:30Z": "2027-01-01 00:00"}
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute(f"set local timezone = '{tz}'")
        for at, minute in cases.items():
            out = c.execute("select public.api_creative_refusal('NS429', 'failed_job_limit', %s)",
                            [f"failed=5 limit=5 retry_at={at}"]).fetchone()[0]
            e = out["error"]
            assert e["retry_at"] == at and e["failed_jobs"] == 5 and "failed" not in e, (tz, e)
            assert f"Try again after {minute} UTC" in e["message"], (tz, at, e["message"])
        c.rollback()


def test_the_api_names_failed_jobs_for_the_callers_organization_only(db):
    a, b = api_org(db), api_org(db)
    for i in range(4):
        db.worker(api_create(db, b, f"b-{i}")["data"]["id"], ok=False, code="policy")
    in_flight = [api_create(db, b, f"b-late-{i}")["data"]["id"] for i in range(3)]  # accepted at 4, refused later: B ends at 7
    for j in in_flight:
        db.worker(j, ok=False, code="policy")
    for i in range(5):
        db.worker(api_create(db, a, f"a-{i}")["data"]["id"], ok=False, code="policy")
    ea, eb = api_create(db, a, "a-6")["error"], api_create(db, b, "b-8")["error"]
    assert ea["failed_jobs"] == 5 and "failed" not in ea and ea["retry_at"] == utc(counted_finish_times(db, a.org)[0]), ea
    # B at 7: the window frees when its 3rd oldest leaves (n - limit + 1).
    assert eb["failed_jobs"] == 7 and eb["retry_at"] == utc(counted_finish_times(db, b.org)[2]), eb


# ── Retry-After, compiled from the app's own source ─────────────────────────

DRIVER = r"""
const m = await import(process.argv[2]);
const out = [];
const wire = (details, now) => m.toWire({ ok: false, status: 429, code: "failed_job_limit", message: "x", details }, "req_x", now);
const base = Date.parse("2026-12-05T10:00:00Z");
for (const nowOff of [0, 1, 250, 999, 1000, 59_999]) {
  for (const atOff of [-5_000, 0, 1_000, 1_001, 86_399_000, 86_400_000]) {
    const now = base + nowOff, at = new Date(base + atOff - ((base + atOff) % 1000)).toISOString().replace(/\.\d{3}Z$/, "Z");
    out.push({ kind: "sweep", now, at, ra: wire({ failed_jobs: 5, limit: 5, retry_at: at }, now).headers["retry-after"] });
  }
}
for (const at of ["2026-12-05T10:00:01Z\r\nSet-Cookie: s=1", "2026-12-05T10:00:01Z ", 1e308, null, "9999-12-31T23:59:59Z",
                  "2026-12-05T10:00:01.5Z", "+275760-09-13T00:00:00Z"]) {
  out.push({ kind: "odd", at, ra: wire({ failed_jobs: 5, limit: 5, retry_at: at }, base).headers["retry-after"] });
}
const other = m.toWire({ ok: false, status: 429, code: "run_limit_reached", message: "x", details: { retry_at: "2030-01-01T00:00:00Z" },
                        retryAfter: 60 }, "req_x", base).headers["retry-after"];
out.push({ kind: "other", ra: other });
console.log(JSON.stringify(out));
"""


def _toWire_results(tmp_path):
    node = shutil.which("node")
    esbuild = REPO / "command-center" / "node_modules" / ".bin" / "esbuild"
    if not node or not esbuild.exists():
        pytest.skip("node and command-center's esbuild are needed to compile http.ts (npm ci in command-center)")
    out = tmp_path / "http.mjs"
    subprocess.run([str(esbuild), str(HTTP_TS), "--format=esm", "--platform=node", f"--outfile={out}", "--log-level=error"],
                   check=True, timeout=120)
    drv = tmp_path / "drive.mjs"
    drv.write_text(DRIVER)
    res = subprocess.run([node, str(drv), str(out)], capture_output=True, text=True, check=True, timeout=60)
    return json.loads(res.stdout)


def test_retry_after_is_digits_never_before_retry_at_and_never_carries_the_detail(tmp_path):
    rows = _toWire_results(tmp_path)
    for r in rows:
        assert isinstance(r["ra"], str) and r["ra"].isdigit() and int(r["ra"]) >= 1, r
    for r in (r for r in rows if r["kind"] == "sweep"):
        at = datetime.strptime(r["at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp() * 1000
        assert r["now"] + int(r["ra"]) * 1000 >= at, f"Retry-After {r['ra']} s from {r['now']} lands before retry_at {r['at']}"
        # And not a whole second later than needed.
        assert r["now"] + (int(r["ra"]) - 1) * 1000 < at or int(r["ra"]) == 1, r
    odd = {json.dumps(r["at"]): r["ra"] for r in rows if r["kind"] == "odd"}
    for bad in ('"2026-12-05T10:00:01Z\\r\\nSet-Cookie: s=1"', '"2026-12-05T10:00:01Z "', "1e+308", "null",
                '"2026-12-05T10:00:01.5Z"', '"+275760-09-13T00:00:00Z"'):
        assert odd[bad] == "60", (bad, odd[bad])
    assert int(odd['"9999-12-31T23:59:59Z"']) > 10**10  # a far date is still digits, no exponent, no overflow to Infinity
    assert [r["ra"] for r in rows if r["kind"] == "other"] == ["60"], "another 429's Retry-After must not read a retry_at"
