"""Migration 0267, Probe's pass: the gaps the first two lab files left, in a real database.

What would break, and which test says so:
  a routed music quote in auto / fast / quality finds no model, or a        test_every_routed_mode_finds_a_music_model_and_fails_over
  failover in that mode raises or crosses a quality tier
  a music row with api_exposure 'any' or absent reaches the API's or MCP's  test_no_full_list_off_the_web_carries_music
  full list (p_capability null)
  0267 changes sellable_models' answer for any capability but music          test_every_other_capability_lists_what_0192_listed
  0267 changes api_creative_model_ok's answer for any capability but music   test_api_creative_model_ok_answers_as_0188_but_for_music
  a switched-off music row answers an API key "temporarily unavailable"      test_a_switched_off_music_model_is_not_sold_on_the_api_either
  an exact Studio music quote changes price under 0267                       test_an_exact_music_quote_is_priced_as_without_0267
  the rollback NOTICE misses an in-flight status, or names a finished /      test_the_rollback_notice_names_every_in_flight_status_only
  exact job
  a case or white-space variant of music opens an API door                   test_music_spelled_otherwise_opens_no_api_door

Runs in its own scratch database (it commits). Nothing calls a provider; every model, key and user is lab-only.
"""
import hashlib
import json
import os
import uuid

import psycopg
import pytest

import sec_db

ORG = "aaaaaaaa-0000-0000-0000-0000000d0267"
U_A = str(uuid.UUID(int=0xD250A))
API_KEY_HASH = hashlib.sha256(b"probe-0267-lab-key").hexdigest()
SONG = {"prompt": "a calm solo piano piece"}
SM = "public.sellable_models(text, text)"
OK = "public.api_creative_model_ok(text, text)"
#: 0192's closed list: every capability sellable_models knew before 0267.
KNOWN_0192 = ("t2i", "edit", "t2v", "i2v", "tts", "sfx", "upscale", "remove_bg", "voice_change", "dub", "video_upscale",
              "describe", "captions", "expand", "relight", "erase", "video_edit", "video_reframe", "video_remove_bg")
SURFACES = ("web", "api", "mcp")
#: Web music models for the router: id -> (quality_tier, speed_tier). One price (3 credits) so no failover is "dearer than the hold".
MUSIC = {"lab-p-song-a": (1, 3), "lab-p-song-b": (1, 1), "lab-p-song-c": (2, 1), "lab-p-song-d": (2, 0)}
API_SONG = "lab-p-song-api"          # a music row whose api_exposure the tests set to 'any' or remove: hidden unless a test lights it
#: Non-music rows, so the differential tests have something on every branch of the exposure filter.
OTHERS = {"lab-p-img-any": ("t2i", "image", "any"), "lab-p-img-web": ("t2i", "image", "web_only"),
          "lab-p-img-mcp": ("t2i", "image", "web_mcp"), "lab-p-tts-any": ("tts", "audio", "any"),
          "lab-p-cap-any": ("captions", "audio", "any"), "lab-p-tts-none": ("tts", "audio", None)}
IN_FLIGHT = ("planning", "queued", "running", "provider_pending", "processing", "rendering")


def unit_of(mid):
    return "model_" + mid.replace("-", "_") + "_request"


def become(c, role, uid=None):
    c.execute("reset role")
    c.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps({"role": role, **({"sub": uid} if uid else {})})])
    c.execute("select set_config('request.headers', '{}', true)")
    c.execute(f"set local role {role}")


def answer(c, q, p=None):
    """The value, or (sqlstate, first line): two bodies are compared on both."""
    c.execute("savepoint p")
    try:
        row = c.execute(q, p).fetchall()
        c.execute("release savepoint p")
        return ("ok", tuple(row))
    except psycopg.Error as e:
        c.execute("rollback to savepoint p")
        return ("err", e.sqlstate, str(e).splitlines()[0])


class Db:
    def __init__(self, dsn):
        self.dsn = dsn

    def su(self, q, p=None):
        with psycopg.connect(self.dsn, autocommit=True) as c:
            cur = c.execute(q, p)
            return cur.fetchall() if cur.description else None

    def act(self, role, uid, q, p=None):
        with psycopg.connect(self.dsn, autocommit=False) as c:
            become(c, role, uid)
            cur = c.execute(q, p)
            rows = cur.fetchall() if cur.description else None
            c.commit()
            return rows


