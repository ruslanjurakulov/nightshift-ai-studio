"""0272's film_price hunks, in Film's own lab (test_sec_films_money's database: Film on, lab models sold).

What would break without each pin:
  * the clip length: film_price picked a scene's shot length from the flat durations_s. A clip model that animates a picture into
    5 s only (Luma: limits.durations_s_by_capability.i2v), or makes long shots only at some resolutions (LTX Fast:
    limits.durations_s_by_resolution), got a 10 s line that creative_price then refused as a bare invalid_params. Now the length is
    picked from what the model makes for i2v at the clip's resolution, and a scene that cannot fit is scene_too_long_for_model,
    whose detail names the fix (more shots);
  * a spoken scene (0264: always one shot) that cannot fit is dialogue_too_long_for_model, whose detail names the fixes that work
    (fewer seconds, or a clip model that makes longer clips at this resolution), never "more shots", which the save refuses;
  * the narration: a voice model that speaks only in a voice of the account (inputs.voice_required) with a film voice that is not one
    is voice_not_set (the person chooses a voice), not invalid_params.

Every spec change is undone after its test (this lab commits).
"""

from __future__ import annotations

import json
from contextlib import contextmanager

import psycopg
import pytest
import test_sec_films_money as fm

db = fm.db  # the 0171 lab database (module fixture): Film is on, lab models are sold
a = fm.a


def _set_spec(d, model, spec):
    """A changed spec takes the row off sale until a probe verifies it again (0035): verified and put back on sale the way the
    fixture first did, so what is measured is the rule, not the off-sale row."""
    d.su("update public.model_registry set spec = %s::jsonb where id = %s", [json.dumps(spec), model])
    adapter, vendor, caps = d.su("select adapter, spec ->> 'vendor_model', capabilities from public.model_registry where id = %s", [model])[0]
    d.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')", [model, adapter, vendor, caps[-1]])
    d.su("update public.model_registry set availability = 'beta' where id = %s", [model])


@contextmanager
def spec_of(d, model, patch):
    before = d.su("select spec from public.model_registry where id = %s", [model])[0][0]
    _set_spec(d, model, {**before, **patch})
    try:
        yield
    finally:
        _set_spec(d, model, before)


def _clip_lines(q):
    return [(ln["line"], ln["shot_index"], ln.get("duration_s"), ln.get("reason")) for ln in q["lines"] if ln["line"] in ("clip", "extend")]


def test_film_price_picks_a_clip_length_the_model_sells_for_i2v_at_this_resolution(db, a):
    # vid-clip lists 5 and 10 s. As Luma states it: an animated picture is 5 s only.
    with spec_of(db, "vid-clip", {"limits": {"max_prompt_chars": 2000, "max_concurrent_per_org": 1,
                                             "durations_s_by_capability": {"i2v": [5]}}}):
        fid = db.film(a, scenes=[{**fm.SCENES[0], "planned_seconds": 10}])
        q = db.quote(a.editor, fid)
        assert fm.reasons(q) == {"scene_too_long_for_model"}, q["refusals"]
        assert "more shots" in q["refusals"][0]["detail"] and "at most 5 s" in q["refusals"][0]["detail"]
        db.save(a.editor, fid, db.version(fid), {"scenes": [{**fm.SCENES[0], "planned_seconds": 10, "shot_count": 2}]})
        q = db.quote(a.editor, fid)
        assert [(l, i, d) for l, i, d, _r in _clip_lines(q)] == [("clip", 1, 5), ("extend", 2, 5)]
        assert all(r is None for *_x, r in _clip_lines(q)), _clip_lines(q)
    # As LTX Fast states it: 10 s is made at 720p, not at the model's own default here (1080p); no resolution named = the default.
    with spec_of(db, "vid-clip", {"resolutions": ["720p", "1080p"], "default_resolution": "1080p",
                                  "limits": {"max_prompt_chars": 2000, "max_concurrent_per_org": 1,
                                             "durations_s_by_resolution": {"1080p": [5]}}}):
        fid = db.film(a, scenes=[{**fm.SCENES[0], "planned_seconds": 10}])
        q = db.quote(a.editor, fid)
        assert fm.reasons(q) == {"scene_too_long_for_model"} and "at most 5 s" in q["refusals"][0]["detail"], q["refusals"]
        db.save(a.editor, fid, db.version(fid), {"scenes": [{**fm.SCENES[0], "planned_seconds": 10,
                                                             "clip_params": {"resolution": "720p"}}]})
        q = db.quote(a.editor, fid)
        assert [(l, i, d) for l, i, d, _r in _clip_lines(q)] == [("clip", 1, 10)], q["refusals"]


def test_film_narration_without_an_account_voice_is_voice_not_set(db, a):
    with spec_of(db, "tts-a", {"inputs": {"image_refs_max": 0, "voice_required": ["tts"]}}):
        fid = db.film(a)                                  # fm.VOICE's voice_id is "voice_lab_1": not a voice of the account
        q = db.quote(a.editor, fid)
        narration = [ln for ln in q["lines"] if ln["line"] == "narration"]
        assert [ln.get("reason") for ln in narration] == ["voice_not_set"], narration
        assert "voice of the account" in narration[0]["detail"]
        fid = db.film(a, settings={**fm.SETTINGS, "voice": {**fm.VOICE, "voice_id": "A" * 20}})
        q = db.quote(a.editor, fid)
        assert [ln.get("priced") for ln in q["lines"] if ln["line"] == "narration"] == [True], q["refusals"]


# ── 0264's dialogue path: a spoken scene's clip is priced through the same length choice ───────────────────────────────────────

