"""Breach, migration 0272 (parameter parity): requests the quote accepts and holds credits for, that the worker then refuses.

0272 states six adapter rules in the registry and refuses them in creative_price before the hold. This file attacks the seams between
that hunk and the worker's own reading (ModelEntry.problems, the adapters' _spec_problems), with an ordinary member's session.

FINDING BR-0272-01 (medium, FIXED in 44ba4f85c; the tests stay as pins): a prompt made only of Unicode white space ("　", "\t", " ", " ", " " ...) on any
model WITHOUT inputs.prompt_required. creative_params_problem tests blank with btrim(), which removes only U+0020; 0272's white-space
class runs only for prompt_required models. The quote and create_creative_job accept and hold; ModelEntry.problems then refuses the job
before the vendor call ("prompt is empty", bad_request, charged 0). The S9 grid's "blank_prompt" case always carries a zero-width
character, which str.strip() keeps, so the worker accepted it too and the grid never saw this. Reachable through the web Studio,
/v1/creative and MCP (all call creative_price), and through Film key frames and narration (film_price tests btrim(...) = '' only).
test_br_0272_01_* below failed until creative_price refused a white-space-only prompt for every capability that is not PROMPT_OPTIONAL.

Everything else here is a passing pin: an attack that held, kept held.

Runs in its own scratch database (it commits).
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import uuid
from pathlib import Path

import pytest

import sec_db
import test_sec_param_parity as P

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))

from modules import model_registry as mr  # noqa: E402
from modules.capabilities.base import PROMPT_OPTIONAL  # noqa: E402

MODELS = ("flux-2-pro", "elevenlabs-v3", "luma-ray-3.2", "minimax-h3", "ltx-2.5-fast", "pika-pikaframes", "happyhorse-1.1",
          "openai-gpt-image-2")
#: White space str.strip() removes and btrim() does not (U+0020 itself is btrim's, and is refused today).
UNICODE_BLANKS = ("　", "\t", " ", " ", " ", " ", " 　 ", "\n\n")


@pytest.fixture(scope="module")
def blab(tmp_path_factory):
    admin = sec_db.admin_dsn()
    if not admin:
        if os.environ.get("NIGHTSHIFT_SECURITY_REQUIRED"):
            pytest.fail(f"{sec_db.DSN_ENV} is not set", pytrace=False)
        pytest.skip(f"{sec_db.DSN_ENV} is not set — the security lab needs a scratch Postgres")
    name = f"ns_breach0272_{uuid.uuid4().hex[:8]}"
    lab = P.Lab(sec_db.build(admin, name))
    try:
        lab.su("insert into auth.users (id, email) values (%s, 'breach0272@lab.io')", [lab.uid])
        lab.su("insert into public.organizations (id, name, slug) values (%s, 'Breach0272', 'org-breach-0272')", [lab.org])
        lab.su("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, 'breach0272@lab.io', 'owner')",
               [lab.org, lab.uid])
        lab.su("select public.grant_credits(%s, 10000000, 'test')", [lab.org])
        lab.su("insert into public.credit_prices (unit, credits_per_unit, margin) values ('job_minimum', 1, 0) "
               "on conflict (unit) do update set credits_per_unit = 1")
        lab.su("select vault.create_secret(%s, 'nightshift_geo_claim_key', 'lab')", [P.GEO_KEY])
        lab.su("alter table public.model_registry drop constraint if exists model_registry_countries_before_sale")
        lab.act("select public.record_adult_attestation(true, %s, 'email_signup')", [P.ADULT_TERMS])
        P._sell(lab, [mr.get(m) for m in MODELS])
        lab.files = P._files(tmp_path_factory.mktemp("breach0272"))
        lab.assets = {"image": lab.asset("image", "image/png"), "end": lab.asset("image", "image/png"),
                      "audio": lab.asset("audio", "audio/wav", P.SOURCE_SECONDS),
                      "video": lab.asset("video", "video/mp4", P.SOURCE_SECONDS)}
        for kind, version in lab.su("select kind, text_version from public.rights_acknowledgement_kinds"):
            for a in lab.assets.values():
                lab.act("select public.acknowledge_rights(%s, %s, %s, 'en')", [kind, version, a])
        # Another organization's picture, for the end-frame attacks.
        other = str(uuid.uuid4())
        lab.su("insert into public.organizations (id, name, slug) values (%s, 'Other', 'org-other-0272')", [other])
        lab.foreign_image = str(lab.su(
            "select public.register_asset(gen_random_uuid(), %s, 'image', 'image/png', 1000, %s, 'generated', "
            "p_width => 1280, p_height => 720) ->> 'id'", [other, uuid.uuid4().hex * 2])[0][0])
        yield lab
    finally:
        lab.c.close()
        if not os.environ.get("NIGHTSHIFT_SECURITY_KEEP"):
            sec_db.drop_database(admin, name)


def run(lab, model, cap, params):
    """The quote, create_creative_job (on acceptance) and the worker on the STORED params: (quote refusal, worker refusal)."""
    r = P._one(lab, mr.get(model), cap, "breach", params, lab.assets, lab.files, set(MODELS))
    return r["quote"], r["worker"]


def quote(lab, model, cap, params):
    return lab.refused(lambda: lab.act("select public.quote_creative_job(%s::uuid, %s, %s, %s::jsonb)",
                                       [lab.org, cap, model, json.dumps(params)]))


# ── BR-0272-01: Unicode white space as the whole prompt (OPEN: these fail until fixed) ─────────────────────────────────────────────

_BR01 = [("flux-2-pro", "t2i", {}), ("elevenlabs-v3", "tts", {"voice_id": "B" * 20}),
         ("luma-ray-3.2", "t2v", {"duration_s": 5, "resolution": "720p"})]


@pytest.mark.parametrize("blank", UNICODE_BLANKS, ids=["+".join(f"U{ord(c):04X}" for c in b) for b in UNICODE_BLANKS])
@pytest.mark.parametrize("model,cap,extra", _BR01, ids=[f"{m}:{c}" for m, c, _ in _BR01])
def test_br_0272_01_a_white_space_prompt_is_never_held_for_a_job_the_worker_refuses(blab, model, cap, extra, blank):
    assert cap not in PROMPT_OPTIONAL
    params = {**extra, "prompt": blank}
    q, w = run(blab, model, cap, params)
    assert not (q is None and w is not None), (
        f"BR-0272-01: {model}/{cap} prompt={blank!r}: the quote accepted and create_creative_job held credits, then the worker "
        f"refused before the vendor call: {w}")


@pytest.mark.parametrize("blank", UNICODE_BLANKS + ("\u200b", " \u2060\ufeff "),
                         ids=[ "+".join(f"U{ord(c):04X}" for c in b) for b in UNICODE_BLANKS + ("\u200b", " \u2060\ufeff ")])
def test_br_0272_01_b_white_space_region_words_are_refused_at_the_quote(blab, blank):
    """A region edit's words are each region's own (0126): creative_regions_problem tests them with btrim(), and the worker cleans
    them (modules/region_edit.py) and then has none. Refused at the quote, by region, before anything is held."""
    regions = [{"id": "r1", "name": "Sky", "rect": {"x": 0, "y": 0, "w": 32, "h": 32}, "prompt": "dusk"},
               {"id": "r2", "name": "Sea", "rect": {"x": 40, "y": 40, "w": 32, "h": 32}, "prompt": blank}]
    q = quote(blab, "openai-gpt-image-2", "edit", {"source_asset_id": blab.assets["image"], "regions": regions})
    # Tabs, newlines and U+2028 are refused one step earlier by 0126's own line rule for region words; every other blank by 0272.
    assert q is not None and q[1] == "invalid_params" and q[2].startswith("region 2: "), q


@pytest.mark.parametrize("prompt", ["\u200b", "\u200b\u200c\u200d", "\u2060\ufeff", " \u200b "])
@pytest.mark.parametrize("model,cap,extra", _BR01, ids=[f"{m}:{c}" for m, c, _ in _BR01])
def test_br_0272_01_c_zero_width_only_prompt_is_refused_by_quote_and_worker_alike(blab, model, cap, extra, prompt):
    """Zero-width characters are no words on both sides now: the quote's class and ModelEntry.problems' is_blank (before, the worker
    used str.strip(), which keeps them, and accepted what the quote refused)."""
    q, w = run(blab, model, cap, {**extra, "prompt": prompt})
    assert q is not None and q[1] in ("invalid_params", "prompt_required"), q
    assert mr.is_blank(prompt)
    assert any("prompt is empty" in p for p in mr.get(model).problems(P.ca.capability_request(P.GenerationRequest(
        job_id="j", org_id="o", capability=cap, model=model, params={**extra, "prompt": prompt}))))


def test_br_0272_01_film_scene_text_cannot_be_white_space_only(blab):
    """Film does not need 0272's class: 0166's film_text_ok (film_scenes_text_check) refuses any Unicode white space or invisible
    character in a scene's words, so a scene's words are either absent ('') or real. Pinned so a later change to that rule is seen."""
    check = blab.su("select pg_get_constraintdef(oid) from pg_constraint where conname = 'film_scenes_text_check'")[0][0]
    assert "film_text_ok(narration" in check and "film_text_ok(visual_prompt" in check
    for b in UNICODE_BLANKS + ("\u200b", " \u2060\ufeff ", "\u3000a"):
        assert blab.su("select public.film_text_ok(%s, 0, 2000, true)", [b])[0][0] is False, repr(b)
    assert blab.su("select public.film_text_ok('', 0, 2000, true) and public.film_text_ok('a lighthouse', 0, 2000, true)")[0][0]


# ── held: the blank class itself ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_0272s_blank_class_is_exactly_the_workers_is_blank_on_every_code_point(blab):
    """Zero-width, NBSP, U+2028, combining marks, RTL marks, variation selectors: the SQL class in the migration FILE and
    model_registry.is_blank agree on every Unicode scalar value (so no single character is blank on one side only)."""
    text = sec_db.MIGRATION_0272.read_text(encoding="utf-8")
    m = re.search(r"regexp_replace\(coalesce\(p_params ->> 'prompt', ''\),\s*('\[' .*?']')\s*, '', 'g'\)", text, re.S)
    assert m, "0272's blank class is no longer where this test reads it"
    cls = blab.su("select " + m.group(1))[0][0]
    cps = [i for i in range(1, 0x110000) if not 0xD800 <= i <= 0xDFFF]
    sql = {r[0] for r in blab.su("select x from unnest(%s::int[]) x where regexp_replace(chr(x), %s, '', 'g') = ''", [cps, cls])}
    py = {i for i in cps if mr.is_blank(chr(i))}
    assert sql == py, {"sql_only": sorted(map(hex, sql - py)), "worker_only": sorted(map(hex, py - sql))}


@pytest.mark.parametrize("prompt", ["　", "\t", " ", " ", "​", " ​⁠ ", "﻿　"])
@pytest.mark.parametrize("cap", ["t2v", "i2v"])
def test_prompt_required_white_space_and_zero_width_are_refused_at_the_quote(blab, cap, prompt):
    q, w = run(blab, "minimax-h3", cap, {"prompt": prompt, "duration_s": 6, "resolution": "768p"})
    assert q is not None and q[1] == "prompt_required", q
    assert w is not None


@pytest.mark.parametrize("prompt", ["ㅤ", "ᅟ", "⠀", "‎", "̀", "️", "᠎"])
def test_invisible_non_space_characters_are_read_the_same_by_quote_and_worker(blab, prompt):
    """Hangul fillers, braille blank, RTL mark, a lone combining mark, a variation selector, U+180E: neither side calls them blank
    (str.strip keeps them), so they agree. They reach the vendor as "words" (low: the vendor's own answer is the backstop)."""
    q, w = run(blab, "minimax-h3", "i2v", {"prompt": prompt, "duration_s": 6, "resolution": "768p"})
    assert (q is None) == (w is None), (q, w)


# ── held: shape on i2v ──────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("model", ["minimax-h3", "happyhorse-1.1"])
@pytest.mark.parametrize("shape", [{"aspect_ratio": "16:9"}, {"aspect_ratio": None}, {"aspect_ratio": ""},
                                   {"aspect_ratio": "16:9 "}, {"Aspect_ratio": "16:9"}, {"aspect_ratio": {"w": 16}}])
def test_any_shape_key_on_a_keeps_picture_shape_i2v_is_refused_at_the_quote(blab, model, shape):
    params = {"prompt": "slow push in", "duration_s": 6 if model == "minimax-h3" else 5, **shape}
    assert quote(blab, model, "i2v", params) is not None


def test_a_routed_i2v_with_a_shape_is_never_routed_to_a_model_that_keeps_the_pictures_shape(blab):
    params = {"prompt": "slow push in", "duration_s": 5, "aspect_ratio": "16:9", "source_asset_id": blab.assets["image"]}
    pick = blab.su("select public.route_model('i2v', %s::jsonb, 'auto', %s::uuid, 'web') ->> 'model'",
                   [json.dumps(params), blab.org])[0][0]
    # Luma takes a shape for i2v and is on sale here, so the router has a real choice to make (not a vacuous pass).
    assert pick is not None and pick not in {"minimax-h3", "happyhorse-1.1"}, pick


# ── held: lengths ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("model,params", [
    ("luma-ray-3.2", {"duration_s": 10}), ("luma-ray-3.2", {"duration_s": 10.0}), ("luma-ray-3.2", {"duration_s": 1e1}),
    ("luma-ray-3.2", {"duration_s": 10, "resolution": "720p"}), ("luma-ray-3.2", {"duration_s": -5}),
    ("luma-ray-3.2", {"duration_s": "5"}), ("luma-ray-3.2", {"duration_s": "05"}),
    ("ltx-2.5-fast", {"duration_s": 12, "resolution": "4k"}), ("ltx-2.5-fast", {"duration_s": 12.0, "resolution": "1440p"}),
    ("ltx-2.5-fast", {"duration_s": 12, "resolution": "2160p"}), ("ltx-2.5-fast", {"duration_s": 12, "resolution": "4K"}),
    ("ltx-2.5-fast", {"duration_s": 12, "resolution": ""}), ("ltx-2.5-fast", {"duration_s": 12, "resolution": None}),
])
def test_no_length_trick_is_held_and_then_refused_by_the_worker(blab, model, params):
    q, w = run(blab, model, "i2v", {"prompt": "slow push in", **params})
    assert not (q is None and w is not None), (q, w)


