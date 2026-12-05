"""0264, finding (b) of the second-opinion review of live 0239 (MEDIUM), shown first as tests that failed on 0198's film_take_job:

A character's or the style kit's pictures changed after Start changed a running film: film_take_job read film_refs' character pictures,
and creative_job_style the kit's and the @characters' pictures, live at take time, so a picture added after the person saw the price
reached the provider. The pictures are now snapshotted when the film is queued (start and resume: films.ref_snapshot, the
films_ref_snapshot trigger); film_take_job sends a key frame the snapshot's references and hands the worker the style snapshot, which
CreativeWorker._style holds the kit and the characters to (creative_style.restrict). A film queued before 0264 reads them live.

Runs in the money lab's own scratch database (test_sec_films_money's fixtures, and the worker harness of
test_sec_breach_0235_refs_take, imported as they are).
"""

from __future__ import annotations

import dataclasses
from pathlib import Path

import pytest

from test_sec_breach_0235_refs_take import _Media, _Queue, _StubAdapter, characters, models, refs_of, style_kit  # noqa: F401
from test_sec_film_resume_0215 import resume, rquote
from test_sec_films_money import SCENES, SETTINGS, Db, a, db, no_live_segment  # noqa: F401

from modules import creative_adapters as ca
from modules import creative_worker as cw
from modules import film_orchestrator as fo
from modules import model_registry as mr


# ── (b) the pictures a running film sends are the ones it was started with ──

def _first_keyframe_job(db, o, fid):
    db.claim()
    take = db.su("select t.id from public.film_takes t join public.film_segments g on g.id = t.segment_id "
                 "join public.film_scenes s on s.id = t.scene_id "
                 "where g.film_id = %s and t.kind = 'keyframe' order by s.position, t.attempt limit 1", [fid])[0][0]
    db.begin(take)
    return take, db.svc("select public.film_take_job(%s, 'w-1')", [take])


def _style_request(db, o, tj, model, tmp_path, monkeypatch):
    """The real FilmOrchestrator._inputs -> CreativeWorker._style against the real creative_job_style; files and vendor stubbed."""
    def fake_copy(root, asset, mime, variants, dest, name):
        dest.mkdir(parents=True, exist_ok=True)
        p = Path(dest) / f"{name}.png"
        p.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 64)
        return p
    monkeypatch.setattr(cw.ml, "copy_source", fake_copy)
    entry = dataclasses.replace(mr.get("gemini-3.1-flash-lite-image"), id=model, image_refs_max=4)
    adapter = ca.RegistryAdapter(entry, _StubAdapter(("t2i", "edit")), sync_store={})
    orch = object.__new__(fo.FilmOrchestrator)
    orch.media = _Media()
    orch.db = type("D", (), {"creative": _Queue(db)})()
    orch.resolve_adapter = lambda _m: adapter
    orch.worker_id = "w-1"
    orch.media_root = tmp_path / "media"
    req = cw.GenerationRequest(job_id=str(tj["job_id"]), org_id=o.org, capability=tj["capability"], model=model, params=tj["params"])
    return orch._inputs(req, tj, adapter, tmp_path / "work")


def test_a_reference_characters_picture_added_after_start_is_not_sent_by_the_running_film(db, models, a):
    cid, before = characters(db, a, "keeper", 1, description="an old keeper")
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"})
    db.save(a.editor, fid, db.version(fid), {"refs": [{"kind": "character", "character_id": cid}]})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    added = db.asset(a.org)
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'keeper', 'character', 'an old keeper', "
           "%s::uuid[])", [a.org, cid, [*before, added]])
    _take, tj = _first_keyframe_job(db, a, fid)
    assert tj.get("ok") is True, tj
    sent = [str(i["asset_id"]) for i in refs_of(tj)]
    assert sent == [str(x) for x in before], (
        f"HOLE: priced and started with {len(before)} picture of the character; the take sends {sent} (a picture added after Start)")
    recorded = db.su("select reference_asset_ids from public.film_takes where id = %s", [_take])[0][0]
    assert [str(x) for x in recorded] == [str(x) for x in before], "the take's record names what was sent"


