"""supabase/migrations/0287_film_switch_at_submit.sql: advance_creative_job('submitting') refuses a Film Studio take's job while the
organization's Film Studio is off (ledger BR-0198-01).

SQL does not run in this suite (tests/security/test_sec_film_switch_at_submit_0287.py and test_sec_film_studio_off_lab.py do, against
a real Postgres). These pin what must not change by accident: the anchor is 0124's gate exactly as 0124 wrote it, the hunk is film jobs
only and uses film_take_job's own word, the file has no begin/commit, its guard first, and a Verify block, the rollback takes the hunk out by the same
markers, and the lab and the docs know the file.
"""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
TEXT = (MIG / "0287_film_switch_at_submit.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0287_film_switch_at_submit.sql").read_text(encoding="utf-8")
M0124 = (MIG / "0124_model_switch.sql").read_text(encoding="utf-8")
M0198 = (MIG / "0198_film_studio_org_switch.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
LEDGER = (ROOT / "docs" / "security" / "LEDGER.md").read_text(encoding="utf-8")

ANCHOR = re.search(r"anchor := \$a\$(.*?)\$a\$;", TEXT, re.S).group(1)
HUNK = re.search(r"hunk := \$h\$(.*?)\$h\$;", TEXT, re.S).group(1)
ANCHOR2 = re.search(r"anchor2 := \$a2\$(.*?)\$a2\$;", TEXT, re.S).group(1)
HUNK2 = re.search(r"hunk2 := \$h2\$(.*?)\$h2\$;", TEXT, re.S).group(1)


def body_0124() -> str:
    start = M0124.index("create or replace function public.advance_creative_job(")
    open_ = M0124.index("as $$\n", start) + len("as $$")
    return M0124[open_:M0124.index("$$;", open_)]


class TheHunk(unittest.TestCase):
    def test_the_anchor_is_the_end_of_0124s_gate_once_and_before_the_job_lock(self):
        body = body_0124()
        self.assertEqual(body.count(ANCHOR), 1)
        self.assertLess(body.index(ANCHOR), body.index("select * into j from public.creative_jobs where id = p_job for update;"))
        self.assertIn("this model was switched off before the job was sent to the vendor", ANCHOR)

    def test_it_is_film_jobs_only_unsent_this_workers_and_asks_film_studio_on_for(self):
        code = "\n".join(ln.split("--", 1)[0] for ln in HUNK.splitlines())
        for needle in ("p_step = 'submitting'", "g0.film_take_id is not null", "g0.worker_id is not distinct from w",
                       "g0.status = 'running'", "g0.submit_started_at is null", "g0.provider_task_id is null",
                       "not public.film_studio_on_for(g0.org_id)"):
            self.assertIn(needle, code)
        # Nothing is written before the refusal: the hunk only raises.
        self.assertNotRegex(code, r"(?i)\b(update|insert|delete)\b|creative_end_locked")

    def test_the_switch_is_asked_again_under_the_job_lock_right_before_the_sent_mark(self):
        # Breach on #1286: the first read is before 0124's `for update`; a session holding the row could stretch the gap.
        body = body_0124()
        lock = body.index("select * into j from public.creative_jobs where id = p_job for update;")
        self.assertEqual(body.count(ANCHOR2), 1)
        self.assertGreater(body.index(ANCHOR2), lock)
        self.assertIn("set submit_started_at = now()", ANCHOR2)
        code = "\n".join(ln.split("--", 1)[0] for ln in HUNK2.splitlines())
        self.assertIn("j.film_take_id is not null and not public.film_studio_on_for(j.org_id)", code)
        self.assertNotRegex(code, r"(?i)\b(update|insert|delete)\b|creative_end_locked")
        self.assertTrue(HUNK2.startswith("    -- 0287 lock recheck {\n") and HUNK2.endswith("    -- } 0287 lock recheck\n"))

    def test_the_refusal_is_film_take_jobs_own_word_text_and_state(self):
        refusal = "perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');"
        self.assertIn(refusal, HUNK)
        self.assertIn(refusal, HUNK2)
        self.assertIn(refusal, M0198)

    def test_the_markers_open_and_close_the_hunk_and_the_rollback_uses_the_same(self):
        self.assertTrue(HUNK.startswith("  -- 0287 film studio switch at submit {\n"))
        self.assertTrue(HUNK.endswith("  -- } 0287\n"))
        # The rollback carries 0287's own hunk texts, byte for byte, twice (its guard and its removal).
        for h, tag in ((HUNK, "h"), (HUNK2, "h2")):
            self.assertEqual(ROLLBACK.count(f"${tag}$" + h + f"${tag}$;"), 2, tag)
        # 0273's rollback finds its own hunk by its markers: this one must never carry them.
        self.assertNotIn("0273 vendor balance gate", HUNK)
        self.assertNotIn("-- } 0273", HUNK)


class TheFile(unittest.TestCase):
    def test_no_transaction_statements_guard_first_a_verify_block_grants_restated_no_backslash(self):
        # Atlas's rule: no begin/commit in a migration or its rollback; the guard is the first statement.
        for f in (TEXT, ROLLBACK):
            self.assertEqual(re.findall(r"(?mi)^\s*(begin|commit|rollback|start transaction)\s*;", f), [])
            first = next(ln for ln in f.splitlines() if ln.strip() and not ln.lstrip().startswith("--"))
            self.assertTrue(first.startswith("do $"), first)
        self.assertIn("-- Verify (the SQL editor, after applying; every column should read true; applying the file again changes nothing):",
                      TEXT)
        for f in (TEXT, ROLLBACK):
            self.assertIn("grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;", f)
            self.assertNotIn(chr(92), f)
        self.assertNotRegex(TEXT, r"(?i)grant [a-z, ]+ to (anon|authenticated)")

    def test_the_lab_the_docs_and_the_ledger_know_it(self):
        self.assertIn('ON_0124 = (*ON_0124, "0287_film_switch_at_submit.sql")', LAB)
        self.assertIn('ON_0139 = (*ON_0139, "0287_film_switch_at_submit.sql")', LAB)
        section = DOCS[DOCS.index("## 0287"):]
        for needle in ("rollback_0287_film_switch_at_submit.sql", "after 0273 and 0285", "film_studio_disabled", "BR-0198-01"):
            self.assertIn(needle, section)
        row = [ln for ln in LEDGER.splitlines() if ln.startswith("| BR-0198-01 |")]
        self.assertEqual(len(row), 1)
        self.assertIn("| fixed |", row[0])
        self.assertIn("test_switch_off_after_the_worker_asked_and_before_submitting_sends_nothing_to_the_vendor", row[0])


if __name__ == "__main__":
    unittest.main()
