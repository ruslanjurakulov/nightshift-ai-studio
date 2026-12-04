"""Probe: edge cases of the failed-call cost rows (PR #978) that the Breach, Lens and Pixel tests leave open.

What would break, and which test says so:

* a film with no failed call reading differently from before the change (the bot's warn, stop and /health wording, in every
  language): the failed-call words must appear only when there is a failed call;
* a film of failed calls only crossing the stop line said as "USD 0.00 recorded", or not raising the stop at all;
* /health naming the film with the larger KNOWN sum when another film's known plus failed total is higher (the watch judges
  on the latter, so the line it names must be the one it judged);
* a retry that delivered after one failed call, in the same job or as the next take, losing either row or relabelling one;
* a failed call whose quantity is in another unit, garbage, or negative being estimated instead of read as unknown;
* a failed call on a model priced in variants estimated at anything but its dearest variant;
* tools/film_spend.py, for a film of failed calls only, printing a measured figure or exiting non-zero.
"""

from __future__ import annotations

import io
import os
import unittest
from contextlib import redirect_stdout
from decimal import Decimal
from unittest import mock

from modules import creative_worker as cw
from modules.operator_bot import analysis, views
from modules.operator_bot.config import OperatorConfig
from modules.operator_bot.i18n import LANGUAGES
from tests import test_failed_call_costs as tfc
from tests import test_film_orchestrator as tfo
from tests import test_operator_film_spend as tofs
from tests.operator_bot_fakes import make_ops
from tools import film_spend as cli

FILM, FILM2, ORG = tofs.FILM, tofs.FILM2, tofs.ORG
take, job, cost, failed_row, tables_for = tofs.take, tofs.job, tofs.cost, tofs.failed_row, tofs.tables_for
spend_alerts, build, FIGURES = tofs.spend_alerts, tofs.build, tofs.FIGURES

#: Words that only the failed-call copy carries, per language (copy_data/*.py film.spend_failed_calls, _judged_with_failed,
#: _watched_total). None of them may appear in a line about a film that had no failed call.
FAILED_WORDS = {"en": ("failed call",), "ru": ("неудачн",), "uz": ("muvaffaqiyatsiz",)}
#: The wording the alerts had before #978, which a film with no failed call must keep.
OLD_JUDGED = {"en": "{basis}. That is at or above", "ru": "{basis}. Это не ниже", "uz": "{basis}. Bu USD"}
BASIS_EST = {"en": "estimated (registry figure)", "ru": "оценка (цифра из реестра)", "uz": "taxminiy (reyestrdagi narx)"}


def roll(takes, jobs, costs, figures=FIGURES, films=None):
    return analysis.film_spend_rollup(films or {FILM: ORG}, takes, jobs, costs, figures)


class NoFailedCallKeepsTheOldWording(unittest.TestCase):
    def test_a_warn_and_a_stop_with_no_failed_call_read_as_before_in_every_language(self):
        for usd_seconds, sev in (([60, 60], "warn"), ([100, 60], "critical")):
            for lang in LANGUAGES:
                a = spend_alerts(tables_for(usd_seconds), lang=lang)
                self.assertEqual([x.severity for x in a], [sev], (lang, usd_seconds))
                line = a[0].line
                self.assertIn(OLD_JUDGED[lang].format(basis=BASIS_EST[lang]), line)
                for w in FAILED_WORDS[lang]:
                    self.assertNotIn(w, line.lower(), lang)

    def test_the_health_line_with_no_failed_call_has_no_judged_total(self):
        for lang in LANGUAGES:
            _e, _t, ops, _s, _c = build(tables_for([100]))
            line = views.film_spend_line(ops, lang)
            self.assertIn(BASIS_EST[lang] + ";", line, lang)
            for w in FAILED_WORDS[lang]:
                self.assertNotIn(w, line.lower(), lang)

    def test_the_cli_with_no_failed_call_prints_no_judged_line(self):
        f = roll(*[tables_for([100])[k] for k in ("film_takes", "creative_jobs", "creative_job_costs")])[0]
        text = "\n".join(cli.render(f, Decimal(6), Decimal(8)))
        self.assertNotIn("failed call", text)
        self.assertNotIn("Judged against the lines", text)
        self.assertIn("Known vendor cost: USD 5.00, estimated (registry figure)\n", text + "\n")


