"""PR #1008 (resume paused films / retry assembly from the browser), attacked in a real database.

The PR's web route (command-center/lib/server/film-recovery.ts, recoveryRegion) states the rule: "a film with a country-listed model
must not place a new hold via general recovery" until 0244 carries a signed country into the worker's generation calls. The rule
lives only in the Next route. start_film_resume is granted to `authenticated`, so the same owner or admin calls it through PostgREST
with the anon key and their own session and the route never runs.

What breaks: credits are held (and a run slot taken) for a segment whose generation takes 0208/0230's creative_jobs_geo_gate will
refuse (no geo claim on a worker's take: 0230 creative_jobs_geo_gate, "a Film Studio take: refused"). No vendor call is made, so the harm is the caller's own money locked until the segment
settles; severity low. Pinned xfail(strict) as BR-0215-02 until the database itself refuses the resume (a migration, owner-numbered).

Runs in the money lab's scratch database (test_sec_films_money's fixtures), as the 0215 lab does.
"""

from __future__ import annotations

import json
from decimal import Decimal

import pytest

from test_sec_films_money import Db, a, b, db, err, no_live_segment, one_hour, refused  # noqa: F401 — the money lab, as it is
from test_sec_film_resume_0215 import paused, rquote, resume


def _country_list(db, model):
    """The clip model becomes country-listed after the film paused (the paid first segment made its takes before)."""
    db.su("update public.model_registry set spec = spec || %s::jsonb where id = %s",
          [json.dumps({"blocked_countries": ["KP"], "available_countries": ["US", "UZ"]}), model])


@pytest.mark.xfail(strict=True, reason="BR-0215-02 open (low): the country rule for a resume lives only in the web route")
def test_breach_hole_a_country_listed_film_is_resumed_with_a_new_hold_straight_through_postgrest(db, a):
    fid, _seg = paused(db, a)
    _country_list(db, "vid-clip")
    try:
        q = rquote(db, a.admin, fid)
        assert q["startable"] is True and q["rerun"] is False, q   # a general resume: scene 2's clip is made again
        held_before = len(db.holds(a.org))
        # No route, no geo claim: the session's own call, as a browser with the anon key can make it.
        out = None
        try:
            out = resume(db, a.admin, fid, q["quote_id"])
        except Exception as exc:  # noqa: BLE001 — a database refusal is the fix
            out = {"ok": False, "raised": str(exc)}
        new_holds = len(db.holds(a.org)) - held_before
        assert out.get("ok") is not True and new_holds == 0, (
            f"start_film_resume placed a new hold ({Decimal(str(out.get('confirmed_credits')))} credits, {new_holds} hold) on a "
            "film whose clip model is country-listed, which the PR's route says must never happen; the rule is only in the route")
    finally:
        db.su("update public.model_registry set spec = spec - 'blocked_countries' - 'available_countries' where id = 'vid-clip'")