def test_ltx_fast_with_no_resolution_is_held_at_its_default_and_the_worker_agrees(blab):
    q, w = run(blab, "ltx-2.5-fast", "t2v", {"prompt": "a lighthouse", "duration_s": 12})
    assert q is None and w is None, (q, w)


# ── held: end frame ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("end", [None, "", "END-OTHER-ORG", "END-AUDIO", "END-VIDEO", "00000000-0000-0000-0000-000000000000"])
def test_pikaframes_end_frame_tricks_are_refused_at_the_quote(blab, end):
    end = {"END-OTHER-ORG": blab.foreign_image, "END-AUDIO": blab.assets["audio"], "END-VIDEO": blab.assets["video"]}.get(end, end)
    params = {"prompt": "a", "duration_s": 5, "source_asset_id": blab.assets["image"], "end_asset_id": end}
    assert quote(blab, "pika-pikaframes", "i2v", params) is not None


# ── held: voice ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("voice", [None, "", " " * 20, "B" * 19 + "​", "B" * 20 + "\n", "B" * 19 + "_", "Ｂ" + "B" * 19,
                                   12345678901234567890, "rachel", ["B" * 20]])
def test_no_voice_trick_is_held_for_speech(blab, voice):
    params = {"prompt": "Hello from the lab."}
    if voice is not None:
        params["voice_id"] = voice
    assert quote(blab, "elevenlabs-v3", "tts", params) is not None


