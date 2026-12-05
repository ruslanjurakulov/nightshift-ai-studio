"""Migrations 0189 and 0270: get_job_status names the exact primary video, and list_videos lists newest first.

Attacks and failure modes pinned here:
  * a browser cannot set render_jobs.result_slug (it would point a job at a video it did not make), and the worker writes it once;
  * a job names only a video of ITS OWN channel: an id the worker recorded that belongs to another organization's channel is
    never answered (0270), and a browser cannot record one at all;
  * a job names only the long video its own run acknowledged: never its Short, never an earlier run of the same topic (0270);
  * no slug recorded = NULL (never a guess from the newest video);
  * a held run (no published_at) is listed by when it was held, newest first, not by its id after every upload;
  * the helpers are not callable by any API role.

Runs in the scratch database of test_sec_mcp_oauth.py, on test_sec_video_safety's helpers.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from sec_db import ANON, as_superuser, acting
from test_sec_mcp_oauth import KEY_A, connect, db, sha  # noqa: F401  (db is a fixture)
from test_sec_video_safety import CHAN, CUSTOMER, conn, kept, paid_job, queue  # noqa: F401  (conn is a fixture)


def answers(conn, job, token):
    with acting(conn, ANON) as s:
        a = s.value("select public.api_get_job(%s, %s, null)", [sha(KEY_A), job])
        o = s.value("select public.oauth_get_job(%s, %s, null)", [sha(token), job])
    return a["data"]["video_id"], o["data"]["video_id"]


def test_a_browser_cannot_set_the_slug_and_the_worker_writes_it_once(conn):
    with as_superuser(conn, commit=False) as su:
        with kept(conn, CUSTOMER) as s:
            out = queue(s, CHAN, {"duration": 30}, result_slug="someone-elses-video")
        assert not out.ok and out.sqlstate == "42501", out
        job = paid_job(conn, su)
        su.run("update public.render_jobs set result_slug = 'first-slug' where id = %s", [job])
        again = su.run("update public.render_jobs set result_slug = 'second-slug' where id = %s", [job])
        assert not again.ok and "written once" in again.error, again


def finish(su, job, video_id, held_at=None):
    assert su.run("update public.render_jobs set status='running', worker_id='render-1' where id=%s", [job]).ok
    change = su.run("update public.render_jobs set status='succeeded', result_slug='the-lost-colony', "
                    "result_video_id=%s, result_held_at=%s where id=%s", [video_id, held_at, job])
    assert change.ok, change


def test_uploads_with_repeated_topics_and_shorts_resolve_only_the_acknowledged_primary(db, conn):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        first, second = paid_job(conn, su), paid_job(conn, su)
        finish(su, first, "yt-first")
        finish(su, second, "yt-second")
        # A worker can finish before the mirror records the upload.
        assert answers(conn, first, token) == (None, None)
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format, parent_video_id) "
                "values ('yt-first', %s, 'the-lost-colony', '2026-11-20', 'long', null), "
                "('yt-second', %s, 'the-lost-colony', '2026-11-21', 'long', null), "
                "('yt-short', %s, 'the-lost-colony', '2026-11-22', 'short', 'yt-second')", [CHAN, CHAN, CHAN])
        assert answers(conn, first, token) == ("yt-first", "yt-first")
        assert answers(conn, second, token) == ("yt-second", "yt-second")
        su.rows("update public.videos set channel_id='chan-op' where video_id='yt-first'")
        assert answers(conn, first, token) == (None, None)
        su.rows("update public.videos set video_format='short' where video_id='yt-second'")
        assert answers(conn, second, token) == (None, None)
        su.rows("update public.videos set video_format='long', parent_video_id='yt-first' where video_id='yt-second'")
        assert answers(conn, second, token) == (None, None)


def test_reused_held_row_expires_the_previous_jobs_link(db, conn):
    token = connect(db)["at"]
    held_id = "run-0123456789abcdef0123"
    first_time, second_time = "2026-11-20T10:10:10.123456Z", "2026-11-21T10:10:10.123456Z"
    with as_superuser(conn, commit=False) as su:
        first = paid_job(conn, su)
        su.rows("insert into public.videos (video_id, channel_id, slug, held_at, publish_state) "
                "values (%s, %s, 'the-lost-colony', %s, 'held')", [held_id, CHAN, first_time])
        finish(su, first, held_id, first_time)
        assert answers(conn, first, token) == (held_id, held_id)
        second = paid_job(conn, su)
        su.rows("update public.videos set held_at=%s where video_id=%s", [second_time, held_id])
        finish(su, second, held_id, second_time)
        assert answers(conn, first, token) == (None, None)
        assert answers(conn, second, token) == (held_id, held_id)


def test_an_id_from_another_organizations_channel_is_never_answered(db, conn):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format) "
                "values ('yt-in-b', 'chan-b', 'the-lost-colony', '2026-11-20', 'long')")
        job = paid_job(conn, su)
        finish(su, job, "yt-in-b")
        assert answers(conn, job, token) == (None, None)


def test_a_browser_cannot_record_the_primary_video(conn):
    with as_superuser(conn, commit=False):
        for cols in ({"result_video_id": "yt-someone-elses"}, {"result_held_at": "2026-11-20T10:00:00Z"}):
            with kept(conn, CUSTOMER) as s:
                out = queue(s, CHAN, {"duration": 30}, **cols)
            assert not out.ok and out.sqlstate == "42501", out


@pytest.mark.parametrize("change", [
    # Another worker (the job was re-queued and re-claimed) cannot attach its receipt to this attempt.
    "status='succeeded', worker_id='render-2'",
    # Only a finishing success records a video: a failed job made none.
    "status='failed'",
    # A held id without the time that names its hold, and an upload id with one, are both refused.
    "status='succeeded', result_held_at=null, video='run-0123456789abcdef0123'",
    "status='succeeded', result_held_at='2026-11-20T10:00:00Z'",
])
def test_the_guard_refuses_any_other_write(conn, change):
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        assert su.run("update public.render_jobs set status='running', worker_id='render-1' where id=%s", [job]).ok
        video = "yt-x"
        if ", video=" in change:
            change, video = change.split(", video=")
            video = video.strip("'")
        out = su.run(f"update public.render_jobs set result_slug='the-lost-colony', result_video_id=%s, {change} "
                     "where id=%s", [video, job])
        assert not out.ok and out.sqlstate == "42501", out


@pytest.mark.parametrize("status", ["succeeded", "failed"])
def test_slug_only_jobs_do_not_claim_a_matching_upload(db, conn, status):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        su.rows("update public.render_jobs set status=%s, result_slug='the-lost-colony' where id=%s", [status, job])
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at) "
                "values ('yt-only', %s, 'the-lost-colony', '2026-11-21')", [CHAN])
        assert answers(conn, job, token) == (None, None)


def test_the_final_receipt_can_be_retried_and_survives_migration_replay(conn):
    migration = Path(__file__).resolve().parents[2] / "supabase/migrations/0270_render_job_primary_video.sql"
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        finish(su, job, "yt-original")
        su.conn.execute(migration.read_text(encoding="utf-8"))
        su.rows("update public.render_jobs set result_video_id='yt-original' where id=%s", [job])
        change = su.run("update public.render_jobs set result_video_id='yt-other' where id=%s", [job])
        assert not change.ok and change.sqlstate == "42501"
        assert su.value("select result_video_id from public.render_jobs where id=%s", [job]) == "yt-original"


def test_held_runs_are_listed_newest_first_not_by_id(conn):
    with as_superuser(conn, commit=False) as su:
        su.run("delete from public.videos where channel_id = %s", [CHAN])
        su.run("insert into public.videos (video_id, channel_id, slug, held_at, publish_state) values "
               "('run-aaa', %s, 'old-held', now() - interval '3 days', 'held'), "
               "('run-zzz', %s, 'new-held', now(), 'held')", [CHAN, CHAN])
        su.run("insert into public.videos (video_id, channel_id, slug, published_at, privacy, publish_state) values "
               "('yt-mid', %s, 'mid-upload', (now() - interval '1 day')::text, 'private', 'uploaded'), "
               "('yt-bad', %s, 'bad-date', 'not a date', 'private', 'uploaded')", [CHAN, CHAN])
        with acting(conn, ANON) as s:
            out = s.value("select public.api_list_videos(%s, %s, 20, 0, null)", [sha(KEY_A), CHAN])
        ids = [v["video_id"] if "video_id" in v else v["id"] for v in out["data"]["videos"]]
        # A text that is not a timestamp is unknown and sorts last, never as a guessed date.
        assert ids == ["run-zzz", "yt-mid", "run-aaa", "yt-bad"], ids


@pytest.mark.parametrize("fn", ["public.video_listed_at(text, timestamptz)", "public.render_job_video_id(public.render_jobs)",
                                "public.render_jobs_result_slug_guard()", "public.render_jobs_primary_result_guard()"])
@pytest.mark.parametrize("role", ["anon", "authenticated", "service_role"])
def test_the_helpers_are_internal(conn, fn, role):
    with as_superuser(conn, commit=False) as su:
        assert su.value("select has_function_privilege(%s, %s, 'EXECUTE')", [role, fn]) is False


def test_the_0270_rollback_gives_0189s_reader_back_and_0270_applies_again(conn):
    repo = Path(__file__).resolve().parents[2]
    rollback = (repo / "docs/sql/rollback_0270_render_job_primary_video.sql").read_text(encoding="utf-8")
    migration = (repo / "supabase/migrations/0270_render_job_primary_video.sql").read_text(encoding="utf-8")
    fingerprint = ("select md5(regexp_replace(prosrc, '\\s+', ' ', 'g')) from pg_proc "
                   "where oid = 'public.render_job_video_id(public.render_jobs)'::regprocedure")
    with as_superuser(conn, commit=False) as su:
        su.conn.execute("\n".join(ln for ln in rollback.splitlines() if ln.strip() not in ("begin;", "commit;")))
        assert su.value(fingerprint) == "09646e55258e153d277f40e7bf03f1c3"
        assert su.value("select count(*) from pg_trigger where tgname = 'render_jobs_primary_result_guard'") == 0
        su.conn.execute(migration)
        assert su.value(fingerprint) == "a7dacbe13554039513d5cc3eca3e4058"
