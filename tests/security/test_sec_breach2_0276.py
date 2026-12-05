"""Breach, third round on 0276 (563d3b0c6 and after: the stale-sheet drop, last-of-a-key duplicates, the table lock before the
apply counts, the exact-equality outcome guard, the rollback that keeps the split CHECK, the brief_too_large outcome).

BRK2-01 .. BRK2-08. Every test is a defence that holds and is pinned.

* BRK2-01 (fixed; was xfail strict): a stale intent or a stale job-id save overwrote the picture, approval or job that another
  request stored on the same view meanwhile ("the caller changed it" took precedence over anything stored). 0276's writer now
  refuses such a view as sheet_changed unless everything the stored view holds is in the caller's view or its base (Lens M2).
"""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path

import psycopg
import pytest

import sec_db
import test_sec_series_tables as st
from sec_db import as_superuser
from test_sec_sheets_writer_0276 import (BASE_BRIEF, BRIEF, MIGRATION, SAVE, Committed, _as_alice, _race, _rollback_body, as_,
                                         become, front, j, key, member, paid, put_sheets, refused, sheet, stored, view,
                                         w)  # noqa: F401 - w is the fixture

FINISH = "select public.ai_chat_finish_turn(%s, %s, %s, %s, 'hi', null, '{}'::jsonb, 'ready', %s::jsonb, null)"


def _new_call(su, org, uid, sid, age_s: int = 0):
    return su.value("insert into public.ai_chat_calls (org_id, user_id, session_id, model, outcome, created_at) "
                    "values (%s, %s, %s, 'anthropic-claude-sonnet-5-5', 'pending', now() - make_interval(secs => %s)) returning id",
                    [org, uid, sid, age_s])


def _views(su, sid, cid="c1", stage=None):
    return front(stored(su, sid), cid, stage)


# ── BRK2-01: an overlapping make overwrites what the other one stored on the same view ──────────────────────────────────────────

def test_brk2_01_a_stale_intent_never_overwrites_a_picture_stored_on_that_view_meanwhile(w):
    """Two makes of one view overlap (two tabs, or a double submit with another model chosen: the job key includes the request
    digest, lib/server/brain/ref-sheets viewKey, so they are two keys and two paid jobs). Tab A finished first: its picture is
    stored (ready, asset, job, key). Tab B read the view as 'failed' before that and now saves its intent (making, its own key,
    the same attempt). B's view differs from B's base, so 0276 takes B's whole view: A's asset, job id and key are gone from the
    sheet. A's picture was paid for and is no longer anywhere in the conversation; B then pays for a second one."""
    asset, job_a = str(uuid.uuid4()), str(uuid.uuid4())
    base_b = [sheet(views=[view("front", "failed", attempt=1, error="provider_timeout"), view("side"), view("back")])]
    put_sheets(w.su, w.sid, [sheet(views=[view("front", "ready", attempt=1, asset_id=asset, job_id=job_a, key=key(0xA)),
                                          view("side"), view("back")])])
    intent_b = [sheet(views=[view("front", "making", attempt=1, key=key(0xB)), view("side"), view("back")])]
    # Defended: the stale intent is refused by name (nothing spent yet, the app re-reads), and the picture stays.
    assert refused(w.su, w.alice, SAVE, [w.sid, j(intent_b), j(base_b), None]) == "sheet_changed"
    v = _views(w.su, w.sid)["front"]
    assert v["asset_id"] == asset and v["job_id"] == job_a and v["key"] == key(0xA), v


def test_brk2_01_a_job_id_save_never_overwrites_another_paid_job_on_that_view(w):
    """The phase-3 variant: B's intent and job are stored (making, job B, key B). A, which started from 'planned' and whose own
    intent B overwrote, now saves its job id (making, job A, key A). A changed the view against its base, so A's wins and B's job
    id AND key are both gone: B's credits are held for a picture the sheet can no longer find (currentSheets looks a making view up
    by its job id or key only)."""
    job_a, job_b = str(uuid.uuid4()), str(uuid.uuid4())
    put_sheets(w.su, w.sid, [sheet(views=[view("front", "making", job_id=job_b, key=key(0xB)), view("side"), view("back")])])
    base_a = [sheet()]
    mine = [sheet(views=[view("front", "making", job_id=job_a, key=key(0xA)), view("side"), view("back")])]
    assert refused(w.su, w.alice, SAVE, [w.sid, j(mine), j(base_a), None]) == "sheet_changed"
    v = _views(w.su, w.sid)["front"]
    assert v["job_id"] == job_b and v["key"] == key(0xB), v


