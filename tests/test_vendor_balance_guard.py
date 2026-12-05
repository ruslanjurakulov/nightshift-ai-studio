"""supabase/migrations/0273_vendor_balance_guard.sql and the code that reads its word.

SQL does not run here (tests/security/test_sec_vendor_balance_guard_0273.py runs it against a real Postgres, on every creative_price
base). These pin what must not drift by accident:

* each patched body is the old body plus exactly one hunk at its anchor line (BR-L-221): recomputed here from the files of 0228
  (creative_price), 0124 (advance_creative_job), 0192 (api_creative_refusal) and 0226 (start_workflow_run), the md5 the lab carries;
* the anchors occur exactly once in the old bodies, and in 0265's and 0272's creative_price too (the copies the lab keeps);
* the rollback takes the hunk out by its markers and refuses rather than leave a dangling call; no backslash in either file;
* the seeds: Runway guarded with no floor set, ElevenLabs' row off (BR-L-229);
* the customer's words for provider_unavailable never name the vendor's money (BR-L-021), in every language and on every surface;
* Film's take failure keeps the word (FILM_ERROR_CODES), and the operator bot turns the guard's rows into alerts without quoting them,
  once per row, over EVENT_WINDOW, and says when it cannot read them (BR-L-227).
"""

import hashlib
import re
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from modules import film_orchestrator as fo
from modules.operator_bot import reliability
from modules.operator_bot.sources import Section

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
TEXT = (MIG / "0273_vendor_balance_guard.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0273_vendor_balance_guard.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")
FIXTURES = ROOT / "tests" / "security" / "fixtures_0273"
CC = ROOT / "command-center"
BS = chr(92)
NAMES = ("creative_price", "advance_creative_job", "api_creative_refusal", "start_workflow_run")

BEFORE = {"creative_price": "33bb0ea77aedd1ffc3df339034adc6d3", "advance_creative_job": "758e3dc731acf7bc6af319d45198873a",
          "api_creative_refusal": "2553f7ab2715949762b6fc6fd7cf3300", "start_workflow_run": "04d4ac338fbce93ceec279aac3fce89d"}
AFTER = {"creative_price": "5449687b63927d3f9a70f00183c66701", "advance_creative_job": "f884c919811b11977469c273a7447728",
         "api_creative_refusal": "bafa1711a1de6c39443640bd6239eaeb", "start_workflow_run": "d81c476fbc0be015881c10cb0730e07f"}
#: creative_price's hunk goes AFTER its anchor (the owner's switch); the other three go BEFORE theirs.
AFTER_ANCHOR = {"creative_price"}
MONEY = re.compile(r"fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|баланс|средств|пополн|mablag|balans", re.I)


def md5_folded(body: str) -> str:
    return hashlib.md5(re.sub(r"\s+", " ", body).encode()).hexdigest()


def prosrc(function_sql: str) -> str:
    """The body Postgres stores: between the first $$ and the last."""
    return function_sql[function_sql.index("$$") + 2: function_sql.rindex("$$")]


def old_bodies() -> dict:
    m0228 = (MIG / "0228_music_per_request_price.sql").read_text(encoding="utf-8")
    cp = re.search(r"\$cp0228\$(create or replace function public\.creative_price\(.*?\$\$)\$cp0228\$", m0228, re.S).group(1)
    cp = cp.replace("@@0228_BACKSLASH@@", BS)
    m0124 = (MIG / "0124_model_switch.sql").read_text(encoding="utf-8")
    adv = re.search(r"(?m)^create or replace function public\.advance_creative_job\(.*?^\$\$;", m0124, re.S).group(0)
    m0192 = (MIG / "0192_adult_attestation.sql").read_text(encoding="utf-8")
    ref = re.search(r"(?m)^create or replace function public\.api_creative_refusal\(.*?^\$\$;", m0192, re.S).group(0)
    m0226 = (MIG / "0226_org_spender_everywhere.sql").read_text(encoding="utf-8")
    wf = re.search(r"(?m)^create or replace function public\.start_workflow_run\(.*?^\$\$;", m0226, re.S).group(0)
    return {"creative_price": prosrc(cp), "advance_creative_job": prosrc(adv), "api_creative_refusal": prosrc(ref),
            "start_workflow_run": prosrc(wf)}


def patches() -> dict:
    """(anchor, hunk) per function, as the file's patch block writes them, in its order."""
    block = TEXT[TEXT.index("do $patch$"):TEXT.index("end $patch$;")]
    anchors = re.findall(r"anchor := \$a\$(.*?)\$a\$;", block, re.S)
    hunks = re.findall(r"hunk := \$h\$(.*?)\$h\$;", block, re.S)
    return dict(zip(NAMES, zip(anchors, hunks)))


