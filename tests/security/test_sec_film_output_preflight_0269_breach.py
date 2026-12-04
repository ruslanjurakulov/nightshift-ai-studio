"""Breach on 0269 (#1009): try to get a film held or charged that the assembly will refuse anyway, or quoted cheap and charged more.

Each test is an attack. A test that passes is an attack the change refused (kept as a regression pin); a real hole stays a failing
test until it is fixed.
"""

import json
import threading
import uuid

import psycopg
import pytest

import sec_db
from modules import film_timeline as ft
from test_sec_film_e2e_lab import adapters, lab  # noqa: F401
from test_sec_film_output_preflight_0269 import assert_output_refused, clip_resolutions  # noqa: F401
from test_sec_film_resume_0215 import assembly_failed, rerun, resume, rquote
from test_sec_films_money import SCENES, SETTINGS, a, b, db, err, no_live_segment  # noqa: F401


def save_err(db, o, film, patch):
    return err(lambda: db.save(o.editor, film, db.version(film), patch))


# ── 1. the save boundary: every spelling of a format the renderer has no frame for ──────────────────────────────────────────

@pytest.mark.parametrize("resolution", ["1080P", " 1080p", "1080p ", "1080", "4K", "1080p​", "", "null", 1080, True, [], {}])
def test_resolution_spellings_the_frame_table_lacks_are_refused_at_save(db, a, resolution):
    film = db.film(a)
    before = db.su("select resolution, version from public.films where id = %s", [film])[0]
    code, word, _ = save_err(db, a, film, {"resolution": resolution})
    assert (code, word) == ("NS400", "invalid_params") or word == "invalid_params", (code, word)
    assert db.su("select resolution, version from public.films where id = %s", [film])[0] == before


@pytest.mark.parametrize("aspect", ["16:9 ", "16/9", "4:3", "21:9", "9:16\n", None, "", 1.77])
def test_aspect_spellings_the_frame_table_lacks_are_refused_at_save(db, a, aspect):
    film = db.film(a)
    code, word, _ = save_err(db, a, film, {"aspect": aspect})
    assert word == "invalid_params", (code, word)


def test_a_null_resolution_is_the_renderers_default_and_both_sides_agree(db, a):
    film = db.film(a, settings={**SETTINGS, "resolution": None})
    assert db.su("select resolution from public.films where id = %s", [film])[0][0] is None
    q = db.quote(a.admin, film)
    assert q["priced"] and q["quote_id"]
    assert ft.frame_for("16:9", None) == ft.FRAMES[("16:9", "1080p")]


@pytest.mark.parametrize("seconds", [30.5, 29.999, "30", "20", -5, 0, 2, 31, 1e1 + 0.5, "NaN"])
def test_scene_seconds_that_are_not_whole_3_to_30_are_refused_at_save(db, a, seconds):
    film = db.film(a)
    scenes = [{**SCENES[0], "planned_seconds": seconds}]
    _, word, _ = save_err(db, a, film, {"scenes": scenes})
    assert word == "invalid_params"


def test_thirty_point_zero_is_stored_as_30_and_counted_as_30(db, a):
    # 20.0 is a whole number in JSON: it must be stored and summed as 20 by both the quote and the worker.
    scenes = [{**SCENES[0], "planned_seconds": 20.0, "shot_count": 2, "narration": ""} for _ in range(30)]
    film = db.film(a, settings={**SETTINGS, "target_seconds": 60}, scenes=scenes)
    assert db.su("select sum(planned_seconds) from public.film_scenes where film_id = %s", [film])[0][0] == 600
    q = db.quote(a.admin, film)
    assert q["planned_seconds"] == 600 and q["priced"]
    scenes[-1] = {**scenes[-1], "planned_seconds": 20.9}
    _, word, _ = save_err(db, a, film, {"scenes": scenes})
    assert word == "invalid_params"


def test_sixty_one_scenes_cannot_be_saved_to_sum_past_the_renderer(db, a):
    scenes = [{**SCENES[0], "planned_seconds": 10, "narration": ""} for _ in range(61)]
    film = db.film(a)
    _, word, _ = save_err(db, a, film, {"scenes": scenes})
    assert word in ("invalid_params", "limit_reached")


