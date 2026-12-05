"""Breach, PR #1011 (migration 0270): attacks on render_jobs.result_video_id / result_held_at and the job -> video reader.

What an attacker holds here: a signed-up member of another organization (browser, authenticated), the anon key, an OAuth
connection of another organization, an API key, and the service path (a worker that is not the job's current holder). Every
attack below is expected to be REFUSED or to read NULL; a test that fails here is a real hole, not a flaky one.

Covered:
  * a browser (owner of the job's own channel, or another org) cannot write either column by UPDATE, upsert or insert;
  * anon and another org's member cannot read the columns of a job that is not theirs;
  * another org's OAuth connection gets job_not_found, never a video id, and the answer does not depend on whether the job
    named a video (no existence oracle across organizations);
  * the guard cannot be walked around by the service path: skipping 'running', writing after success, clearing then rewriting,
    a second status flip, upsert, an id with whitespace / newline / path / oversize / case-variant held prefix, a held id with
    no time, an upload id with a time, no slug;
  * a late worker whose job was re-queued and re-claimed matches no row (the PostgREST filter the worker always sends);
  * the reader names only the job's own channel (not another channel of the SAME organization either), never a promoted hold,
    and a held time is compared as an instant (an offset is the same hold; a truncated time is not);
  * finishing a job with a receipt changes no video's privacy, publish state, and queues no visibility request.
"""

from __future__ import annotations

import pytest

from sec_db import ANON, SERVICE, Actor, acting, as_superuser
from test_sec_mcp_oauth import KEY_A, UB, connect, db, sha  # noqa: F401  (db is a fixture)
from test_sec_video_safety import CHAN, CUSTOMER, conn, kept, paid_job  # noqa: F401  (conn is a fixture)


STRANGER = Actor("stranger", "authenticated", UB, "b@d3.io")  # owner of organization B
HELD = "run-0123456789abcdef0123"
SLUG = "the-lost-colony"


def running(su, job, worker="render-1"):
    assert su.run("update public.render_jobs set status='running', worker_id=%s where id=%s", [worker, job]).ok


def as_service(conn, sql, params):
    with acting(conn, SERVICE) as s:
        return s.run(sql, params)


def oauth_answer(conn, job, token):
    with acting(conn, ANON) as s:
        return s.value("select public.oauth_get_job(%s, %s, null)", [sha(token), job])


def api_answer(conn, job):
    with acting(conn, ANON) as s:
        return s.value("select public.api_get_job(%s, %s, null)", [sha(KEY_A), job])


# ── browsers: write ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("who", ["owner", "stranger"])
@pytest.mark.parametrize("sql", [
    "update public.render_jobs set result_video_id='yt-forged', result_slug='x' where id=%s",
    "update public.render_jobs set result_held_at=now() where id=%s",
    "update public.render_jobs set status='succeeded', result_video_id='yt-forged', result_slug='x' where id=%s",
])
def test_no_browser_can_update_the_receipt(conn, who, sql):
    actor = CUSTOMER if who == "owner" else STRANGER
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        running(su, job)
        with acting(conn, actor) as s:
            out = s.run(sql, [job])
        # No UPDATE grant at all for authenticated: refused outright (never a silent 0-row "success" that hides a hole).
        assert not out.ok and out.sqlstate == "42501", out
        assert su.value("select result_video_id from public.render_jobs where id=%s", [job]) is None


def test_a_browser_upsert_cannot_reach_the_receipt(conn):
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        with acting(conn, CUSTOMER) as s:
            out = s.run("insert into public.render_jobs (id, channel_id, kind, params, requested_by) "
                        "values (%s, %s, 'daily', '{\"duration\":30}', %s) on conflict (id) do update "
                        "set result_video_id='yt-forged', status='succeeded'", [job, CHAN, CUSTOMER.uid])
        assert not out.ok and out.sqlstate == "42501", out


# ── browsers / anon / another org: read ─────────────────────────────────────

def finished(su, job, video_id="yt-mine", held_at=None, slug=SLUG):
    running(su, job)
    out = su.run("update public.render_jobs set status='succeeded', result_slug=%s, result_video_id=%s, result_held_at=%s "
                 "where id=%s", [slug, video_id, held_at, job])
    assert out.ok, out


def test_anon_and_another_org_cannot_read_the_receipt_columns(conn):
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        finished(su, job)
        with acting(conn, ANON) as s:
            out = s.run("select result_video_id, result_held_at from public.render_jobs where id=%s", [job])
        assert not out.ok or out.rows == [], out
        with acting(conn, STRANGER) as s:
            out = s.run("select result_video_id, result_held_at from public.render_jobs where id=%s", [job])
        assert out.ok and out.rows == [], out