@pytest.mark.parametrize("via", ["style_kit", "mention"])
def test_a_style_picture_added_after_start_is_not_sent_by_the_running_film(db, models, a, tmp_path, monkeypatch, via):
    settings = {**SETTINGS, "keyframe_model": "img-key"}
    scenes = [dict(s) for s in SCENES]
    if via == "style_kit":
        kit, before = style_kit(db, a, 3, description="cold blue dusk")
        settings["style_kit_id"] = kit
    else:
        cid, before = characters(db, a, "hero", 1, description="a tall hero")
        scenes[0]["visual_prompt"] = "@hero at the lighthouse door"
    fid = db.film(a, settings=settings, scenes=scenes)
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    added = db.asset(a.org)
    if via == "style_kit":
        db.one("authenticated", a.editor, "select public.save_style_kit(%s::uuid, %s::uuid, 'Lab kit', 'cold blue dusk', %s::uuid[])",
               [a.org, kit, [*before, added]])
    else:
        db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'hero', 'character', 'a tall hero', "
               "%s::uuid[])", [a.org, cid, [*before, added]])
    _take, tj = _first_keyframe_job(db, a, fid)
    assert tj.get("ok") is True, tj
    req = _style_request(db, a, tj, "img-key", tmp_path, monkeypatch)
    assert req.style["references"] == len(before), (
        f"HOLE ({via}): started with {len(before)} style picture; the worker sends {req.style['references']} "
        "(a picture added after Start)")


def test_a_film_queued_before_0264_has_no_snapshot_and_its_take_reads_the_pictures_live(db, models, a):
    """History, not quality: a film started before 0264 has no snapshot to read, so its takes read the pictures as 0239 did."""
    cid, before = characters(db, a, "lamp", 1)
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"})
    db.save(a.editor, fid, db.version(fid), {"refs": [{"kind": "character", "character_id": cid}]})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    db.su("update public.films set ref_snapshot = null where id = %s", [fid])
    added = db.asset(a.org)
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'lamp', 'character', '', %s::uuid[])",
           [a.org, cid, [*before, added]])
    _take, tj = _first_keyframe_job(db, a, fid)
    assert len(refs_of(tj)) == 2 and tj.get("style_refs") is None, tj


def test_a_snapshot_without_the_takes_scene_refuses_the_key_frame_never_sends_it_with_fewer_pictures(db, models, a):
    cid, _before = characters(db, a, "bell", 1)
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"})
    db.save(a.editor, fid, db.version(fid), {"refs": [{"kind": "character", "character_id": cid}]})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    snap = db.su("select ref_snapshot from public.films where id = %s", [fid])[0][0]
    assert set(snap["scenes"]) == {str(r[0]) for r in db.su("select id from public.film_scenes where film_id = %s", [fid])}
    db.su("update public.films set ref_snapshot = jsonb_set(ref_snapshot, '{scenes}', '{}'::jsonb) where id = %s", [fid])
    _take, tj = _first_keyframe_job(db, a, fid)
    # Nobody can pause a running film: the refused take stops it (back to draft when nothing was made yet, paused otherwise), and
    # the remedy is to start it again or resume it (start_film / start_film_resume re-price and re-snapshot).
    assert tj.get("ok") is False and tj.get("reason") == "input_missing", tj
    assert "once the film has stopped, start it again or resume it" in tj["detail"] and "start the film again" not in tj["detail"], tj["detail"]


