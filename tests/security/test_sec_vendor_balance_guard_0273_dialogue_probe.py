"""0273's vendor balance guard on 0264's spoken film scene, with BOTH migrations applied (Probe, PR #1271 after main's 0264 landed).

The merge put 0264's film_take_job (a spoken clip records its lines) and film_price (a scene's own sound) under 0273's gates, which
the 0273 suites only drive with silent key frames. What must still hold on a scene that speaks, on a guarded vendor:

* empty: the quote names provider_unavailable on the spoken clip, a stored quote is refused at Start, and a take whose vendor ran
  empty after Start is refused by film_take_job before any job exists; the vendor is never sent the lines; nothing is held or charged;
* unknown: the spoken clip proceeds, its job records vendor_balance_state 'unknown' (never 'ok'), the operator gets ONE alert, and
  the vendor is sent the visual prompt with the lines;
* ok: the same, recorded 'ok', no alert;
* the vendor turning empty between film_take_job and the send: the REAL worker (FilmOrchestrator + FilmRest over the e2e lab's
  PostgREST stand-in) meets 0273's last gate in advance_creative_job, the take ends provider_unavailable (job_ended: the job the
  database ended is not finished again), the vendor is sent nothing, and the take is charged 0.

The clip model here is on Runway (the guarded vendor); the key frame and the narration stay on an unguarded one, so the gate under
test is the spoken clip's alone.
"""

from __future__ import annotations

import json
from decimal import Decimal

import pytest

from test_sec_film_dialogue_0264 import UZ, RU
from test_sec_film_e2e_lab import MP3, MP4, PNG, LabAdapter, Resp, lab  # noqa: F401  (lab is a fixture)
from test_sec_films_money import MODELS, Db, a, db, no_live_segment  # noqa: F401  (db, a, no_live_segment are fixtures)

from modules import film_orchestrator as fo

SPEAK = ("vid-speak-rw", "runway", "video.runway", ["i2v"], "model_vid_speak_rw_second", 2,
         {"durations_s": [5, 10], "audio_out": True, "limits": {"max_prompt_chars": 2000}})
SETTINGS = {"title": "The lighthouse", "language": "en", "target_seconds": 60, "keyframe_model": "img-key",
            "clip_model": SPEAK[0], "voice": {"source": "creative_tts", "model": "tts-a", "voice_id": "voice_lab_1"},
            "captions_mode": "none"}
VISUAL = "a lighthouse at dusk"
SCENES = [{"title": "Open", "narration": "It begins.", "visual_prompt": VISUAL, "planned_seconds": 10,
           "sound_role": "dialogue", "dialogue": [UZ, RU]},
          {"title": "Close", "narration": "It ends.", "visual_prompt": "the lamp goes out", "planned_seconds": 8,
           "first_frame": "previous"}]
SPOKEN = fo.clip_prompt(VISUAL, [UZ, RU])


@pytest.fixture(scope="module")
def speak(db):
    rows = [{"id": m, "display_name": m, "provider": prov, "adapter": ad, "capabilities": caps, "credit_unit": unit,
             "entitlement": "any", "spec": {"vendor_model": "acme-" + m, "output": ad.split(".")[0], **spec}}
            for m, prov, ad, caps, unit, _rate, spec in [*MODELS, SPEAK]]
    db.su("select public.sync_model_registry(%s::jsonb)", [json.dumps(rows)])
    m, _p, ad, caps, unit, rate, _s = SPEAK
    db.su("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, %s, 0) "
          "on conflict (unit) do update set credits_per_unit = excluded.credits_per_unit, margin = 0", [unit, rate])
    db.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')", [m, ad, "acme-" + m, caps[-1]])
    db.su("update public.model_registry set availability = 'beta' where id = %s", [m])
    # The state 0264 is written for (the S2 worker keeps a clip's own sound); without it a spoken scene is refused at the quote.
    db.su("update public.film_studio_settings set clip_sound_kept = true, updated_at = now() where id")
    assert db.su("select provider from public.model_registry where id = %s", [m])[0][0] == "runway"
    return db


@pytest.fixture(autouse=True)
def vendor(speak):
    """Runway guarded (0273's seed: enabled, no floor), the key frame's and the narration's vendor unguarded, no reading, no alert."""
    speak.su("delete from public.provider_balances")
    speak.su("delete from public.provider_balance_floors where provider = 'runway'")
    speak.su("insert into public.provider_balance_floors (provider, metric, low_below, enabled) values ('runway','credits',null,true)")
    speak.su("delete from public.alert_events where kind like 'provider.balance%%'")
    yield speak


def reading(db, remaining):
    db.su("insert into public.provider_balances (provider, metric, remaining, unit, source) "
          "values ('runway', 'credits', %s, 'credits', 'api')", [remaining])