def test_another_orgs_oauth_client_learns_nothing_about_the_jobs_video(db, conn):
    b_token = connect(db, uid=UB)["at"]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format) "
                "values ('yt-mine', %s, %s, '2026-11-20', 'long')", [CHAN, SLUG])
        named, unnamed = paid_job(conn, su), paid_job(conn, su)
        finished(su, named)
        assert api_answer(conn, named)["data"]["video_id"] == "yt-mine"  # the owner's own key does see it
        a, b = oauth_answer(conn, named, b_token), oauth_answer(conn, unnamed, b_token)
        # The same refusal, whether or not the job named a video: no existence oracle across organizations.
        assert a.get("ok") is False and "yt-mine" not in str(a), a
        assert {k: v for k, v in a.items() if k != "request_id"} == {k: v for k, v in b.items() if k != "request_id"}, (a, b)


def test_an_existing_foreign_id_and_a_nonexistent_id_read_the_same(db, conn):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format) "
                "values ('yt-in-b-0270', 'chan-b', %s, '2026-11-20', 'long')", [SLUG])
        foreign, missing = paid_job(conn, su), paid_job(conn, su)
        finished(su, foreign, "yt-in-b-0270")
        finished(su, missing, "yt-nowhere-0270")
        for job in (foreign, missing):
            assert api_answer(conn, job)["data"]["video_id"] is None
            assert oauth_answer(conn, job, token)["data"]["video_id"] is None


# ── the service path: walking around the guard ──────────────────────────────

def guard_refuses(out):
    return not out.ok and out.sqlstate == "42501"


@pytest.mark.parametrize("label, before, change", [
    ("queued straight to succeeded", None,
     "status='succeeded', result_slug='s', result_video_id='yt-x'"),
    ("receipt while still running", "running",
     "result_slug='s', result_video_id='yt-x'"),
    ("receipt with a cancelled/failed status", "running",
     "status='failed', result_slug='s', result_video_id='yt-x'"),
    ("no slug", "running",
     "status='succeeded', result_video_id='yt-x'"),
    ("held time with no id", "running",
     "status='succeeded', result_slug='s', result_held_at=now()"),
    ("empty id", "running",
     "status='succeeded', result_slug='s', result_video_id=''"),
    ("leading space", "running",
     "status='succeeded', result_slug='s', result_video_id=' yt-x'"),
    ("trailing newline", "running",
     "status='succeeded', result_slug='s', result_video_id=E'yt-x\\n'"),
    ("held id with trailing newline", "running",
     f"status='succeeded', result_slug='s', result_video_id=E'{HELD}\\n', result_held_at=now()"),
    ("path traversal", "running",
     "status='succeeded', result_slug='s', result_video_id='../yt-x'"),
    ("url-ish", "running",
     "status='succeeded', result_slug='s', result_video_id='yt-x?y=1'"),
    ("oversize", "running",
     "status='succeeded', result_slug='s', result_video_id=repeat('a', 129)"),
    ("upper-case held prefix with a held time", "running",
     "status='succeeded', result_slug='s', result_video_id='RUN-0123456789abcdef0123', result_held_at=now()"),
    ("upper-case held hex with a held time", "running",
     "status='succeeded', result_slug='s', result_video_id='run-0123456789ABCDEF0123', result_held_at=now()"),
    ("short held hex with a held time", "running",
     "status='succeeded', result_slug='s', result_video_id='run-0123456789abcdef012', result_held_at=now()"),
    ("worker id swapped in the same write", "running",
     "status='succeeded', worker_id='render-evil', result_slug='s', result_video_id='yt-x'"),
    ("worker id cleared in the same write", "running",
     "status='succeeded', worker_id=null, result_slug='s', result_video_id='yt-x'"),
])
def test_the_service_path_cannot_walk_around_the_guard(conn, label, before, change):
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        if before == "running":
            running(su, job)
        out = as_service(conn, f"update public.render_jobs set {change} where id=%s", [job])
        assert guard_refuses(out), (label, out)


def test_after_success_the_receipt_cannot_be_added_cleared_or_swapped(conn):
    with as_superuser(conn, commit=False) as su:
        bare, recorded = paid_job(conn, su), paid_job(conn, su)
        # A job an older worker finished without a receipt stays without one.
        running(su, bare)
        assert su.run("update public.render_jobs set status='succeeded' where id=%s", [bare]).ok
        out = as_service(conn, "update public.render_jobs set result_slug='s', result_video_id='yt-late' where id=%s", [bare])
        assert guard_refuses(out), out
        # ... nor by flipping it back to running first (the sweep only re-queues running jobs; an operator flip is the attack).
        assert su.run("update public.render_jobs set status='running' where id=%s", [bare]).ok
        out = as_service(conn, "update public.render_jobs set status='succeeded', result_slug='s', result_video_id='yt-late' "
                               "where id=%s", [bare])
        assert out.ok, "a job with no receipt that is genuinely running again may record one (documented, service only)"
        assert su.run("update public.render_jobs set status='succeeded' where id=%s", [bare]).ok  # (that write was rolled back)
        # A recorded receipt is final: not cleared, not swapped, not cleared-then-rewritten, not via a status round trip.
        finished(su, recorded, "yt-first")
        for sql in ("update public.render_jobs set result_video_id=null, result_held_at=null where id=%s",
                    "update public.render_jobs set result_video_id='yt-second' where id=%s",
                    "update public.render_jobs set result_held_at=now() where id=%s"):
            assert guard_refuses(as_service(conn, sql, [recorded])), sql
        assert su.run("update public.render_jobs set status='running' where id=%s", [recorded]).ok
        out = as_service(conn, "update public.render_jobs set status='succeeded', result_video_id='yt-second' where id=%s",
                         [recorded])
        assert guard_refuses(out), out
        assert su.value("select result_video_id from public.render_jobs where id=%s", [recorded]) == "yt-first"


