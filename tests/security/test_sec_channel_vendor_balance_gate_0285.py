"""0285: a channel-pipeline run is refused BEFORE its hold when a vendor it is configured to spend on is known to be empty or below its
floor (ledger BR-L-235, Lens H2 on #1271), attacked in a real database.

The lab switches ElevenLabs' floor ON (0273 seeds it disabled, BR-L-229) and gives the channel `tts_provider: elevenlabs`, because
that is the configuration the gate exists for: the day the owner switches the floor on, a run on an empty ElevenLabs account must not
pay for a topic, research, a script and a fact-check and then die at the audio stage (rule 6).

What would break, and which test says so:
  a door holds credits (or an API balance) before the gate refuses     test_every_door_refuses_an_empty_voice_vendor_before_any_hold
  the finding: without 0285 the run takes its hold first (failing-first) test_without_0285_a_run_on_an_empty_voice_vendor_takes_its_hold
  a scene repair on an empty generator holds                              test_a_scene_repair_on_an_empty_generator_holds_nothing
  the API / connected app answer a raise as a 500 "retry"               test_the_api_and_the_connected_app_answer_a_typed_503_and_hold_nothing
  the agent run's door lets the route reserve first                       test_the_agent_runs_door_refuses_before_the_route_reserves
  unknown counted as enough or as empty; not recorded or not alerted      test_an_unknown_balance_proceeds_is_recorded_and_alerts_once
  a channel with no voice provider read as checked                        test_a_channel_naming_no_voice_provider_is_recorded_unresolved
  the gate changes anything while the floor is off (today)                test_with_the_seeded_floors_nothing_changes
  a low floor not honoured                                                test_a_balance_below_a_set_floor_is_refused_like_empty
  a member reads the record or the state, or checks another's channel     test_a_member_reads_no_state_and_checks_only_their_own_channels
  the words name the vendor's money                                       (every refusal is checked by `refused`)
  the file is not idempotent; a hand-altered hunk is skipped as done      test_applying_0285_twice_* / test_a_replay_refuses_an_altered_hunk_*
  an anchor that moved is patched somewhere else                          test_a_body_whose_anchor_is_not_found_once_stops_the_file
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import uuid

import psycopg
import pytest

import sec_db
from sec_db import ANON, SERVICE, as_superuser, attest_adults
from sec_api_refund_lab import call, customer, topup
from sec_api_refund_lab import ok as api_ok
import test_sec_scene_regenerate as sr

MIGRATION = sec_db.MIGRATIONS / "0285_channel_vendor_balance_gate.sql"
ROLLBACK = sec_db.REPO / "docs" / "sql" / "rollback_0285_channel_vendor_balance_gate.sql"
MARKER = "-- 0285 channel vendor balance gate {"
SIGS = {
    "approve_storyboard": "public.approve_storyboard(uuid, numeric, text)",
    "request_scene_regenerate": "public.request_scene_regenerate(text, text, text, text, numeric, text)",
    "start_series_episode": "public.start_series_episode(uuid, numeric, text, boolean)",
    "api_create_video": "public.api_create_video(text, text, jsonb, text, text, text)",
    "oauth_create_video": "public.oauth_create_video(text, text, jsonb, text, text)",
}
#: Words a customer must never read about the vendor behind a run (BR-L-021).
MONEY_WORDS = re.compile(r"fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|credits? (ran|run) out|elevenlabs", re.I)
PARAMS = {"topic": "lab", "duration": 60}


# ── the world ───────────────────────────────────────────────────────────────

def _prices(s):
    s.rows("insert into public.credit_prices (unit, credits_per_unit, margin) values ('job_minimum', 1, 0), ('video_minute', 2, 0) "
           "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit, margin = 0 returning 1")


def _floor(s, provider, *, low_below=None, enabled=True):
    s.rows("insert into public.provider_balance_floors (provider, metric, low_below, enabled) values (%s, 'credits', %s, %s) "
           "on conflict (provider, metric) do update set low_below = excluded.low_below, enabled = excluded.enabled returning 1",
           [provider, low_below, enabled])


def _reading(s, provider, remaining, age="0 seconds"):
    s.rows("insert into public.provider_balances (provider, metric, remaining, unit, source, checked_at) "
           "values (%s, 'credits', %s, 'credits', 'api', now() - %s::interval) returning 1", [provider, remaining, age])


def _voice(s, c, provider):
    if provider is None:
        s.rows("update public.channels set agent_config = agent_config - 'tts_provider' where channel_id = %s returning 1", [c.channel])
    else:
        s.rows("update public.channels set agent_config = agent_config || jsonb_build_object('tts_provider', %s::text) "
               "where channel_id = %s returning 1", [provider, c.channel])


def world(s, *, voice="elevenlabs", reading=0, floor=True):
    """A customer workspace (an adult admin, 100 credits, an API key, one ACTIVE channel narrated by ``voice``), ElevenLabs' floor
    switched on (0273 seeds it off) and one fresh ElevenLabs reading of ``reading`` (None: no reading at all)."""
    s.rows("delete from public.provider_balances returning 1")
    _prices(s)
    s.rows("update public.plan_entitlements set value = '1000' where key = 'concurrency' returning 1")
    c = customer(s)
    s.rows("select public.grant_credits(%s, 100, 'lab')", [c.org])
    attest_adults(s, c.actor.uid)
    _voice(s, c, voice)
    _floor(s, "elevenlabs", enabled=floor)
    if reading is not None:
        _reading(s, "elevenlabs", reading)
    return c


def refused(s, actor, query, params=None):
    """The refusal's (sqlstate, word, detail), read inside a savepoint so the world survives it."""
    s.conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(actor.claims())])
    s.conn.execute("set local role " + actor.role)
    try:
        with s.conn.transaction():
            s.conn.execute(query, params)
    except psycopg.Error as e:
        out = (e.sqlstate, str(e).strip().splitlines()[0], e.diag.message_detail or "")
    else:
        out = None
    s.conn.execute("reset role")
    s.conn.execute("select set_config('request.jwt.claims', '', true)")
    assert out is not None, f"not refused: {query}"
    assert out[:2] == ("NS400", "provider_unavailable"), out
    assert not MONEY_WORDS.search(out[2]), out
    return out


