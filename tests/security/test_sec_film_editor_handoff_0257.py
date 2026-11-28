"""Exercise the Film to Editor path under real PostgreSQL API roles and the Film ledger."""

import copy
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from psycopg.types.json import Jsonb

import sec_db
from modules import film_timeline
from test_sec_film_assembly_worker import SETTINGS, assembling, root, seg_json  # noqa: F401
from test_sec_films_money import a, b, db, err, no_live_segment  # noqa: F401

STAGE = "select public.film_record_editor_assembly(%s, %s, %s, %s)"
PREFLIGHT = "select public.get_film_editor_cut(%s, %s, %s)"
IMPORT = "select public.import_film_editor_cut(%s, %s, %s, %s)"
SOURCE = "select public.get_editor_film_source(%s, %s)"
CREATE = "select public.create_editor_project(%s, %s, %s)"
SAVE = "select public.save_editor_project(%s, %s, null, %s)"
EXPORT = "select public.request_editor_export(%s, %s)"


def make_cut(db, a, root):
    fid, segment = assembling(db, a, root, {**SETTINGS, "captions_mode": "sidecar"})
    clips, scenes = [], []
    start = 0
    for i, row in enumerate(db.su(
        "select t.id, t.result_asset_id, t.scene_id, s.planned_seconds "
        "from public.film_takes t join public.film_scenes s on s.id = t.scene_id "
        "where t.segment_id = %s and t.kind = 'clip' order by s.position", [segment["id"]],
    )):
        take, asset, scene, seconds = row
        trimmed = i * 0.5
        clip = {"id": f"shot{i}", "asset_id": str(asset), "start_s": start, "in_s": trimmed,
                "out_s": float(seconds) + trimmed, "fit": "cover"}
        clips.append(clip)
        scenes.append({"scene_id": str(scene), "shots": [{**clip, "take_id": str(take), "timeline_clip_id": clip["id"]}]})
        start += float(seconds)
    take, asset = db.su("select id, result_asset_id from public.film_takes where segment_id = %s and kind = 'narration'",
                        [segment["id"]])[0]
    narration = {"id": "voice", "asset_id": str(asset), "start_s": 0.25, "in_s": 0, "out_s": 6}
    doc = {"version": 1, "width": 1920, "height": 1080, "fps": 30,
           "tracks": [{"id": "picture", "kind": "V", "clips": clips}, {"id": "narration", "kind": "A", "clips": [narration]}]}
    sound = {"stem": [{"clip": clips[1]["id"], "role": "dialogue"}], "gain_db": 0, "attack_s": 0.1, "release_s": 0.25,
             "ambience_duck_db": 12, "ambience_duck_spans": [[0.25, 6.25], [10.25, 17.5]],
             "dialogue_duck_db": 12, "dialogue_duck_spans": [[0.25, 6.25]], "music_duck_db": 0, "music_duck_spans": []}
    sha = film_timeline.cut_hash(doc, sound)
    provenance = {"tool": "film_assembly", "cut_format": 1, "mix_format": 2, "film_id": str(fid),
                  "film_segment_id": segment["id"], "film_version": segment["film_version"], "cut_sha256": sha}
    vtt = db.asset(a.org, "caption", "text/vtt", provenance={**provenance, "role": "captions"})
    master = db.asset(a.org, "video", "video/mp4", duration=start, provenance={**provenance, "captions_asset_id": vtt})
    snapshot = {"version": 1, "cut_format": 1, "mix_format": 2, "cut_sha256": sha, "duration_s": start,
                "doc": doc, "sound": sound, "plan": {"scenes": scenes, "audio": {"narration": {"take_id": str(take)}},
                                                       "captions": {"mode": "sidecar"}},
                "caption_mode": "sidecar", "caption_cues": [{"id": "c1", "start_s": 0.25, "end_s": 1.5, "text": "A caption"}],
                "vtt_asset_id": vtt, "asset_ids": sorted([str(asset), *(clip["asset_id"] for clip in clips)]),
                "dialogue_regions": [{"scene_id": scenes[1]["scene_id"], "start_s": 10.25, "end_s": 17.5}]}
    return fid, segment["id"], master, snapshot