def test_the_snapshot_is_the_worker_keys_alone_and_written_only_when_the_film_is_queued(db, models, a):
    kit, kit_assets = style_kit(db, a, 3, description="cold blue dusk")
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "style_kit_id": kit})
    assert db.su("select ref_snapshot from public.films where id = %s", [fid])[0][0] is None  # a draft has none
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    snap = db.su("select ref_snapshot from public.films where id = %s", [fid])[0][0]
    assert snap["style"] == {"kit": {"id": kit, "description": "cold blue dusk", "refs": [str(x) for x in kit_assets]},
                             "characters": {}}, snap
    for role in ("anon", "authenticated"):
        assert db.su("select has_column_privilege(%s, 'public.films', 'ref_snapshot', 'SELECT')", [role])[0][0] is False


# ── Lens M1: a snapshotted @character renamed or made again after Start ─────

@pytest.mark.parametrize("change", ["renamed", "deleted_and_made_again"])
def test_a_character_renamed_or_made_again_after_start_refuses_the_take_by_name_and_charges_nothing(
        db, models, a, tmp_path, monkeypatch, change):
    """Before: creative_style.restrict left a snapshotted @keeper out of the take when the live answer no longer had that id (renamed:
    creative_job_style finds nobody called keeper; made again: a new id), so the key frame went to the vendor without the subject
    the person was quoted for (rule 4)."""
    cid, pics = characters(db, a, "keeper", 1, description="an old keeper")
    scenes = [{**SCENES[0], "visual_prompt": "@keeper at the lighthouse door"}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"}, scenes=scenes)
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    if change == "renamed":
        db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'guard', 'character', 'an old keeper', "
               "%s::uuid[])", [a.org, cid, pics])
    else:
        db.su("delete from public.character_references where character_id = %s", [cid])
        db.su("delete from public.characters where id = %s", [cid])
        characters(db, a, "keeper", 1, description="someone else entirely")
    take, tj = _first_keyframe_job(db, a, fid)
    assert tj.get("ok") is True, tj
    with pytest.raises(fo._TakeFailed) as e:
        _style_request(db, a, tj, "img-key", tmp_path, monkeypatch)
    assert e.value.code == "bad_request" and "@keeper was renamed or deleted since the film was started" in e.value.message, (
        f"HOLE ({change}): the take would go to the vendor without the @keeper it was priced with")
    assert "once the film has stopped, start it again or resume it" in e.value.message
    # What the film worker does with that refusal (FilmOrchestrator._fail): the take fails charged 0; 0171's one retry meets the
    # same refusal before any paid call, and the segment settles takes_failed: the film stops (back to draft here, nothing was made).
    retry = db.fail(take, fo.failure_kind(e.value.code), code=e.value.code).get("retry_take_id")
    if retry:
        db.begin(retry)
        db.fail(retry, fo.failure_kind(e.value.code), code=e.value.code)
    status, charged = db.su("select status, charged_credits from public.film_takes where id = %s", [take])[0]
    assert status in ("failed", "superseded") and charged == 0, (status, charged)
    seg = db.su("select segment_id from public.film_takes where id = %s", [take])[0][0]
    db.settle(seg, "takes_failed")
    stopped = db.film_row(fid)[0]
    assert stopped in ("draft", "paused"), db.film_row(fid)
    # The remedy the sentence names: started again (or resumed) the film is priced again and snapshots the characters as they are.
    if stopped == "draft":
        q = db.quote(a.editor, fid)
        assert q.get("quote_id"), q
        assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    else:
        rq = rquote(db, a.admin, fid)
        assert rq.get("quote_id"), rq
        assert resume(db, a.admin, fid, rq["quote_id"]).get("ok") is True
    now = db.su("select ref_snapshot -> 'style' -> 'characters' from public.films where id = %s", [fid])[0][0]
    assert cid not in now and all(c["name"] == "keeper" for c in now.values()) and len(now) == (change != "renamed"), now