def footprint(s, c):
    """What the workspace has held: open credit holds, API holds, render_jobs rows, reserved credits."""
    return (s.value("select count(*) from public.credit_reservations where org_id = %s and status = 'open'", [c.org]),
            s.value("select count(*) from public.api_holds where org_id = %s", [c.org]),
            s.value("select count(*) from public.render_jobs where channel_id = %s", [c.channel]),
            float(s.value("select reserved from public.credit_accounts where org_id = %s", [c.org])))


NOTHING = (0, 0, 0, 0.0)


def storyboard(s, c, seconds=300):
    scenes = [{"n": 1, "name": "Scene 1", "type": "story", "narration": "Line.", "visual": "harbour", "duration_s": seconds}]
    return str(s.value(
        "insert into public.storyboards (channel_id, slug, topic, title, scenes, script, duration_s) "
        "values (%s, %s, 'A topic', 'A title', %s::jsonb, %s::jsonb, %s) returning id",
        [c.channel, "sb-" + uuid.uuid4().hex[:10], json.dumps(scenes),
         json.dumps({"topic": "t", "title": "T", "sections": [{"name": "s", "narration": "Line."}]}), seconds]))


def episode(s, c, seconds=300):
    """A ready series plan with one usable episode, written as finish_series_plan leaves it."""
    plan = str(s.value(
        "insert into public.series_plans (org_id, channel_id, topic, niche, language, n_episodes, duration_s, status, title, report, "
        "result_hash, idempotency_key, request_hash, requested_by, finished_at) values (%s, %s, 'An empire', 'history', 'English', 3, "
        "%s, 'ready', 'A series', '{}'::jsonb, md5('r'), %s, md5('x'), %s, now()) returning id", [c.org, c.channel, seconds, "k-" + uuid.uuid4().hex, c.actor.uid]))
    return str(s.value(
        "insert into public.series_episodes (plan_id, org_id, n, topic, outline, usable, duration_s) "
        "values (%s, %s, 1, 'Episode one of the empire', '{\"working_title\": \"Part 1\"}'::jsonb, true, %s) returning id",
        [plan, c.org, seconds]))


def connection(s, c):
    """A live access token of a connected app with videos:create, limit 500 credits (0093's exchange, as 0191's lab makes one)."""
    cid = s.value("insert into public.oauth_clients (client_name, redirect_uris, ip_hash) values "
                  "('lab', array['https://claude.ai/api/mcp/auth_callback'], %s) returning client_id::text",
                  [hashlib.sha256(uuid.uuid4().bytes).hexdigest()])
    grant = s.value("insert into public.oauth_grants (user_id, org_id, client_id, scopes, resource, monthly_limit_credits, activated_at) "
                    "values (%s, %s, %s, %s, 'https://nightshift-ai.studio/api/mcp', 500, now()) returning id::text",
                    [c.actor.uid, c.org, cid, ["videos:read", "videos:create"]])
    h = hashlib.sha256(("at-" + uuid.uuid4().hex).encode()).hexdigest()
    s.rows("insert into public.oauth_tokens (token_hash, grant_id, kind, expires_at) values (%s, %s, 'access', now() + interval '1 hour') "
           "returning 1", [h, grant])
    return h


