"""0287: advance_creative_job('submitting') refuses a Film Studio take's job while the organization's Film Studio is off (BR-0198-01).

The worker's behaviour end to end is pinned in test_sec_film_studio_off_lab.py
(test_switch_off_after_the_worker_asked_and_before_submitting_sends_nothing_to_the_vendor). This file pins the SQL itself against the
real migrations: who is refused and who is not, that a refusal writes nothing, and that the hunk is 0124's body plus one marked block
that the rollback takes out byte for byte, on a base without 0273's hunk and on one with it (either applied first).
"""

from __future__ import annotations

import re

import psycopg
import pytest

import sec_db
from modules import creative_worker as cw
from modules import film_orchestrator as fo

from test_sec_film_e2e_lab import a, adapters, db, lab  # noqa: F401 — fixtures reused as they are

SIG = "public.advance_creative_job(uuid, text, text, text, jsonb)"
M0124 = sec_db.MIGRATIONS / "0124_model_switch.sql"
LOCK_LINE = "  select * into j from public.creative_jobs where id = p_job for update;\n"
#: A stand-in for 0273's hunk (vendor balance guard, not on main yet), with 0273's own markers, placed where 0273 places its own:
#: right before the job lock line. Comments only, so the body behaves as without it.
HUNK_0273 = "  -- 0273 vendor balance gate {\n  -- (lab stand-in: 0273's markers at 0273's anchor)\n  -- } 0273\n"


def _switch(db, org, on):
    db.su("select public.set_org_film_studio_enabled(%s, %s)", [org, on])


def _src(db) -> str:
    return db.su("select prosrc from pg_proc where oid = %s::regprocedure", [SIG])[0][0]


def _body_0124() -> str:
    """advance_creative_job's body exactly as 0124 wrote it (prosrc is the text between the dollar quotes)."""
    text = M0124.read_text(encoding="utf-8")
    start = text.index("create or replace function public.advance_creative_job(")
    open_ = text.index("as $$\n", start) + len("as $$")
    return text[open_:text.index("$$;", open_)]


def _anchor_and_hunk() -> tuple[str, str]:
    text = sec_db.MIGRATION_0287.read_text(encoding="utf-8")
    anchor = re.search(r"anchor := \$a\$(.*?)\$a\$;", text, re.S).group(1)
    hunk = re.search(r"hunk := \$h\$(.*?)\$h\$;", text, re.S).group(1)
    return anchor, hunk


def _anchor2_and_hunk2() -> tuple[str, str]:
    """0287's second hunk (Breach on #1286): the switch asked again under the job lock, right before the 'sent' mark."""
    text = sec_db.MIGRATION_0287.read_text(encoding="utf-8")
    anchor2 = re.search(r"anchor2 := \$a2\$(.*?)\$a2\$;", text, re.S).group(1)
    hunk2 = re.search(r"hunk2 := \$h2\$(.*?)\$h2\$;", text, re.S).group(1)
    return anchor2, hunk2


def _patched(body: str) -> str:
    """`body` with 0287's two hunks where 0287 puts them."""
    anchor, hunk = _anchor_and_hunk()
    anchor2, hunk2 = _anchor2_and_hunk2()
    assert body.count(anchor) == 1 and body.count(anchor2) == 1
    return body.replace(anchor, anchor + hunk).replace(anchor2, hunk2 + anchor2)


def _apply(db, path):
    db.su(path.read_text(encoding="utf-8"))


def _patch(db, old, new):
    """Re-create advance_creative_job from its live definition with one text replaced (0273's technique, from the test side)."""
    d = db.su("select pg_get_functiondef(%s::regprocedure)", [SIG])[0][0]
    if old in d:
        db.su(d.replace(old, new))


def _put_in_0273_standin(db):
    _patch(db, LOCK_LINE, HUNK_0273 + LOCK_LINE)


def _take_out_0273_standin(db):
    _patch(db, HUNK_0273, "")


