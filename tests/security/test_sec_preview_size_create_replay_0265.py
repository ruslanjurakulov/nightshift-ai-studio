"""The operator's by-size preview, from the quote to the job and back again (migration 0265): what the quote named is what the job
carries, a replay never prices twice, and a figure that moves between the quote and the press is refused, never charged.

test_sec_preview_price_by_image_size_0265.py pins the quote's figure for each size. These pin the steps after it on a real Postgres:

* the shipped Google rows' own per-size figures (read from the registry file) go quote -> create_creative_job for every listed size:
  the job's params.image_size, credit_unit and quoted_credits are exactly the quote's (the worker sends params.image_size, so this is
  the database half of "the size billed is the size sent"; tests/test_by_size_job_reaches_vendor_at_its_size.py is the worker half);
* the same idempotency key pressed twice is one job (replay), even after the figure changed in between; the same key for another
  size is an idempotency_conflict, never the first size's job;
* a figure raised between the quote and the press is price_changed (NS409) at the confirmed ceiling, with no job; a credit_prices row
  for the size that appears in between wins and is held to the same ceiling; a figure lowered is created at the lower price;
* with 0265 taken off, every one of these creates is refused `unpriced` (the failing-before half).

Every row is made inside a rolled-back transaction. Lab figures are lab figures, not a vendor's.
"""

from __future__ import annotations

import json

import sec_db
from sec_scenario import DEFAULT_ORG
from test_sec_operator_preview import _become
from test_sec_preview_price_by_image_size_0265 import SIZED, _call, _make, _ok, _quote, _unit

PRICING = {"unit": "image", "provider_usd_per_unit": 0.55, "variants": {"by": "image_size", "prices": {"1K": 0.37, "2K": 0.81}}}


def _create(conn, who, org, mid, params, maxc, key=None):
    return _call(conn, who, "select public.create_creative_job(%s, 't2i', %s, %s::jsonb, 'exact', %s, %s::numeric)",
                 [org, mid, json.dumps(params), key, maxc])


def _job(conn, jid):
    return conn.execute("select params ->> 'image_size', credit_unit, quoted_credits, credit_ref, requested_model "
                        "from public.creative_jobs where id = %s", [jid]).fetchone()


def _jobs(conn, mid):
    return conn.execute("select count(*) from public.creative_jobs where requested_model = %s", [mid]).fetchone()[0]


def _set_figure(conn, size, usd, mid=SIZED):
    conn.execute("update public.model_registry set spec = jsonb_set(spec, array['pricing', 'variants', 'prices', %s], %s::jsonb) "
                 "where id = %s", [size, json.dumps(usd), mid])


def _p(size):
    return {"prompt": "a lighthouse at dawn", "aspect_ratio": "1:1", "image_size": size}


# ── the shipped figures, quote -> job ─────────────────────────────────────────────────────────────────────────────

def test_each_shipped_size_figure_goes_from_the_quote_into_the_job_unchanged(conn, sc):
    from modules import model_registry as reg

    entries = reg.load()
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        for mid in ("gemini-3-pro-image", "gemini-nano-banana-2.1"):
            e = entries[mid]
            lab = f"lab-{mid.replace('.', '-')}"
            # The shipped row's pricing and sizes, on a lab row with no country list and no 18+ flag: those gates are 0208's, 0230's and
            # 0192's (pinned in their own labs), and here they would only stand between the quote and the create being measured.
            _make(conn, lab, pricing=e.raw["pricing"], sizes=e.image_sizes)
            for s in e.image_sizes:
                q = _ok(conn, sc, lab, _p(s))
                assert q["image_size"] == s and round(float(q["credits_per_unit"]), 6) == round(e.raw["pricing"]["variants"]["prices"][s] * 100, 6), q
                got = _create(conn, sc.operator, DEFAULT_ORG, lab, _p(s), q["credits"])
                assert got[0] == "ok", (mid, s, got)
                size, unit, quoted, ref, model = _job(conn, got[1]["job"]["id"])
                # What the job carries is what was priced: the size the worker sends, the size's unit, the quote's credits, no hold.
                assert (size, unit, float(quoted), ref, model) == (s, q["unit"], float(q["credits"]), None, lab), (mid, s)
                assert unit.endswith("_" + s.lower()), unit
            assert _jobs(conn, lab) == len(e.image_sizes)