# ── held: a quote made before the registry sync, created after it ──────────────────────────────────────────────────────────────

def test_a_quote_from_before_the_sync_is_checked_again_at_create(blab):
    params = {"prompt": "slow push in", "duration_s": 6, "aspect_ratio": "16:9", "source_asset_id": blab.assets["image"]}
    spec = blab.su("select spec from public.model_registry where id = 'minimax-h3'")[0][0]
    try:
        # The pre-sync row: no explicit empty i2v shape list (0155 then reads aspect_ratios).
        blab.su("update public.model_registry set spec = spec #- '{aspect_ratios_by_capability,i2v}' where id = 'minimax-h3'")
        if quote(blab, "minimax-h3", "i2v", params) is not None:
            pytest.skip("the pre-sync row does not sell this shape in this lab: nothing to replay")
    finally:
        blab.su("update public.model_registry set spec = %s::jsonb where id = 'minimax-h3'", [json.dumps(spec)])
    made = blab.refused(lambda: blab.act(
        "select public.create_creative_job(%s::uuid, 'i2v', 'minimax-h3', %s::jsonb, 'exact', 'breach-replay-1', 10000000::numeric)",
        [blab.org, json.dumps(params)]))
    assert made is not None and made[1] == "invalid_params", made


# ── held: no cheap way to make the new checks slow ─────────────────────────────────────────────────────────────────────────────

