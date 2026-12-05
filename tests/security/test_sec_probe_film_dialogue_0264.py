"""Probe's lab edges for migration 0264 the existing 0264 suites leave open.

* The quote's prompt limit counted at the exact boundary with an astral character in a spoken line: 120 UTF-16 units priced, one
  BMP letter swapped for an astral one (same code points, one unit more) refused by one. A count in code points sells a clip the
  vendor's limit (UTF-16) refuses after the hold; Breach's test only checks a prompt well over the limit.
* A film of one scene that is all dialogue and has no narration: priced with no narration line, and the start holds the quote.
* A film started and then resumed with no snapshot (queued before 0264): its spoken clip's take still records the lines it sends.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from test_sec_film_dialogue_0264 import (  # noqa: F401  (db, a and switch are fixtures)
    SETTINGS, UZ, VISUAL, a, clip_lines, db, film, save, spoken, switch)

from modules import creative_style as cs
from modules import film_orchestrator as fo

LIMIT = 120  # vid-speak-short's max_prompt_chars
ASTRAL = "\U0001F30A"


def _cancel_live(db):
    for (sid,) in db.su("select id from public.film_segments where status in ('queued', 'running', 'draining')"):
        db.svc("select public.film_cancel_segment(%s, 'cancelled')", [sid])


def _exact_line():
    """An English line holding one astral character, padded so the clip prompt is exactly LIMIT UTF-16 units."""
    head = {"speaker": "A", "line": ASTRAL, "lang": "en"}
    gap = LIMIT - cs.prompt_units(fo.clip_prompt(VISUAL, [head]))
    assert gap > 1, "the lab's premise"
    return {**head, "line": ASTRAL + "x" * gap}


def test_a_spoken_line_with_an_astral_character_is_priced_at_the_limit_and_refused_one_unit_over(db, a):
    fid = film(db, a, "vid-speak-short")
    exact = _exact_line()
    assert cs.prompt_units(fo.clip_prompt(VISUAL, [exact])) == LIMIT
    save(db, a, fid, spoken([exact]))
    (clip,) = clip_lines(db.quote(a.editor, fid))
    assert clip.get("priced") is True, f"HOLE: a clip prompt of exactly {LIMIT} UTF-16 units is refused ({clip})"

    # One 'x' becomes an astral character: the same number of code points (Postgres char_length), one UTF-16 unit more.
    over = {**exact, "line": exact["line"][:-1] + ASTRAL}
    text = fo.clip_prompt(VISUAL, [over])
    assert len(text) == len(fo.clip_prompt(VISUAL, [exact])) and cs.prompt_units(text) == LIMIT + 1, "the lab's premise"
    save(db, a, fid, spoken([over]))
    q = db.quote(a.editor, fid)
    (clip,) = clip_lines(q)
    assert q["quote_id"] is None and clip.get("reason") == "prompt_too_long", (
        f"HOLE: priced a spoken clip one UTF-16 unit over the model's limit because the astral character counted once ({clip})")
    assert "1 character" in clip["detail"] and f"limit of {LIMIT}" in clip["detail"], clip["detail"]


def test_a_one_scene_film_that_is_all_dialogue_and_has_no_narration_is_priced_and_held_at_its_quote(db, a):
    _cancel_live(db)
    scene = {"title": "Only", "narration": "", "visual_prompt": VISUAL, "planned_seconds": 10, **spoken([UZ])}
    fid = db.film(a, settings={**SETTINGS, "clip_model": "vid-speak"}, scenes=[scene])
    try:
        q = db.quote(a.editor, fid)
        assert q["priced"] is True and q["quote_id"], q["refusals"]
        assert [ln for ln in q["lines"] if ln["line"] == "narration" and ln.get("priced") is not False and
                Decimal(str(ln.get("credits") or 0)) > 0] == [], q["lines"]
        assert {ln["line"] for ln in q["lines"] if ln.get("position") == 0} >= {"clip"}, q["lines"]
        before = db.holds(a.org)
        assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
        new = db.holds(a.org)[len(before):]
        assert sum(Decimal(str(h[1])) for h in new) == Decimal(str(q["total"])), (new, q["total"])
    finally:
        _cancel_live(db)


def test_a_resumed_film_with_no_snapshot_still_sends_and_records_its_lines(db, a):
    """A film queued before 0264 has ref_snapshot null; its pictures are read live, but its spoken clip must not lose its lines."""
    _cancel_live(db)
    fid = film(db, a)
    save(db, a, fid, spoken([UZ]))
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    try:
        db.su("update public.films set ref_snapshot = null where id = %s", [fid])
        db.svc("select public.film_claim_segment('w-1')")
        rows = db.su("select t.id, t.kind from public.film_takes t join public.film_segments g on g.id = t.segment_id "
                     "join public.film_scenes s on s.id = t.scene_id where g.film_id = %s and s.position = 0 "
                     "order by case t.kind when 'keyframe' then 0 else 1 end, t.attempt", [fid])
        kf = next(r[0] for r in rows if r[1] == "keyframe")
        clip = next(r[0] for r in rows if r[1] == "clip")
        db.make(a, kf, "keyframe")
        db.begin(clip)
        tj = db.svc("select public.film_take_job(%s, 'w-1')", [clip])
        assert tj.get("ok") is True, tj
        assert tj.get("style_refs") is None, tj
        recorded = db.su("select prompt_final from public.film_takes where id = %s", [clip])[0][0]
        assert recorded == fo.clip_prompt(VISUAL, [UZ]), recorded
        scene = db.su("select sound_role, dialogue from public.film_scenes where film_id = %s and position = 0", [fid])[0]
        sent = fo.with_dialogue(fo.cw.GenerationRequest(job_id="j", org_id=a.org, capability="i2v", model="vid-speak",
                                                        params={"prompt": tj["params"]["prompt"]}),
                                "clip", {"sound_role": scene[0], "dialogue": scene[1]})
        assert sent.params["prompt"] == recorded
    finally:
        _cancel_live(db)