def patched(name: str, body: str) -> str:
    anchor, hunk = patches()[name]
    return body.replace(anchor, anchor + hunk if name in AFTER_ANCHOR else hunk + anchor)


class TheBodies(unittest.TestCase):
    def test_each_old_body_hashes_as_the_lab_expects(self):
        for name, body in old_bodies().items():
            self.assertEqual(md5_folded(body), BEFORE[name], name)

    def test_each_new_body_is_the_old_one_plus_one_hunk_at_its_anchor(self):
        olds, ps = old_bodies(), patches()
        self.assertEqual(set(ps), set(NAMES))
        for name, (anchor, hunk) in ps.items():
            self.assertEqual(olds[name].count(anchor), 1, f"{name}: the anchor must be found exactly once")
            self.assertEqual(md5_folded(patched(name, olds[name])), AFTER[name], name)
            self.assertTrue(hunk.lstrip().startswith("-- 0273 vendor balance gate {"), name)
            self.assertTrue(hunk.rstrip().endswith("-- } 0273"), name)
            self.assertEqual(hunk.count("-- 0273 vendor balance gate {"), 1, name)

    def test_the_creative_price_anchor_is_in_every_base_atlas_may_apply_before_it(self):
        """BR-L-221: 0265 (a whole-body copy of 0228's) and 0272 (an anchored hunk elsewhere) keep the owner's switch block as 0124
        wrote it, once."""
        anchor, _hunk = patches()["creative_price"]
        self.assertEqual(anchor.count("  if not public.model_is_available(mdl) then"), 1)
        for f in ("0265_preview_price_by_image_size.sql", "0272_param_parity.sql"):
            path = MIG / f if (MIG / f).exists() else FIXTURES / f
            text = path.read_text(encoding="utf-8")
            if f.startswith("0265"):
                self.assertEqual(text.count(anchor), 1, f)
            else:
                self.assertNotIn("model_is_available", text, "0272's hunk leaves the switch alone")

    def test_the_price_gate_follows_the_owners_switch_and_comes_before_any_price(self):
        new = patched("creative_price", old_bodies()["creative_price"])
        i = new.index("provider_unavailable")
        self.assertLess(new.index("'model_temporarily_off'"), i)
        self.assertLess(i, new.index("select * into rate from public.credit_prices"))
        self.assertLess(i, new.index("'entitlement_required'"))

    def test_the_last_gate_comes_before_the_job_is_locked_and_hands_the_worker_on(self):
        anchor, hunk = patches()["advance_creative_job"]
        self.assertIn("for update", anchor)
        for cond in ("p_step = 'submitting'", "g0.submit_started_at is null", "g0.provider_task_id is null",
                     "g0.worker_id is not distinct from w", "g0.status = 'running'", "vendor_balance_stop_unsent(g0, w)"):
            self.assertIn(cond, hunk)
        stop = TEXT[TEXT.index("create or replace function public.vendor_balance_stop_unsent"):]
        stop = stop[:stop.index("$$;")]
        self.assertLess(stop.index("credit_account_lock"), stop.index("for update"), "the account first, then the job (0036's order)")
        for cond in ("j.worker_id is distinct from p_worker", "j.status <> 'running'", "j.submit_started_at is not null",
                     "j.provider_task_id is not null"):
            self.assertIn(cond, stop)
        self.assertIn("nothing is charged", stop)
        self.assertNotIn("credits were released", stop)

    def test_a_workflow_names_the_refused_vendor_after_the_acknowledgement_and_before_unpriced(self):
        new = patched("start_workflow_run", old_bodies()["start_workflow_run"])
        self.assertLess(new.index("'acknowledgement_required'"), new.index("'provider_unavailable'"))
        self.assertLess(new.index("'provider_unavailable'"), new.index("perform public.creative_refuse('unpriced'"))

    def test_the_lab_carries_the_same_hashes_and_neither_file_a_backslash(self):
        for name in NAMES:
            self.assertIn(AFTER[name], LAB, name)
            self.assertIn(BEFORE[name], LAB, name)
        self.assertNotIn("@@", TEXT)
        for f in (TEXT, ROLLBACK):
            self.assertNotIn(BS, f)

    def test_the_rollback_takes_hunks_out_by_marker_and_refuses_rather_than_leave_a_dangling_call(self):
        self.assertIn("-- 0273 vendor balance gate {", ROLLBACK)
        self.assertIn("-- } 0273", ROLLBACK)
        for name in NAMES:
            self.assertIn(f"public.{name}(", ROLLBACK, name)
        checks = ROLLBACK[:ROLLBACK.index("drop trigger")]
        self.assertIn("cannot be taken out cleanly", checks)
        self.assertIn("still carries a 0273 hunk", checks)
        self.assertIn("model_vendor_balance_state|provider_balance_state|provider_balance_alert|vendor_balance_stop_unsent", checks)
        self.assertNotIn("continue;  -- 0273 is not on", checks.replace("if s = 0 then\n      continue;  -- 0273 is not on", ""))

    def test_the_rollback_keeps_the_owners_floors_and_the_recorded_states(self):
        self.assertNotIn("drop table", ROLLBACK.lower())
        self.assertNotIn("drop column", ROLLBACK.lower())

    def test_manual_readings_are_ignored_and_the_seeds_invent_no_threshold(self):
        reader = TEXT[TEXT.index("create or replace function public.provider_balance_state"):]
        reader = reader[:reader.index("$$;")]
        for cond in ("b.source = 'api'", "b.remaining is not null", "isfinite(b.checked_at)",
                     "b.checked_at <= now() + interval '5 minutes'", "order by b.checked_at desc, b.id desc"):
            self.assertIn(cond, reader)
        # max_age applies to the measurement found, after it was chosen (BR-L-220).
        self.assertLess(reader.index("limit 1"), reader.index("now() - f.max_age"))
        self.assertIn("('elevenlabs', 'credits', null, false)", TEXT, "BR-L-229: off until a Scout check")
        self.assertIn("('runway', 'credits', null, true)", TEXT)
        self.assertIn("allowed_to_extend_character_limit", TEXT, "the reason is in the migration")
        self.assertIn("no floor set", TEXT)