def test_brk2_01_a_save_based_on_what_is_stored_still_takes_its_own_view(w):
    """The rule refuses only a real overlap. makeSheets' phase 3 is based on the intent phase 1 stored: its job id, and the revert of
    a view whose create was refused (status back, key dropped), are both its own changes against that base and are taken. A redo
    from a stored picture drops it on purpose (the base had it), and an approval adds to it."""
    job = str(uuid.uuid4())
    intent = [sheet(views=[view("front", "making", key=key(1)), view("side", "making", key=key(2)), view("back")])]
    put_sheets(w.su, w.sid, intent)
    done = [sheet(views=[view("front", "making", key=key(1), job_id=job), view("side"), view("back")])]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(done), j(intent), None]).ok
    v = _views(w.su, w.sid)
    assert v["front"]["job_id"] == job and v["side"]["key"] is None and v["side"]["status"] == "planned"
    asset = str(uuid.uuid4())
    ready = [sheet(views=[view("front", "ready", key=key(1), job_id=job, asset_id=asset), view("side"), view("back")])]
    put_sheets(w.su, w.sid, ready)
    approved = [sheet(views=[view("front", "approved", key=key(1), job_id=job, asset_id=asset), view("side"), view("back")])]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(approved), j(ready), None]).ok
    redo = [sheet(views=[view("front", "planned", attempt=1), view("side"), view("back")])]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(redo), j(approved), None]).ok
    assert _views(w.su, w.sid)["front"]["asset_id"] is None


def test_brk2_01_an_approval_stored_meanwhile_is_never_undone_by_a_stale_redo(w):
    asset, job = str(uuid.uuid4()), str(uuid.uuid4())
    ready = [sheet(views=[view("front", "ready", asset_id=asset, job_id=job, key=key(1)), view("side"), view("back")])]
    approved = [sheet(views=[view("front", "approved", asset_id=asset, job_id=job, key=key(1)), view("side"), view("back")])]
    put_sheets(w.su, w.sid, approved)
    # The stale tab saw it ready and asks for it again: the approval is not in its view or its base.
    redo = [sheet(views=[view("front", "planned", attempt=1), view("side"), view("back")])]
    assert refused(w.su, w.alice, SAVE, [w.sid, j(redo), j(ready), None]) == "sheet_changed"
    assert _views(w.su, w.sid)["front"]["status"] == "approved"


# ── Lens L6: off 'ready', only a job id or picture on the caller's own stored key gets through ─────────────────────────────────

def _step(w, step):
    become(w.su, None)
    w.su.rows("update public.ai_chat_sessions set step = %s where id = %s returning 1", [step, w.sid])


def test_l6_a_job_id_save_on_a_stored_key_is_taken_while_the_chat_moved_the_plan(w):
    job, asset = str(uuid.uuid4()), str(uuid.uuid4())
    intent = [sheet(views=[view("front", "making", key=key(1)), view("side"), view("back")])]
    put_sheets(w.su, w.sid, intent)
    for step in ("asking", "proposing"):
        _step(w, step)
        done = [sheet(views=[view("front", "making", key=key(1), job_id=job), view("side"), view("back")])]
        assert as_(w.su, w.alice, SAVE, [w.sid, j(done), j(intent), None]).ok, step
        assert _views(w.su, w.sid)["front"]["job_id"] == job
    pic = [sheet(views=[view("front", "making", key=key(1), job_id=job, asset_id=asset), view("side"), view("back")])]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(pic), j(intent), None]).ok
    assert stored(w.su, w.sid)["ref_sheets"] == pic


