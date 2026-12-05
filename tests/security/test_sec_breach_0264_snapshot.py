"""Breach on 0264 (PR #997): films.ref_snapshot, the films_ref_snapshot trigger, film_take_job's snapshot hunks, the internal helpers,
the drift guard on film_take_job and the rollback. Every test here is an attack that HELD on f23c5b21b; each pins the property so a
later change that reopens it fails.

  * No API role reads or writes films.ref_snapshot: no column privilege for anon / authenticated / service_role (PostgREST cannot
    reach it), a member's direct UPDATE is refused, and save_film refuses the key as unknown.
  * The trigger fires only on the move INTO 'queued': a queued->queued replay or an update of another column keeps the Start snapshot.
  * A resume re-snapshots (start_film_resume moves paused -> queued), but only after quote_film_resume re-priced through film_price, so
    a description lengthened during the pause is refused prompt_too_long there, before the resume's hold.
  * Another organisation's same-named character never enters a snapshot; a snapshotted picture deleted after Start refuses the key
    frame input_missing (charged 0), never sent with fewer pictures.
  * The helpers are not callable by anon, authenticated or service_role.
  * The drift guard refuses a foreign film_take_job body (migration and rollback); the rollback puts 0198's film_take_job back by md5
    and drops the column, the trigger and every helper; 0264 then applies again.
  * The rollback refuses while a film under way holds the pictures it was started with, unless told to discard them (this one was
    a finding: on f23c5b21b it dropped a running film's snapshot silently, and its next takes read the pictures live).

Runs in the money lab's own scratch database (test_sec_films_money's fixtures, imported as they are).
"""

from __future__ import annotations

import json

import psycopg
import pytest

import sec_db
from test_sec_breach_0235_refs_take import characters, models, refs_of, style_kit  # noqa: F401
from test_sec_film_prompt_limit_0264 import TIGHT_CLIP, tight  # noqa: F401
from test_sec_film_resume_0215 import paused, resume, rquote
from test_sec_films_money import SCENES, SETTINGS, Db, a, b, db, no_live_segment  # noqa: F401

TAKE_SIG = "public.film_take_job(uuid, text)"
TAKE_0198 = "8a28484a7992a4aa2195d78878f3b399"
TAKE_0264 = "0ed3dd0349a56bb0cd585e53c3e3953a"
HELPERS = ("public.film_ref_snapshot(public.films)", "public.films_ref_snapshot()",
           "public.film_prompt_problem(public.films, text, text, jsonb, text, text, boolean, integer)",
           "public.film_dialogue(jsonb, text)", "public.film_dialogue_prompt(jsonb)", "public.film_clip_prompt(text, jsonb)",
           "public.film_sound_problem(text, jsonb, jsonb, text, text)")


def snap(db, fid):
    return db.su("select ref_snapshot from public.films where id = %s", [fid])[0][0]


def started(db, o, settings=None, scenes=None):
    fid = db.film(o, settings=settings, scenes=scenes)
    q = db.quote(o.editor, fid)
    assert q["priced"] is True, q["refusals"]
    assert db.start(o.admin, fid, q["quote_id"]).get("ok") is True
    return fid


# ── who can touch the column ────────────────────────────────────────────────

@pytest.mark.parametrize("role", ["anon", "authenticated", "service_role"])
def test_no_api_role_writes_ref_snapshot_and_no_browser_role_reads_it(db, role):
    """The worker's service key reads whole films rows (0166's table grant); it writes none, and no browser role reads it."""
    for priv in ("INSERT", "UPDATE", "REFERENCES") + (("SELECT",) if role != "service_role" else ()):
        assert db.su("select has_column_privilege(%s, 'public.films', 'ref_snapshot', %s)", [role, priv])[0][0] is False, (role, priv)


