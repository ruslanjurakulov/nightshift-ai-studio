"""Breach on 0264 (PR #997), the prompt-limit check before the hold, its clip half.

0264's film_prompt_problem composes the clip prompt the worker sends (the visual prompt, a spoken clip's lines, then each mentioned
@character's description) and refuses it over the model's limit at the quote. It writes nothing for an @character that has no
description and none of whose pictures the clip can carry ("not at all when none is (the worker refuses that take by name; 0239
refuses it at the key frame's quote)"). 0239 refuses that owner at the KEY FRAME's quote only (style_needs_description); the clip
and extend lines have no such check. No i2v model in schemas/model_registry.json lists i2v in inputs.ref_capabilities, so on every
real clip model an undescribed @character is: priced, held at Start, its key frame made and paid for, and then the clip take refused
by CreativeWorker._style ("has no description and this model cannot use its pictures") after the hold; the film stops.

  BR-0264-C1 (medium): an undescribed @character on a clip that takes no reference picture is priced and then refused after the hold.
  Fixed in 0264's film_prompt_problem (style_needs_description on the clip and extend lines, with or without a prompt limit); the
  test below was red on f23c5b21b and is the permanent regression test.

Tried and held (passing tests below): the @name pattern, Python's whitespace folding and the UTF-16 count agree between
film_prompt_problem / creative_job_style and modules/creative_style.py over a fuzzed alphabet (astral, combining, every
str.isspace() character, full-width @, Kelvin sign, dotted I, zero-width, BOM).

Runs in the money lab's own scratch database (test_sec_films_money's fixtures, imported as they are).
"""

from __future__ import annotations

import dataclasses
import random
from pathlib import Path

import psycopg
import pytest

from test_sec_breach_0235_refs_take import _Media, _Queue, _StubAdapter, characters, models  # noqa: F401
from test_sec_film_prompt_limit_0264 import tight  # noqa: F401
from test_sec_films_money import SCENES, SETTINGS, Db, a, db, no_live_segment  # noqa: F401

from modules import creative_adapters as ca
from modules import creative_style as cs
from modules import creative_worker as cw
from modules import film_orchestrator as fo
from modules import model_registry as mr


def _clip_take_job(db, o, fid):
    """Claim the segment, make scene 1's key frame, begin scene 1's clip and ask film_take_job for it."""
    db.claim()
    rows = db.su("select t.id, t.kind from public.film_takes t join public.film_segments g on g.id = t.segment_id "
                 "join public.film_scenes s on s.id = t.scene_id where g.film_id = %s and s.position = 0 "
                 "order by case t.kind when 'keyframe' then 0 else 1 end, t.shot_index, t.attempt", [fid])
    kf = next(r[0] for r in rows if r[1] == "keyframe")
    db.make(o, kf, "keyframe")
    clip = next(r[0] for r in rows if r[1] == "clip")
    db.begin(clip)
    return clip, db.svc("select public.film_take_job(%s, 'w-1')", [clip])


def _worker_inputs(db, o, tj, model, tmp_path, monkeypatch):
    """The real FilmOrchestrator._inputs -> CreativeWorker._style against the real creative_job_style; an i2v adapter that, like every
    live video adapter, declares no reference capability. Returns None when the take would go on to the vendor, or the refusal."""
    def fake_copy(root, asset, mime, variants, dest, name):
        dest.mkdir(parents=True, exist_ok=True)
        p = Path(dest) / f"{name}.png"
        p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 64)
        return p
    monkeypatch.setattr(cw.ml, "copy_source", fake_copy)
    entry = dataclasses.replace(mr.get("kling-v3"), id=model)
    stub = _StubAdapter(())
    stub.capabilities = ("i2v",)
    adapter = ca.RegistryAdapter(entry, stub, sync_store={})
    orch = object.__new__(fo.FilmOrchestrator)
    orch.media = _Media()
    orch.db = type("D", (), {"creative": _Queue(db)})()
    orch.resolve_adapter = lambda _m: adapter
    orch.worker_id = "w-1"
    orch.media_root = tmp_path / "media"
    req = cw.GenerationRequest(job_id=str(tj["job_id"]), org_id=o.org, capability=tj["capability"], model=model, params=tj["params"])
    try:
        orch._inputs(req, tj, adapter, tmp_path / "work")
    except fo._TakeFailed as e:
        return str(e)
    return None