def recorded(s, job_id):
    r = s.rows("select state, vendors from public.render_job_vendor_balance where render_job_id = %s", [job_id])
    return r[0] if r else None


# ── the doors ───────────────────────────────────────────────────────────────

def test_every_door_refuses_an_empty_voice_vendor_before_any_hold(conn):
    """The four doors a person presses for a channel run (Run now's check, a storyboard on either backend, a series episode) are
    refused with `provider_unavailable` and leave no hold, no row and nothing reserved."""
    with as_superuser(conn, commit=False) as s:
        c = world(s)
        sid = storyboard(s, c)
        for backend in ("queue", "actions"):
            refused(s, c.actor, "select public.approve_storyboard(%s, 10, %s)", [sid, backend])
        assert s.value("select status from public.storyboards where id = %s", [sid]) == "ready"
        ep = episode(s, c)
        refused(s, c.actor, "select public.start_series_episode(%s, 10, %s)", [ep, f"se:{ep}"])
        assert s.value("select status from public.series_episodes where id = %s", [ep]) == "planned"
        refused(s, c.actor, "select public.run_vendor_balance_check(%s, '{}'::jsonb)", [c.channel])
        assert footprint(s, c) == NOTHING


def test_without_0285_a_run_on_an_empty_voice_vendor_takes_its_hold(conn):
    """The finding, kept as a repro (BR-L-235): with 0285 taken off, the same storyboard approval on an empty ElevenLabs account
    holds the person's credits and queues the run, which would then pay for research and a script and die at the audio stage.
    Applied again, the gate is back."""
    with as_superuser(conn, commit=False) as s:
        c = world(s)
        s.conn.execute(sec_db._without_tx(ROLLBACK.read_text(encoding="utf-8")))
        sid = storyboard(s, c)
        out = call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid])
        assert out.ok, out
        assert footprint(s, c)[0] == 1 and footprint(s, c)[2] == 1, "the hold and the run were taken on an empty voice vendor"
        s.conn.execute(MIGRATION.read_text(encoding="utf-8"))
        sid2 = storyboard(s, c)
        refused(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid2])


def test_a_scene_repair_on_an_empty_generator_holds_nothing(conn):
    """A repair narrates nothing: the vendor it spends on is the scene's generator (kling in the lab's manifest). Its floor is switched
    on and empty: refused before the price is held, no regeneration row, no job. The voice vendor is not asked for a repair."""
    with as_superuser(conn, commit=False) as s:
        c = world(s, reading=1_000_000)
        sr._set_prices(s, sr.PRICES)
        vid = sr._held_video(s, c, f"regen-{uuid.uuid4().hex[:6]}")
        _floor(s, "kling")
        _reading(s, "kling", 0)
        refused(s, c.actor, "select public.request_scene_regenerate(%s, 's000', null, 'same', %s::numeric, %s)",
                [vid, sr.GEN, f"press-{uuid.uuid4().hex}"])
        assert s.value("select count(*) from public.scene_regenerations where video_id = %s", [vid]) == 0
        assert footprint(s, c) == NOTHING
        # The same press with kling fine and ElevenLabs empty: a repair does not narrate, so it is not refused for the voice.
        _reading(s, "kling", 1_000_000)
        _reading(s, "elevenlabs", 0)
        out = call(s, c.actor, "select public.request_scene_regenerate(%s, 's000', null, 'same', %s::numeric, %s)",
                   [vid, sr.GEN, f"press-{uuid.uuid4().hex}"])
        assert out.ok, out
        job = api_ok(out)["render_job_id"]
        assert recorded(s, job)[0] == "ok", recorded(s, job)
        assert [v["role"] for v in recorded(s, job)[1]] == ["scene"]


