"""0269: film output limits on a real quote, a locked start, a resumed assembly and a legacy queued segment."""

import json

import psycopg
import pytest

import sec_db
from modules import film_timeline as ft
from test_sec_film_e2e_lab import adapters, lab  # noqa: F401
from test_sec_film_resume_0215 import assembly_failed, rerun, resume, rquote
from test_sec_films_money import SCENES, SETTINGS, a, db, no_live_segment  # noqa: F401


@pytest.fixture(scope="module", autouse=True)
def clip_resolutions(db):
    # The lab's generic clip model can make footage at sizes the master cannot render.
    resolutions = ["480p", "720p", "768p", "1080p", "2k", "4k"]
    spec = {
        "resolutions": resolutions,
        "default_resolution": "720p",
        "pricing": {
            "unit": "second",
            "provider_usd_per_unit": 0.02,
            "variants": {"by": "resolution", "prices": dict.fromkeys(resolutions, 0.02)},
        },
    }
    db.su("update public.model_registry set spec = spec || %s::jsonb where id = 'vid-clip'", [json.dumps(spec)])
    db.su("""insert into public.credit_prices (unit, credits_per_unit, margin)
             select 'model_vid_clip_second_' || resolution, 2, 0 from unnest(%s::text[]) resolution""", [resolutions])
    db.su("select public.record_model_probe('vid-clip', 'video.acme', 'acme-vid-clip', 'i2v', true, null, null, "
          "10, 100, 'security-lab')")
    db.su("update public.model_registry set availability = 'beta' where id = 'vid-clip'")


def assert_output_refused(quote, reason):
    assert quote["priced"] is False and quote["startable"] is False
    assert quote["total"] is None and quote["quote_id"] is None
    assert [(r["line"], r["reason"]) for r in quote["refusals"]] == [("assembly", reason)]
    line = next(ln for ln in quote["lines"] if ln["line"] == "assembly")
    assert line["priced"] is False and line["credits"] is None and line["reason"] == reason


@pytest.mark.parametrize("aspect,resolution", [*ft.FRAMES, ("16:9", None)])
def test_the_supported_master_formats_are_still_quoted(db, a, aspect, resolution):
    film = db.film(a, settings={**SETTINGS, "aspect": aspect, "resolution": resolution, "target_seconds": 1200})
    quote = db.quote(a.admin, film)
    assert quote["priced"] and quote["quote_id"], quote["refusals"]
    assert quote["planned_seconds"] == 18


@pytest.mark.parametrize("resolution", ["480p", "2k", "4k"])
def test_unsupported_master_resolution_has_no_price_even_when_the_provider_can_make_it(db, a, resolution):
    film = db.film(a, settings={**SETTINGS, "resolution": resolution})
    assert_output_refused(db.quote(a.admin, film), "film_output_format")
    assert not db.holds(a.org)
    # Keep the same source footage resolution with a renderable master.
    db.save(a.editor, film, db.version(film), {
        "resolution": "1080p",
        "scenes": [{**scene, "clip_params": {"resolution": resolution}} for scene in SCENES],
    })
    quote = db.quote(a.admin, film)
    assert quote["priced"] and quote["quote_id"], quote["refusals"]


def test_600_seconds_are_priced_and_601_actual_seconds_are_not(db, a):
    # 29 x 20 plus one x 20/21, each shot within the lab model's durations.
    scenes = [{**SCENES[0], "planned_seconds": 20, "shot_count": 2, "narration": ""} for _ in range(30)]
    film = db.film(a, settings={**SETTINGS, "target_seconds": 60}, scenes=scenes)
    quote = db.quote(a.admin, film)
    assert quote["planned_seconds"] == ft.MAX_FILM_S == 600 and quote["priced"], quote["refusals"]
    assert quote["assembly_minutes"] == 10
    scenes[-1] = {**scenes[-1], "planned_seconds": 21, "shot_count": 3}
    db.save(a.editor, film, db.version(film), {"scenes": scenes})
    quote = db.quote(a.admin, film)
    assert quote["planned_seconds"] == 601
    assert_output_refused(quote, "film_too_long")
    assert not db.holds(a.org)


@pytest.mark.parametrize("for_assembly", [False, True])
def test_quotes_written_before_the_migration_cannot_create_a_new_hold(db, a, for_assembly):
    settings = {**SETTINGS, "resolution": "4k"}
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    try:
        if for_assembly:
            film = db.film(a, settings=settings)
            # A real retryable error in the legacy segment leaves every take available.
            film, _ = assembly_failed(db, a, "render_failed", fid=film)
            old_quote = rquote(db, a.admin, film)
        else:
            film = db.film(a, settings=settings)
            old_quote = db.quote(a.admin, film)
        assert old_quote["priced"] and old_quote["quote_id"], old_quote["refusals"]
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))

    holds = db.holds(a.org)
    account = db.account(a.org)
    if for_assembly:
        assert_output_refused(rquote(db, a.admin, film), "film_output_format")
        refused = [resume(db, a.admin, film, old_quote["quote_id"]), rerun(db, a.admin, film, old_quote["quote_id"])]
    else:
        assert_output_refused(db.quote(a.admin, film), "film_output_format")
        refused = [db.start(a.admin, film, old_quote["quote_id"])]
    assert all(answer["ok"] is False and answer["reason"] == "film_output_format" for answer in refused), refused
    assert db.holds(a.org) == holds and db.account(a.org) == account
    assert db.su("select count(*) from public.film_segments where film_id = %s", [film])[0][0] == int(for_assembly)


def test_worker_releases_a_legacy_queue_hold_without_sending_any_take(db, a, lab):
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    before = db.account(a.org)
    try:
        film = db.film(a, settings={**SETTINGS, "resolution": "480p"})
        segment = db.quoted_start(a, film)
        assert db.account(a.org)[1] > before[1]
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))

    ads = adapters()
    outcome = lab.worker(ads).run_once()
    assert (outcome.segment_id, outcome.result, outcome.reason) == (segment["id"], "settled", "film_output_format")
    assert not lab.assembled and all(not adapter.submits for adapter in ads.values())
    assert db.account(a.org) == before
    assert [(status, captured) for _, _, status, captured in db.holds(a.org)] == [("released", None)]
    assert not db.ledger(a.org, "capture")
    assert not db.takes(segment["id"])
    assert db.film_row(film) == ("draft", "film_output_format")


def _film_price_md5(c):
    return c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                     "where oid = 'public.film_price(public.films)'::regprocedure").fetchone()[0]


def test_the_file_and_its_rollback_are_idempotent_and_refuse_a_hand_changed_body(db):
    # One transaction, rolled back: the module's shared lab database keeps 0269's body for the other tests.
    migration = sec_db.MIGRATION_0269.read_text(encoding="utf-8")
    rollback = sec_db.ROLLBACK_0269.read_text(encoding="utf-8")
    with psycopg.connect(db.dsn) as c:
        try:
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0269
            c.execute(migration)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0269
            c.execute(rollback)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0239
            c.execute(rollback)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0239
            c.execute(migration)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0269
            body = c.execute("select pg_get_functiondef('public.film_price(public.films)'::regprocedure)").fetchone()[0]
            c.execute(body.replace("-- 0269: match", "-- 0269 (by hand): match", 1))
            for text, words in ((migration, "0269 found a film_price()"), (rollback, "rollback 0269 found a film_price()")):
                c.execute("savepoint s")
                with pytest.raises(psycopg.Error) as e:
                    c.execute(text)
                assert words in str(e.value)
                c.execute("rollback to savepoint s")
        finally:
            c.rollback()
