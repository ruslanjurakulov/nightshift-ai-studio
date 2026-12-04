"""supabase/migrations/0273_vendor_balance_guard.sql and the code that reads its word.

SQL does not run here (tests/security/test_sec_vendor_balance_guard_0273.py runs it against a real Postgres). These pin what must not
drift by accident:

* each patched body is the old body plus exactly one hunk, inserted before its marker: the md5 the file, its rollback and the lab
  carry is recomputed here from the files of 0228 (creative_price), 0124 (advance_creative_job) and 0192 (api_creative_refusal);
* the drift guard accepts only the old body or the file's own; the rollback carries both hashes of each; no backslash;
* the customer's words for provider_unavailable never name the vendor's money (BR-L-021), in every language and on every surface;
* Film's take failure keeps the word (FILM_ERROR_CODES) and the operator bot turns the guard's rows into alerts without quoting them.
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
CC = ROOT / "command-center"
BS = chr(92)

BEFORE = {"creative_price": "33bb0ea77aedd1ffc3df339034adc6d3", "advance_creative_job": "758e3dc731acf7bc6af319d45198873a",
          "api_creative_refusal": "2553f7ab2715949762b6fc6fd7cf3300"}
AFTER = {"creative_price": "5449687b63927d3f9a70f00183c66701", "advance_creative_job": "458ab99772b61964f8db9624f6d91f69",
         "api_creative_refusal": "bafa1711a1de6c39443640bd6239eaeb"}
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
    return {"creative_price": prosrc(cp), "advance_creative_job": prosrc(adv), "api_creative_refusal": prosrc(ref)}


def patches() -> dict:
    """(marker, hunk) per function, as the file's patch block writes them, in its order."""
    block = TEXT[TEXT.index("do $patch$"):TEXT.index("end $patch$;")]
    markers = re.findall(r"marker := \$m\$(.*?)\$m\$;", block, re.S)
    hunks = re.findall(r"hunk := \$h\$(.*?)\$h\$;", block, re.S)
    return dict(zip(("creative_price", "advance_creative_job", "api_creative_refusal"), zip(markers, hunks)))


class TheBodies(unittest.TestCase):
    def test_each_old_body_hashes_as_the_guard_expects(self):
        for name, body in old_bodies().items():
            self.assertEqual(md5_folded(body), BEFORE[name], name)

    def test_each_new_body_is_the_old_one_plus_one_hunk_before_its_marker(self):
        olds, ps = old_bodies(), patches()
        self.assertEqual(set(ps), set(BEFORE))
        for name, (marker, hunk) in ps.items():
            self.assertEqual(olds[name].count(marker), 1, f"{name}: the marker must be found exactly once")
            new = olds[name].replace(marker, hunk + marker)
            self.assertEqual(md5_folded(new), AFTER[name], name)
            self.assertTrue(hunk.lstrip().startswith("-- 0273 vendor balance gate {"), name)
            self.assertTrue(hunk.rstrip().endswith("-- } 0273"), name)
            self.assertEqual(hunk.count("-- 0273 vendor balance gate {"), 1, name)

    def test_the_price_gate_follows_the_owners_switch_and_comes_before_any_price(self):
        marker, hunk = patches()["creative_price"]
        new = old_bodies()["creative_price"].replace(marker, hunk + marker)
        i = new.index("provider_unavailable")
        self.assertLess(new.index("'model_temporarily_off'"), i)
        self.assertLess(i, new.index("select * into rate from public.credit_prices"))
        self.assertLess(i, new.index("'entitlement_required'"))

    def test_the_last_gate_comes_before_the_job_is_locked_and_only_for_an_unsent_job(self):
        marker, hunk = patches()["advance_creative_job"]
        self.assertIn("for update", marker)
        for cond in ("p_step = 'submitting'", "g0.submit_started_at is null", "g0.provider_task_id is null",
                     "g0.worker_id is not distinct from w", "g0.status = 'running'"):
            self.assertIn(cond, hunk)

    def test_the_guard_the_end_state_the_rollback_and_the_lab_carry_the_same_hashes(self):
        for name in BEFORE:
            self.assertIn(f"'{BEFORE[name]}', '{AFTER[name]}'", TEXT, name)
            self.assertIn(f"<> '{AFTER[name]}' then", TEXT, name)
            self.assertIn(f"'{AFTER[name]}', '{BEFORE[name]}'", ROLLBACK, name)
            self.assertIn(AFTER[name], LAB, name)
            self.assertIn(BEFORE[name], LAB, name)
        self.assertNotIn("@@", TEXT)
        for f in (TEXT, ROLLBACK):
            self.assertNotIn(BS, f)

    def test_the_rollback_keeps_the_owners_floors_and_the_recorded_states(self):
        self.assertNotIn("drop table", ROLLBACK.lower())
        self.assertNotIn("drop column", ROLLBACK.lower())

    def test_manual_readings_are_ignored_and_the_seeds_invent_no_threshold(self):
        reader = TEXT[TEXT.index("create or replace function public.provider_balance_state"):]
        self.assertIn("b.source = 'api'", reader[:reader.index("$$;")])
        self.assertIn("('elevenlabs', 'credits', 15000)", TEXT)
        self.assertIn("('runway', 'credits', null)", TEXT)
        from modules import provider_balance
        self.assertEqual(provider_balance._DEFAULT_LOW_CREDITS, 15000, "the seed mirrors ELEVENLABS_LOW_CREDITS' default")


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

    def balance_guard_events(self, since):
        return Section(True, self.rows) if self.ok else Section.fail("refused")