# ── a replay is one job ───────────────────────────────────────────────────────────────────────────────────────────

def test_the_same_key_pressed_twice_is_one_job_even_after_the_figure_moved(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("2K"))
        first = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("2K"), q["credits"], key="probe-0265-replay")
        assert first[0] == "ok" and first[1]["replay"] is False, first
        tx = conn.execute("select count(*) from public.credit_transactions").fetchone()[0]
        _set_figure(conn, "2K", 0.99)                       # the figure moves after the press: the replay answers the job made
        again = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("2K"), q["credits"], key="probe-0265-replay")
        assert again[0] == "ok" and again[1]["replay"] is True, again
        assert again[1]["job"]["id"] == first[1]["job"]["id"]
        assert _jobs(conn, SIZED) == 1
        assert float(_job(conn, first[1]["job"]["id"])[2]) == float(q["credits"]), "the job keeps the price it was made at"
        assert conn.execute("select count(*) from public.credit_transactions").fetchone()[0] == tx


def test_the_same_key_for_another_size_is_a_conflict_never_the_first_sizes_job(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("1K"))
        assert _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("1K"), q["credits"], key="probe-0265-conflict")[0] == "ok"
        got = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("2K"), 10 ** 6, key="probe-0265-conflict")
        assert got[:2] == ("NS409", "idempotency_conflict"), got
        assert _jobs(conn, SIZED) == 1


# ── a figure that moves between the quote and the press ───────────────────────────────────────────────────────────

def test_a_figure_raised_after_the_quote_is_price_changed_and_makes_no_job(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("1K"))
        _set_figure(conn, "1K", 0.50)
        got = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("1K"), q["credits"])
        assert got[:2] == ("NS409", "price_changed"), got
        assert "confirmed=" in (got[2] or ""), got
        assert _jobs(conn, SIZED) == 0
        # The other size's figure is untouched and still made at its own quote.
        q2 = _ok(conn, sc, SIZED, _p("2K"))
        assert _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("2K"), q2["credits"])[0] == "ok"


def test_a_credit_price_for_the_size_appearing_after_the_quote_is_held_to_the_confirmed_ceiling(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("1K"))
        conn.execute("insert into public.credit_prices (unit, credits_per_unit, margin) values (%s, %s, 0)",
                     [_unit(SIZED) + "_1k", float(q["credits"]) + 10])
        got = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("1K"), q["credits"])
        assert got[:2] == ("NS409", "price_changed"), got
        assert _jobs(conn, SIZED) == 0


def test_a_figure_lowered_after_the_quote_is_made_at_the_lower_price_never_the_confirmed_one(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("2K"))
        _set_figure(conn, "2K", 0.40)
        now = _ok(conn, sc, SIZED, _p("2K"))
        assert float(now["credits"]) < float(q["credits"])
        got = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("2K"), q["credits"])
        assert got[0] == "ok", got
        assert float(_job(conn, got[1]["job"]["id"])[2]) == float(now["credits"])


def test_a_figure_removed_after_the_quote_is_unpriced_at_the_press(conn, sc):
    # The size's figure taken out of the registry copy between the quote and the press: no other size's figure, no flat one.
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        q = _ok(conn, sc, SIZED, _p("1K"))
        conn.execute("update public.model_registry set spec = spec #- '{pricing,variants,prices,1K}' where id = %s", [SIZED])
        got = _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p("1K"), q["credits"])
        assert got[:2] == ("NS400", "unpriced"), got
        assert _jobs(conn, SIZED) == 0


# ── before 0265 ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_without_0265_none_of_these_creates_is_made(conn, sc):
    with conn.transaction(force_rollback=True):
        _become(conn, None)
        _make(conn, pricing=PRICING)
        sec_db.take_off_0274(conn)                                      # 0274 (music) sits on 0265's body
        assert sec_db.has_0265(conn)
        sec_db.take_off_0265(conn)
        for s in ("1K", "2K"):
            assert _quote(conn, sc.operator, DEFAULT_ORG, SIZED, _p(s))[:2] == ("NS400", "unpriced")
            assert _create(conn, sc.operator, DEFAULT_ORG, SIZED, _p(s), 10 ** 6)[:2] == ("NS400", "unpriced")
        assert _jobs(conn, SIZED) == 0