# ── 1b. editing around the quote and the start ───────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("patch", [{"resolution": "4k"}, {"resolution": "480p"}])
def test_a_quote_of_a_renderable_film_does_not_start_it_after_an_edit_to_an_unrenderable_one(db, a, patch):
    film = db.film(a)
    good = db.quote(a.admin, film)
    assert good["priced"] and good["quote_id"]
    db.save(a.editor, film, db.version(film), patch)
    code, word, _ = err(lambda: db.start(a.admin, film, good["quote_id"]))
    assert (code, word) == ("NS409", "film_changed")
    assert db.holds(a.org) == [] and db.film_row(film)[0] == "draft"


def test_edit_away_and_back_does_not_revive_the_first_quote(db, a):
    film = db.film(a)
    good = db.quote(a.admin, film)
    db.save(a.editor, film, db.version(film), {"resolution": "4k"})
    db.save(a.editor, film, db.version(film), {"resolution": None})
    code, word, _ = err(lambda: db.start(a.admin, film, good["quote_id"]))
    assert (code, word) == ("NS409", "film_changed")
    assert db.holds(a.org) == []


def test_a_queued_film_cannot_be_edited_to_an_unrenderable_format(db, a):
    film = db.film(a)
    db.quoted_start(a, film)
    for patch in ({"resolution": "4k"}, {"aspect": "1:1", "resolution": "480p"},
                  {"scenes": [{**SCENES[0], "planned_seconds": 30, "narration": ""} for _ in range(21)]}):
        code, word, _ = save_err(db, a, film, patch)
        assert word in ("film_not_editable", "film_not_startable") or code == "NS409", (code, word)
    assert db.su("select resolution, aspect from public.films where id = %s", [film])[0] == (None, "16:9")


def test_a_refused_quote_has_no_quote_id_a_start_could_reuse(db, a):
    film = db.film(a, settings={**SETTINGS, "resolution": "2k"})
    q = db.quote(a.admin, film)
    assert_output_refused(q, "film_output_format")
    assert db.su("select count(*) from public.film_quotes where film_id = %s", [film])[0][0] == 0
    # A forged quote id in the right shape, at the film's version.
    forged = f"fq-{db.version(film)}-{uuid.uuid4().hex}"
    out = db.start(a.admin, film, forged)
    assert out["ok"] is False and out["reason"] in ("price_changed", "film_output_format"), out
    assert db.holds(a.org) == []


def test_concurrent_starts_with_a_pre_migration_quote_hold_nothing(db, a):
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    try:
        film = db.film(a, settings={**SETTINGS, "resolution": "4k"})
        old = db.quote(a.admin, film)
        assert old["quote_id"]
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))
    answers, barrier = [], threading.Barrier(4)

    def go():
        barrier.wait()
        try:
            answers.append(db.start(a.admin, film, old["quote_id"]))
        except psycopg.Error as e:
            answers.append({"ok": False, "reason": e.sqlstate})

    threads = [threading.Thread(target=go) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert all(x["ok"] is False for x in answers), answers
    assert db.holds(a.org) == []
    assert db.su("select count(*) from public.film_segments where film_id = %s", [film])[0][0] == 0


def test_a_replayed_pre_migration_start_key_creates_no_second_hold(db, a):
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    try:
        film = db.film(a, settings={**SETTINGS, "resolution": "4k"})
        q = db.quote(a.admin, film)
        key = db.key()
        first = db.start(a.admin, film, q["quote_id"], key)
        assert first["ok"] is True
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))
    holds = db.holds(a.org)
    again = db.start(a.admin, film, q["quote_id"], key)
    assert again.get("replayed") is True and again["id"] == first["id"]
    assert db.holds(a.org) == holds


# ── 3. another organization ──────────────────────────────────────────────────────────────────────────────────────────────