@pytest.mark.parametrize("clip_model", ["vid-clip", "vid-tight"])
def test_an_undescribed_character_on_a_clip_that_takes_no_picture_is_never_priced_then_refused_after_the_hold(
        db, models, tight, a, tmp_path, monkeypatch, clip_model):
    """BR-0264-C1. img-key carries @keeper's picture for the key frame (so 0239's key-frame check passes); the clip model, like every
    live i2v model, takes no reference picture, so the clip has nothing of @keeper to send and no words for it. vid-clip states no
    prompt limit and vid-tight does: the refusal must not depend on one."""
    keeper, _pics = characters(db, a, "keeper", 1, description="")
    scenes = [{**SCENES[0], "visual_prompt": "@keeper climbs the lighthouse stairs"}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "clip_model": clip_model}, scenes=scenes)
    q = db.quote(a.editor, fid)
    clips = [ln for ln in q["lines"] if ln["line"] in ("clip", "extend") and ln["position"] == 0]
    assert q["quote_id"] is None and clips and all(ln.get("reason") == "style_needs_description" for ln in clips), (
        f"HOLE BR-0264-C1: an undescribed @keeper on {clip_model}, which takes none of its pictures, was quoted {q.get('total')}; "
        f"the worker refuses that clip after the hold ({clips})")
    for ln in clips:
        assert "@keeper" in ln["detail"] and "clip model" in ln["detail"] and "add a description" in ln["detail"], ln["detail"]
    # The key frame, which carries @keeper's picture, is not refused for it.
    (kf,) = [ln for ln in q["lines"] if ln["line"] == "keyframe" and ln["position"] == 0]
    assert kf.get("reason") != "style_needs_description", kf
    # Described, the same film is priced, and the clip take goes on to the vendor.
    db.su("update public.characters set description = 'an old keeper in a wool coat' where id = %s", [keeper])
    q = db.quote(a.editor, fid)
    assert q["priced"] is True, q["refusals"]
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    _clip, tj = _clip_take_job(db, a, fid)
    assert tj.get("ok") is True, tj
    assert _worker_inputs(db, a, tj, clip_model, tmp_path, monkeypatch) is None


# ── properties that held ────────────────────────────────────────────────────

_MENTION_SQL = ("select lower(m.x[1]) from regexp_matches(%s, '(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{2,32})(?![A-Za-z0-9_])', 'g') "
                "with ordinality m(x, o) group by lower(m.x[1]) order by min(m.o) limit 16")


def test_sql_and_python_find_the_same_mentions_in_the_same_order(db):
    """film_prompt_problem, film_ref_snapshot and creative_job_style resolve @names in SQL; the worker in Python. A divergence would
    price one style guide and send another."""
    alphabet = ["@", "a", "B", "_", "1", " ", "\u00e9", "\u212a", "\uff20", "\n", "-", "@@", "x", "\u0130", "\u0301", "\U0001f600",
                "ab", "Zz9", "q" * 31, "r" * 33, "\u200b", "\ufeff"]
    rnd = random.Random(264)
    with psycopg.connect(db.dsn, autocommit=True) as c:
        for _ in range(3000):
            s = "".join(rnd.choice(alphabet) for _ in range(rnd.randint(1, 14)))
            pg = [r[0] for r in c.execute(_MENTION_SQL, [s]).fetchall()]
            assert cs.mentions(s) == pg, repr(s)


_SP = ("chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(28) || '-' || chr(31) || ' ' || chr(133) || chr(160) || chr(5760) "
       "|| chr(8192) || '-' || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288)")


def test_sql_folds_a_description_and_counts_utf16_exactly_as_the_worker_does(db):
    q = (f"select regexp_replace(regexp_replace(%(d)s, '^[' || ({_SP}) || ']+|[' || ({_SP}) || ']+$', '', 'g'), "
         f"'[' || ({_SP}) || ']+', ' ', 'g'), "
         "2 * char_length(%(d)s) - char_length(regexp_replace(%(d)s, '[' || chr(65536) || '-' || chr(1114111) || ']', '', 'g'))")
    pool = [chr(i) for i in range(1, 0x3100) if chr(i).isspace()] + ["a", "\u00e9", "\U0001f600", "\U0010fffd", "\u200b", "\ufeff",
                                                                      "\u180e", "\u0301"]
    rnd = random.Random(2640)
    with psycopg.connect(db.dsn, autocommit=True) as c:
        for _ in range(2000):
            d = "".join(rnd.choice(pool) for _ in range(rnd.randint(0, 12)))
            folded, units = c.execute(q, {"d": d}).fetchone()
            assert (folded, units) == (cs._flat(d), cs.prompt_units(d)), repr(d)
