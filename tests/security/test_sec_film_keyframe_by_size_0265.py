"""A Film Studio key frame on a picture model priced by size, in the operator's preview (0235 meets 0265).

0235 lets the platform operator choose an operator-preview model for a film in the operator's own credits-exempt organization, and
0265 prices such a model's Studio preview at the named size's figure. A film's key frame, though, is priced by film_price (0239) with
params {prompt, aspect_ratio, style kit, negative prompt}: it names no image_size, and the film has no setting that could. So a by-size
key-frame model is refused at the film's quote by creative_price's 0208 rule ("is sold by picture size: name image_size"), with 0265
or without it. That is the honest answer (CLAUDE.md #4 and #5): what these tests pin is that the film never prices the key frame at a
guessed size (the vendor's default 1K, the largest, or the flat provider_usd_per_unit), that the refusal names the fix, that nothing
is started or held, and that a customer is answered model_not_available as before. If Film Studio later carries a key-frame size,
these tests are the ones to change, on purpose.

Runs in the films money lab (test_sec_films_money's fixtures) with 0235's operator set-up (test_sec_film_operator_preview_0235's pv).
"""

from __future__ import annotations

import json

import sec_db
from test_sec_film_operator_preview_0235 import EXEMPT, draft, preview_settings, pv  # noqa: F401 - pv is a fixture
from test_sec_films_money import SCENES, a, db, err, no_live_segment, one_hour  # noqa: F401 - fixtures

SIZED = "img-sized-pv"
FIGURES = {"1K": 0.37, "2K": 0.81, "4K": 0.99}


def _sized_row(db, mid=SIZED):
    """A hidden Gemini-shaped picture row marked operator_preview and priced by size, with a flat figure next to the variants so a
    fallback to it would show as its own number."""
    spec = {"vendor_model": "acme-" + mid, "output": "image", "operator_preview": True, "terms_gate": "terms_review_required",
            "image_sizes": list(FIGURES), "aspect_ratios": ["16:9", "9:16", "1:1"],
            "inputs": {"image_refs_max": 14, "ref_capabilities": ["t2i", "edit"]},
            "pricing": {"unit": "image", "provider_usd_per_unit": 0.55, "variants": {"by": "image_size", "prices": FIGURES}}}
    db.su("insert into public.model_registry (id, display_name, provider, adapter, capabilities, spec, credit_unit, entitlement) "
          "values (%s, %s, 'acme', 'image.gemini', array['t2i', 'edit'], %s::jsonb, %s, 'models_image:premium') on conflict (id) do nothing",
          [mid, mid, json.dumps(spec), f"model_{mid.replace('-', '_')}_image"])
    db.su("select public.record_model_probe(%s, 'image.gemini', %s, 't2i', true, null, null, 10, 100, 'security-lab')", [mid, "acme-" + mid])


def _operator_keyframe_film(db, pv):
    f = draft(db, pv.operator, EXEMPT, {**preview_settings(), "keyframe_model": SIZED})
    fid = f["film"]["id"]
    db.save(pv.operator, fid, 1, {"scenes": SCENES})
    return fid


def _keyframe(q):
    return next(ln for ln in q["lines"] if ln["line"] == "keyframe")


def test_the_operators_by_size_key_frame_is_refused_by_name_never_priced_at_a_guessed_size(db, pv, one_hour):
    _sized_row(db)
    assert SIZED not in {r[0] for r in db.su("select id from public.sellable_models(null, 'web')")}, "on sale: the lab proves nothing"
    fid = _operator_keyframe_film(db, pv)
    q = db.quote(pv.operator, fid)
    kf = _keyframe(q)
    # 0235 let the model through (it is the operator's preview), and creative_price then refused it for want of a size.
    assert kf["model"] == SIZED and kf["priced"] is False, kf
    assert kf["reason"] == "invalid_params" and "name image_size" in kf["detail"], kf
    # Never a figure: not 1K's (the vendor's default), not 4K's (the largest), not the flat one.
    # The line's credits are null (unknown, never 0: CLAUDE.md #5), and it carries no rate, unit or size of any kind.
    assert kf.get("credits") is None, kf
    for k in ("credits_per_unit", "unit", "image_size", "preview"):
        assert k not in kf, (k, kf)
    assert q["priced"] is False and q.get("quote_id") in (None, ""), q
    # The film cannot start on that quote, and the operator's organization holds nothing.
    assert db.holds(EXEMPT) == []
    assert db.su("select count(*) from public.film_segments where film_id = %s", [fid])[0][0] == 0


def test_the_answer_is_the_same_without_0265(db, pv, one_hour):
    # 0265 changes creative_price's preview rate only: the key frame's refusal comes before any rate is read.
    _sized_row(db)
    fid = _operator_keyframe_film(db, pv)
    with_0265 = _keyframe(db.quote(pv.operator, fid))
    _off(db)
    try:
        without = _keyframe(db.quote(pv.operator, fid))
    finally:
        _on(db)
    assert (with_0265["priced"], with_0265["reason"], with_0265["detail"]) == (without["priced"], without["reason"], without["detail"])


def _off(db):
    import psycopg
    with psycopg.connect(db.dsn, autocommit=True) as c:
        sec_db.take_off_0265(c)
        assert not sec_db.has_0265(c)


def _on(db):
    import psycopg
    with psycopg.connect(db.dsn, autocommit=True) as c:
        if not (sec_db.has_0265(c) or sec_db.has_0274(c)):
            sec_db.put_back_0265(c)                                      # and 0274 on it, as the lab was built
        assert sec_db.has_0274(c)


def test_a_customer_naming_the_by_size_preview_as_a_key_frame_is_refused_model_not_available(db, pv, a):
    _sized_row(db)
    code, word, detail = err(lambda: db.one("authenticated", a.editor,
                                            "select public.create_film_draft(%s::uuid, null, 'topic', %s, %s::jsonb, %s)",
                                            [a.org, "A lighthouse", json.dumps({**preview_settings(), "voice": {"source": "creative_tts",
                                             "model": "tts-a", "voice_id": "voice_lab_1"}, "keyframe_model": SIZED}), db.key()]))
    assert (code, word) == ("NS400", "model_not_available") and SIZED in detail, (code, word, detail)