@pytest.fixture
def cut(db, a, root):
    return make_cut(db, a, root)


def stage(db, cut, worker="w-1"):
    _fid, segment, master, snapshot = cut
    return db.svc(STAGE, [segment, worker, master, Jsonb(snapshot)])


def fetch(db, actor, query, params):
    return db.one("authenticated", actor, query, params)


def test_handoff_exposes_only_settled_snapshot_and_imports_once_without_ledger_changes(db, a, cut):
    fid, segment, master, snapshot = cut
    args = [a.org, fid, master]
    assert err(lambda: fetch(db, a.editor, PREFLIGHT, args))[:2] == ("NS409", "editor_snapshot_missing")
    replay = stage(db, cut)
    assert replay["assembly"]["asset_id"] == master
    assert stage(db, cut)["assembly"]["asset_id"] == master
    assert err(lambda: fetch(db, a.editor, PREFLIGHT, args))[:2] == ("NS409", "editor_snapshot_missing")
    db.settle(segment, "completed")
    assert stage(db, cut)["assembly"]["asset_id"] == master
    paid_before = db.account(a.org)
    result = fetch(db, a.editor, PREFLIGHT, args)
    assert result["project_id"] is None
    assert result["doc"]["tracks"] == snapshot["doc"]["tracks"]
    assert result["doc"]["captions"]["cues"] == snapshot["caption_cues"]
    assert result["doc"]["film_mix"] == {"format": 2, "sound": snapshot["sound"], "caption_mode": "sidecar",
                                        "dialogue": [{"clip": "shot1", "in_s": 0.75, "out_s": 8}]}

    keys = [uuid4(), uuid4()]
    with ThreadPoolExecutor(max_workers=2) as callers:
        copies = list(callers.map(lambda key: fetch(db, a.editor, IMPORT, [*args, key]), keys))
    assert sorted(c["created"] for c in copies) == [False, True]
    project = copies[0]["project_id"]
    assert copies[1]["project_id"] == project
    assert fetch(db, a.editor, IMPORT, [*args, keys[0]]) == {"project_id": project, "created": False}
    assert db.account(a.org) == paid_before
    assert db.film_row(fid)[0] == "ready"
    assert fetch(db, a.viewer, SOURCE, [a.org, project]) == {"snapshot_id": result["snapshot_id"], "film_id": str(fid),
            "film_version": replay["film_version"], "master_asset_id": master, "project_rev": 1, "matches_import": True}

    edited = copy.deepcopy(result["doc"])
    edited["tracks"][0]["clips"][1]["out_s"] = 8
    assert fetch(db, a.editor, "select public.save_editor_project(%s, 1, null, %s)", [project, Jsonb(edited)]) == 2
    comparison = fetch(db, a.viewer, SOURCE, [a.org, project])
    assert comparison["snapshot_id"] == result["snapshot_id"] and comparison["master_asset_id"] == master
    assert comparison["project_rev"] == 2 and comparison["matches_import"] is False
    assert fetch(db, a.editor, PREFLIGHT, args)["doc"] == result["doc"]
    assert db.account(a.org) == paid_before


def test_staging_requires_the_lease_and_exact_master_and_caption_provenance(db, a, cut):
    fid, segment, master, snapshot = cut
    assert err(lambda: stage(db, cut, "another-worker"))[:2] == ("NS409", "lease_lost")
    invalid = {**snapshot, "vtt_asset_id": db.asset(a.org, "caption", "text/vtt")}
    assert err(lambda: stage(db, (fid, segment, master, invalid)))[:2] == ("NS400", "snapshot_invalid")
    assert seg_json(db, segment)["assembly"]["status"] == "running"
    assert db.su("select count(*) from public.film_editor_cuts where segment_id = %s", [segment]) == [(0,)]
    assert err(lambda: fetch(db, a.editor, STAGE, [segment, "w-1", master, Jsonb(snapshot)]))[0] == "42501"
    assert stage(db, cut)["assembly"]["asset_id"] == master
    assert err(lambda: stage(db, (fid, segment, master, invalid)))[:2] == ("NS409", "idempotency_conflict")
    db.settle(segment, "completed")