@pytest.fixture
def restored(db):
    """Every test here reads advance_creative_job as 0124's body plus 0287's two hunks: the real 0273 (last in the chain, one hunk
    at the lock line) comes off first, and back on after, so the stand-in below is the only 0273 a test sees."""
    with psycopg.connect(db.dsn, autocommit=True) as c:
        sec_db.take_off_0273(c)
    yield
    _take_out_0273_standin(db)
    with psycopg.connect(db.dsn, autocommit=True) as c:
        sec_db.put_back_0287(c)
    anchor, hunk = _anchor_and_hunk()
    assert _src(db) == _patched(_body_0124())
    with psycopg.connect(db.dsn, autocommit=True) as c:
        sec_db.put_back_0273(c)


# ── the hunk, its replay and its rollback ─────────────────────────────────────

def test_the_live_body_is_0124s_plus_one_marked_hunk_after_its_gate_and_the_rollback_gives_0124s_back_byte_for_byte(db, restored):
    anchor, hunk = _anchor_and_hunk()
    body = _body_0124()
    assert body.count(anchor) == 1 and body.count(LOCK_LINE) == 1
    assert _src(db) == _patched(body)
    _apply(db, sec_db.MIGRATION_0287)  # a replay changes nothing
    assert _src(db) == _patched(body)
    _apply(db, sec_db.ROLLBACK_0287)
    assert _src(db) == body
    _apply(db, sec_db.ROLLBACK_0287)  # and a second rollback is harmless
    assert _src(db) == body
    assert db.su("select has_function_privilege('service_role', %s::regprocedure, 'EXECUTE'), "
                 "has_function_privilege('authenticated', %s::regprocedure, 'EXECUTE'), "
                 "has_function_privilege('anon', %s::regprocedure, 'EXECUTE')", [SIG, SIG, SIG]) == [(True, False, False)]
    _apply(db, sec_db.MIGRATION_0287)
    assert _src(db) == _patched(body)


@pytest.mark.parametrize("first", ["0273", "0287"])
def test_on_a_base_with_0273s_hunk_either_order_applies_and_the_rollback_leaves_0273s_hunk_byte_for_byte(db, restored, first):
    anchor, hunk = _anchor_and_hunk()
    body = _body_0124()
    with_0273 = body.replace(LOCK_LINE, HUNK_0273 + LOCK_LINE)
    if first == "0273":
        _apply(db, sec_db.ROLLBACK_0287)
        _put_in_0273_standin(db)
        assert _src(db) == with_0273
        _apply(db, sec_db.MIGRATION_0287)
    else:
        _put_in_0273_standin(db)
    both = _patched(with_0273)
    assert _src(db) == both
    # 0287's hunk sits before 0273's: a switched-off film is refused before the vendor balance gate is asked.
    assert _src(db).index("0287 film studio switch at submit {") < _src(db).index("0273 vendor balance gate {")
    # 0273's own end state (its hunk directly before the job lock line) still holds.
    assert HUNK_0273 + LOCK_LINE in _src(db)
    _apply(db, sec_db.MIGRATION_0287)  # a replay on both changes nothing
    assert _src(db) == both
    _apply(db, sec_db.ROLLBACK_0287)
    assert _src(db) == with_0273


def test_the_migration_refuses_a_body_that_does_not_end_0124s_gate_as_0124_wrote_it_and_changes_nothing(db, restored):
    _apply(db, sec_db.ROLLBACK_0287)
    _patch(db, "nothing was submitted and the credits were released", "nothing was submitted, credits released")
    drifted = _src(db)
    with pytest.raises(psycopg.Error) as e:
        _apply(db, sec_db.MIGRATION_0287)
    assert "0287: advance_creative_job does not end 0124's model switch gate exactly once" in str(e.value)
    assert _src(db) == drifted
    _patch(db, "nothing was submitted, credits released", "nothing was submitted and the credits were released")
    assert _src(db) == _body_0124()