def unknown_alerts(db):
    return db.su("select title, body from public.alert_events where kind = 'provider.balance_unknown'")


def speaking_film(db, o):
    fid = db.film(o, SETTINGS, SCENES)
    assert db.su("select sound_role from public.film_scenes where film_id = %s and position = 0", [fid])[0][0] == "dialogue"
    return fid


def started(db, o):
    fid = speaking_film(db, o)
    q = db.quote(o.admin, fid)
    assert q["startable"] is True, (q.get("blocked_by"), q.get("refusals"))
    seg = db.start(o.admin, fid, q["quote_id"], db.key())
    assert seg["ok"] is True, seg
    return fid, seg


def ads():
    return {"img-key": LabAdapter("img-key", PNG), SPEAK[0]: LabAdapter(SPEAK[0], MP4), "tts-a": LabAdapter("tts-a", MP3)}


def spoken_clip(db, sid):
    """Scene 1's clip takes (every attempt) with their jobs."""
    return db.su("select t.attempt, t.status, t.charged_credits, t.error_code, j.id, j.status, j.error_code, j.vendor_balance_state, "
                 "j.submit_started_at is not null "
                 "from public.film_takes t join public.film_scenes s on s.id = t.scene_id "
                 "left join public.creative_jobs j on j.film_take_id = t.id "
                 "where t.segment_id = %s and t.kind = 'clip' and s.position = 0 order by t.attempt, j.created_at", [sid])


# ═══ (a) EMPTY: refused before any hold, nothing sent ════════════════════════════════════════════════════════════════════════

def test_an_empty_vendor_refuses_the_spoken_clip_at_the_quote_and_a_stored_quote_at_start_holding_nothing(db, a):
    fid = speaking_film(db, a)
    reading(db, 0)
    q = db.quote(a.admin, fid)
    assert q["startable"] is False and q["quote_id"] is None, q
    clip = [ln for ln in q["lines"] if ln["line"] == "clip" and ln["position"] == 0]
    assert clip and clip[0].get("reason") == "provider_unavailable", clip
    # A quote stored while the vendor was fine, started after it ran empty: refused, nothing held, the film still a draft.
    reading(db, 1_000_000)
    good = db.quote(a.admin, fid)
    assert good["startable"] is True, good.get("refusals")
    reading(db, 0)
    before = db.account(a.org)
    out = db.start(a.admin, fid, good["quote_id"])
    assert (out.get("ok"), out.get("reason"), out.get("code")) == (False, "provider_unavailable", "NS400"), out
    assert db.holds(a.org) == [] and db.account(a.org) == before and db.film_row(fid)[0] == "draft"


def test_a_vendor_that_ran_empty_after_start_refuses_the_spoken_take_before_its_job_and_the_real_worker_sends_nothing(lab, a):
    db = lab.d
    reading(db, 1_000_000)
    fid, seg = started(db, a)
    before = db.account(a.org)[0]
    ad = ads()
    # Runs out the moment the key frame is delivered: the spoken clip's film_take_job is the first door it meets.
    orig = ad["img-key"].poll

    def poll_then_empty(task, request, out_dir):
        r = orig(task, request, out_dir)
        reading(db, 0)
        return r

    ad["img-key"].poll = poll_then_empty
    out = lab.worker(ad).run_once()
    assert ad[SPEAK[0]].submits == [], "HOLE: the spoken clip reached a vendor known to be empty"
    rows = spoken_clip(db, seg["id"])
    assert rows and all(r[4] is None for r in rows), f"film_take_job made a job for a refused take: {rows}"
    assert all(r[3] == "provider_unavailable" and Decimal(r[2] or 0) == 0 for r in rows), rows
    assert out.result == "settled", (out, lab.take_rows(seg["id"]))
    status, captured, _reason, ref, _confirmed, _att = db.segment(seg["id"])
    takes, asm = lab.money(seg["id"])
    assert Decimal(captured) == takes + asm and db.account(a.org)[1] == 0, "the refused takes' part of the hold went back"
    assert Decimal(before) - Decimal(db.account(a.org)[0]) == Decimal(captured)
    assert not any("says in" in (r[0] or "") for r in db.su("select title || body from public.alert_events")), \
        "a spoken line reached the operator's alert"


# ═══ (b) UNKNOWN and (c) OK: proceed, recorded as such, the lines sent ═════════════════════════════════════════════════════