def test_the_largest_params_are_refused_quickly(blab):
    params = {"prompt": "　" * 4000, "duration_s": 6, "resolution": "768p", "source_asset_id": blab.assets["image"]}
    t = time.monotonic()
    assert quote(blab, "minimax-h3", "i2v", params) is not None
    assert time.monotonic() - t < 2.0


# ══ Re-attack of the fix round (44ba4f85c): Film's clip length and narration voice, the region loop, the malformed-row refusal,
#    the owner and transaction guards. Every test below is a passing pin: each attack held. ═══════════════════════════════════════

import test_sec_films_money as fm  # noqa: E402
from test_sec_param_parity_film import spec_of, _clip_lines  # noqa: E402

db = fm.db  # Film's own lab (module fixture): Film on, lab models sold
a = fm.a

_LIMITS = {"max_prompt_chars": 2000, "max_concurrent_per_org": 1}


def _film_held_ok(q):
    """A Film quote is either refused (nothing can be started from it) or every clip line it priced is a length the creative quote
    sells: what start_film holds for is what the worker will take."""
    return q["quote_id"] is None or all(r is None for *_x, r in _clip_lines(q))


def test_film_clip_length_from_the_capability_list_that_the_flat_list_does_not_have_is_refused_not_held(db, a):
    """A registry slip: durations_s_by_capability.i2v names 7 s, the flat durations_s does not. Film picks 7; creative_price (0159's
    flat check) refuses that line, so the film is not priced and nothing is held."""
    with spec_of(db, "vid-clip", {"limits": {**_LIMITS, "durations_s_by_capability": {"i2v": [5, 7]}}}):
        fid = db.film(a, scenes=[{**fm.SCENES[0], "planned_seconds": 7}])
        q = db.quote(a.editor, fid)
        assert q["quote_id"] is None and q["refusals"], q["lines"]