def spec(output, exposure, extra=None):
    s = {"vendor_model": "lab-vendor", "output": output, "durations_s": [],
         "limits": {"max_prompt_chars": 2000, "max_concurrent_per_org": 50},
         "pricing": {"unit": "request", "provider_usd_per_unit": 0.01, "confirmed": False}}
    if exposure is not None:
        s["api_exposure"] = exposure
    s.update(extra or {})
    return s


@pytest.fixture(scope="module")
def db():
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_probe250_{uuid.uuid4().hex[:8]}"
    d = Db(sec_db.build(admin, name))
    d.su("insert into auth.users (id, email) values (%s,'a@p.io')", [U_A])
    d.su("insert into public.organizations (id, name, slug) values (%s,'P','org-probe-0267')", [ORG])
    d.su("insert into public.org_members (org_id, user_id, email, role) values (%s,%s,'a@p.io','owner')", [ORG, U_A])
    d.su("select public.grant_credits(%s, 1000, 'test')", [ORG])
    d.su("update public.plan_entitlements set value = '1000' where key = 'concurrency'")
    d.su("insert into public.api_settings (org_id, activated_at, activated_by, terms_version) values (%s, now(), %s, 'v1')", [ORG, U_A])
    d.su("insert into public.api_accounts (org_id, balance_cents, paid_total_cents) values (%s, 0, 100000)", [ORG])
    d.su("insert into public.api_keys (org_id, name, key_hash, created_by, scopes) values (%s, 'k', %s, %s, %s)",
         [ORG, API_KEY_HASH, U_A, ["creative:quote", "creative:create", "creative:read"]])
    rows = [{"id": m, "display_name": m, "provider": "acme", "adapter": "audio.lab", "capabilities": ["music"],
             "credit_unit": unit_of(m), "entitlement": "any",
             "spec": spec("audio", "web_only", {"quality_tier": q, "speed_tier": s})} for m, (q, s) in MUSIC.items()]
    rows.append({"id": API_SONG, "display_name": API_SONG, "provider": "acme", "adapter": "audio.lab", "capabilities": ["music"],
                 "credit_unit": unit_of(API_SONG), "entitlement": "any", "spec": spec("audio", "any")})
    rows += [{"id": m, "display_name": m, "provider": "acme", "adapter": f"{out}.lab", "capabilities": [cap],
              "credit_unit": unit_of(m), "entitlement": "any", "spec": spec(out, exp)} for m, (cap, out, exp) in OTHERS.items()]
    d.su("select public.sync_model_registry(%s::jsonb)", [json.dumps(rows)])
    for m in [*MUSIC, API_SONG]:
        d.su("select public.record_model_probe(%s, 'audio.lab', 'lab-vendor', 'music', true, null, null, 10, 100, 'security-lab')", [m])
    for m, (cap, out, _) in OTHERS.items():
        d.su("select public.record_model_probe(%s, %s, 'lab-vendor', %s, true, null, null, 10, 100, 'security-lab')", [m, f"{out}.lab", cap])
    d.su("update public.model_registry set availability = 'beta' where id = any (%s)", [[*MUSIC, *OTHERS]])
    prices = ", ".join(f"('{unit_of(m)}', 3, 0)" for m in [*MUSIC, API_SONG, *OTHERS])
    d.su(f"insert into public.credit_prices (unit, credits_per_unit, margin) values {prices}, ('job_minimum', 1, 0) "
         "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit, margin = excluded.margin")
    try:
        yield d
    finally:
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


_n = [0]


def routed_job(db, mode, worker):
    _n[0] += 1
    route = db.act("authenticated", U_A, "select public.quote_creative_route(%s, 'music', %s, %s::jsonb)",
                   [ORG, mode, json.dumps(SONG)])[0][0]
    job = db.act("authenticated", U_A, "select public.create_creative_job(%s::uuid, 'music', %s, %s::jsonb, %s, %s, %s::numeric)",
                 [ORG, route["model"], json.dumps(SONG), mode, f"p250-{mode}-{_n[0]}", route["credits"]])[0][0]["job"]
    got = db.act("service_role", None, "select id::text, routed_model from public.claim_creative_job(%s)", [worker])
    assert got and got[0][0] == job["id"], got
    return route, job["id"], got[0][1]