LINE = {"speaker": "Aziz", "line": "Dada, qachon kelasiz?", "lang": "uz"}


@contextmanager
def clip_sound_kept(d):
    """A spoken scene is sold only while the cut keeps clip sound (0236 / 0264): on for the test, off again after."""
    d.su("update public.film_studio_settings set clip_sound_kept = true, updated_at = now() where id")
    try:
        yield
    finally:
        d.su("update public.film_studio_settings set clip_sound_kept = false, updated_at = now() where id")


def _spoken(seconds, **more):
    return {**fm.SCENES[0], "planned_seconds": seconds, "sound_role": "dialogue", "dialogue": [LINE], **more}


def test_a_dialogue_scene_on_luma_i2v_gets_5_s_shots_or_is_too_long(db, a):
    """0264 builds a spoken scene's clip prompt from its lines (film_clip_prompt); the shot length is still the one the clip model
    makes for an animated picture (Luma: 5 s), never the flat list's 10 s. A spoken scene is one shot (0264), so a 10 s one is
    dialogue_too_long_for_model, and its sentence never asks for the more shots the save would refuse."""
    with clip_sound_kept(db), spec_of(db, "vid-clip", {"audio_out": True, "limits": {
            "max_prompt_chars": 2000, "max_concurrent_per_org": 1, "durations_s_by_capability": {"i2v": [5]}}}):
        fid = db.film(a, scenes=[_spoken(10)])
        q = db.quote(a.editor, fid)
        assert fm.reasons(q) == {"dialogue_too_long_for_model"}, q["refusals"]
        detail = q["refusals"][0]["detail"]
        assert "at most 5 s" in detail and "fewer seconds" in detail and "more shots" not in detail, detail
        # The fix the old sentence named is one the save refuses: a spoken scene of two shots.
        with pytest.raises(psycopg.Error) as e:
            db.save(a.editor, fid, db.version(fid), {"scenes": [_spoken(10, shot_count=2)]})
        assert "one shot" in str(e.value), e.value
        # A spoken scene is one shot (0264: its lines go into that shot's prompt), so the fix here is a scene of 5 s.
        db.save(a.editor, fid, db.version(fid), {"scenes": [_spoken(5)]})
        q = db.quote(a.editor, fid)
        assert [(l, i, d) for l, i, d, _r in _clip_lines(q)] == [("clip", 1, 5)], q["refusals"]
        assert all(r is None for *_x, r in _clip_lines(q)), _clip_lines(q)


def test_a_dialogue_scene_on_ltx_fast_at_4k_gets_no_long_shot(db, a):
    """LTX Fast makes 12-20 s only at 720p and 1080p: a spoken 12 s scene at 4k is too long for one shot
    (dialogue_too_long_for_model: another resolution's model, or fewer seconds), and at 720p it is one 12 s shot."""
    with clip_sound_kept(db), spec_of(db, "vid-clip", {
            "audio_out": True, "durations_s": [6, 8, 10, 12], "resolutions": ["720p", "1080p", "4k"], "default_resolution": "720p",
            "limits": {"max_prompt_chars": 2000, "max_concurrent_per_org": 1, "durations_s_by_resolution": {"4k": [6, 8, 10]}}}):
        fid = db.film(a, scenes=[_spoken(12, clip_params={"resolution": "4k"})])
        q = db.quote(a.editor, fid)
        assert fm.reasons(q) == {"dialogue_too_long_for_model"}, q["refusals"]
        detail = q["refusals"][0]["detail"]
        assert "at most 10 s" in detail and "longer clips at this resolution" in detail and "more shots" not in detail, detail
        db.save(a.editor, fid, db.version(fid), {"scenes": [_spoken(12, clip_params={"resolution": "720p"})]})
        q = db.quote(a.editor, fid)
        assert [(l, i, d) for l, i, d, _r in _clip_lines(q)] == [("clip", 1, 12)], q["refusals"]


def test_a_film_with_a_spoken_scene_and_no_account_voice_is_voice_not_set(db, a):
    """0264's dialogue path changes the clip lines only: the narration of a film with a spoken scene is still voice_not_set when its
    voice model speaks only in a voice of the account and the film's voice is not one (20 letters and digits), and priced with one."""
    with clip_sound_kept(db), spec_of(db, "vid-clip", {"audio_out": True}), \
            spec_of(db, "tts-a", {"inputs": {"image_refs_max": 0, "voice_required": ["tts"]}}):
        # (A voice id the save itself refuses never reaches the quote: film_apply_settings checks its shape first.)
        for voice_id in ("voice_lab_1", "A" * 19, "A" * 21):
            fid = db.film(a, scenes=[_spoken(5)], settings={**fm.SETTINGS, "voice": {**fm.VOICE, "voice_id": voice_id}})
            q = db.quote(a.editor, fid)
            narration = [ln for ln in q["lines"] if ln["line"] == "narration"]
            assert [ln.get("reason") for ln in narration] == ["voice_not_set"], (voice_id, narration)
            assert "voice of the account" in narration[0]["detail"]
            # The spoken scene's own clip line is priced: only the narration is refused.
            assert [(l, i, d, r) for l, i, d, r in _clip_lines(q)] == [("clip", 1, 5, None)], (voice_id, _clip_lines(q))
        fid = db.film(a, scenes=[_spoken(5)], settings={**fm.SETTINGS, "voice": {**fm.VOICE, "voice_id": "A" * 20}})
        q = db.quote(a.editor, fid)
        assert [ln.get("priced") for ln in q["lines"] if ln["line"] == "narration"] == [True], q["refusals"]