def test_film_clip_length_follows_the_films_own_resolution_and_the_line_is_priced_at_it(db, a):
    """No clip resolution: the film's (films.resolution) narrows the lengths, and the line is priced with that same resolution, so
    the planner and creative_price read one key."""
    with spec_of(db, "vid-clip", {"resolutions": ["720p", "1080p"], "default_resolution": "1080p",
                                  "limits": {**_LIMITS, "durations_s_by_resolution": {"720p": [5]}}}):
        fid = db.film(a, settings={**fm.SETTINGS, "resolution": "720p"}, scenes=[{**fm.SCENES[0], "planned_seconds": 10}])
        assert db.su("select resolution from public.films where id = %s", [fid])[0][0] == "720p"
        q = db.quote(a.editor, fid)
        assert fm.reasons(q) == {"scene_too_long_for_model"}, q["refusals"]
        db.save(a.editor, fid, db.version(fid), {"scenes": [{**fm.SCENES[0], "planned_seconds": 10, "shot_count": 2}]})
        q = db.quote(a.editor, fid)
        clips = [ln for ln in q["lines"] if ln["line"] in ("clip", "extend")]
        assert [(ln["duration_s"], ln["params"].get("resolution")) for ln in clips] == [(5, "720p"), (5, "720p")], clips
        assert _film_held_ok(q)