def drain(db, worker):
    for (jid,) in db.su("select id::text from public.creative_jobs where worker_id = %s and status = 'running'", [worker]):
        db.act("service_role", None, "select public.finish_creative_job(%s, %s, false, null, null, 'test_drain', 'drained')", [jid, worker])


@pytest.mark.parametrize("mode", ["auto", "cheap", "fast", "quality"])
def test_every_routed_mode_finds_a_music_model_and_fails_over(db, mode):
    worker = f"p250-w-{mode}"
    try:
        route, jid, first = routed_job(db, mode, worker)
        assert route["model"] in MUSIC and first == route["model"], route
        assert float(route["credits"]) == 3.0, route
        if mode == "fast":
            assert first == "lab-p-song-a", route                       # the fastest tier
        if mode == "quality":
            assert MUSIC[first][0] == 2, route                           # the best quality tier
        held = db.su("select r.amount::float, r.status from public.credit_reservations r "
                     "join public.creative_jobs j on j.credit_ref = r.job_id where j.id = %s", [jid])
        assert held == [(3.0, "open")], held                             # the hold is the quote
        moved = db.act("service_role", None, "select public.reroute_creative_job(%s, %s, 'unreachable')", [jid, worker])[0][0]
        assert moved and moved["model"] in MUSIC and moved["model"] != first, moved
        assert float(moved["credits"]) <= 3.0, moved                     # never dearer than the hold
        q0, q1 = MUSIC[first][0], MUSIC[moved["model"]][0]
        if mode == "quality":
            assert q1 == q0, (first, moved)
        if mode == "auto":
            assert q1 >= q0, (first, moved)
        assert db.su("select routed_model, fallback_from, capability from public.creative_jobs where id = %s", [jid]) == \
            [(moved["model"], first, "music")]
    finally:
        drain(db, worker)


@pytest.mark.parametrize("exposure", ["any", None, "web_mcp", "ANY"])
def test_no_full_list_off_the_web_carries_music(db, exposure):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        if exposure is None:
            c.execute("update public.model_registry set spec = spec - 'api_exposure' where id = %s", [API_SONG])
        else:
            c.execute("update public.model_registry set spec = jsonb_set(spec, '{api_exposure}', to_jsonb(%s::text)) where id = %s",
                      [exposure, API_SONG])
        c.execute("update public.model_registry set availability = 'beta' where id = %s", [API_SONG])
        for role, uid in (("authenticated", U_A), ("service_role", None)):
            become(c, role, uid)
            web = [r[0] for r in c.execute("select id from public.sellable_models(null, 'web')")]
            assert API_SONG in web, (exposure, role)                     # lit, and the web sells it
            for surface in ("api", "mcp"):
                rows = c.execute("select id, capabilities from public.sellable_models(null, %s)", [surface]).fetchall()
                assert not [r for r in rows if "music" in r[1]], (exposure, role, surface, rows)
                assert c.execute("select count(*) from public.sellable_models('music', %s)", [surface]).fetchone()[0] == 0
                # The other rows still reach the API as 0188 decides: 'any' (and absent) on both, web_mcp on mcp only.
                ids = {r[0] for r in rows}
                assert {"lab-p-img-any", "lab-p-tts-any", "lab-p-tts-none"} <= ids, (surface, ids)
                assert ("lab-p-img-mcp" in ids) == (surface == "mcp"), (surface, ids)
                assert "lab-p-img-web" not in ids and "lab-p-cap-any" not in ids, (surface, ids)
        c.rollback()


def _lists(c):
    out = {}
    for role, uid in (("authenticated", U_A), ("service_role", None)):
        become(c, role, uid)
        for cap in (None, *KNOWN_0192, "no_such_capability"):
            for surface in (*SURFACES, "web ", None):
                got = answer(c, "select * from public.sellable_models(%s, %s)", [cap, surface])
                if got[0] == "ok" and cap is None and surface != "web":
                    # Without 0267 a music row with api_exposure 'any' is in the API's full list (the BR-S6-06 hole 0267 closes):
                    # compared apart, below.
                    got = ("ok", tuple(r for r in got[1] if "music" not in r[3]))
                out[(role, cap, surface)] = got
    c.execute("reset role")
    return out