def test_the_description_sent_is_the_one_priced_not_one_lengthened_after_start(db, models, a, tmp_path, monkeypatch):
    """Before: the worker composed the style guide from the live description, so one lengthened after Start (past what film_price
    counted against the model's limit) reached the vendor or refused the take after the hold."""
    cid, pics = characters(db, a, "keeper", 1, description="an old keeper")
    scenes = [{**SCENES[0], "visual_prompt": "@keeper at the lighthouse door"}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"}, scenes=scenes)
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    longer = "an old keeper in a long oilskin coat, " * 20
    db.one("authenticated", a.editor, "select public.save_character(%s::uuid, %s::uuid, 'keeper', 'character', %s, %s::uuid[])",
           [a.org, cid, longer, pics])
    _take, tj = _first_keyframe_job(db, a, fid)
    req = _style_request(db, a, tj, "img-key", tmp_path, monkeypatch)
    assert "@keeper: an old keeper\n" in req.prompt and "oilskin" not in req.prompt, (
        f"HOLE: the take sends the description edited after Start: {req.prompt!r}")


def test_a_snapshotted_character_carries_its_id_name_description_and_pictures(db, models, a):
    cid, pics = characters(db, a, "keeper", 2, description="an old keeper")
    scenes = [{**SCENES[0], "visual_prompt": "@keeper at the lighthouse door"}, SCENES[1]]
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key"}, scenes=scenes)
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    assert db.su("select ref_snapshot -> 'style' -> 'characters' from public.films where id = %s", [fid])[0][0] == {
        cid: {"name": "keeper", "description": "an old keeper", "refs": pics}}


# ── the style kit, kept as M1 keeps a character: its id and its words at Start ─

def _kit_film(db, a, description="cold blue dusk"):
    kit, pics = style_kit(db, a, 3, description=description)
    fid = db.film(a, settings={**SETTINGS, "keyframe_model": "img-key", "style_kit_id": kit})
    q = db.quote(a.editor, fid)
    assert db.start(a.admin, fid, q["quote_id"]).get("ok") is True
    return kit, pics, fid


def test_the_kit_description_sent_is_the_one_priced_not_one_lengthened_after_start(db, models, a, tmp_path, monkeypatch):
    """Before: the worker composed 'Look: ...' from the live kit, so a description lengthened after Start reached the vendor (or
    refused the take after the hold) although film_price had counted the short one."""
    kit, pics, fid = _kit_film(db, a)
    db.one("authenticated", a.editor, "select public.save_style_kit(%s::uuid, %s::uuid, 'Lab kit', %s, %s::uuid[])",
           [a.org, kit, "cold blue dusk, long shadows, heavy film grain, " * 20, pics])
    _take, tj = _first_keyframe_job(db, a, fid)
    req = _style_request(db, a, tj, "img-key", tmp_path, monkeypatch)
    assert "Look: cold blue dusk\n" in req.prompt and "film grain" not in req.prompt, (
        f"HOLE: the take sends the kit description edited after Start: {req.prompt!r}")


def test_a_kit_deleted_after_start_refuses_the_take_by_name_and_charges_nothing(db, models, a, tmp_path, monkeypatch):
    kit, _pics, fid = _kit_film(db, a)
    db.su("delete from public.style_kit_references where kit_id = %s", [kit])
    db.su("delete from public.style_kits where id = %s", [kit])
    take, tj = _first_keyframe_job(db, a, fid)
    assert tj.get("ok") is True, tj
    with pytest.raises(fo._TakeFailed) as e:
        _style_request(db, a, tj, "img-key", tmp_path, monkeypatch)
    assert e.value.code == "bad_request" and e.value.message.startswith("the style kit was deleted or replaced since the film was"), (
        f"the take is refused without naming what changed and the remedy: {e.value.message!r}")
    retry = db.fail(take, fo.failure_kind(e.value.code), code=e.value.code).get("retry_take_id")
    if retry:
        db.begin(retry)
        db.fail(retry, fo.failure_kind(e.value.code), code=e.value.code)
    status, charged = db.su("select status, charged_credits from public.film_takes where id = %s", [take])[0]
    assert status in ("failed", "superseded") and charged == 0, (status, charged)