def test_l6_anything_else_off_ready_is_still_plan_not_ready_and_writes_nothing(w):
    job = str(uuid.uuid4())
    intent = [sheet(views=[view("front", "making", key=key(1)), view("side"), view("back")])]
    put_sheets(w.su, w.sid, intent)
    _step(w, "proposing")
    tries = [
        # a job id on a view with no stored key
        [sheet(views=[view("front", "making", key=key(1)), view("side", job_id=job), view("back")])],
        # the status changed too
        [sheet(views=[view("front", "ready", key=key(1), job_id=job), view("side"), view("back")])],
        # a different key
        [sheet(views=[view("front", "making", key=key(2), job_id=job), view("side"), view("back")])],
        # a revert (key dropped)
        [sheet(views=[view("front"), view("side"), view("back")])],
        # a new sheet
        [*intent, sheet("c2")],
        # an approval
        [sheet(views=[view("front", "approved", key=key(1)), view("side"), view("back")])],
    ]
    for t in tries:
        assert refused(w.su, w.alice, SAVE, [w.sid, j(t), j(intent), None]) == "plan_not_ready", t
    assert refused(w.su, w.alice, SAVE, [w.sid, None, None, j({"film_id": str(uuid.uuid4()), "scenes": []})]) == "plan_not_ready"
    # A job id that replaces another one is not an addition.
    put_sheets(w.su, w.sid, [sheet(views=[view("front", "making", key=key(1), job_id=job), view("side"), view("back")])])
    other = [sheet(views=[view("front", "making", key=key(1), job_id=str(uuid.uuid4())), view("side"), view("back")])]
    assert refused(w.su, w.alice, SAVE, [w.sid, j(other), j(intent), None]) == "plan_not_ready"
    assert stored(w.su, w.sid)["ref_sheets"][0]["views"][0]["job_id"] == job
    _step(w, "created")
    done = [sheet(views=[view("front", "making", key=key(1), job_id=job), view("side"), view("back")])]
    assert refused(w.su, w.alice, SAVE, [w.sid, j(done), j(intent), None]) == "session_closed"


def test_brk2_01_control_an_unchanged_view_never_overwrites_a_stored_picture(w):
    """The other half of the rule holds: a view the caller did NOT change (equal to its base) never replaces a further state."""
    asset = str(uuid.uuid4())
    put_sheets(w.su, w.sid, [sheet(views=[view("front", "ready", asset_id=asset, job_id=str(uuid.uuid4())), view("side"), view("back")])])
    stale = [sheet()]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(stale), j(stale), None]).ok
    assert _views(w.su, w.sid)["front"]["asset_id"] == asset


# ── BRK2-02: the stale-sheet drop never takes a paid sheet, on either trigger (count or bytes) ─────────────────────────────────

def test_brk2_02_the_bytes_trigger_of_the_drop_keeps_a_paid_stale_sheet_and_refuses_by_name(w):
    """Under 40 keys, but stored + sent over 196608 bytes: the drop runs on the BYTES condition. The unpaid stale sheets go, the
    paid one stays; if the merge still does not fit it is sheets_too_large and the row is left exactly as it was."""
    big = "x" * 3900
    paid_old = sheet("old_paid", views=[view("front", "approved", asset_id=str(uuid.uuid4()), prompt=big),
                                        view("side", prompt=big), view("back", prompt=big)])
    stale = [sheet(f"old{i}", views=[view(n, prompt=big) for n in ("front", "side", "back")]) for i in range(5)]
    before = [paid_old, *stale]
    put_sheets(w.su, w.sid, before)
    # 16 new sheets of ~11.8 KB: about 189 KB sent, 71 KB stored, 22 keys.
    new = [sheet(f"new{i}", views=[view(n, prompt=big) for n in ("front", "side", "back")]) for i in range(16)]
    assert len(json.dumps(new)) < 196608
    code = refused(w.su, w.alice, SAVE, [w.sid, j(new), j(new), None])
    assert code == "sheets_too_large", code
    assert stored(w.su, w.sid)["ref_sheets"] == before
    # With room for the paid one, the unpaid stale ones are dropped and the paid one kept, first.
    fits = new[:12]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(fits), j(fits), None]).ok
    ids = [s["character_id"] for s in stored(w.su, w.sid)["ref_sheets"]]
    assert ids == ["old_paid", *[f"new{i}" for i in range(12)]], ids


def test_brk2_02_a_paid_stale_sheet_whose_only_hold_is_a_failed_jobs_id_is_kept(w):
    """A failed view keeps the failed job's id (currentSheets: withId, status failed): it is not a picture, but it is a job, and the
    drop must not decide for the person that it does not matter."""
    put_sheets(w.su, w.sid, [sheet("old", views=[view("front", "failed", attempt=1, error="nsfw", job_id=str(uuid.uuid4()))]),
                             *[sheet(f"s{i}") for i in range(30)]])
    new = [sheet(f"n{i}") for i in range(20)]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(new), j(new), None]).ok
    ids = [s["character_id"] for s in stored(w.su, w.sid)["ref_sheets"]]
    assert ids[0] == "old" and len(ids) == 21