def test_film_clip_resolution_tricks_never_price_a_length_the_model_does_not_make_there(db, a):
    with spec_of(db, "vid-clip", {"resolutions": ["720p", "1080p"], "default_resolution": "720p",
                                  "limits": {**_LIMITS, "durations_s_by_resolution": {"1080p": [5]}}}):
        for res in ("1080P", "1080p ", "", "4k", "１０８０p"):
            try:
                fid = db.film(a, scenes=[{**fm.SCENES[0], "planned_seconds": 10, "clip_params": {"resolution": res}}])
            except Exception as e:  # save_film refuses a resolution the clip model does not list: nothing to quote
                assert "resolution" in str(e), (res, e)
                continue
            q = db.quote(a.editor, fid)
            assert _film_held_ok(q), (res, _clip_lines(q))
            assert q["quote_id"] is None, (res, "a resolution the model does not list was priced", _clip_lines(q))


def test_film_clip_with_a_malformed_resolution_rule_is_refused_not_read_as_no_rule(db, a):
    with spec_of(db, "vid-clip", {"resolutions": ["720p", "1080p"], "default_resolution": "720p",
                                  "limits": {**_LIMITS, "durations_s_by_resolution": {"720p": "5"}}}):
        fid = db.film(a, scenes=[{**fm.SCENES[0], "planned_seconds": 10}])
        q = db.quote(a.editor, fid)
        assert q["quote_id"] is None and "model_not_sellable" in fm.reasons(q), q["refusals"]


def test_a_valid_rule_row_never_trips_the_malformed_refusal_in_film(db, a):
    """Every rule field present and well typed: the clip and the narration are priced."""
    with spec_of(db, "vid-clip", {"aspect_ratios_by_capability": {"i2v": ["16:9", "9:16", "1:1"]},
                                  "inputs": {"image_refs_max": 0, "prompt_required": [], "voice_required": [],
                                             "end_frame_required": False},
                                  "limits": {**_LIMITS, "durations_s_by_capability": {"i2v": [5, 10]},
                                             "durations_s_by_resolution": {"720p": [5, 10]}}}), \
         spec_of(db, "tts-a", {"inputs": {"image_refs_max": 0, "voice_required": ["tts"]}}):
        fid = db.film(a, settings={**fm.SETTINGS, "voice": {**fm.VOICE, "voice_id": "A" * 20}})
        q = db.quote(a.editor, fid)
        assert q["quote_id"] is not None, q["refusals"]


@pytest.mark.parametrize("voice", ["A" * 19, "A" * 21, "A" * 19 + "-", "A" * 19 + "_", "voice_lab_1"])
def test_film_narration_voice_tricks_never_slip_past_voice_not_set(db, a, voice):
    """film_apply_settings lets 1-64 of [A-Za-z0-9_-]; only 20 letters and digits are a voice of the account. (A trailing newline,
    a number or a non-string voice_id is refused by film_apply_settings itself: voice.voice_id must be a string of that class.)"""
    with spec_of(db, "tts-a", {"inputs": {"image_refs_max": 0, "voice_required": ["tts"]}}):
        fid = db.film(a, settings={**fm.SETTINGS, "voice": {**fm.VOICE, "voice_id": voice}})
        q = db.quote(a.editor, fid)
        narration = [ln for ln in q["lines"] if ln["line"] == "narration"]
        assert [ln.get("reason") for ln in narration] == ["voice_not_set"] and q["quote_id"] is None, narration