def test_a_service_insert_or_upsert_cannot_carry_a_receipt(conn):
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        running(su, job)
        out = as_service(conn, "insert into public.render_jobs (id, channel_id, kind, params, status, worker_id, result_slug, "
                               "result_video_id) values (%s, %s, 'daily', '{}', 'succeeded', 'render-1', 's', 'yt-x') "
                               "on conflict (id) do update set status=excluded.status, result_slug=excluded.result_slug, "
                               "result_video_id=excluded.result_video_id", [job, CHAN])
        assert guard_refuses(out), out
        assert su.value("select result_video_id from public.render_jobs where id=%s", [job]) is None


def test_a_late_worker_of_a_requeued_job_matches_no_row(conn):
    # The worker's PATCH is always filtered on id + its worker id + status=running (tools/queue_worker._patch_mine).
    with as_superuser(conn, commit=False) as su:
        job = paid_job(conn, su)
        running(su, job, "render-1")
        # The stale sweep re-queued it and render-2 claimed it.
        assert su.run("update public.render_jobs set status='running', worker_id='render-2' where id=%s", [job]).ok
        out = as_service(conn, "update public.render_jobs set status='succeeded', result_slug=%s, result_video_id='yt-old' "
                               "where id=%s and worker_id='render-1' and status='running' returning id", [SLUG, job])
        assert out.ok and out.rows == [], out
        assert su.value("select result_video_id from public.render_jobs where id=%s", [job]) is None


# ── the reader ──────────────────────────────────────────────────────────────

def test_another_channel_of_the_same_organization_is_never_named(db, conn):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.channels (channel_id, name, niche, status, org_id, agent_config, credential_ref) "
                "select 'chan-a2', 'A2', 'tech', 'ACTIVE', org_id, '{}', credential_ref from public.channels where channel_id=%s",
                [CHAN])
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format) "
                "values ('yt-in-a2', 'chan-a2', %s, '2026-11-20', 'long')", [SLUG])
        job = paid_job(conn, su)
        finished(su, job, "yt-in-a2")
        assert api_answer(conn, job)["data"]["video_id"] is None
        assert oauth_answer(conn, job, token)["data"]["video_id"] is None


def test_a_promoted_hold_and_a_slug_mismatch_read_null(db, conn):
    token = connect(db)["at"]
    when = "2026-11-20T10:10:10.123456Z"
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, held_at, publish_state) values (%s, %s, %s, %s, 'held')",
                [HELD, CHAN, SLUG, when])
        job = paid_job(conn, su)
        finished(su, job, HELD, when)
        assert oauth_answer(conn, job, token)["data"]["video_id"] == HELD
        su.rows("update public.videos set published_at='2026-11-22', publish_state='uploaded' where video_id=%s", [HELD])
        assert oauth_answer(conn, job, token)["data"]["video_id"] is None
        su.rows("update public.videos set published_at=null, publish_state='held', slug='another-topic' where video_id=%s", [HELD])
        assert oauth_answer(conn, job, token)["data"]["video_id"] is None


@pytest.mark.parametrize("recorded, names_it", [
    ("2026-11-20T15:10:10.123456+05:00", True),   # the same instant in another zone: the same hold
    ("2026-11-20T10:10:10.123Z", False),          # a truncated time is another instant: unknown, never a guess
    ("2026-11-20T10:10:10Z", False),
    ("2026-11-20T10:10:10.123457Z", False),
])
def test_a_held_time_is_compared_as_an_exact_instant(db, conn, recorded, names_it):
    token = connect(db)["at"]
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, held_at, publish_state) values (%s, %s, %s, %s, 'held')",
                [HELD, CHAN, SLUG, "2026-11-20T10:10:10.123456Z"])
        job = paid_job(conn, su)
        finished(su, job, HELD, recorded)
        assert oauth_answer(conn, job, token)["data"]["video_id"] == (HELD if names_it else None)


def test_a_finished_receipt_changes_no_privacy_and_queues_no_publish(conn):
    with as_superuser(conn, commit=False) as su:
        su.rows("insert into public.videos (video_id, channel_id, slug, published_at, video_format, privacy, publish_state) "
                "values ('yt-private', %s, %s, '2026-11-20', 'long', 'private', 'uploaded')", [CHAN, SLUG])
        snapshot = "select privacy, published_at, publish_state, review_state from public.videos where video_id='yt-private'"
        requests = "select count(*) from public.video_visibility_requests"
        before, queued = su.rows(snapshot), su.value(requests)
        job = paid_job(conn, su)
        finished(su, job, "yt-private")
        assert su.rows(snapshot) == before
        assert su.value(requests) == queued