def test_the_api_and_the_connected_app_answer_a_typed_503_and_hold_nothing(conn):
    with as_superuser(conn, commit=False) as s:
        c = world(s)
        topup(s, c, 5000)
        body = api_ok(call(s, ANON, "select public.api_create_video(%s, %s, %s::jsonb, null, null, null)",
                           [c.key_hash, c.channel, json.dumps(PARAMS)]))
        assert body["status"] == 503 and body["error"]["code"] == "provider_unavailable", body
        assert not MONEY_WORDS.search(body["error"]["message"]) and "Nothing was held or charged" in body["error"]["message"]
        tok = connection(s, c)
        body = api_ok(call(s, ANON, "select public.oauth_create_video(%s, %s, %s::jsonb, %s, null)",
                           [tok, c.channel, json.dumps(PARAMS), "idem-" + uuid.uuid4().hex]))
        assert body["status"] == 503 and body["error"]["code"] == "provider_unavailable", body
        assert footprint(s, c) == NOTHING
        # The control: the same calls on a fine account make the video (and the record says what was known).
        _reading(s, "elevenlabs", 1_000_000)
        body = api_ok(call(s, ANON, "select public.api_create_video(%s, %s, %s::jsonb, null, null, null)",
                           [c.key_hash, c.channel, json.dumps(PARAMS)]))
        assert body["status"] == 201, body
        assert recorded(s, body["data"]["job_id"])[0] == "ok"


def test_the_agent_runs_door_refuses_before_the_route_reserves(conn):
    """/api/agent/run holds in one request and inserts the job in a second, so the gate must answer before the hold: the check
    refuses, and the insert itself is refused too (the last word for any writer of a render_jobs row)."""
    with as_superuser(conn, commit=False) as s:
        c = world(s)
        refused(s, c.actor, "select public.run_vendor_balance_check(%s, %s::jsonb)", [c.channel, json.dumps({"video_provider": "kling"})])
        assert footprint(s, c) == NOTHING
        ref = "rj-" + uuid.uuid4().hex[:12]
        api_ok(call(s, c.actor, "select public.reserve_credits(%s, %s, 10)", [c.org, ref]))
        refused(s, c.actor, "insert into public.render_jobs (channel_id, kind, params, requested_by, credit_ref) "
                            "values (%s, 'daily', %s::jsonb, %s, %s)", [c.channel, json.dumps(PARAMS), c.actor.uid, ref])
        assert footprint(s, c)[2] == 0
        # A fine account: the check answers ok and says nothing else (no state, no amount, no vendor).
        _reading(s, "elevenlabs", 1_000_000)
        assert api_ok(call(s, c.actor, "select public.run_vendor_balance_check(%s, '{}'::jsonb)", [c.channel])) == {"ok": True}


@pytest.mark.parametrize("how", ["no reading", "stale"])
def test_an_unknown_balance_proceeds_is_recorded_and_alerts_once(conn, how):
    with as_superuser(conn, commit=False) as s:
        c = world(s, reading=None)
        if how == "stale":
            _reading(s, "elevenlabs", 1_000_000, age="31 hours")
        s.rows("delete from public.alert_events where kind like 'provider.balance%%' returning 1")
        jobs = []
        for _ in range(2):
            sid = storyboard(s, c)
            out = call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid])
            assert out.ok, out
            jobs.append(api_ok(out)["render_job_id"])
        for j in jobs:
            st, vendors = recorded(s, j)
            assert st == "unknown" and vendors[0]["state"] == "unknown" and vendors[0]["provider"] == "elevenlabs", (st, vendors)
        alerts = s.rows("select kind, channel_id, title, body from public.alert_events where kind like 'provider.balance%%'")
        assert [a[0] for a in alerts] == ["provider.balance_unknown"], alerts
        assert alerts[0][1] is None and c.org not in alerts[0][3] and c.channel not in alerts[0][3]


def test_a_channel_naming_no_voice_provider_is_recorded_unresolved(conn):
    """The channel names no tts_provider, so the runner's environment picks the voice: the database cannot ask, the run goes on, and
    the record says `unresolved`, never "checked". The queue worker asks again with the provider its runner resolves."""
    with as_superuser(conn, commit=False) as s:
        c = world(s, voice=None)
        sid = storyboard(s, c)
        out = call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid])
        assert out.ok, out
        assert recorded(s, api_ok(out)["render_job_id"])[0] == "unresolved"
        # The worker's question (service key), with its runner's ElevenLabs fallback: refused.
        st = api_ok(call(s, SERVICE, "select public.run_vendor_balance_state(%s, 'daily', '{}'::jsonb, null, 'elevenlabs')",
                         [c.channel]))
        assert st["state"] == "empty" and st["role"] == "voice", st
        # A channel's own choice wins over the fallback, as modules/channels.py reads it.
        _voice(s, c, "edge")
        st = api_ok(call(s, SERVICE, "select public.run_vendor_balance_state(%s, 'daily', '{}'::jsonb, null, 'elevenlabs')",
                         [c.channel]))
        assert st["state"] == "unchecked" and st["vendors"][0]["provider"] == "edge", st