def test_the_rollback_refuses_a_hunk_without_its_closing_marker_and_changes_nothing(db, restored):
    _patch(db, "  -- } 0287\n", "")
    broken = _src(db)
    with pytest.raises(psycopg.Error) as e:
        _apply(db, sec_db.ROLLBACK_0287)
    assert "carries a 0287 marker whose hunk is altered or doubled" in str(e.value)
    assert _src(db) == broken
    _patch(db, "  end if;\n" + LOCK_LINE, "  end if;\n  -- } 0287\n" + LOCK_LINE)
    anchor, hunk = _anchor_and_hunk()
    assert _src(db) == _patched(_body_0124())


# ── the gate itself ──────────────────────────────────────────────────────────

class _Stop(BaseException):
    pass


def _film_job_left_before_submitting(lab, a):
    """A film take's job made by film_take_job and held by worker w-1, stopped right before its 'submitting' call."""
    lab.started(a)
    held = []

    def stop_here(job, worker_id, step, task=None, route=None):
        if step == "submitting":
            held.append(job)
            raise _Stop()
        raise AssertionError(step)

    lab.rest.advance_job = stop_here
    with pytest.raises(_Stop):
        lab.worker(adapters(), "w-1").run_once()
    return held[0]


def _job(db, job):
    return db.su("select status, worker_id, submit_started_at is not null, provider_task_id, film_take_id is not null "
                 "from public.creative_jobs where id = %s", [job])[0]


def test_switched_off_a_film_jobs_submitting_is_refused_with_film_take_jobs_word_and_writes_nothing(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    assert _job(db, job) == ("running", "w-1", False, None, True)
    events = db.su("select count(*) from public.creative_job_events where job_id = %s", [job])[0][0]
    _switch(db, a.org, False)
    with pytest.raises(psycopg.Error) as e:
        db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
    assert (e.value.sqlstate, str(e.value).splitlines()[0]) == ("NS409", "film_studio_disabled")
    assert e.value.diag.message_detail == "Film Studio is switched off: no new take is sent"
    assert _job(db, job) == ("running", "w-1", False, None, True), "a refusal must leave the job unsent and unchanged"
    assert db.su("select count(*) from public.creative_job_events where job_id = %s", [job])[0][0] == events
    # Another worker's call is not this job's: it is answered false as before, never with the switch's word.
    assert db.svc("select public.advance_creative_job(%s, 'w-other', 'submitting')", [job]) is False
    # On again: sent as before.
    _switch(db, a.org, True)
    assert db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]) is True
    assert _job(db, job)[2] is True


def test_a_film_job_whose_submit_began_is_not_refused_when_the_switch_goes_off_after(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    assert db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]) is True
    _switch(db, a.org, False)
    # A second 'submitting' is refused as 0124 refuses it (false), not with the switch's word: the take may be at the vendor and
    # is polled and settled (0198, #1013), never abandoned.
    assert db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job]) is False
    assert db.svc("select public.advance_creative_job(%s, 'w-1', 'submitted', 'lab-task-x', null)", [job]) is True
    assert _job(db, job)[0] == "provider_pending"


def test_the_platform_switch_off_is_refused_the_same_way(lab, a):
    job = _film_job_left_before_submitting(lab, a)
    db = lab.d
    was = db.su("select film_studio_enabled from public.film_studio_settings")[0][0]
    db.su("update public.film_studio_settings set film_studio_enabled = false")
    try:
        with pytest.raises(psycopg.Error) as e:
            db.svc("select public.advance_creative_job(%s, 'w-1', 'submitting')", [job])
        assert str(e.value).splitlines()[0] == "film_studio_disabled"
    finally:
        db.su("update public.film_studio_settings set film_studio_enabled = %s", [was])
    assert _job(db, job)[2] is False