def test_every_other_capability_lists_what_0192_listed(db):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("update public.model_registry set availability = 'beta' where id = %s", [API_SONG])
        on_0267 = _lists(c)
        sec_db.rollback_0267_on_sale(c)
        assert sec_db.cut_md5(c, SM) == sec_db.SELLABLE_MODELS_0192
        on_0192 = _lists(c)
        diff = {k: (on_0267[k], on_0192[k]) for k in on_0267 if on_0267[k] != on_0192[k]}
        assert diff == {}, diff
        # The rows 0267 took out of the full lists off the web are music rows, and only those.
        become(c, "service_role")
        api_0192 = c.execute("select id from public.sellable_models(null, 'api') where 'music' = any (capabilities)").fetchall()
        assert api_0192 == [(API_SONG,)], api_0192                       # the hole, red on 0192's body
        c.rollback()


def _model_ok(c, caps):
    ids = [r[0] for r in c.execute("select id from public.model_registry order by id")] + ["lab-p-no-such-model"]
    return {(cap, m): answer(c, "select public.api_creative_model_ok(%s, %s)", [cap, m]) for cap in caps for m in ids}


@pytest.mark.parametrize("switched_off", [False, True])
def test_api_creative_model_ok_answers_as_0188_but_for_music(db, switched_off):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        if switched_off:
            # 0124's owner switch, on every lab model: the "temporarily off" branch is what api_creative_model_ok changed.
            c.execute("update public.model_availability_settings set enforced = true")
            c.execute("insert into public.model_availability (scope, target, enabled, reason) "
                      "select 'model', id, false, 'other' from public.model_registry where id like 'lab-p-%' on conflict do nothing")
        caps = (*KNOWN_0192, "no_such_capability", "Music", " music")
        on_0267 = _model_ok(c, caps)
        music_0267 = _model_ok(c, ("music",))
        sec_db.rollback_0267_on_sale(c)
        on_0188 = _model_ok(c, caps)
        music_0188 = _model_ok(c, ("music",))
        diff = {k: (on_0267[k], on_0188[k]) for k in on_0267 if on_0267[k] != on_0188[k]}
        assert diff == {}, diff
        # Captions: never sold to the API, on either body.
        assert {v for (cap, _), v in on_0267.items() if cap == "captions"} == {("ok", ((False,),))}
        # Music: 0188 raised 22023 for every model; 0267 answers false for every model, never "temporarily off".
        assert {v for v in music_0267.values()} == {("ok", ((False,),))}, music_0267
        assert {v[:2] for v in music_0188.values()} == {("err", "22023")}, music_0188
        # Nothing is lost on the way: a lit API model is still answered true when it is on.
        if not switched_off:
            assert on_0267[("t2i", "lab-p-img-any")] == ("ok", ((True,),))
        else:
            assert on_0267[("t2i", "lab-p-img-any")][:2] == ("err", "NS400")
        c.rollback()


def test_a_switched_off_music_model_is_not_sold_on_the_api_either(db):
    """A music row with api_exposure 'any', lit and switched off: 0188's branch would have said "temporarily unavailable" (a word
    for a model the API sells). 0267 answers false, and the API door refuses it as not sold there."""
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("update public.model_registry set availability = 'beta' where id = %s", [API_SONG])
        c.execute("update public.model_availability_settings set enforced = true")
        c.execute("insert into public.model_availability (scope, target, enabled, reason) values ('model', %s, false, 'other') "
                  "on conflict do nothing", [API_SONG])
        assert c.execute("select public.api_creative_model_ok('music', %s)", [API_SONG]).fetchone()[0] is False
        become(c, "anon")
        q = c.execute("select public.api_creative_quote(%s, 'music', %s, %s::jsonb, null)",
                      [API_KEY_HASH, API_SONG, json.dumps(SONG)]).fetchone()[0]
        assert not q.get("ok") and "data" not in q, q
        assert "temporarily" not in json.dumps(q), q
        c.rollback()


def test_an_exact_music_quote_is_priced_as_without_0267(db):
    """The exact Studio path never asked sellable_models: 0267 must not move its price, nor its refusals."""
    def quotes(c):
        become(c, "authenticated", U_A)
        out = {m: answer(c, "select public.quote_creative_job(%s, 'music', %s, %s::jsonb)", [ORG, m, json.dumps(SONG)])
               for m in [*MUSIC, API_SONG, "lab-p-img-any"]}
        c.execute("reset role")
        return out
    with psycopg.connect(db.dsn, autocommit=False) as c:
        on_0267 = quotes(c)
        assert float(on_0267["lab-p-song-a"][1][0][0]["credits"]) == 3.0, on_0267
        sec_db.rollback_0267_on_sale(c)
        assert quotes(c) == on_0267
        c.rollback()


