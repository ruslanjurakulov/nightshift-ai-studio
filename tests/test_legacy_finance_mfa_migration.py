"""Migration 0271's form under the rule that the Supabase integration applies a merged migration itself, as one implicit
transaction. What would break without these: a `begin;`/`commit;` inside the file (the integration's transaction would be
committed half-way, or warn and run outside it), a change made before the guard has spoken, or an owner told to paste it by hand.
The behaviour itself is pinned in tests/security/test_sec_owner_safety.py and test_sec_finance_mfa_0271_breach.py."""

import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
MIGRATION = (REPO / "supabase" / "migrations" / "0271_legacy_finance_mfa.sql").read_text(encoding="utf-8")
ROLLBACK = (REPO / "docs" / "sql" / "rollback_0271_legacy_finance_mfa.sql").read_text(encoding="utf-8")


def code(text: str) -> str:
    """The file without its `--` comment lines."""
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("--"))


class AppliedByTheIntegration(unittest.TestCase):
    def test_the_migration_carries_no_transaction_of_its_own(self):
        self.assertNotRegex(code(MIGRATION), r"(?mi)^\s*(begin|commit|rollback)\s*;")

    def test_the_guard_is_the_first_statement(self):
        first = code(MIGRATION).strip().split("\n", 1)[0].strip()
        self.assertEqual(first, "do $$")
        guard = code(MIGRATION).strip().split("end $$;", 1)[0]
        self.assertIn("raise exception '0271 needs these functions", guard)
        self.assertIn("neither 0020''s body nor 0271''s", guard)
        self.assertNotRegex(guard, r"(?i)\b(create|drop|alter|grant|revoke)\b")

    def test_everything_after_the_guard_is_written_to_run_again(self):
        rest = code(MIGRATION).split("end $$;", 1)[1]
        self.assertNotRegex(rest, r"(?i)create function|create table|create policy (?!\w+_mfa)")
        for name in re.findall(r"create policy (\w+) on", rest):
            self.assertIn(f"drop policy if exists {name} on", rest, name)
        self.assertEqual(len(re.findall(r"create policy \w+_mfa on", rest)), 20)

    def test_the_header_says_nobody_applies_it_by_hand(self):
        self.assertIn("APPLIED BY THE SUPABASE INTEGRATION", MIGRATION)
        self.assertNotIn("APPLY AS ONE TRANSACTION", MIGRATION)

    def test_the_rollback_stays_owner_run_in_its_own_transaction(self):
        self.assertEqual(len(re.findall(r"(?m)^begin;$", ROLLBACK)), 1)
        self.assertEqual(len(re.findall(r"(?m)^commit;$", ROLLBACK)), 1)
        self.assertIn("OWNER-APPLY", ROLLBACK)


if __name__ == "__main__":
    unittest.main()