def test_the_workers_film_client_reads_the_refusals_word_and_creative_rest_does_not(lab, a):
    """FilmRest sends 'submitting' through its own rpc, so 0287's refusal reaches the worker as FilmRefused('film_studio_disabled')
    (the orchestrator then ends the take film_studio_off). CreativeRest, the client a worker before this change used, reads the
    same answer as CreativeUnavailable (test_sec_film_studio_off_lab.py pins that the next claim then ends the take)."""
    job = _film_job_left_before_submitting(lab, a)
    lab.rest.advance_job = type(lab.rest).advance_job.__get__(lab.rest)
    _switch(lab.d, a.org, False)
    with pytest.raises(fo.FilmRefused) as e:
        lab.rest.advance_job(job, "w-1", "submitting")
    assert e.value.word == "film_studio_disabled"
    with pytest.raises(cw.CreativeUnavailable):
        lab.rest.creative.advance(job, "w-1", "submitting")
    assert _job(lab.d, job)[2] is False


def test_the_migration_refuses_a_body_whose_sent_mark_is_not_0124s_and_changes_nothing(db, restored):
    _apply(db, sec_db.ROLLBACK_0287)
    _patch(db, "set submit_started_at = now(), heartbeat_at = now(), updated_at = now()",
           "set submit_started_at = now(), updated_at = now(), heartbeat_at = now()")
    drifted = _src(db)
    with pytest.raises(psycopg.Error) as e:
        _apply(db, sec_db.MIGRATION_0287)
    assert "0287: advance_creative_job does not mark a job sent exactly once as 0124 wrote it" in str(e.value)
    assert _src(db) == drifted, "the first hunk must not stay behind when the second cannot be placed"
    _patch(db, "set submit_started_at = now(), updated_at = now(), heartbeat_at = now()",
           "set submit_started_at = now(), heartbeat_at = now(), updated_at = now()")
    assert _src(db) == _body_0124()


def test_a_body_with_only_the_first_draft_hunk_gets_the_lock_recheck_on_replay_and_the_rollback_takes_both(db, restored):
    """A database that ran 0287's first draft (no lock recheck) is completed by a replay, not left half-patched."""
    anchor2, hunk2 = _anchor2_and_hunk2()
    _patch(db, hunk2 + anchor2, anchor2)
    anchor, hunk = _anchor_and_hunk()
    assert _src(db) == _body_0124().replace(anchor, anchor + hunk)
    _apply(db, sec_db.MIGRATION_0287)
    assert _src(db) == _patched(_body_0124())
    _apply(db, sec_db.ROLLBACK_0287)
    assert _src(db) == _body_0124()


def test_applying_0287_twice_and_its_rollback_twice_is_byte_identical_and_raises_nothing(db, restored):
    """Atlas's rule for every migration: no begin/commit, guard first, everything after it idempotent."""
    once = _src(db)
    assert once == _patched(_body_0124())
    _apply(db, sec_db.MIGRATION_0287)
    _apply(db, sec_db.MIGRATION_0287)
    assert _src(db) == once
    _apply(db, sec_db.ROLLBACK_0287)
    out = _src(db)
    _apply(db, sec_db.ROLLBACK_0287)
    assert _src(db) == out == _body_0124()
    _apply(db, sec_db.MIGRATION_0287)
    assert _src(db) == once


@pytest.mark.parametrize("which", ["first", "second"])
def test_an_altered_0287_hunk_is_refused_by_the_migration_and_the_rollback_naming_the_function(db, restored, which):
    _anchor, hunk = _anchor_and_hunk()
    _anchor2, hunk2 = _anchor2_and_hunk2()
    h = hunk if which == "first" else hunk2
    bent = h.replace("no new take is sent", "no new take is sent!")
    _patch(db, h, bent)
    altered = _src(db)
    with pytest.raises(psycopg.Error) as e:
        _apply(db, sec_db.MIGRATION_0287)
    assert "advance_creative_job carries the" in str(e.value) and "hunk is altered" in str(e.value)
    assert _src(db) == altered
    with pytest.raises(psycopg.Error) as e:
        _apply(db, sec_db.ROLLBACK_0287)
    assert "advance_creative_job(uuid, text, text, text, jsonb) carries a 0287 marker whose hunk is altered" in str(e.value)
    assert _src(db) == altered
    _patch(db, bent, h)