class TheWords(unittest.TestCase):
    def test_every_customer_sentence_for_the_word_is_neutral(self):
        found = 0
        for p in [*CC.glob("lib/i18n/*.ts"), *CC.glob("lib/i18n/*/*.ts"), CC / "lib/api/mcp.ts", CC / "lib/api/mcp-oauth.ts"]:
            for line in p.read_text(encoding="utf-8").splitlines():
                if "provider_unavailable" in line and ":" in line and '"' in line.split(":", 1)[1]:
                    found += 1
                    self.assertIsNone(MONEY.search(line), f"{p.name}: {line.strip()}")
        self.assertGreaterEqual(found, 11, "en/ru/uz Studio, ai-chat and live copy, and both MCP sentences")
        code = "\n".join(ln.split("--", 1)[0] for ln in TEXT.splitlines())
        sentences = re.findall(r"'([^']*temporarily unavailable from its provider[^']*)'", code)
        self.assertGreaterEqual(len(sentences), 3, sentences)
        for sql in sentences:
            self.assertIsNone(MONEY.search(sql), sql)

    def test_the_uzbek_copy_uses_the_modifier_letters(self):
        for p in (CC / "lib/i18n/uz.ts", CC / "lib/i18n/ai-chat/uz.ts", CC / "lib/i18n/studio-live/uz.ts"):
            line = next(ln for ln in p.read_text(encoding="utf-8").splitlines() if "provider_unavailable:" in ln)
            self.assertNotIn("'", line.split(":", 1)[1].replace("\\'", ""), p.name)
            self.assertIn("ʻ", line, p.name)

    def test_film_keeps_the_word_for_a_refused_take(self):
        self.assertIn("provider_unavailable", fo.FILM_ERROR_CODES)
        self.assertEqual(fo.film_error_code("provider_unavailable"), "provider_unavailable")
        self.assertEqual(fo.failure_kind("provider_unavailable"), "provider_error", "0171 charges a provider_error take nothing")


class FakeOps:
    def __init__(self, rows, ok=True):
        self.rows, self.ok = rows, ok
        self.since = None

    def balance_guard_events(self, since):
        self.since = since
        return Section(True, self.rows) if self.ok else Section.fail("refused")