def test_brk2_02_a_phase_one_intent_racing_a_new_plans_save_never_loses_the_key(conn, sc):
    """Tab A saves its intent on an OLD plan's sheet (making + key: the key is what finds the paid job later); tab B saves a new
    plan of 40 sheets, which triggers the drop. Both orders: whichever lands second is refused by name or keeps the key; the key
    is never dropped and nothing is cut."""
    for first in ("intent", "plan"):
        old = [sheet(f"a{i}") for i in range(20)]
        race = Committed(conn, sc, old)
        try:
            intent = [sheet("a0", views=[view("front", "making", key=key(7)), view("side"), view("back")])]
            plan = [sheet(f"b{i}") for i in range(40)]
            s_intent = (SAVE, [race.sid, j(intent), j([sheet("a0")]), None])
            s_plan = (SAVE, [race.sid, j(plan), j(plan), None])
            a, b = (s_intent, s_plan) if first == "intent" else (s_plan, s_intent)
            errors = _race(conn, a[0], a[1], b[0], b[1], race.alice)
            got = race.brief()["ref_sheets"]
            assert len(got) <= 40
            keys = [v.get("key") for s in got for v in s["views"]]
            if first == "intent":
                # The key is stored first; the new plan then cannot fit beside it: refused by name, the key kept.
                assert len(errors) == 1 and "too_many_sheets" in str(errors[0]), errors
                assert key(7) in keys
            else:
                # The old plan is dropped first; the intent then makes room by dropping the new plan's UNPAID sheets (prompts only,
                # rebuilt from the BRIEF by planSheets): the key is stored, nothing paid existed to lose.
                assert not errors, errors
                assert key(7) in keys
        finally:
            race.purge()


# ── BRK2-03: stored duplicates, last wins, a paid one never dropped ─────────────────────────────────────────────────────────────

def test_brk2_03_a_paid_later_duplicate_wins_and_keeps_its_picture(w):
    asset = str(uuid.uuid4())
    put_sheets(w.su, w.sid, [sheet("c1"), sheet("c2"), sheet("c1", views=[view("front", "ready", asset_id=asset)])])
    assert as_(w.su, w.alice, SAVE, [w.sid, j([sheet("c3")]), j([]), None]).ok
    s = stored(w.su, w.sid)["ref_sheets"]
    assert [x["character_id"] for x in s] == ["c1", "c2", "c3"]
    assert s[0]["views"][0]["asset_id"] == asset


def test_brk2_03_three_duplicates_with_the_middle_one_paid_are_refused_and_left_alone(w):
    held = [sheet("c1"), paid("c1"), sheet("c1")]
    put_sheets(w.su, w.sid, held)
    assert refused(w.su, w.alice, SAVE, [w.sid, j([sheet("c3")]), j([]), None]) == "invalid_stored_sheets"
    assert stored(w.su, w.sid)["ref_sheets"] == held


def test_brk2_03_a_duplicate_view_inside_one_stored_sheet_cannot_hide_a_paid_view(w):
    """Inside one sheet the repair keeps the FIRST view of a name. A first view that is unpaid and a second that holds a picture:
    the count of holds drops, so the write is refused, never the picture silently dropped."""
    asset = str(uuid.uuid4())
    bad = sheet("c1", views=[view("front"), view("front", "ready", asset_id=asset)])
    put_sheets(w.su, w.sid, [bad])
    assert refused(w.su, w.alice, SAVE, [w.sid, j([sheet("c2")]), j([]), None]) == "invalid_stored_sheets"
    assert stored(w.su, w.sid)["ref_sheets"] == [bad]


def test_brk2_03_a_hold_spelled_inside_a_prompt_counts_for_nothing(w):
    """The holds count reads the jsonb text: a prompt that spells a hold cannot make an unpaid stale sheet look paid (and so never
    keep the conversation over its cap), nor make a paid one look unpaid."""
    spoof = '"status": "approved", "asset_id": "%s", "key": "%s"' % (uuid.uuid4(), key(1))
    put_sheets(w.su, w.sid, [sheet(f"a{i}", views=[view("front", prompt=spoof)]) for i in range(30)])
    new = [sheet(f"b{i}") for i in range(40)]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(new), j(new), None]).ok
    assert [s["character_id"] for s in stored(w.su, w.sid)["ref_sheets"]] == [f"b{i}" for i in range(40)]


# ── BRK2-04: the caps cannot be passed, on what is sent, what is stored, or both ───────────────────────────────────────────────