@pytest.mark.parametrize("state", ["unknown", "ok"])
def test_an_unverified_or_fine_vendor_lets_the_spoken_clip_through_recorded_as_it_was(lab, a, state):
    db = lab.d
    if state == "ok":
        reading(db, 1_000_000)
    fid, seg = started(db, a)
    ad = ads()
    lab.worker(ad).run_once()
    rows = spoken_clip(db, seg["id"])
    assert rows and rows[0][4] is not None, rows
    assert rows[0][7] == state, f"the spoken clip's job records {rows[0][7]!r}, not {state!r}"
    assert rows[0][1] == "completed", lab.take_rows(seg["id"])
    sent = [r.params.get("prompt") for r in ad[SPEAK[0]].submits]
    assert sent and sent[0] == SPOKEN, f"the spoken clip was sent {sent[:1]!r}, not its visual prompt with its lines"
    # Every runway job of this film (scene 1's and scene 2's clip) is recorded the same; the unguarded vendors are 'unchecked'.
    states = dict(db.su("select requested_model, array_agg(distinct vendor_balance_state) from public.creative_jobs j "
                        "join public.film_takes t on t.id = j.film_take_id where t.segment_id = %s group by 1", [seg["id"]]))
    assert states[SPEAK[0]] == [state] and states["img-key"] == ["unchecked"], states
    alerts = unknown_alerts(db)
    if state == "unknown":
        assert len(alerts) == 1 and "runway" in alerts[0][0], alerts
        assert "remaining=unknown" in alerts[0][1] and "remaining=0" not in alerts[0][1], alerts
        assert not any(w in alerts[0][1] for w in ("Aziz", "Отец", "says in", a.org)), "the alert names no line, speaker or org"
    else:
        assert alerts == [], alerts


# ═══ THE LAST GATE: empty between film_take_job and the send, through the real worker ═══════════════════════════════════════

def test_a_vendor_that_ran_empty_after_the_spoken_takes_job_ends_it_at_the_last_gate_unsent_and_uncharged(lab, a):
    db = lab.d
    reading(db, 1_000_000)
    fid, seg = started(db, a)
    before = db.account(a.org)[0]
    ad = ads()
    orig = lab.rest.take_job
    gated = []

    def take_job_then_empty(take, worker_id):
        tj = orig(take, worker_id)
        if tj.get("ok") and tj.get("capability") == "i2v" and not gated:
            gated.append(tj["job_id"])
            reading(db, 0)  # after the job was made (recorded 'ok'), before advance 'submitting'
        return tj

    lab.rest.take_job = take_job_then_empty
    finished = []
    orig_finish = lab.rest.finish_job

    def finish(job, *args, **kw):
        finished.append(str(job))
        return orig_finish(job, *args, **kw)

    lab.rest.finish_job = finish
    # FilmRest.job_error_code reads with PostgREST's `limit`, which the e2e stand-in reads as a column filter (HTTP 400): the worker
    # then logs "its end reason was not read" and falls back to provider_error, so the stand-in alone could never reach job_ended.
    # Honoured here as PostgREST does (the row's own error_code, read as service_role); everything else is the stand-in's.
    plain = lab.pg._select

    def select_with_limit(table, params):
        params = dict(params)
        limit = params.pop("limit", None)
        r = plain(table, params)
        if limit is not None and r.status_code == 200:
            return Resp(200, r.json()[:int(limit)])
        return r

    lab.pg._select = select_with_limit
    lab.worker(ad).run_once()
    reads = [c for c in lab.pg.calls if c[0] == "get" and c[1] == "creative_jobs"]
    assert reads, "the worker never asked why the job ended"
    assert gated, "the lab's premise: the spoken clip's job was made"
    assert ad[SPEAK[0]].submits == [], "HOLE: the spoken clip was sent to a vendor known to be empty at the send"
    job = db.su("select status, error_code, vendor_balance_state, submit_started_at from public.creative_jobs where id = %s",
                [gated[0]])[0]
    assert job[0] == "failed" and job[1] == "provider_unavailable" and job[3] is None, job
    assert str(gated[0]) not in finished, "the job the database already ended was finished a second time (job_ended ignored)"
    rows = spoken_clip(db, seg["id"])
    first = rows[0]
    assert first[3] == "provider_unavailable" and Decimal(first[2] or 0) == 0, rows
    # 0171's one retry meets film_take_job's door (still empty): refused by the same word, no job, nothing sent.
    assert all(r[3] == "provider_unavailable" and Decimal(r[2] or 0) == 0 for r in rows), rows
    assert all(r[4] is None for r in rows[1:]), rows
    status, captured, _reason, ref, _confirmed, _att = db.segment(seg["id"])
    takes, asm = lab.money(seg["id"])
    assert Decimal(captured) == takes + asm and db.account(a.org)[1] == 0
    assert Decimal(before) - Decimal(db.account(a.org)[0]) == Decimal(captured)
