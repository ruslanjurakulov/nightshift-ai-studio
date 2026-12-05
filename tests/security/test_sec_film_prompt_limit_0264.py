"""0264, finding (a) of the second-opinion review of live 0239 (MEDIUM), shown first as tests that failed on 0239's film_price:

The prompt the worker really sends (the scene's visual prompt, a spoken clip's lines, then creative_style.compose_prompt's style guide:
the kit's look and each @character's description) was never counted at the quote. film_price asked creative_price about the visual
prompt (and 0264's clip prompt) alone, so a style kit's or a character's description could take the sent prompt over the model's
limits.max_prompt_chars after the hold: CreativeWorker._style refuses it ("longer than this model takes"), the take fails, the film
stops. The quote now refuses it by name (film_prompt_problem), with the number of characters to cut.

Runs in the money lab's own scratch database (test_sec_films_money's fixtures, imported as they are).
"""

from __future__ import annotations

import json

import pytest

from test_sec_breach_0235_refs_take import characters, models, style_kit  # noqa: F401
from test_sec_films_money import SCENES, SETTINGS, Db, a, db, no_live_segment  # noqa: F401

from modules import creative_style as cs
from modules import film_orchestrator as fo

TIGHT_KEY = 120
TIGHT_CLIP = 160
TIGHT_SPEAK = 200


def _model(db, mid, caps, unit, spec):
    db.su("insert into public.model_registry (id, display_name, provider, adapter, capabilities, spec, credit_unit, entitlement) "
          "values (%s, %s, 'acme', %s, %s, %s::jsonb, %s, 'any') on conflict (id) do nothing",
          [mid, mid, spec["output"] + ".acme", caps, json.dumps({"vendor_model": "acme-" + mid, **spec}), unit])
    db.su("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, 3, 0) "
          "on conflict (unit) do update set credits_per_unit = 3, margin = 0", [unit])
    db.su("select public.record_model_probe(%s, %s, %s, %s, true, null, null, 10, 100, 'security-lab')",
          [mid, spec["output"] + ".acme", "acme-" + mid, caps[-1]])
    db.su("update public.model_registry set availability = 'beta' where id = %s", [mid])


@pytest.fixture(scope="module")
def tight(db, models):
    """A key-frame model, a clip model and a clip model that speaks, each with a small prompt limit."""
    _model(db, "img-tight", ["t2i", "edit"], "model_img_tight_image",
           {"output": "image", "aspect_ratios": ["16:9", "9:16", "1:1"],
            "inputs": {"image_refs_max": 4, "ref_capabilities": ["t2i", "edit"]}, "limits": {"max_prompt_chars": TIGHT_KEY}})
    _model(db, "vid-tight", ["i2v"], "model_vid_tight_second",
           {"output": "video", "durations_s": [5, 10], "limits": {"max_prompt_chars": TIGHT_CLIP}})
    _model(db, "vid-tight-speak", ["i2v"], "model_vid_tight_speak_second",
           {"output": "video", "durations_s": [5, 10], "audio_out": True, "limits": {"max_prompt_chars": TIGHT_SPEAK}})
    return True


def composed(prompt, kit_desc=None, chars=()):
    """What CreativeWorker._style sends: creative_style.compose_prompt over the kit and the mentioned characters (each described
    here, so the picked pictures do not change the words)."""
    kit = cs.StyleOwner("k", None, kit_desc, ()) if kit_desc is not None else None
    owners = tuple(cs.StyleOwner(f"c{i}", n, d, ()) for i, (n, d) in enumerate(chars))
    return cs.compose_prompt(prompt, cs.StyleInputs(kit, owners), [])


def lines_of(q, kind, position=0):
    return [ln for ln in q["lines"] if ln["line"] == kind and ln["position"] == position]


# ── (a) the composed prompt against the model's limit, at the quote ─────────

KIT_LOOK = ("cold blue dusk, long shadows, film grain, muted teal and amber palette, soft haze over the water, "
            "a slow and quiet mood")