def test_with_the_seeded_floors_nothing_changes(conn):
    """Today: ElevenLabs' floor is off (BR-L-229) and no channel run calls Runway, so an empty ElevenLabs reading refuses nothing and
    the run is recorded `unchecked`."""
    with as_superuser(conn, commit=False) as s:
        c = world(s, floor=False)
        sid = storyboard(s, c)
        out = call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid])
        assert out.ok, out
        assert recorded(s, api_ok(out)["render_job_id"])[0] == "unchecked"


def test_a_balance_below_a_set_floor_is_refused_like_empty(conn):
    with as_superuser(conn, commit=False) as s:
        c = world(s, reading=50)
        sid = storyboard(s, c)
        _floor(s, "elevenlabs", low_below=100)
        refused(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid])
        _floor(s, "elevenlabs", low_below=10)
        assert call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid]).ok


def test_a_member_reads_no_state_and_checks_only_their_own_channels(conn):
    with as_superuser(conn, commit=False) as s:
        c = world(s, reading=1_000_000)
        other = customer(s)
        sid = storyboard(s, c)
        job = api_ok(call(s, c.actor, "select public.approve_storyboard(%s, 10, 'queue')", [sid]))["render_job_id"]
        assert recorded(s, job)[0] == "ok"
        for q, p in (("select public.run_vendor_balance_state(%s, 'daily', '{}'::jsonb, null, null)", [c.channel]),
                     ("select public.run_vendor_balance_gate(%s, 'daily', '{}'::jsonb, null)", [c.channel])):
            out = call(s, c.actor, q, p)
            assert not out.ok and out.sqlstate == "42501", out
        out = call(s, c.actor, "select count(*) from public.render_job_vendor_balance")
        assert out.ok and out.rows[0][0] == 0, "RLS: a member reads no record, not even their own run's"
        out = call(s, c.actor, "insert into public.render_job_vendor_balance (render_job_id, state) values (%s, 'ok')", [job])
        assert not out.ok and out.sqlstate == "42501", out
        out = call(s, other.actor, "select public.run_vendor_balance_check(%s, '{}'::jsonb)", [c.channel])
        assert not out.ok and (out.sqlstate, out.error) == ("42501", "forbidden"), out
        out = call(s, ANON, "select public.run_vendor_balance_check(%s, '{}'::jsonb)", [c.channel])
        assert not out.ok and out.sqlstate == "42501", out


# ── the file ────────────────────────────────────────────────────────────────

def _scratch(prefix):
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set")
    name = f"{prefix}_{uuid.uuid4().hex[:8]}"
    return admin, name, sec_db.build(admin, name)


CATALOG = """
select jsonb_build_object(
  'functions', (select jsonb_object_agg(p.oid::regprocedure::text,
                                        jsonb_build_array(md5(p.prosrc), p.proacl::text, p.proconfig, p.provolatile, p.prosecdef))
                  from pg_proc p where p.pronamespace = 'public'::regnamespace),
  'triggers', (select jsonb_object_agg(t.tgname, pg_get_triggerdef(t.oid) || ' ' || t.tgenabled::text)
                 from pg_trigger t where not t.tgisinternal and t.tgrelid = 'public.render_jobs'::regclass),
  'policies', (select jsonb_agg(to_jsonb(x) order by x.policyname) from pg_policies x where x.tablename = 'render_job_vendor_balance'),
  'record_acl', (select relacl::text from pg_class where oid = to_regclass('public.render_job_vendor_balance')),
  'record_rls', (select relrowsecurity from pg_class where oid = to_regclass('public.render_job_vendor_balance')))
"""


def _bodies(c):
    return {k: c.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [v]).fetchone()[0] for k, v in SIGS.items()}


def test_the_file_carries_no_transaction_and_its_guard_comes_first():
    for path in (MIGRATION, ROLLBACK):
        code = [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("--")]
        assert not [ln for ln in code if re.fullmatch(r"(begin|commit|start transaction|rollback)\s*;", ln.strip(), re.I)], path.name
    code = [ln for ln in MIGRATION.read_text(encoding="utf-8").splitlines() if ln.strip() and not ln.lstrip().startswith("--")]
    assert code[0].strip() == "set local lock_timeout = '5s';" and code[1].strip() == "do $$" and "0285 needs 0273" in "\n".join(code[:8])