@pytest.mark.parametrize("loss", ["original", "caption", "master"])
def test_import_rechecks_each_live_asset_and_editor_workspace_scope(db, a, b, cut, loss):
    fid, segment, master, snapshot = cut
    stage(db, cut)
    db.settle(segment, "completed")
    args = [a.org, fid, master]
    assert err(lambda: fetch(db, a.viewer, IMPORT, [*args, uuid4()]))[:2] == ("42501", "forbidden")
    assert err(lambda: fetch(db, b.editor, PREFLIGHT, args))[:2] == ("42501", "forbidden")
    assert err(lambda: fetch(db, b.editor, PREFLIGHT, [b.org, fid, master]))[:2] == ("P0002", "film_not_found")
    assert err(lambda: fetch(db, a.editor, "select id from public.film_editor_cuts", []))[0] == "42501"
    assert fetch(db, a.editor, PREFLIGHT, args)["project_id"] is None
    missing = {"caption": snapshot["vtt_asset_id"], "original": snapshot["asset_ids"][0], "master": master}[loss]
    assert fetch(db, a.admin, "select public.soft_delete_asset(%s)", [missing]) is True
    assert err(lambda: fetch(db, a.editor, IMPORT, [*args, uuid4()]))[:2] == ("NS409", "editor_source_unavailable")
    assert db.su("select count(*) from public.editor_projects where org_id = %s", [a.org]) == [(0,)]
    assert db.su("select count(*) from public.film_editor_import_requests where org_id = %s", [a.org]) == [(0,)]


def test_existing_project_persists_across_rollbacks_source_loss_and_switch_off(db, a, b, cut):
    fid, segment, master, _snapshot = cut
    stage(db, cut)
    db.settle(segment, "completed")
    args = [a.org, fid, master, uuid4()]
    reply = fetch(db, a.editor, IMPORT, args)
    project = reply["project_id"]
    assert fetch(db, b.viewer, SOURCE, [a.org, project]) is None
    assert fetch(db, a.admin, "select public.soft_delete_asset(%s)", [master]) is True
    assert fetch(db, a.editor, IMPORT, args) == {**reply, "created": False}
    db.su("select public.set_org_film_studio_enabled(%s, false)", [a.org])
    assert err(lambda: fetch(db, a.editor, IMPORT, args))[:2] == ("P0002", "film_not_found")
    assert fetch(db, a.editor, SOURCE, [a.org, project])["master_asset_id"] is None
    try:
        db.su(sec_db.ROLLBACK_0257.read_text())
        assert db.su("select rev from public.editor_projects where id = %s", [project]) == [(1,)]
        assert db.su("select count(*) from public.film_editor_cuts where project_id = %s", [project]) == [(1,)]
    finally:
        db.su(sec_db.MIGRATION_0257.read_text())
    db.film_org_on(a.org)
    assert fetch(db, a.editor, IMPORT, args) == {**reply, "created": False}
    assert fetch(db, a.editor, "select public.delete_editor_project(%s)", [project]) is True
    assert err(lambda: fetch(db, a.editor, IMPORT, args))[:2] == ("NS409", "editor_project_deleted")


def test_request_key_cannot_move_to_a_different_cut(db, a, cut, root):
    fid, segment, master, _snapshot = cut
    stage(db, cut)
    db.settle(segment, "completed")
    request = uuid4()
    project = fetch(db, a.editor, IMPORT, [a.org, fid, master, request])
    db.su("select public.grant_credits(%s, 100, 'test')", [a.org])
    other = make_cut(db, a, root)
    other_film, other_segment, other_master, _ = other
    stage(db, other)
    db.settle(other_segment, "completed")
    other_scope = [a.org, other_film, other_master]
    assert err(lambda: fetch(db, a.editor, IMPORT, [*other_scope, request]))[:2] == ("NS409", "idempotency_conflict")
    assert fetch(db, a.editor, PREFLIGHT, other_scope)["project_id"] is None
    assert fetch(db, a.editor, IMPORT, [*other_scope, uuid4()])["project_id"] != project["project_id"]