def test_a_style_kits_description_that_takes_the_key_frame_over_its_limit_is_refused_at_the_quote(db, tight, a):
    kit, _ = style_kit(db, a, 3, description=KIT_LOOK)
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-tight", "style_kit_id": kit})
    sent = composed(SCENES[0]["visual_prompt"], KIT_LOOK)
    over = cs.prompt_units(sent) - TIGHT_KEY
    assert cs.prompt_units(SCENES[0]["visual_prompt"]) <= TIGHT_KEY < cs.prompt_units(sent), "the lab's premise"
    q = db.quote(a.editor, fid)
    (kf,) = lines_of(q, "keyframe")
    assert q["quote_id"] is None and kf["reason"] == "prompt_too_long", (
        f"HOLE: priced {q['total']} although the key frame's prompt with the style kit is {over} characters over img-tight's "
        f"limit of {TIGHT_KEY}; the worker refuses it after the hold ({kf})")
    assert f"shorten scene 1's prompt or the style kit's description by {over} character" in kf["detail"], kf["detail"]
    # Shortened by exactly that much, it is priced.
    db.su("update public.style_kits set description = left(description, char_length(description) - %s) where id = %s", [over, kit])
    assert db.quote(a.editor, fid)["priced"] is True


def test_a_mentioned_characters_description_that_takes_a_clip_over_its_limit_is_refused_at_the_quote(db, tight, a):
    desc = "a weathered sailor with a grey beard, a blue wool coat, a brass compass on a cord, always squinting at the sea"
    characters(db, a, "skipper", 1, description=desc)
    visual = "@skipper at the lighthouse door, wind in the coat"
    scenes = [{**SCENES[0], "visual_prompt": visual}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "clip_model": "vid-tight"}, scenes=scenes)
    sent = composed(visual, None, [("skipper", desc)])
    over = cs.prompt_units(sent) - TIGHT_CLIP
    assert cs.prompt_units(visual) <= TIGHT_CLIP < cs.prompt_units(sent), "the lab's premise"
    q = db.quote(a.editor, fid)
    clip = lines_of(q, "clip")[0]
    assert q["quote_id"] is None and clip["reason"] == "prompt_too_long", (
        f"HOLE: priced {q['total']} although scene 1's clip prompt with @skipper's description is {over} characters over "
        f"vid-tight's limit of {TIGHT_CLIP} ({clip})")
    assert f"shorten scene 1's prompt or @skipper's description by {over} character" in clip["detail"], clip["detail"]


def test_a_spoken_clips_lines_plus_a_characters_description_over_the_limit_is_refused_at_the_quote(db, tight, a):
    db.su("update public.film_studio_settings set clip_sound_kept = true, updated_at = now() where id")
    try:
        desc = "a young deckhand in a yellow raincoat, freckles, a red knitted hat, quick and nervous"
        characters(db, a, "deckhand", 1, description=desc)
        visual = "@deckhand calls up the stairs"
        lines = [{"speaker": "Aziz", "line": "Dada, qachon kelasiz? Oʻgʻlingiz kutyapti.", "lang": "uz"}]
        scenes = [{**SCENES[0], "visual_prompt": visual, "sound_role": "dialogue", "dialogue": lines}, SCENES[1]]
        fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "clip_model": "vid-tight-speak"}, scenes=scenes)
        clip_text = fo.clip_prompt(visual, lines)
        sent = composed(clip_text, None, [("deckhand", desc)])
        over = cs.prompt_units(sent) - TIGHT_SPEAK
        assert cs.prompt_units(clip_text) <= TIGHT_SPEAK < cs.prompt_units(sent), "the lab's premise"
        q = db.quote(a.editor, fid)
        clip = lines_of(q, "clip")[0]
        assert q["quote_id"] is None and clip["reason"] == "prompt_too_long", (
            f"HOLE: priced {q['total']} although the spoken clip's prompt with @deckhand is {over} characters over the limit ({clip})")
        assert f"by {over} character" in clip["detail"] and "@deckhand's description" in clip["detail"], clip["detail"]
    finally:
        db.su("update public.film_studio_settings set clip_sound_kept = false, updated_at = now() where id")


def test_a_composed_prompt_within_the_limit_is_still_priced(db, tight, a):
    kit, _ = style_kit(db, a, 3, description="cold blue dusk")
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-tight", "style_kit_id": kit})
    q = db.quote(a.editor, fid)
    assert q["priced"] is True, q["refusals"]