def test_film_voice_id_cannot_be_a_number_or_carry_a_newline(db, a):
    fid = db.film(a)
    for v in (12345678901234567890, "A" * 20 + "\n", ["A" * 20]):
        with pytest.raises(Exception, match="voice_id"):
            db.save(a.editor, fid, db.version(fid), {"voice": {**fm.VOICE, "voice_id": v}})


# ── the region loop (the nested block with a shadowed p_params) ─────────────────────────────────────────────────────────────────

def _region(i, words):
    r = {"id": f"r{i}", "name": f"R{i}", "rect": {"x": 0, "y": 0, "w": 32, "h": 32}}
    if words is not _MISSING:
        r["prompt"] = words
    return r


_MISSING = object()


@pytest.mark.parametrize("blank", ["　", " ​ ", "⁠﻿", "", " ", _MISSING, None, 5, ["x"], {"x": "y"}],
                         ids=["U3000", "zw", "wj+bom", "empty", "space", "missing", "null", "number", "array", "object"])
def test_every_region_with_no_words_is_refused_before_anything_is_held(blab, blank):
    for regions, n in (([_region(1, blank)], 1), ([_region(1, "dusk"), _region(2, blank)], 2),
                       ([_region(1, blank), _region(2, "dusk")], 1)):
        q = quote(blab, "openai-gpt-image-2", "edit", {"source_asset_id": blab.assets["image"], "regions": regions})
        assert q is not None and q[1] == "invalid_params" and q[2].startswith(f"region {n}:"), (regions, q)


@pytest.mark.parametrize("bad", [None, "x", 5, [], [[]], {"r1": {"prompt": "　"}}])
def test_regions_that_are_not_a_list_of_objects_are_refused(blab, bad):
    regions = bad if not isinstance(bad, list) or not bad else bad
    q = quote(blab, "openai-gpt-image-2", "edit", {"source_asset_id": blab.assets["image"], "regions": regions})
    if bad == []:
        # No regions is no region edit: the request is the model's own plain edit, with no words to edit by.
        assert q is not None, q
    else:
        assert q is not None and q[1] == "invalid_params", (bad, q)


def test_valid_regions_with_real_words_are_quoted(blab):
    regions = [_region(1, "dusk"), _region(2, "a calm sea")]
    assert quote(blab, "openai-gpt-image-2", "edit", {"source_asset_id": blab.assets["image"], "regions": regions}) is None


def test_a_white_space_top_level_prompt_on_a_region_edit_is_refused(blab):
    params = {"source_asset_id": blab.assets["image"], "regions": [_region(1, "dusk")], "prompt": "　"}
    q = quote(blab, "openai-gpt-image-2", "edit", params)
    assert q is not None and q[1] == "invalid_params", q


def test_many_regions_with_the_last_blank_are_refused_quickly(blab):
    regions = [_region(i, "dusk") for i in range(1, 200)] + [_region(200, "　")]
    t = time.monotonic()
    q = quote(blab, "openai-gpt-image-2", "edit", {"source_asset_id": blab.assets["image"], "regions": regions})
    assert q is not None and q[1] == "invalid_params", q
    assert time.monotonic() - t < 2.0


# ── the malformed-row refusal: who can write a row, and whether a real row trips it ───────────────────────────────────────────

def test_no_member_can_write_a_registry_row(blab):
    for role in ("anon", "authenticated"):
        assert blab.su("select has_table_privilege(%s, 'public.model_registry', 'INSERT') "
                       "or has_table_privilege(%s, 'public.model_registry', 'UPDATE')", [role, role])[0][0] is False, role
        assert blab.su("select has_function_privilege(%s, 'public.sync_model_registry(jsonb)', 'EXECUTE')", [role])[0][0] is False
    bad = blab.refused(lambda: blab.act("select public.sync_model_registry(%s::jsonb)",
                                        [json.dumps([{"id": "flux-2-pro", "spec": {"limits": "x"}}])]))
    assert bad is not None