def test_a_member_cannot_forge_a_snapshot_by_update_or_through_save_film(db, models, a):
    kit, _ = style_kit(db, a, 3, description="dusk")
    fid = started(db, a, settings={**SETTINGS, "style_kit_id": kit})
    before = snap(db, fid)
    forged = {"scenes": {}, "style": {"kit": [a.image], "characters": {}}}
    for who in (a.owner, a.admin, a.editor):
        with pytest.raises(psycopg.Error) as e:
            db.act("authenticated", who, "update public.films set ref_snapshot = %s::jsonb where id = %s", [json.dumps(forged), fid])
        assert e.value.sqlstate == "42501", e.value
    # A draft film's save_film: the key is unknown and refused, never written.
    d = db.film(a)
    with pytest.raises(psycopg.Error):
        db.save(a.editor, d, db.version(d), {"ref_snapshot": forged})
    assert snap(db, d) is None and snap(db, fid) == before


@pytest.mark.parametrize("sig", HELPERS)
def test_the_snapshot_and_prompt_helpers_are_not_callable_by_any_api_role(db, sig):
    for role in ("anon", "authenticated", "service_role"):
        assert db.su("select has_function_privilege(%s, %s, 'EXECUTE')", [role, sig])[0][0] is False, (role, sig)


# ── when the trigger fires ──────────────────────────────────────────────────

def test_only_the_move_into_queued_snapshots_a_replay_or_another_update_keeps_the_start_snapshot(db, models, a):
    cid, before = characters(db, a, "warden", 1, description="a warden")
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"})
    db.save(a.editor, fid, db.version(fid), {"refs": [{"kind": "character", "character_id": cid}]})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    at_start = snap(db, fid)
    added = db.asset(a.org)
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'warden', 'character', 'a warden', %s::uuid[])",
           [a.org, cid, [*before, added]])
    db.su("update public.films set status = 'queued' where id = %s", [fid])           # queued -> queued
    db.su("update public.films set updated_at = now() where id = %s", [fid])          # not the status column
    assert snap(db, fid) == at_start
    assert added not in json.dumps(at_start)


def test_another_organisations_same_named_character_never_enters_the_snapshot(db, models, a, b):
    characters(db, b, "rival", 2, description="b's rival")
    scenes = [{**SCENES[0], "visual_prompt": "@rival at the door"}, SCENES[1]]
    fid = started(db, a, scenes=scenes)
    assert snap(db, fid)["style"]["characters"] == {}
    c = db.new_org()  # a second film of one organisation would wait for the first (one run at a time)
    characters(db, b, "ally", 1, description="b's ally")
    own, _ = characters(db, c, "ally", 1, description="c's ally")
    scenes = [{**SCENES[0], "visual_prompt": "@ally and @rival"}, SCENES[1]]
    fid = started(db, c, scenes=scenes)
    assert set(snap(db, fid)["style"]["characters"]) == {own}


def test_a_snapshotted_picture_deleted_after_start_refuses_the_key_frame_never_sends_fewer(db, models, a):
    cid, pics = characters(db, a, "pilot", 2, description="a pilot")
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"})
    db.save(a.editor, fid, db.version(fid), {"refs": [{"kind": "character", "character_id": cid}]})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    db.su("update public.media_assets set deleted_at = now() where id = %s", [pics[1]])
    db.claim()
    take = db.su("select t.id from public.film_takes t join public.film_segments g on g.id = t.segment_id "
                 "join public.film_scenes s on s.id = t.scene_id where g.film_id = %s and t.kind = 'keyframe' "
                 "order by s.position limit 1", [fid])[0][0]
    db.begin(take)
    tj = db.svc("select public.film_take_job(%s, 'w-1')", [take])
    assert tj.get("ok") is False and tj.get("reason") == "input_missing", tj


# ── resume ──────────────────────────────────────────────────────────────────

