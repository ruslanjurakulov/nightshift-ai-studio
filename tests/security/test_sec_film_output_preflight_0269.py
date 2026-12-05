"""0269: film output limits on a real quote, a locked start, a resumed assembly and a legacy queued segment."""

import json

import psycopg
import pytest

import sec_db
from modules import film_timeline as ft
from test_sec_film_e2e_lab import adapters, lab  # noqa: F401
from test_sec_film_resume_0215 import assembly_failed, positions, rerun, resume, rquote
from test_sec_films_money import SCENES, SETTINGS, a, db, err, no_live_segment  # noqa: F401


@pytest.fixture(scope="module", autouse=True)
def clip_resolutions(db):
    # 0272 (parameter parity) sits on 0269's film_price, and 0269's rollback refuses its body. These labs roll 0269 back and put it
    # on again themselves, so 0272 is off here (its own labs: test_sec_param_parity*.py, test_sec_breach_0272_param_parity.py).
    db.su(sec_db.ROLLBACK_0272.read_text(encoding="utf-8"))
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


def _md5(c, sig):
    return c.execute("select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc "
                     "where oid = %s::regprocedure", [sig]).fetchone()[0]


def _film_price_md5(c):
    # Both bodies move together: film_price's md5 stands for the pair, save_film's is asserted beside it.
    pair = (_md5(c, "public.film_price(public.films)"), _md5(c, "public.save_film(uuid, integer, jsonb)"))
    assert pair in ((sec_db.FILM_PRICE_0269, sec_db.SAVE_FILM_0269), (sec_db.FILM_PRICE_0264, sec_db.SAVE_FILM_0166)), pair
    return pair[0]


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
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0264
            c.execute(rollback)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0264
            c.execute(migration)
            assert _film_price_md5(c) == sec_db.FILM_PRICE_0269
            body = c.execute("select pg_get_functiondef('public.film_price(public.films)'::regprocedure)").fetchone()[0]
            c.execute(body.replace("-- 0269: match", "-- 0269 (by hand): match", 1))
            for text, words in ((migration, "0269 found a public.film_price(public.films)"),
                                (rollback, "rollback 0269 found a public.film_price(public.films)")):
                c.execute("savepoint s")
                with pytest.raises(psycopg.Error) as e:
                    c.execute(text)
                assert words in str(e.value)
                c.execute("rollback to savepoint s")
        finally:
            c.rollback()


# ── a paused film the quote now refuses ──────────────────────────────────────────────────────────────────────────────────────

def _paused_before_0269(db, a, settings=None, scenes=None):
    """A film started and paused (paid takes) while 0269 was not there to refuse it: the state 0269 must not strand."""
    db.su(sec_db.ROLLBACK_0269.read_text(encoding="utf-8"))
    try:
        fid = db.film(a, settings=settings or SETTINGS, **({"scenes": scenes} if scenes else {}))
        seg = db.quoted_start(a, fid)
        assert db.claim("w-1")["id"] == seg["id"]
        pos = positions(db, fid)
        # test_sec_film_resume_0215.paused's shape: scene 2's clip fails twice, everything else is made and paid.
        for t in db.takes(seg["id"]):
            tid, kind, scene = str(t[0]), t[1], t[2]
            if kind == "clip" and pos[str(scene)] == 1:
                db.begin(tid, "w-1")
                retry = db.fail(tid, "provider_error", "w-1")["retry_take_id"]
                db.begin(retry, "w-1")
                db.fail(retry, "provider_error", "w-1")
            else:
                db.make(a, tid, kind, "w-1")
        out = db.settle(seg["id"], "takes_failed", "w-1")
        assert out["settled"] is True and db.film_row(fid)[0] == "paused", out
    finally:
        db.su(sec_db.MIGRATION_0269.read_text(encoding="utf-8"))
    return fid, seg


def test_a_paused_2k_film_changes_only_its_resolution_and_then_resumes_priced(db, a):
    fid, _seg = _paused_before_0269(db, a, settings={**SETTINGS, "resolution": "2k"})
    refused = rquote(db, a.admin, fid)
    assert refused["priced"] is False and refused["quote_id"] is None
    assert [r["reason"] for r in refused["refusals"]] == ["film_output_format"]
    holds = db.holds(a.org)
    # Anything else on a paused film stays refused, alone or beside the resolution.
    for patch in ({"title": "Another"}, {"resolution": "1080p", "title": "Another"}, {"aspect": "9:16"}):
        _code, word, _ = err(lambda: db.save(a.editor, fid, db.version(fid), patch))
        assert word == "film_not_editable", (patch, word)
    version = db.version(fid)
    db.save(a.editor, fid, version, {"resolution": "1080p"})
    assert db.su("select resolution, status, version from public.films where id = %s", [fid])[0] == ("1080p", "paused", version + 1)
    assert db.holds(a.org) == holds  # a save moves no money
    q = rquote(db, a.admin, fid)
    assert q["priced"] and q["quote_id"], q["refusals"]
    assert resume(db, a.admin, fid, q["quote_id"])["ok"] is True


def test_a_viewer_cannot_change_a_paused_films_resolution(db, a):
    fid, _seg = _paused_before_0269(db, a, settings={**SETTINGS, "resolution": "4k"})
    _code, word, _ = err(lambda: db.save(a.viewer, fid, db.version(fid), {"resolution": "1080p"}))
    assert word == "forbidden", word
    assert db.su("select resolution from public.films where id = %s", [fid])[0][0] == "4k"


def test_a_paused_film_over_600_seconds_is_told_to_archive_and_nothing_is_held(db, a):
    scenes = [{**SCENES[0], "planned_seconds": 20, "shot_count": 2, "narration": ""} for _ in range(30)]
    scenes[-1] = {**scenes[-1], "planned_seconds": 21, "shot_count": 3}
    rich = db.new_org(credits=3000)  # 601 s of takes is far past the lab's usual 100 credits
    fid, _seg = _paused_before_0269(db, rich, scenes=scenes)
    holds = db.holds(rich.org)
    q = rquote(db, rich.admin, fid)
    assert q["priced"] is False and q["quote_id"] is None
    assert [r["reason"] for r in q["refusals"]] == ["film_too_long_to_finish"]
    assert "archive" in q["refusals"][0]["detail"]
    _code, word, _ = err(lambda: db.save(rich.editor, fid, db.version(fid), {"scenes": scenes[:-1]}))
    assert word == "film_not_editable", word  # the scenes of a paused film still never change
    assert db.holds(rich.org) == holds


@pytest.mark.parametrize("sig,price", [("public.start_film(uuid, text, text)", "public.film_price(f)"),
                                       ("public.start_film_resume(uuid, text, text)", "public.film_resume_price(f)")])
def test_both_live_starts_price_through_film_price_before_any_hold(db, sig, price):
    # 0269's refusal lives in film_price; it holds nothing only while every start prices again before reserve_credits. 0266 replaced
    # both starts (the country carry); a later file that moved the hold above the price would make 0269 a hold-then-refuse.
    src = db.su("select prosrc from pg_proc where oid = %s::regprocedure", [sig])[0][0]
    assert 0 < src.index(price) < src.index("public.reserve_credits("), sig