class FailedCallsOnly(unittest.TestCase):
    def tables(self, seconds=(100, 80)):
        # Two clips that never came: 9.00 USD asked at 0.05 a second, nothing delivered, nothing known.
        t = tables_for([])
        for i, s in enumerate(seconds, 1):
            t["film_takes"].append(take(i, status="superseded"))
            t["creative_jobs"].append(job(i))
            t["creative_job_costs"].append(failed_row(i, "i2v", {"duration_s": s}, "second"))
        return t

    def test_failed_calls_alone_past_the_stop_line_raise_the_stop_and_never_say_a_measured_figure(self):
        for lang in LANGUAGES:
            a = spend_alerts(self.tables(), lang=lang)
            self.assertEqual([(x.key, x.severity) for x in a], [(f"film:spend:{FILM}:8", "critical")], lang)
            line = a[0].line
            self.assertIn("9.00", line)
            self.assertNotIn(tofs.alerts.t(lang, "film.spend_recorded"), line)
        en = spend_alerts(self.tables())[0].line
        self.assertIn("USD 0.00 at its vendors, no dollar figure known yet, plus 2 failed call(s)", en)
        self.assertIn("With its 2 failed call(s) that is up to USD 9.00", en)

    def test_the_cli_for_a_film_of_failed_calls_only_exits_0_and_says_the_judged_total(self):
        t = self.tables()
        t["films"] = [{"id": FILM, "org_id": ORG}]
        _o, sync = make_ops(t)
        lines: list = []
        buf = io.StringIO()
        with mock.patch.dict(os.environ, {"SUPABASE_SERVICE_KEY": tofs.KEY}), redirect_stdout(buf):
            code = cli.main(["--film", FILM], sync=sync, out=lines.append)
        text = "\n".join(lines) + buf.getvalue()
        self.assertEqual(code, 0)
        self.assertIn("Known vendor cost: USD 0.00, no dollar figure known yet; plus 2 failed call(s) kept apart: up to "
                      "USD 9.00 if the vendor bills what was asked, NOT in the known cost", text)
        self.assertIn("Judged against the lines: USD 9.00 (the known cost plus the failed calls)", text)
        self.assertEqual(text.count("1 failed call(s) kept apart"), 2)   # one per take, each said on its own line
        self.assertIn("AT OR ABOVE THE STOP LINE", text)
        self.assertNotIn("recorded", text.replace("not recorded", ""))
        self.assertNotIn(tofs.KEY, text)
        self.assertNotIn(tofs.PROMPT, text)


class TwoFilms(unittest.TestCase):
    def test_health_names_the_film_judged_highest_not_the_one_with_the_larger_known_sum(self):
        # FILM: 5.00 known, nothing failed. FILM2: 1.00 known plus 6.00 failed, judged at 7.00.
        t = tables_for([100], segments=[tofs.seg(), tofs.seg(film=FILM2)])
        t["film_takes"] += [take(1, film=FILM2), take(2, film=FILM2, status="superseded")]
        t["creative_jobs"] += [job(1, film=FILM2), job(2, film=FILM2)]
        t["creative_job_costs"] += [cost(1, film=FILM2, quantity=20),
                                    failed_row(2, "i2v", {"duration_s": 120}, "second", film=FILM2)]
        _e, _t, ops, _s, _c = build(t)
        line = views.film_spend_line(ops, "en")
        self.assertIn(f"the highest is {FILM2[:8]} at USD 1.00", line)
        self.assertIn("(up to USD 7.00 with its failed calls)", line)
        a = spend_alerts(t)
        # Only FILM2 is past a line (7.00 >= 6 warn); FILM's 5.00 is not, and FILM2's failed call never reaches FILM.
        self.assertEqual([(x.key, x.severity) for x in a], [(f"film:spend:{FILM2}:6", "warn")])


class RetryAfterAFailedCall(unittest.TestCase):
    def test_a_failed_and_a_delivered_row_of_the_same_job_are_one_costed_take_with_its_failure_apart(self):
        # A job whose first call failed (abandoned and estimated) and whose resumed call delivered: two rows, one job.
        failed = failed_row(1, "i2v", {"duration_s": 10}, "second")
        delivered = cost(1, quantity=10, usd="0.70")
        f = roll([take(1)], [job(1)], [failed, delivered])[0]
        self.assertEqual((f["usd"], f["basis"], f["unknown"]), (Decimal("0.70"), "recorded", 0))
        self.assertEqual((f["failed_calls"], f["failed_estimate_usd"]), (1, Decimal("0.50")))
        t = f["takes"][0]
        self.assertEqual((t["state"], t["usd"], t["basis"], t["failed_calls"]), ("costed", Decimal("0.70"), "recorded", 1))
        text = "\n".join(cli.render(f, Decimal(6), Decimal(8)))
        self.assertIn("USD 0.70 recorded, plus 1 failed call(s) kept apart: up to USD 0.50", text)

    def test_a_clip_the_vendor_failed_then_its_retry_delivered_rolls_up_as_one_failed_and_one_known_line(self):
        # The orchestrator's own rows, end to end into the watch: attempt 1 failed (10 s asked), attempt 2 delivered.
        h, db, _ = tfc.film(vid_clip=["failed"])
        h.run()
        clips = [t for t in db.takes_ if t["kind"] == "clip"]
        self.assertEqual(sorted((t["attempt"], t["status"]) for t in clips),
                         [(1, "completed"), (1, "superseded"), (2, "completed")])
        takes = [{"id": t["id"], "film_id": tfo.FILM, "kind": t["kind"], "attempt": t["attempt"], "status": t["status"]}
                 for t in db.takes_]
        jobs = [{"id": t["job"], "film_take_id": t["id"], "requested_model": t["model"]} for t in db.takes_ if t["job"]]
        costs = [{"job_id": j, "quantity": u.quantity, "unit": u.unit, "usd_estimate": u.usd, "price_source": u.price_source}
                 for j, u in db.costs]
        self.assertEqual(sum(1 for c in costs if c["price_source"] == cw.FAILED_CALL_PRICE_SOURCE), 1)
        figures = [{"id": "vid-clip", "usd_per_unit": "0.05", "price_unit": "second"},
                   {"id": "img-key", "usd_per_unit": "0.04", "price_unit": "image"},
                   {"id": "tts-a", "usd_per_unit": "0.001", "price_unit": "character"}]
        f = analysis.film_spend_rollup({tfo.FILM: tfo.ORG}, takes, jobs, costs, figures)[0]
        # Known: a key frame 0.04, two delivered clips 2 x 10 s x 0.05, narration 18 characters x 0.001 = 1.058.
        self.assertEqual((f["usd"], f["basis"], f["unknown"]), (Decimal("1.058"), "estimated", 0))
        self.assertEqual((f["failed_calls"], f["failed_estimate_usd"]), (1, Decimal("0.50")))
        states = sorted((t["kind"], t["attempt"], t["state"]) for t in f["takes"])
        self.assertIn(("clip", 1, "failed_call"), states)
        self.assertIn(("clip", 2, "costed"), states)
        self.assertEqual(analysis.film_spend_watched(f), Decimal("1.558"))