def test_brk2_04_a_legacy_list_over_forty_cannot_be_grown_and_unpaid_extras_are_dropped(w):
    """A list written through 0199 before 0276 can hold more than 40 sheets (0276's apply counts bytes, not sheets). A save of the
    current 40 drops the unpaid extras; the stored list never grows past 40."""
    put_sheets(w.su, w.sid, [sheet(f"old{i}") for i in range(45)])
    new = [sheet(f"b{i}") for i in range(40)]
    assert as_(w.su, w.alice, SAVE, [w.sid, j(new), j(new), None]).ok
    assert len(stored(w.su, w.sid)["ref_sheets"]) == 40
    # One more key: the unpaid unsent ones make room (never 41 stored).
    assert as_(w.su, w.alice, SAVE, [w.sid, j([sheet("b40")]), j([]), None]).ok
    assert len(stored(w.su, w.sid)["ref_sheets"]) <= 40
    # 40 paid ones cannot be pushed out: the 41st is refused by name.
    put_sheets(w.su, w.sid, [paid(f"p{i}") for i in range(40)])
    assert refused(w.su, w.alice, SAVE, [w.sid, j([sheet("b41")]), j([]), None]) == "too_many_sheets"
    assert len(stored(w.su, w.sid)["ref_sheets"]) == 40


def test_brk2_04_multibyte_prompts_are_measured_in_bytes_not_characters(w):
    """4000 characters of 4-byte UTF-8 per view: 40 sheets of that are ~1.9 MB. Refused by name on what is sent, never stored."""
    p = "\U0001F3AC" * 4000
    heavy = [sheet(f"c{i}", views=[view(n, prompt=p) for n in ("front", "side", "back")]) for i in range(2)]
    assert len(json.dumps(heavy, ensure_ascii=False).encode()) > 96000
    many = [sheet(f"c{i}", views=[view(n, prompt=p) for n in ("front", "side", "back")]) for i in range(5)]
    assert refused(w.su, w.alice, SAVE, [w.sid, json.dumps(many, ensure_ascii=False), j([]), None]) == "sheets_too_large"
    # Split across calls: each fits alone, the merge does not, refused by name and the row stays under its budget.
    assert as_(w.su, w.alice, SAVE, [w.sid, json.dumps(heavy, ensure_ascii=False), j([]), None]).ok
    more = [sheet(f"d{i}", views=[view(n, prompt=p) for n in ("front", "side", "back")]) for i in range(2)]
    # Pay for the first two so the drop cannot make room by removing them.
    put_sheets(w.su, w.sid, [sheet(f"c{i}", views=[view("front", "ready", prompt=p, asset_id=str(uuid.uuid4())),
                                                    view("side", prompt=p), view("back", prompt=p)]) for i in range(2)])
    first = stored(w.su, w.sid)["ref_sheets"]
    code = refused(w.su, w.alice, SAVE, [w.sid, json.dumps(more, ensure_ascii=False), j([]), None])
    assert code in (None, "sheets_too_large"), code
    become(w.su, None)
    assert w.su.value("select octet_length((brief -> 'ref_sheets')::text) <= 196608 from public.ai_chat_sessions where id = %s",
                      [w.sid])
    if code:
        assert stored(w.su, w.sid)["ref_sheets"] == first


def test_brk2_04_a_whole_brief_writer_cannot_smuggle_sheets_past_the_writer(w):
    """save_brief and finish_turn carrying 60 forged sheets (approved, foreign asset ids) on a row that has none: the trigger
    strips them, the row stays without ref_sheets, and the writer's shape rules are never skipped."""
    become(w.su, None)
    w.su.conn.execute("select set_config('nightshift.ai_chat_sheets', %s, true)", [str(w.sid)])
    w.su.rows("update public.ai_chat_sessions set brief = brief - 'ref_sheets' - 'film_link' where id = %s returning 1", [w.sid])
    w.su.conn.execute("select set_config('nightshift.ai_chat_sheets', '', true)")
    forged = [sheet(f"f{i}", views=[view("front", "approved", asset_id=str(uuid.uuid4()))]) for i in range(60)]
    link = {"film_id": str(uuid.uuid4()), "scenes": []}
    assert as_(w.su, w.alice, BRIEF, [w.sid, json.dumps({**BASE_BRIEF, "ref_sheets": forged, "film_link": link})]).ok
    b = stored(w.su, w.sid)
    assert "ref_sheets" not in b and "film_link" not in b
    become(w.su, None)
    call = _new_call(w.su, w.org, w.alice.uid, w.sid)
    assert as_(w.su, w.alice, FINISH, [call, "ok", 1, 1, json.dumps({**BASE_BRIEF, "ref_sheets": forged, "film_link": link})]).ok
    b = stored(w.su, w.sid)
    assert "ref_sheets" not in b and "film_link" not in b