class TheOperatorBot(unittest.TestCase):
    NOW = datetime(2026, 12, 4, 12, 30, tzinfo=timezone.utc)

    def at(self, minutes=5, now=None):
        return ((now or self.NOW) - timedelta(minutes=minutes)).isoformat()

    def test_refusals_and_unknowns_become_alerts_rebuilt_from_tokens(self):
        rows = [
            {"kind": "provider.balance_refused", "severity": "critical", "at": self.at(),
             "body": "provider=runway metric=credits state=empty remaining=0 threshold=no floor set (only empty refuses) checked_at=x age_s=1"},
            {"kind": "provider.balance_refused", "severity": "warn", "at": self.at(),
             "body": "provider=elevenlabs metric=credits state=low remaining=100 threshold=15000 checked_at=x age_s=1"},
            {"kind": "provider.balance_unknown", "severity": "warn", "at": self.at(),
             "body": "provider=runway metric=credits state=unknown remaining=unknown threshold=no floor set checked_at=never age_s=unknown"},
        ]
        out = reliability.provider_guard_alerts(FakeOps(rows), self.NOW, "en")
        self.assertEqual([(a.severity, a.key) for a in out],
                         [("critical", "provider:guard:runway:empty:2026-12-04T12"),
                          ("warn", "provider:guard:elevenlabs:low:2026-12-04T12"),
                          ("warn", "provider:guard_unknown:runway:2026-12-04")])
        self.assertIn("runway credits is empty", out[0].line)
        for lang in ("ru", "uz"):
            self.assertEqual(len(reliability.provider_guard_alerts(FakeOps(rows), self.NOW, lang)), 3, lang)

    def test_one_guard_row_alerts_once_across_an_hour_boundary(self):
        """BR-L-227: the key is the ROW's hour, not the pass's: a row written at 12:58 read at 12:59 and again at 13:01 is one
        alert, never two."""
        row = {"kind": "provider.balance_refused", "at": "2026-12-04T12:58:00+00:00",
               "body": "provider=runway metric=credits state=empty"}
        keys = set()
        for now in (datetime(2026, 12, 4, 12, 59, tzinfo=timezone.utc), datetime(2026, 12, 4, 13, 1, tzinfo=timezone.utc)):
            keys |= {a.key for a in reliability.provider_guard_alerts(FakeOps([row]), now, "en")}
        self.assertEqual(keys, {"provider:guard:runway:empty:2026-12-04T12"})

    def test_a_row_from_hours_ago_is_still_seen_by_a_late_pass(self):
        """BR-L-227: quiet hours or a delayed cron must not lose a refusal: the read spans EVENT_WINDOW (12 h), not two hours."""
        ops = FakeOps([{"kind": "provider.balance_refused", "at": self.at(5 * 60), "body": "provider=runway metric=credits state=empty"}])
        out = reliability.provider_guard_alerts(ops, self.NOW, "en")
        self.assertEqual([a.key for a in out], ["provider:guard:runway:empty:2026-12-04T07"])
        self.assertEqual(ops.since, self.NOW - reliability.EVENT_WINDOW)

    def test_an_unreadable_source_is_named_blind_never_read_as_quiet(self):
        verdicts = reliability.Verdicts()
        self.assertEqual(reliability.provider_guard_alerts(FakeOps([], ok=False), self.NOW, "en", verdicts), [])
        self.assertIn("provider_guard", verdicts.blind)
        verdicts2 = reliability.Verdicts()
        reliability.provider_guard_alerts(FakeOps([]), self.NOW, "en", verdicts2)
        self.assertNotIn("provider_guard", verdicts2.blind)

    def test_an_old_a_malformed_or_a_mismatched_row_says_nothing(self):
        rows = [
            {"kind": "provider.balance_refused", "at": self.at(13 * 60), "body": "provider=runway metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": self.at(), "body": "provider=<b>x</b> metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": self.at(), "body": "provider=runway metric=credits state=ok"},
            {"kind": "provider.balance_unknown", "at": self.at(), "body": "provider=runway metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": None, "body": "provider=runway state=empty"},
        ]
        self.assertEqual(reliability.provider_guard_alerts(FakeOps(rows), self.NOW, "en"), [])


class TheWorkerLog(unittest.TestCase):
    def test_a_job_the_last_gate_ended_is_logged_with_its_word(self):
        """BR-L-236 #7: "not ours any more" was misleading when the database's last gate ended the job."""
        from modules import creative_worker as cw

        class Q:
            def __init__(self, code=None, boom=False):
                self.code, self.boom = code, boom

            def job_end(self, job_id):
                if self.boom:
                    raise cw.CreativeUnavailable("creative_jobs: HTTP 503")
                return self.code

        self.assertEqual(cw.last_gate_note(Q("provider_unavailable"), "j"), "ended at the last gate (provider_unavailable); nothing was sent")
        self.assertEqual(cw.last_gate_note(Q(None), "j"), "not ours to submit any more; leaving it")
        self.assertIn("could not be read", cw.last_gate_note(Q(boom=True), "j"))


if __name__ == "__main__":
    unittest.main()


class LastGateUnreadableReason(unittest.TestCase):
    """Silent-failure review on #1271: a 'submitting' refusal whose end reason cannot be read must not pass for a plain provider
    fault; the take fails with text that says the reason is unknown (rule 5)."""

    def test_an_unreadable_end_reason_is_said_to_be_unknown(self):
        from modules import film_orchestrator as fo

        class Db:
            def job_error_code(self, job):
                raise ConnectionError("db down")

        orch = fo.FilmOrchestrator.__new__(fo.FilmOrchestrator)
        orch.db = Db()
        with self.assertRaises(fo._TakeFailed) as cm:
            orch._refused_at_the_last_gate("job-1")
        self.assertEqual(cm.exception.code, "provider_error")
        self.assertIn("why is unknown", cm.exception.message)
        self.assertFalse(getattr(cm.exception, "job_ended", False))