def test_a_resume_re_snapshots_only_after_re_pricing_the_style_guide(db, models, tight, a):
    """Scene 2's clip fails twice and the film pauses; during the pause @hero's description grows past vid-tight's limit and a
    picture is added. quote_film_resume refuses prompt_too_long (never held); shortened again, the resume is priced and its
    queue move takes a new snapshot (the new picture is in it, priced by that resume quote)."""
    hero, pics = characters(db, a, "hero", 1, description="a tall man")
    scenes = [SCENES[0], {**SCENES[1], "visual_prompt": "@hero walks down", "clip_model": "vid-tight"}]
    fid = db.film(a, scenes=scenes)
    fid, _seg = paused(db, a, fid=fid)
    first = snap(db, fid)
    assert first["style"]["characters"] == {hero: {"name": "hero", "description": "a tall man", "refs": pics}}
    long_desc = "a tall man in a long dark coat " * 6
    added = db.asset(a.org)
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'hero', 'character', %s, %s::uuid[])",
           [a.org, hero, long_desc, [*pics, added]])
    rq = rquote(db, a.admin, fid)
    assert rq.get("quote_id") is None and "prompt_too_long" in json.dumps(rq), (
        f"HOLE: a resume quote priced a clip whose style guide is now over vid-tight's {TIGHT_CLIP}: {rq}")
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'hero', 'character', 'a tall man', "
           "%s::uuid[])", [a.org, hero, [*pics, added]])
    rq = rquote(db, a.admin, fid)
    assert rq.get("quote_id"), rq
    assert resume(db, a.admin, fid, rq["quote_id"]).get("ok") is True
    assert snap(db, fid)["style"]["characters"] == {hero: {"name": "hero", "description": "a tall man", "refs": [*pics, added]}}


# ── drift guard and rollback, for film_take_job and the snapshot ────────────

def _md5(c, sig):
    return c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = %s::regprocedure",
                     [sig]).fetchone()[0]


def test_the_drift_guard_and_the_rollback_refuse_a_foreign_film_take_job(db):
    with psycopg.connect(db.dsn, autocommit=False) as c:
        # 0272 sits on 0269's film_price and 0269 on 0264's; 0264's replay and rollback refuse both: off for this transaction only.
        sec_db.take_off_0272(c)
        sec_db.take_off_0269(c)  # 0269 sits on 0264's film_price (its own lab: test_sec_film_output_preflight_0269.py); rolled back below
        src = c.execute("select prosrc from pg_proc where oid = %s::regprocedure", [TAKE_SIG]).fetchone()[0]
        changed = src.replace("'style_refs', f.ref_snapshot -> 'style')", "'style_refs', null)", 1)
        assert changed != src
        c.execute("select set_config('lab.src', %s, true)", [changed])
        c.execute("do $d$ begin execute 'create or replace function public.film_take_job(p_take uuid, p_worker text) returns jsonb "
                  "language plpgsql volatile security definer set search_path = public, pg_temp as ' "
                  "|| quote_literal(current_setting('lab.src')); end $d$")
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(sec_db.MIGRATION_0264.read_text(encoding="utf-8"))
        assert "film_take_job() that is neither 0198" in str(e.value)
        c.execute("rollback to savepoint s")
        text = "\n".join(ln for ln in sec_db.ROLLBACK_0264.read_text(encoding="utf-8").splitlines()
                         if ln.strip() not in ("begin;", "commit;"))
        with pytest.raises(psycopg.Error) as e:
            c.execute(text)
        assert "film_take_job is neither 0264" in str(e.value)
        c.rollback()


def test_the_rollback_restores_0198s_film_take_job_and_drops_the_snapshot_and_every_helper(db, models, a):
    fid = started(db, a)
    assert snap(db, fid) is not None
    with psycopg.connect(db.dsn, autocommit=False) as c:
        sec_db.take_off_0266(c)  # 0266 sits on 0264's film_take_job; take_off_0264 would take it off too
        assert _md5(c, TAKE_SIG) == TAKE_0264
        sec_db.take_off_0264(c)
        assert _md5(c, TAKE_SIG) == TAKE_0198
        assert c.execute("select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'films' "
                         "and column_name = 'ref_snapshot'").fetchone()[0] == 0
        assert c.execute("select count(*) from pg_trigger where tgrelid = 'public.films'::regclass "
                         "and tgname = 'films_ref_snapshot'").fetchone()[0] == 0
        for sig in HELPERS:
            assert c.execute("select to_regprocedure(%s)", [sig]).fetchone()[0] is None, sig
        # 0198's grants survive the body swap: the worker alone runs it.
        assert c.execute("select has_function_privilege('service_role', %s, 'EXECUTE'), "
                         "has_function_privilege('authenticated', %s, 'EXECUTE')", [TAKE_SIG, TAKE_SIG]).fetchone() == (True, False)
        sec_db.put_back_0264(c)
        # put_back_0264 puts 0266 (0264's body with the country carry) back on top of it.
        assert _md5(c, TAKE_SIG) in (TAKE_0264, sec_db.FOLDED_0266[TAKE_SIG]) and sec_db.has_0264(c)
        c.rollback()
    assert snap(db, fid) is not None