def test_applying_0285_twice_and_its_rollback_twice_is_one_run_each_and_never_an_error():
    admin, name, dsn = _scratch("ns_run_gate_twice")
    try:
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            off, off_bodies = c.execute(CATALOG).fetchone()[0], _bodies(c)
            assert not any(MARKER in b for b in off_bodies.values())
        sec_db.apply_files(dsn, [MIGRATION])
        with psycopg.connect(dsn, autocommit=True) as c:
            once, once_bodies = c.execute(CATALOG).fetchone()[0], _bodies(c)
            assert all(b.count(MARKER) == 1 for b in once_bodies.values()), once_bodies
        sec_db.apply_files(dsn, [MIGRATION])
        with psycopg.connect(dsn, autocommit=True) as c:
            assert c.execute(CATALOG).fetchone()[0] == once, "a second run of 0285 changed something"
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            rolled = c.execute(CATALOG).fetchone()[0]
            assert _bodies(c) == off_bodies, "the rollback gives every body back byte for byte"
        sec_db.apply_files(dsn, [ROLLBACK])
        with psycopg.connect(dsn, autocommit=True) as c:
            assert c.execute(CATALOG).fetchone()[0] == rolled == off, "a second run of the rollback changed something"
    finally:
        sec_db.drop_database(admin, name)


@pytest.mark.parametrize("fn", list(SIGS))
def test_a_replay_refuses_an_altered_hunk_and_names_the_function(fn):
    admin, name, dsn = _scratch("ns_run_gate_altered")
    try:
        with psycopg.connect(dsn, autocommit=True) as c:
            body = c.execute("select pg_get_functiondef(to_regprocedure(%s))", [SIGS[fn]]).fetchone()[0]
            assert body.count("-- } 0285") == 1
            c.execute(body.replace(MARKER + "\n", MARKER + "\n  -- (a line typed here, inside the hunk)\n", 1))
            before = c.execute(CATALOG).fetchone()[0]
            with pytest.raises(psycopg.Error) as e:
                c.execute(MIGRATION.read_text(encoding="utf-8"))
            assert f"0285: {fn} carries the 0285 marker but not 0285's hunk" in str(e.value), str(e.value)
            assert c.execute(CATALOG).fetchone()[0] == before, "nothing of the file stays"
            # And the rollback still takes the (altered) hunk out by its markers.
            c.execute(ROLLBACK.read_text(encoding="utf-8"))
            assert MARKER not in c.execute("select prosrc from pg_proc where oid = to_regprocedure(%s)", [SIGS[fn]]).fetchone()[0]
    finally:
        sec_db.drop_database(admin, name)


def test_a_body_whose_anchor_is_not_found_once_stops_the_file():
    admin, name, dsn = _scratch("ns_run_gate_anchor")
    try:
        with psycopg.connect(dsn, autocommit=True) as c:
            c.execute(ROLLBACK.read_text(encoding="utf-8"))
            body = c.execute("select pg_get_functiondef(to_regprocedure(%s))", [SIGS["start_series_episode"]]).fetchone()[0]
            c.execute(body.replace("  if not v_ex then\n    v_price", "  if (not v_ex) then\n    v_price", 1))
            before = c.execute(CATALOG).fetchone()[0]
            with pytest.raises(psycopg.Error) as e:
                c.execute(MIGRATION.read_text(encoding="utf-8"))
            assert "0285: the live start_series_episode has 0 copies of its anchor line" in str(e.value), str(e.value)
            assert c.execute(CATALOG).fetchone()[0] == before
    finally:
        sec_db.drop_database(admin, name)


def test_the_rollback_never_drops_a_function_a_live_body_still_calls(conn):
    with as_superuser(conn, commit=False) as s:
        s.rows("create function public.lab_reads_run_gate() returns jsonb language plpgsql as "
               "$f$ begin return public.run_vendor_balance_state('x', 'daily', '{}'::jsonb, null, null); end $f$; select 1")
        with pytest.raises(psycopg.Error) as e:
            with s.conn.transaction():
                s.conn.execute(sec_db._without_tx(ROLLBACK.read_text(encoding="utf-8")))
        assert "lab_reads_run_gate" in str(e.value) and "nothing is dropped" in str(e.value)
        assert s.value("select to_regprocedure('public.run_vendor_balance_state(text, text, jsonb, text, text)') is not null")