def test_another_org_cannot_learn_a_films_format_refusal_or_start_it(db, a, b):
    film = db.film(a, settings={**SETTINGS, "resolution": "4k"})
    missing = str(uuid.uuid4())
    for who in (b.owner, b.admin, b.editor):
        assert err(lambda: db.quote(who, film, db.version(film))) == err(lambda: db.quote(who, missing, 1))
        assert err(lambda: rquote(db, who, film)) == err(lambda: rquote(db, who, missing, 1))
    assert db.holds(a.org) == [] and db.holds(b.org) == []


@pytest.mark.parametrize("role", ["anon", "authenticated", "service_role"])
def test_no_api_role_calls_film_price_directly(db, a, role):
    film = db.film(a)
    with pytest.raises(psycopg.Error) as e:
        db.act(role, a.admin if role == "authenticated" else None,
               "select public.film_price(f) from public.films f where f.id = %s", [film])
    assert e.value.sqlstate == "42501"


# ── 4. the worker ────────────────────────────────────────────────────────────────────────────────────────────────────────

def _legacy_start(db, a, settings=None, scenes=None):
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    try:
        film = db.film(a, settings=settings, scenes=scenes)
        seg = db.quoted_start(a, film)
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))
    return film, seg


def test_worker_releases_a_legacy_too_long_queue_hold_without_sending_any_take(db, lab):
    a = db.new_org(credits=5000)
    before = db.account(a.org)
    scenes = [{**SCENES[0], "planned_seconds": 20, "shot_count": 2, "narration": ""} for _ in range(30)]
    scenes[-1] = {**scenes[-1], "planned_seconds": 21, "shot_count": 3}
    film, seg = _legacy_start(db, a, settings={**SETTINGS, "target_seconds": 60}, scenes=scenes)
    ads = adapters()
    out = lab.worker(ads).run_once()
    assert (out.segment_id, out.result, out.reason) == (seg["id"], "settled", "film_too_long")
    assert all(not ad.submits for ad in ads.values())
    assert db.account(a.org) == before
    assert not db.ledger(a.org, "capture")


def test_worker_fails_a_begun_but_unsubmitted_legacy_take_at_zero(db, a, lab):
    before = db.account(a.org)
    film, seg = _legacy_start(db, a, settings={**SETTINGS, "resolution": "2k"})
    assert db.claim("w-old")["id"] == seg["id"]
    first = next(t for t in db.takes(seg["id"]) if t[4] == "planned")
    db.begin(str(first[0]), "w-old")
    # The old worker died between begin and submit; its lease lapses and the new worker claims it.
    db.su("update public.film_segments set heartbeat_at = now() - interval '1 day' where id = %s", [seg["id"]])
    ads = adapters()
    out = lab.worker(ads).run_once()
    assert out is not None and out.segment_id == seg["id"], out
    assert (out.result, out.reason) == ("settled", "film_output_format"), out
    assert all(not ad.submits for ad in ads.values())
    begun = db.su("select status, coalesce(charged_credits, 0), error_code from public.film_takes where id = %s", [first[0]])[0]
    # bad_request, charged 0; film_take_failed may plan an attempt 2 (superseded), which the worker never begins.
    assert begun[0] in ("failed", "superseded") and begun[1] == 0 and begun[2] == "bad_request", begun
    assert [s for _, _, s, _ in db.holds(a.org)] == ["released"]
    assert db.account(a.org) == before
    assert not db.ledger(a.org, "capture")


def test_worker_does_not_refuse_a_renderable_film(db, a, lab):
    # The new check must not stop a film the assembly can make (a false refusal would strand every film).
    fid, seg = lab.started(a)
    ads = adapters()
    out = lab.worker(ads).run_once()
    assert out.reason not in ("film_output_format", "film_too_long"), out
    assert any(ad.submits for ad in ads.values())


# ── 5. nothing here reaches publishing or privacy ────────────────────────────────────────────────────────────────────────

def test_0269_touches_no_publish_or_privacy_object():
    text = sec_db.MIGRATION_0269.read_text(encoding="utf-8").lower()
    for word in ("privacy", "publish", "visibility", "youtube", "grant ", "security invoker"):
        assert word not in text, word
