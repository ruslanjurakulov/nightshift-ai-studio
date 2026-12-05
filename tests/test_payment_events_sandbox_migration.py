"""supabase/migrations/0291_payment_events_sandbox.sql: a Paddle sandbox (test card) payment is recorded as sandbox, and nothing that
counts a payment as money counts it (Breach BR-787-01, PR #787).

SQL does not run in this suite (tests/security/test_sec_breach_787_sandbox.py does, against a real Postgres). These pin what must
not change by accident:

* each replaced body is the live one it was written on (the rollback carries it, byte for byte) plus only the sandbox predicate,
  and the drift guard, the end state and the rollback carry the hashes recomputed from the files;
* the drift guard runs before anything is written; the file has no BEGIN/COMMIT and no backslash;
* the new recorder is the service role's alone, in the database and in the lab's contract;
* the webhook writes through it, and never lets a sandbox event fall back to the unmarked recorder.
"""

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT = (ROOT / "supabase" / "migrations" / "0291_payment_events_sandbox.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0291_payment_events_sandbox.sql").read_text(encoding="utf-8")
EXPECT = (ROOT / "tests" / "security" / "sec_expectations.py").read_text(encoding="utf-8")
WEBHOOK = (ROOT / "supabase" / "functions" / "_shared" / "paddle.ts").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
BS = chr(92)

# name -> (base md5: the live body, read from production by the coordinator; result md5: this file's body)
BODIES = {
    "referral_payment_paid": ("0a53c4290c5046ccc3a6accdd46d9e9c", "b5e0d6815396908b1809f04edd9571b1"),
    "owner_analytics_sales_all": ("498de95c82c0eb5f5a2ab67f2ea4e1e4", "ed3a1b219615aa26cc2308df0d8f2a16"),
    "owner_analytics_money": ("fb746360b009cb268d1c21c6f1cafd81", "a2b89a61073f9b1d3aa59993148c50b8"),  # base: 0286's body
    "operator_margin_report": ("db5d0b3ad08cda48610230ce3ef74880", "5eaa26b672a04a41da88ffa8359fbb8a"),
    "operator_customer_totals": ("938bff459e8a932a7ffc9d078f0d6137", "5e47b220305ffc65f3b1f600d8cca3ff"),
    "operator_customer_accounts": ("ed07a54a29c3110fcf03531c79c47984", "3b4d958b2ad74160b9cd8ed476ff7ab7"),
}
PREDICATE = "environment is distinct from 'sandbox'"


def body_of(text, name):
    m = re.search(rf"CREATE OR REPLACE FUNCTION public\.{name}\(.*?AS \$function\$(.*?)\$function\$", text, re.S)
    assert m, name
    return m.group(1)


def md5(src):
    return hashlib.md5(re.sub(r"\s+", " ", src).encode()).hexdigest()


def without_0291(src):
    """The body with 0291's added lines (and comments) taken out, and owner_analytics_sales_all's patterns put back."""
    lines = [ln for ln in src.split("\n") if "0291" not in ln and PREDICATE not in ln]
    out = "\n".join(lines)
    for new, old in (("[^[:space:]]+", BS + "S+"), ("like 'pack:amount!_%' escape '!'", "like 'pack:amount" + BS + "_%'"),
                     ("'[(](renewal|subscription_recurring)[)]'", "'" + BS + "((renewal|subscription_recurring)" + BS + ")'"),
                     ("'[(](new|web|api)[)]'", "'" + BS + "((new|web|api)" + BS + ")'")):
        out = out.replace(new, old)
    return out


class TheBodies(unittest.TestCase):
    def test_each_hash_is_the_files_own_and_is_carried_by_the_guard_the_end_state_and_the_rollback(self):
        for name, (base, mine) in BODIES.items():
            self.assertEqual(md5(body_of(ROLLBACK, name)), base, name)
            self.assertEqual(md5(body_of(TEXT, name)), mine, name)
            self.assertEqual(TEXT.count(f"'{base}', '{mine}')"), 1, name)  # the drift guard accepts base or own
            self.assertIn(f"'{mine}')", TEXT[TEXT.index("-- Verify"):], name)
            self.assertEqual(ROLLBACK.count(f"'{base}', '{mine}')"), 1, name)  # the rollback refuses any third body
            self.assertIn(f"'{base}')", ROLLBACK[ROLLBACK.index("drop function"):], name)  # and asserts the base came back

    def test_each_body_is_the_live_one_plus_only_the_sandbox_predicate(self):
        for name in BODIES:
            new = body_of(TEXT, name)
            self.assertIn(PREDICATE, new, name)
            self.assertEqual(without_0291(new), body_of(ROLLBACK, name), f"{name}: something besides the predicate changed")

    def test_owner_analytics_money_skips_sandbox_in_both_its_refunds_and_its_uncredited_payments(self):
        self.assertEqual(body_of(TEXT, "owner_analytics_money").count(PREDICATE), 2)


class TheFile(unittest.TestCase):
    def test_no_transaction_control_and_no_backslash(self):
        self.assertNotIn(BS, TEXT)
        self.assertIsNone(re.search(r"(?im)^\s*(begin|commit)\s*;", TEXT))

    def test_the_drift_guard_comes_before_anything_is_written(self):
        code = "\n".join(ln.split("--", 1)[0] for ln in TEXT.splitlines())
        guard = code.index("do $$")
        for stmt in ("alter table", "create or replace function", "CREATE OR REPLACE FUNCTION", "comment on", "grant ", "revoke "):
            if stmt in code:
                self.assertLess(guard, code.index(stmt), stmt)

    def test_the_column_has_no_default_and_a_check(self):
        self.assertIn("alter table public.payment_events add column if not exists environment text;", TEXT)
        self.assertIn("check (environment is null or environment in ('production', 'sandbox'))", TEXT)

    def test_the_recorder_is_the_service_roles_alone(self):
        self.assertIn("from public, anon, authenticated;", TEXT[TEXT.index("revoke all on function public.record_payment_event_env"):])
        self.assertIn('"record_payment_event_env": SERVICE', EXPECT)

    def test_the_docs_describe_it(self):
        self.assertIn("## 0291", DOCS)


class TheWebhook(unittest.TestCase):
    def test_writes_the_environment_and_never_lets_sandbox_fall_back_unmarked(self):
        self.assertIn('rpc("record_payment_event_env", { p_environment: r.environment, ...args })', WEBHOOK)
        self.assertIn('r.environment === "production" && err instanceof StoreError && err.code === "PGRST202"', WEBHOOK)


if __name__ == "__main__":
    unittest.main()