def test_legacy_completed_master_never_advertises_an_editable_cut(db, a, cut):
    fid, segment, master, _snapshot = cut
    db.svc("select public.film_record_assembly(%s, 'w-1', true, %s)", [segment, master])
    db.settle(segment, "completed")
    assert db.film_row(fid)[0] == "ready"
    assert err(lambda: fetch(db, a.editor, PREFLIGHT, [a.org, fid, master]))[:2] == ("NS409", "editor_snapshot_missing")
    assert err(lambda: stage(db, cut))[:2] == ("NS409", "lease_lost")


def test_only_imported_projects_keep_a_supported_mix_and_export_with_authorization(db, a, cut):
    fid, segment, master, snapshot = cut
    stage(db, cut)
    db.settle(segment, "completed")
    scope = [a.org, fid, master]
    imported = fetch(db, a.editor, PREFLIGHT, scope)["doc"]
    assert err(lambda: fetch(db, a.editor, CREATE, [a.org, "Ordinary", Jsonb(imported)]))[:2] == ("NS400", "invalid_doc")

    doc = snapshot["doc"]
    ordinary = fetch(db, a.editor, CREATE, [a.org, "Ordinary", Jsonb(doc)])
    assert err(lambda: fetch(db, a.editor, SAVE, [ordinary, 1, Jsonb(imported)]))[:2] == ("NS400", "invalid_doc")
    assert fetch(db, a.editor, SAVE, [ordinary, 1, Jsonb(doc)]) == 2
    ordinary_export = fetch(db, a.editor, EXPORT, [ordinary, 2])

    film_project = fetch(db, a.editor, IMPORT, [*scope, uuid4()])["project_id"]
    bad_envelope = {**imported["film_mix"], "sound": {**imported["film_mix"]["sound"], "ambience_duck_spans": [[0.25]]}}
    for invalid in [doc, {**imported, "film_mix": None},
                    {**imported, "film_mix": {**imported["film_mix"], "format": 3}},
                    {**imported, "film_mix": {**imported["film_mix"], "sound": {}}},
                    {**imported, "film_mix": bad_envelope}]:
        assert err(lambda: fetch(db, a.editor, SAVE, [film_project, 1, Jsonb(invalid)]))[:2] == ("NS400", "invalid_doc")
    muted = {**imported, "film_mix": {**imported["film_mix"], "sound": None, "dialogue": []}}
    assert fetch(db, a.editor, SAVE, [film_project, 1, Jsonb(muted)]) == 2
    film_export = fetch(db, a.editor, EXPORT, [film_project, 2])
    claim = "select id, film_mix_authorized from public.claim_editor_export(%s)"
    assert db.act("service_role", None, claim, ["editor-worker"]) == [(ordinary_export, False)]
    assert db.act("service_role", None, claim, ["editor-worker"]) == [(film_export, True)]


def test_pre_handoff_export_has_no_film_authorization_and_cannot_be_requeued(db, a, cut):
    _fid, _segment, _master, snapshot = cut
    # The older Editor persistence path accepted extra keys in a timeline.
    old_doc = {**snapshot["doc"], "film_mix": {"format": 2, "caption_mode": "none", "sound": None, "dialogue": []}}
    try:
        db.su(sec_db.ROLLBACK_0257.read_text())
        ordinary = fetch(db, a.editor, CREATE, [a.org, "Legacy", Jsonb(old_doc)])
        queued = fetch(db, a.editor, EXPORT, [ordinary, 1])
    finally:
        db.su(sec_db.MIGRATION_0257.read_text())

    claim = "select id, film_mix_authorized from public.claim_editor_export(%s)"
    assert db.act("service_role", None, claim, ["editor-worker"]) == [(queued, False)]
    assert db.svc("select public.finish_editor_export(%s, 'editor-worker', null, 'invalid_timeline')", [queued]) == "failed"
    assert err(lambda: fetch(db, a.editor, EXPORT, [ordinary, 1]))[:2] == ("NS400", "invalid_doc")
    assert fetch(db, a.editor, SAVE, [ordinary, 1, Jsonb(snapshot["doc"])]) == 2
    assert fetch(db, a.editor, EXPORT, [ordinary, 2])