def test_no_shipped_registry_row_has_a_rule_field_of_the_wrong_type():
    """The worker loads the whole file (model_registry.load), and _entry raises on any malformed rule field; the quote checks only the
    requested capability's and resolution's keys. They agree only while every shipped row is well typed."""
    rows = json.loads((REPO / "schemas" / "model_registry.json").read_text())["models"]
    assert rows and all(mr._rule_fields_problem(r) is None for r in rows)
    for r in rows:
        for v in (r["limits"].get("durations_s_by_resolution") or {}).values():
            assert isinstance(v, list), r["id"]


@pytest.mark.parametrize("model,cap,params", [
    ("luma-ray-3.2", "i2v", {"prompt": "slow push in", "duration_s": 5}),
    ("luma-ray-3.2", "t2v", {"prompt": "slow push in", "duration_s": 10}),
    ("ltx-2.5-fast", "t2v", {"prompt": "a lighthouse", "duration_s": 20, "resolution": "1080p"}),
    ("ltx-2.5-fast", "i2v", {"prompt": "a lighthouse", "duration_s": 10, "resolution": "4k"}),
    ("minimax-h3", "i2v", {"prompt": "slow push in", "duration_s": 6, "resolution": "768p"}),
    ("elevenlabs-v3", "tts", {"prompt": "Hello from the lab.", "voice_id": "B" * 20}),
])
def test_a_valid_request_on_a_row_with_rule_fields_is_quoted_and_the_worker_agrees(blab, model, cap, params):
    q, w = run(blab, model, cap, params)
    assert q is None and w is None, (q, w)


@pytest.mark.parametrize("model,cap,params", [
    ("luma-ray-3.2", "i2v", {"prompt": "slow push in"}),
    ("ltx-2.5-fast", "i2v", {"prompt": "a lighthouse", "resolution": "4k"}),
    ("ltx-2.5-fast", "t2v", {"prompt": "a lighthouse", "resolution": "1440p"}),
])
def test_no_length_named_is_never_held_and_then_refused(blab, model, cap, params):
    q, w = run(blab, model, cap, params)
    assert not (q is None and w is not None), (q, w)


# ── the owner and transaction guards ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("path", [sec_db.MIGRATION_0272, REPO / "docs" / "sql" / "rollback_0272_param_parity.sql"],
                         ids=["migration", "rollback"])
def test_migration_and_rollback_are_one_transaction_with_owner_guards(path):
    text = path.read_text(encoding="utf-8")
    code = re.sub(r"--[^\n]*", "", text)
    stmts = [s for s in re.findall(r"(?m)^(begin|commit|rollback|end);\s*$", code)]
    assert stmts.count("begin") == 1 and stmts.count("commit") == 1 and "rollback" not in stmts, stmts
    assert code.strip().startswith("begin;") and code.strip().endswith("commit;")
    assert code.count("proowner") >= 2 and code.count("not postgres") >= 2
    assert "\\" not in text


def test_after_0272_no_member_can_call_the_patched_functions_and_they_stay_definer(blab):
    row = blab.su("""select bool_or(has_function_privilege(r, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE')
                            or has_function_privilege(r, 'public.film_price(public.films)', 'EXECUTE'))
                       from unnest(array['anon', 'authenticated', 'service_role']) r""")[0][0]
    assert row is False
    for fn in ("public.creative_price(uuid, text, text, jsonb)", "public.film_price(public.films)"):
        sd, cfg, who = blab.su(f"select prosecdef, array_to_string(proconfig, ','), pg_get_userbyid(proowner) from pg_proc "
                               f"where oid = '{fn}'::regprocedure")[0]
        assert sd and "search_path=public, pg_temp" in cfg and who == "postgres", (fn, sd, cfg, who)