class TheOperatorBot(unittest.TestCase):
    NOW = datetime(2026, 12, 4, 12, 30, tzinfo=timezone.utc)

    def at(self, minutes=5):
        return (self.NOW - timedelta(minutes=minutes)).isoformat()

    def test_refusals_and_unknowns_become_alerts_rebuilt_from_tokens(self):
        rows = [
            {"kind": "provider.balance_refused", "severity": "critical", "at": self.at(),
             "body": "provider=runway metric=credits state=empty remaining=0 threshold=none (only empty refuses) checked_at=x age_s=1"},
            {"kind": "provider.balance_refused", "severity": "warn", "at": self.at(),
             "body": "provider=elevenlabs metric=credits state=low remaining=100 threshold=15000 checked_at=x age_s=1"},
            {"kind": "provider.balance_unknown", "severity": "warn", "at": self.at(),
             "body": "provider=runway metric=credits state=unknown remaining=unknown threshold=none checked_at=never age_s=unknown"},
        ]
        out = reliability.provider_guard_alerts(FakeOps(rows), self.NOW, "en")
        self.assertEqual([(a.severity, a.key) for a in out],
                         [("critical", "provider:guard:runway:empty:2026-12-04T12"),
                          ("warn", "provider:guard:elevenlabs:low:2026-12-04T12"),
                          ("warn", "provider:guard_unknown:runway:2026-12-04")])
        self.assertIn("runway credits is empty", out[0].line)
        for lang in ("ru", "uz"):
            self.assertEqual(len(reliability.provider_guard_alerts(FakeOps(rows), self.NOW, lang)), 3, lang)

    def test_an_old_a_malformed_or_a_mismatched_row_says_nothing(self):
        rows = [
            {"kind": "provider.balance_refused", "at": self.at(180), "body": "provider=runway metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": self.at(), "body": "provider=<b>x</b> metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": self.at(), "body": "provider=runway metric=credits state=ok"},
            {"kind": "provider.balance_unknown", "at": self.at(), "body": "provider=runway metric=credits state=empty"},
            {"kind": "provider.balance_refused", "at": None, "body": "provider=runway state=empty"},
        ]
        self.assertEqual(reliability.provider_guard_alerts(FakeOps(rows), self.NOW, "en"), [])
        self.assertEqual(reliability.provider_guard_alerts(FakeOps([], ok=False), self.NOW, "en"), [])


if __name__ == "__main__":
    unittest.main()