def test_the_rollback_notice_names_every_in_flight_status_only(db):
    workers = []
    try:
        jobs = {}
        for st in (*IN_FLIGHT, "completed", "failed", "cancelled", "expired"):
            w = f"p250-n-{st}"
            workers.append(w)
            _, jid, _ = routed_job(db, "cheap", w)
            jobs[st] = jid
        # An exact music job in flight: the rollback cannot hurt it (exact never fails over), so it is not named.
        exact = db.act("authenticated", U_A, "select public.create_creative_job(%s::uuid, 'music', 'lab-p-song-a', %s::jsonb, "
                       "'exact', 'p250-n-exact', 3)", [ORG, json.dumps(SONG)])[0][0]["job"]["id"]
        with psycopg.connect(db.dsn, autocommit=False) as c:
            for st, jid in jobs.items():
                c.execute("update public.creative_jobs set status = %s where id = %s", [st, jid])
            for allowed in (False, True):
                c.execute("savepoint r")
                notices = []
                c.add_notice_handler(lambda d: notices.append(d.message_primary or ""))
                if allowed:
                    c.execute("update public.model_registry set availability = 'hidden' where 'music' = any (capabilities)")
                    c.execute(sec_db.ROLLBACK_0267.read_text(encoding="utf-8").replace("begin;", "").replace("commit;", ""))
                    assert sec_db.cut_md5(c, SM) == sec_db.SELLABLE_MODELS_0192
                else:
                    with pytest.raises(psycopg.Error) as e:
                        c.execute(sec_db.ROLLBACK_0267.read_text(encoding="utf-8").replace("begin;", "").replace("commit;", ""))
                    assert "these music models are on sale" in str(e.value), e.value
                text = " ".join(notices)
                assert "routed music jobs still in flight" in text, (allowed, notices)
                for st in IN_FLIGHT:
                    assert f"{jobs[st]} (cheap, {st})" in text, (allowed, st, text)
                for st in ("completed", "failed", "cancelled", "expired"):
                    assert jobs[st] not in text, (allowed, st, text)
                assert exact not in text, (allowed, text)
                c.execute("rollback to savepoint r")
            c.rollback()
        got = db.act("service_role", None, "select id::text from public.claim_creative_job('p250-n-exact')")
        assert got and got[0][0] == exact, got
        workers.append("p250-n-exact")
    finally:
        for w in workers:
            drain(db, w)


@pytest.mark.parametrize("cap", ["music", "MUSIC", "Music", " music", "music ", "\tmusic\n", "musіc", "music​"])
def test_music_spelled_otherwise_opens_no_api_door(db, cap):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        c.execute("update public.model_registry set availability = 'beta' where id = %s", [API_SONG])
        become(c, "anon")
        exact = c.execute("select public.api_creative_quote(%s, %s, %s, %s::jsonb, null)",
                          [API_KEY_HASH, cap, API_SONG, json.dumps(SONG)]).fetchone()[0]
        assert not exact.get("ok") and "data" not in exact, (cap, exact)
        for mode in ("auto", "cheap", "fast", "quality"):
            r = c.execute("select public.api_creative_quote(%s, %s, null, %s::jsonb, %s, null)",
                          [API_KEY_HASH, cap, json.dumps(SONG), mode]).fetchone()[0]
            assert not r.get("ok") and "data" not in r, (cap, mode, r)
        job = c.execute("select public.api_creative_create(%s, %s, %s, %s::jsonb, 'exact', 3, %s, %s, null)",
                        [API_KEY_HASH, cap, API_SONG, json.dumps(SONG), f"p250-api-{abs(hash(cap))}", "e" * 64]).fetchone()[0]
        assert not job.get("ok") and "data" not in job, (cap, job)
        c.execute("reset role")
        assert c.execute("select count(*) from public.creative_jobs where capability = 'music' and payer = 'api_balance'").fetchone()[0] == 0
        c.rollback()