# ── BRK2-05: another person's or another workspace's conversation, film or sheets ──────────────────────────────────────────────

def test_brk2_05_a_member_of_two_workspaces_cannot_link_the_other_workspaces_film(w, sc):
    """Alice made an editor of Bob's workspace too: she can see Bob's film there, but her conversation is in her own workspace, and
    a link names only that workspace's films and scenes (never another tenant's ids, even one she may read)."""
    from sec_films_0166 import FILM
    become(w.su, None)
    bob_org = sc.bob.org
    w.su.rows("insert into public.org_members (org_id, user_id, email, role) values (%s, %s, %s, 'editor') "
              "on conflict do nothing returning 1", [bob_org, w.alice.uid, w.alice.email])
    other = w.su.rows("select f.id, s.id from public.films f join public.film_scenes s on s.film_id = f.id "
                      "where f.org_id = %s limit 1", [bob_org])
    if other:
        film, scene = str(other[0][0]), str(other[0][1])
    else:
        film, scene = FILM["b"] if "b" in FILM else str(uuid.uuid4()), str(uuid.uuid4())
    link = {"film_id": film, "scenes": [{"brief": "s1", "film": scene}]}
    assert refused(w.su, w.alice, SAVE, [w.sid, None, None, j(link)]) == "invalid_film_link"
    # Her own film with Bob's scene in it is refused too.
    mine = {"film_id": FILM["a"], "scenes": [{"brief": "s1", "film": scene}]}
    assert refused(w.su, w.alice, SAVE, [w.sid, None, None, j(mine)]) == "invalid_film_link"
    assert "film_link" not in stored(w.su, w.sid)


def test_brk2_05_an_editor_colleague_cannot_write_or_read_my_sheets_through_the_writer(w):
    mine = [paid()]
    put_sheets(w.su, w.sid, mine)
    for who in (w.colleague, w.bob, w.viewer):
        assert refused(w.su, who, SAVE, [w.sid, j([sheet("x")]), j([]), None]) == "session_not_found"
        out = as_(w.su, who, "select brief -> 'ref_sheets' from public.ai_chat_sessions where id = %s", [w.sid])
        assert out.ok and out.rows == [], (who.name, out)
    assert stored(w.su, w.sid)["ref_sheets"] == mine


@pytest.mark.parametrize("fn,args", [("ai_chat_sessions_keep_sheets", ""), ("ai_chat_sheet_holds", "'{}'::jsonb"),
                                     ("ai_chat_sheet_repair", "'{}'::jsonb")])
def test_brk2_05_the_internal_functions_are_closed_to_every_api_role(w, fn, args):
    for who in (w.alice, sec_db.ANON, sec_db.SERVICE):
        out = as_(w.su, who, f"select public.{fn}({args})")
        assert not out.ok and out.sqlstate in ("42501", "0A000"), (fn, who.name, out)


# ── BRK2-06: brief_too_large never makes a paid turn free, and an unpaid one never becomes cheaper (0275's forgiveness) ────────

def _0275_sql() -> str | None:
    p = sec_db.MIGRATIONS / "0275_ai_chat_failure_forgiveness.sql"
    if p.exists():
        return None   # already in the lab build
    env = os.environ.get("BREACH_0275_SQL")
    return Path(env).read_text(encoding="utf-8") if env and Path(env).exists() else ""