class FailedCallsThatCannotBeEstimated(unittest.TestCase):
    def check_unknown(self, row, figures=FIGURES):
        f = roll([take(1, status="superseded")], [job(1)], [row], figures)[0]
        self.assertEqual((f["usd"], f["unknown"], f["failed_calls"], f["failed_estimate_usd"]),
                         (Decimal("0"), 1, 0, None), row)
        self.assertEqual(f["takes"][0]["state"], "unknown")

    def test_another_unit_garbage_or_a_negative_quantity_is_an_unknown_line_never_an_estimate(self):
        base = failed_row(1, "i2v", {"duration_s": 10}, "second")
        self.check_unknown(dict(base, unit="image"))
        self.check_unknown(dict(base, unit=None))
        for q in ("ten", "-5", "NaN", "Infinity", True, ""):
            self.check_unknown(dict(base, quantity=q))

    def test_a_failed_call_on_a_model_with_no_figure_is_unknown(self):
        self.check_unknown(failed_row(1, "i2v", {"duration_s": 10}, "second"),
                           [{"id": tofs.CLIP, "usd_per_unit": None, "price_unit": "second"}])

    def test_a_failed_call_on_a_model_priced_in_variants_is_estimated_at_its_dearest_variant(self):
        figures = [{"id": tofs.CLIP, "usd_per_unit": "0.05", "price_unit": "second",
                    "variant_prices": {"720p": "0.05", "1080p": "0.09", "4k": None}}]
        f = roll([take(1, status="superseded")], [job(1)], [failed_row(1, "i2v", {"duration_s": 10}, "second")], figures)[0]
        self.assertEqual((f["failed_estimate_usd"], f["basis"], f["usd"]), (Decimal("0.90"), None, Decimal("0")))

    def test_a_failed_call_with_a_quantity_as_a_string_is_estimated(self):
        row = dict(failed_row(1, "i2v", {"duration_s": 10}, "second"), quantity="12.5")
        f = roll([take(1, status="superseded")], [job(1)], [row])[0]
        self.assertEqual((f["failed_calls"], f["failed_estimate_usd"]), (1, Decimal("0.625")))


class Boundaries(unittest.TestCase):
    def test_known_plus_failed_exactly_on_the_warn_line_warns(self):
        t = tables_for([100], extra_takes=[take(2, status="superseded")], extra_jobs=[job(2)],
                       extra_costs=[failed_row(2, "i2v", {"duration_s": 20}, "second")])     # 5.00 + 1.00 = 6.00
        self.assertEqual([(x.key, x.severity) for x in spend_alerts(t)], [(f"film:spend:{FILM}:6", "warn")])

    def test_custom_lines_with_cents_are_judged_on_the_total(self):
        cfg = OperatorConfig(film_spend_warn_usd=Decimal("0.75"), film_spend_stop_usd=Decimal("1.25"))
        t = tables_for([10], extra_takes=[take(2, status="superseded")], extra_jobs=[job(2)],
                       extra_costs=[failed_row(2, "i2v", {"duration_s": 15}, "second")])     # 0.50 + 0.75 = 1.25
        self.assertEqual([(x.key, x.severity) for x in spend_alerts(t, cfg=cfg)], [(f"film:spend:{FILM}:1.25", "critical")])


if __name__ == "__main__":
    unittest.main()