def test_an_undescribed_kit_whose_picture_is_sent_counts_the_words_the_worker_writes_for_it(db, tight, a):
    """compose_prompt writes 'Look: match the style of the reference pictures' for a kit with no description whose picture is picked:
    those words count too. A visual prompt that fits alone and not with them is refused."""
    kit, _ = style_kit(db, a, 3, description="")
    filler = "a lighthouse at dusk seen from the rocks below, waves breaking, a gull overhead, spray in the lamp light"
    scenes = [{**SCENES[0], "visual_prompt": filler}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-tight", "style_kit_id": kit}, scenes=scenes)
    sent = cs.compose_prompt(filler, cs.StyleInputs(cs.StyleOwner("k", None, "", (cs.StyleRef("r", "image/png", ()),)), ()),
                             [(cs.StyleOwner("k", None, "", ()), cs.StyleRef("r", "image/png", ()))])
    assert cs.prompt_units(filler) <= TIGHT_KEY < cs.prompt_units(sent), "the lab's premise"
    (kf,) = lines_of(db.quote(a.editor, fid), "keyframe")
    assert kf.get("reason") == "prompt_too_long" and f"by {cs.prompt_units(sent) - TIGHT_KEY} character" in kf.get("detail", ""), (
        f"HOLE: priced although the kit's words the worker writes take the key frame over its limit ({kf})")


# ── the count at the limit's edge: tabs, line breaks and astral characters (Sentinel) ──

EDGE_DESCRIPTIONS = {
    # folded by str.split(): a tab, a line break, a run of both, and the same at the ends (stripped)
    "tabs_and_line_breaks": "\tan old keeper,\n\nin a\t\tgrey coat \r\n with a lamp\n",
    # two UTF-16 units each, one character each in Postgres's char_length
    "astral": "a keeper \U0001F3EE\U0001F30A with an old lamp \U00020BB7",
    "both": "\U0001F3EE\tkeeper\n\U0001F30A\u3000grey coat\u00a0lamp\t",
}


def _at_limit(visual, desc, limit):
    """desc padded with plain letters so the composed clip prompt is exactly ``limit`` UTF-16 units."""
    gap = limit - cs.prompt_units(composed(visual, None, [("keeper", desc)]))
    assert gap >= 0, "the lab's premise: the description fits before padding"
    return desc.rstrip() + " " + "x" * (gap - 1) if gap > 1 else desc.rstrip() + "x" * gap


@pytest.mark.parametrize("kind", sorted(EDGE_DESCRIPTIONS))
def test_a_prompt_exactly_at_the_limit_is_priced_and_one_unit_over_is_refused_by_one(db, tight, a, kind):
    """The quote's count (film_prompt_problem: str.isspace() folding, UTF-16 units) must be the worker's to the unit: a count one
    short sells a take the worker refuses after the hold, one long refuses a film the worker would make."""
    visual = "@keeper at the lighthouse door"
    cid, _ = characters(db, a, "keeper", 1, description="placeholder")
    scenes = [{**SCENES[0], "visual_prompt": visual}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "clip_model": "vid-tight"}, scenes=scenes)
    exact = _at_limit(visual, EDGE_DESCRIPTIONS[kind], TIGHT_CLIP)
    assert cs.prompt_units(composed(visual, None, [("keeper", exact)])) == TIGHT_CLIP
    for desc, over in ((exact, 0), (exact + "y", 1), (exact + "\U0001F30A", 2), (exact + "\t\n ", 0)):
        # Written as stored: the worker reads the stored description, whatever save_character's own cleaning would make of it.
        db.su("update public.characters set description = %s where id = %s", [desc, cid])
        assert cs.prompt_units(composed(visual, None, [("keeper", desc)])) - TIGHT_CLIP == over, "the lab's premise"
        clip = lines_of(db.quote(a.editor, fid), "clip")[0]
        if over == 0:
            assert clip.get("priced") is True, (kind, repr(desc), clip)
        else:
            assert clip.get("reason") == "prompt_too_long", (kind, repr(desc), clip)
            assert f"is {over} character{'s' if over > 1 else ''} over its limit of {TIGHT_CLIP}" in clip["detail"], clip["detail"]
