"""Breach, PR #1267 item 6, fixed by 0263: the ByteDance exclusion for films lived only in the browser's picker.

PR #1267 added filmVendorAllowed (command-center/lib/films-models.ts), which hides every ByteDance / BytePlus model from Film's
pickers. The database did not agree: film_check_model (0166, rewritten by 0235) refused Seedance by name, adapter or vendor model
only, and accepted any other model that sellable_models listed, Seedream included.

Exploit path: a signed-up editor skips the picker and calls the RPC the page calls,
    select public.save_film(<film>, <version>, '{"keyframe_model": "seedream-4.5"}')
and the film is saved, priced and later rendered with the ByteDance model the UI says is never offered. On the live registry this
would open as soon as a Seedream entry's terms gate (written_consent_required) were lifted and it became sellable; in the lab
`seedream-lab` stands for that state.

0263 refuses every ByteDance / BytePlus model in the four-argument film_check_model, which every Film path calls (save, quote,
start, resume), with model_not_offered. These tests keep it that way, including for a film that saved such a model earlier.
"""

from __future__ import annotations

import psycopg
import pytest

import sec_db
from test_sec_films_core import a, db, err, scenes  # noqa: F401  (fixtures: one scratch database with the lab registry)

CHECK4 = "public.film_check_model(text, text[], text, uuid)"


def test_an_editor_cannot_put_a_sellable_bytedance_model_on_a_film_by_calling_save_film_directly(db, a):  # noqa: F811
    fid = db.create(a.editor, a.org)["film"]["id"]
    assert db.su("select provider from public.model_registry where id = 'seedream-lab'")[0][0] == "bytedance"
    code, word, _detail = err(lambda: db.save(a.editor, fid, 1, {"keyframe_model": "seedream-lab"}))
    assert (code, word) == ("NS400", "model_not_offered")


def test_a_bytedance_model_is_refused_in_a_scene_and_at_create_too(db, a):  # noqa: F811
    fid = db.create(a.editor, a.org)["film"]["id"]
    code, word, detail = err(lambda: db.save(a.editor, fid, 1, {"scenes": scenes(1, keyframe_model="seedream-lab")}))
    assert (code, word) == ("NS400", "model_not_offered") and "ByteDance" in detail
    from test_sec_films_core import SETTINGS
    assert err(lambda: db.create(a.editor, a.org, settings={**SETTINGS, "keyframe_model": "seedream-lab"}))[1] == "model_not_offered"


def test_a_film_that_saved_a_seedream_model_earlier_is_refused_at_its_quote_and_start_by_name(db, a):  # noqa: F811
    # The state a film saved before 0263 is in: the model is in its row (a model is checked only when it changes).
    fid = db.create(a.editor, a.org)["film"]["id"]
    db.save(a.editor, fid, 1, {"keyframe_model": "img-key", "clip_model": "vid-clip", "scenes": scenes(1)})
    db.su("update public.films set keyframe_model = 'seedream-lab' where id = %s", [fid])
    # start_film runs film_precheck and re-prices through film_price before any hold; quote_film runs film_price.
    pre = db.su("select public.film_precheck(f) from public.films f where f.id = %s", [fid])[0][0]
    assert pre is not None and pre["reason"] == "model_not_offered" and "ByteDance" in pre["detail"], pre
    price = db.su("select public.film_price(f) from public.films f where f.id = %s", [fid])[0][0]
    assert price["priced"] is False, price
    assert any(isinstance(ln, dict) and ln.get("reason") == "model_not_offered" for ln in price["lines"]), price["lines"]
    # An unrelated edit still saves (the person can open the film and pick another model).
    assert db.save(a.editor, fid, 2, {"title": "Renamed"})["film"]["keyframe_model"] == "seedream-lab"
    assert db.save(a.editor, fid, 3, {"keyframe_model": "img-key"})["film"]["keyframe_model"] == "img-key"


def test_film_and_the_assistant_route_agree_on_what_is_bytedance_for_every_registry_row(db):  # noqa: F811
    # 0263 writes 0219's oauth_creative_bytedance out rather than calling it; this pins the two together on every lab row.
    rows = db.su("select id, public.oauth_creative_bytedance(id), "
                 "public.film_model_problem(id, capabilities, 'model', null::uuid) ->> 'reason' from public.model_registry")
    assert rows
    for mid, is_bd, reason in rows:
        assert (reason == "model_not_offered") == bool(is_bd), (mid, is_bd, reason)


def test_a_byteplus_vendor_or_a_neutral_id_with_a_seedream_adapter_is_refused(db, a):  # noqa: F811
    db.su("insert into public.model_registry (id, display_name, provider, adapter, capabilities, credit_unit, spec) "
          "values ('neutral-bp', 'Neutral', 'byteplus', 'image.acme', array['t2i'], 'model_img_key_image', '{}'::jsonb), "
          "       ('neutral-ad', 'Neutral', 'acme', 'image.seedream', array['t2i'], 'model_img_key_image', '{}'::jsonb) "
          "on conflict (id) do nothing")
    for mid in ("neutral-bp", "neutral-ad"):
        got = db.su("select public.film_model_problem(%s, array['t2i'], 'keyframe_model', null::uuid)", [mid])[0][0]
        assert got["reason"] == "model_not_offered", (mid, got)


def test_0263_is_internal_replays_cleanly_and_its_rollback_puts_0235s_body_back(db):  # noqa: F811
    for role in ("anon", "authenticated", "service_role"):
        assert db.su("select has_function_privilege(%s, %s, 'execute')", [role, CHECK4])[0][0] is False, role
    with psycopg.connect(db.dsn, autocommit=False) as c:
        try:
            assert sec_db.has_0263(c)
            c.execute(sec_db.MIGRATION_0263.read_text(encoding="utf-8"))  # a replay
            assert sec_db.has_0263(c)
            sec_db.take_off_0263(c)
            assert sec_db._md5_of(c, CHECK4) == sec_db.FILM_CHECK_MODEL_0235
            assert c.execute("select public.film_model_problem('seedream-lab', array['t2i'], 'k', null::uuid)").fetchone()[0] is None
            sec_db.put_back_0263(c)
            assert sec_db.has_0263(c)
            # A hand-changed body is refused by the replay and by the rollback.
            body = c.execute("select pg_get_functiondef(%s::regprocedure)", [CHECK4]).fetchone()[0]
            c.execute(body.replace("perform public.creative_refuse('model_not_available'",
                                   "perform public.creative_refuse('model_not_available' /* by hand */", 1))
            with pytest.raises(psycopg.Error) as e:
                c.execute("savepoint s; " + sec_db.MIGRATION_0263.read_text(encoding="utf-8"))
            assert "0263 found a film_check_model" in str(e.value)
            c.execute("rollback to savepoint s")
            with pytest.raises(psycopg.Error) as e:
                c.execute(sec_db.ROLLBACK_0263.read_text(encoding="utf-8").replace("begin;", "savepoint t;").replace("commit;", ""))
            assert "rollback 0263" in str(e.value)
        finally:
            c.rollback()