def test_brk2_06_a_brief_too_large_call_is_charged_under_0275s_forgiveness(conn, sc):
    """0275 (pending, branch nsai-s1-brain-m1) forgives a zero-output vendor_error and a pending call older than 600 s. A paid turn
    that 0276 ends as brief_too_large (by name, or arriving as 'ok' over the limit, tokens unknown) must stay charged, and the
    finish must never leave the call pending (which 0275 would forgive after 600 s)."""
    text = _0275_sql()
    if text == "":
        pytest.skip("0275 is not on this branch; set BREACH_0275_SQL to its file to measure the interplay")
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        if text:
            c.execute(text)
        assert c.execute("select to_regprocedure('public.ai_chat_call_charged(text, integer, timestamptz)') is not null").fetchone()[0]
        sid = sc.alice.ai_chat_session
        c.execute("select set_config('nightshift.ai_chat_sheets', %s, true)", [sid])
        c.execute("update public.ai_chat_sessions set step = 'ready', brief = %s::jsonb where id = %s",
                  [json.dumps({**BASE_BRIEF, "ref_sheets": [paid()]}), sid])
        c.execute("select set_config('nightshift.ai_chat_sheets', '', true)")
        used0 = c.execute("select public.ai_chat_used(%s)", [sc.alice.org]).fetchone()[0]
        calls = []
        for outcome, toks, brief in (("brief_too_large", (None, None), None),
                                     ("brief_too_large", (0, 0), None),
                                     ("ok", (None, None), {**BASE_BRIEF, "notes": "n" * 263000})):
            # Created 700 s ago: had the finish left it pending, 0275 would already forgive it.
            call = c.execute("insert into public.ai_chat_calls (org_id, user_id, session_id, model, outcome, created_at) "
                             "values (%s, %s, %s, 'anthropic-claude-sonnet-5-5', 'pending', now() - interval '700 seconds') "
                             "returning id", [sc.alice.org, sc.alice.actor.uid, sid]).fetchone()[0]
            _as_alice(c, sc.alice.actor)
            c.execute(FINISH, [call, outcome, toks[0], toks[1], json.dumps(brief) if brief else None])
            c.execute("reset role")
            calls.append(call)
        rows = c.execute("select outcome, public.ai_chat_call_charged(outcome, tokens_out, created_at) from public.ai_chat_calls "
                         "where id = any(%s)", [calls]).fetchall()
        assert rows and all(r == ("brief_too_large", True) for r in rows), rows
        assert c.execute("select public.ai_chat_used(%s)", [sc.alice.org]).fetchone()[0] == used0 + 3
        # The paid picture of the sheet is untouched by all of it.
        assert c.execute("select jsonb_array_length(brief -> 'ref_sheets') from public.ai_chat_sessions where id = %s",
                         [sid]).fetchone()[0] == 1
        c.rollback()


def test_brk2_06_brief_too_large_cannot_end_a_call_that_is_already_finished_or_forgiven(w):
    """A finished call (any outcome, forgiven ones included) cannot be relabelled by naming brief_too_large: the call's own pending
    test comes first."""
    for done in ("refused", "not_sent", "vendor_error", "ok"):
        become(w.su, None)
        call = w.su.value("insert into public.ai_chat_calls (org_id, user_id, session_id, model, outcome, finished_at) "
                          "values (%s, %s, %s, 'anthropic-claude-sonnet-5-5', %s, now()) returning id",
                          [w.org, w.alice.uid, w.sid, done])
        assert refused(w.su, w.alice, FINISH, [call, "brief_too_large", 1, 1, None]) == "call_not_found"
        become(w.su, None)
        assert w.su.value("select outcome from public.ai_chat_calls where id = %s", [call]) == done


# ── BRK2-07: the flag cannot be reached through PostgREST or any role's defaults ──────────────────────────────────────────────

def test_brk2_07_no_role_or_database_default_sets_the_flag(conn):
    """PostgREST cannot run SET; the other way a setting arrives in a request is a role's or the database's own default
    (ALTER ROLE authenticated SET ...). None names the flag."""
    rows = conn.execute("select coalesce(r.rolname, '*'), cfg from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole, "
                        "unnest(s.setconfig) cfg where cfg ilike 'nightshift.ai_chat_sheets%%'").fetchall()
    assert rows == []


def test_brk2_07_jwt_claims_carrying_the_flag_name_do_not_open_the_row(w):
    """A forged claim named like the flag, with the row's id: PostgREST only ever writes request.jwt.claims (one JSON value), and the
    trigger reads nightshift.ai_chat_sheets, so the whole-BRIEF write is still overruled."""
    put_sheets(w.su, w.sid, [paid()])
    w.su.conn.execute("select set_config('request.jwt.claims', %s, true)",
                      [json.dumps({**w.alice.claims(), "nightshift.ai_chat_sheets": str(w.sid)})])
    w.su.conn.execute("select set_config('request.jwt.claim.nightshift.ai_chat_sheets', %s, true)", [str(w.sid)])
    w.su.conn.execute("set local role authenticated")
    out = w.su.run(BRIEF, [w.sid, json.dumps({**BASE_BRIEF, "ref_sheets": []})])
    become(w.su, None)
    assert out.ok, out
    assert len(stored(w.su, w.sid)["ref_sheets"]) == 1


# ── BRK2-08: rollback and replay ───────────────────────────────────────────────────────────────────────────────────────────────

