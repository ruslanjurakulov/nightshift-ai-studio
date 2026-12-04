"""Breach, migration 0272 (parameter parity): requests the quote accepts and holds credits for, that the worker then refuses.

0272 states six adapter rules in the registry and refuses them in creative_price before the hold. This file attacks the seams between
that hunk and the worker's own reading (ModelEntry.problems, the adapters' _spec_problems), with an ordinary member's session.

FINDING BR-0272-01 (open, medium): a prompt made only of Unicode white space ("　", "\t", " ", " ", " " ...) on any
model WITHOUT inputs.prompt_required. creative_params_problem tests blank with btrim(), which removes only U+0020; 0272's white-space
class runs only for prompt_required models. The quote and create_creative_job accept and hold; ModelEntry.problems then refuses the job
before the vendor call ("prompt is empty", bad_request, charged 0). The S9 grid's "blank_prompt" case always carries a zero-width
character, which str.strip() keeps, so the worker accepted it too and the grid never saw this. Reachable through the web Studio,
/v1/creative and MCP (all call creative_price), and through Film key frames and narration (film_price tests btrim(...) = '' only).
test_br_0272_01_* below FAILS until creative_price refuses a white-space-only prompt for every capability that is not PROMPT_OPTIONAL.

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