def test_the_rollback_refuses_while_a_film_under_way_holds_its_start_pictures_unless_told_to_discard_them(db, models, a):
    """Without films.ref_snapshot, 0198's film_take_job reads a running film's pictures live again: a picture added since Start would
    be sent unpriced. The rollback refuses that unless the discard flag says someone means it; a film no longer under way does not
    stop it."""
    fid = started(db, a)
    text = "\n".join(ln for ln in sec_db.ROLLBACK_0264.read_text(encoding="utf-8").splitlines() if ln.strip() not in ("begin;", "commit;"))
    with psycopg.connect(db.dsn, autocommit=False) as c:
        sec_db.take_off_0269(c)  # 0269 sits on 0264's film_price; rolled back with the rest below
        # Only this film counts here (the module's other tests leave their own films behind).
        c.execute("update public.films set ref_snapshot = null where id <> %s", [fid])
        sec_db.take_off_0272(c)  # 0264's rollback refuses 0272's film_price; off for this transaction only.
        sec_db.take_off_0266(c)  # 0266 sits on 0264's film_take_job, which 0264's rollback refuses: off first (rolled back below)
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(text)
        assert "1 film(s) under way were started with recorded reference pictures" in str(e.value), e.value
        # Each refusal names both flags, and says which one is its own.
        assert "set local nightshift.rollback_0264_discard_snapshots = 'on' first" in str(e.value), e.value
        assert "rollback_0264_discard_sound" in str(e.value)
        c.execute("rollback to savepoint s")
        assert _md5(c, TAKE_SIG) == TAKE_0264
        # The spoken-lines flag alone does not discard the snapshots (Lens L3, Breach): its own flag is needed.
        with pytest.raises(psycopg.Error) as e:
            c.execute("set local nightshift.rollback_0264_discard_sound = 'on';\n" + text)
        assert "1 film(s) under way were started with recorded reference pictures" in str(e.value), e.value
        c.execute("rollback to savepoint s")
        # Told to discard the snapshots (and nothing about lines: this module has no spoken scene): it goes through.
        c.execute("set local nightshift.rollback_0264_discard_snapshots = 'on';\n" + text)
        assert _md5(c, TAKE_SIG) == TAKE_0198
        c.rollback()
    with psycopg.connect(db.dsn, autocommit=False) as c:
        sec_db.take_off_0269(c)  # 0269 sits on 0264's film_price; rolled back with the rest below
        c.execute("update public.films set ref_snapshot = null where id <> %s", [fid])
        sec_db.take_off_0272(c)  # 0264's rollback refuses 0272's film_price; off for this transaction only.
        # And the lab's take-off, which sets both flags (0266 off first: it sits on 0264's film_take_job).
        sec_db.take_off_0266(c)
        c.execute(sec_db.rollback_0264_body())
        assert _md5(c, TAKE_SIG) == TAKE_0198
        c.rollback()
    with psycopg.connect(db.dsn, autocommit=False) as c:
        # The same film no longer under way (its segment cancelled: back to draft) keeps its snapshot and does not stop the rollback.
        sec_db.take_off_0269(c)
        c.execute("update public.films set ref_snapshot = null where id <> %s", [fid])
        sec_db.take_off_0272(c)  # 0264's rollback refuses 0272's film_price; off for this transaction only.
        c.execute("update public.films set status = 'draft' where id = %s", [fid])
        assert c.execute("select ref_snapshot is not null from public.films where id = %s", [fid]).fetchone()[0] is True
        sec_db.take_off_0266(c)
        c.execute(text)
        assert _md5(c, TAKE_SIG) == TAKE_0198
        c.rollback()
    assert snap(db, fid) is not None