def test_l4_the_rollback_refuses_a_finish_turn_it_does_not_know_and_drops_nothing(conn):
    """Lens L4: a later migration that replaced ai_chat_finish_turn again must not be silently put back to 0199's."""
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        src = c.execute("select pg_get_functiondef('public.ai_chat_finish_turn(uuid, text, integer, integer, text, jsonb, jsonb, "
                        "text, jsonb, jsonb)'::regprocedure)").fetchone()[0]
        c.execute(src.replace("begin", "begin -- a later file", 1))
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(_rollback_body())
        assert "unknown body" in str(e.value)
        c.execute("rollback to savepoint s")
        assert sec_db.has_0276(c)
        c.rollback()


def test_brk2_08_the_rollback_runs_twice_and_0276_then_applies_twice(conn):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        c.execute(_rollback_body())
        c.execute(_rollback_body())
        assert not sec_db.has_0276(c)
        c.execute(MIGRATION.read_text(encoding="utf-8"))
        c.execute(MIGRATION.read_text(encoding="utf-8"))
        assert sec_db.has_0276(c)
        c.rollback()


def test_brk2_08_a_kept_split_check_then_a_second_rollback_once_the_row_fits_restores_0199s(conn, sc):
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        sid = sc.alice.ai_chat_session
        full = [sheet(f"c{i}", views=[view(n, prompt="p" * 1450) for n in ("front", "side", "back")]) for i in range(40)]
        c.execute("select set_config('nightshift.ai_chat_sheets', %s, true)", [sid])
        c.execute("update public.ai_chat_sessions set step = 'ready', brief = %s::jsonb where id = %s",
                  [json.dumps({**BASE_BRIEF, "notes": "n" * 100000, "ref_sheets": full}), sid])
        c.execute("select set_config('nightshift.ai_chat_sheets', '', true)")
        c.execute(_rollback_body())
        names = {r[0] for r in c.execute("select conname from pg_constraint where conrelid = 'public.ai_chat_sessions'::regclass "
                                          "and conname like 'ai_chat_sessions_brief%%'").fetchall()}
        assert names == {"ai_chat_sessions_brief_0276"}
        # Under the kept split CHECK, with 0199's functions back: the CHECK still holds sheets to 196608 bytes.
        too_big = [sheet(f"c{i}", views=[view(n, prompt="p" * 3990) for n in ("front", "side", "back")]) for i in range(40)]
        with pytest.raises(psycopg.errors.CheckViolation):
            c.execute("savepoint s")
            c.execute("update public.ai_chat_sessions set brief = jsonb_set(brief, '{ref_sheets}', %s::jsonb) where id = %s",
                      [json.dumps(too_big), sid])
        c.execute("rollback to savepoint s")
        c.execute("update public.ai_chat_sessions set brief = brief - 'notes' where id = %s", [sid])
        c.execute(_rollback_body())
        defn = c.execute("select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.ai_chat_sessions'::regclass "
                         "and conname = 'ai_chat_sessions_brief_check'").fetchone()
        assert defn and defn[0] == "CHECK (((jsonb_typeof(brief) = 'object'::text) AND (octet_length((brief)::text) <= 262144)))"
        assert c.execute("select count(*) from pg_constraint where conname = 'ai_chat_sessions_brief_0276'").fetchone()[0] == 0
        c.rollback()


def test_brk2_08_in_the_0199_rerun_window_a_too_large_turn_is_still_ended_paid(conn, sc):
    """Re-running 0199 after 0276 puts 0199's finish_turn back under 0276's trigger until 0276 is applied again. In that window the
    route's brief_too_large is refused (unknown outcome) and its fallback is output_too_long: the call must end paid, never stay
    pending (0275 would forgive it after 600 s)."""
    with psycopg.connect(st._dsn(conn), autocommit=False) as c:
        c.execute((sec_db.MIGRATIONS / "0199_studio_ai_chat.sql").read_text(encoding="utf-8"))
        sid = sc.alice.ai_chat_session
        call = c.execute("insert into public.ai_chat_calls (org_id, user_id, session_id, model, outcome) "
                         "values (%s, %s, %s, 'anthropic-claude-sonnet-5-5', 'pending') returning id",
                         [sc.alice.org, sc.alice.actor.uid, sid]).fetchone()[0]
        _as_alice(c, sc.alice.actor)
        c.execute("savepoint s")
        with pytest.raises(psycopg.Error) as e:
            c.execute(FINISH, [call, "brief_too_large", 5, 6, None])
        assert "invalid_params" in str(e.value)
        c.execute("rollback to savepoint s")
        c.execute(FINISH, [call, "output_too_long", 5, 6, None])
        c.execute("reset role")
        assert c.execute("select outcome from public.ai_chat_calls where id = %s", [call]).fetchone()[0] == "output_too_long"
        c.rollback()
