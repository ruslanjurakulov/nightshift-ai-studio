"""supabase/migrations/0289_owner_writes_second_factor.sql — the platform's money, price, spend-control and credential writes ask
0107's second-factor gate (ledger BR-1286-03).

SQL does not run in this suite (tests/security/test_sec_owner_writes_aal_0289.py does, against a real Postgres). These pin what
must not change by accident: each new body is its source file's plus exactly one second-factor hunk, placed right after the
existing refusal (a non-admin still gets 42501 and learns nothing of the gate); only grant_credits and api_adjust_balance exempt
credits_trusted_caller(), the two that already admitted it; the refusal is the one 0182's gated functions raise; every policy
becomes the same platform admin plus admin_aal_ok(); every guard sits in the first statement; the rollback takes out exactly the
hunks the migration put in; neither file holds a backslash; and the docs, the lab and the ledger name the file.
"""

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
NEW_TEXT = (MIG / "0289_owner_writes_second_factor.sql").read_text(encoding="utf-8")
ROLLBACK_TEXT = (ROOT / "docs" / "sql" / "rollback_0289_owner_writes_second_factor.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "test_sec_owner_writes_aal_0289.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
LEDGER = (ROOT / "docs" / "security" / "LEDGER.md").read_text(encoding="utf-8")

SOURCE_OF = {
    "grant_credits": "0020_credits.sql",
    "api_adjust_balance": "0031_public_api.sql",
    "store_operator_channel_token": "0115_operator_channel_token.sql",
    "set_friend_invite_settings": "0092_friend_invites.sql",
    "ai_chat_set_limits": "0199_studio_ai_chat.sql",
    "ai_chat_set_model": "0199_studio_ai_chat.sql",
    "ai_chat_set_pilot": "0199_studio_ai_chat.sql",
    "ai_chat_set_plan_cap": "0199_studio_ai_chat.sql",
    "set_inbox_quota_ceiling": "0081_comment_inbox.sql",
}
TRUSTED = {"grant_credits", "api_adjust_balance"}
GATE = "  if not public.admin_aal_ok() then\n    raise exception 'mfa_required' using errcode = 'NS401';\n  end if;\n"
TRUSTED_GATE = ("  if not public.credits_trusted_caller() and not public.admin_aal_ok() then\n"
                "    raise exception 'mfa_required' using errcode = 'NS401';\n  end if;\n")
REFUSAL = "using errcode = '42501';\n  end if;\n"
POLICIES = {
    "credit_prices_insert": ("credit_prices", "0020_credits.sql"),
    "credit_prices_update": ("credit_prices", "0020_credits.sql"),
    "credit_prices_delete": ("credit_prices", "0020_credits.sql"),
    "api_prices_update": ("api_prices", "0031_public_api.sql"),
    "provider_billing_settings_write": ("provider_billing_settings", "0033_roles_cleanup.sql"),
    "provider_billing_settings_update": ("provider_billing_settings", "0033_roles_cleanup.sql"),
    "provider_topups_insert": ("provider_topups", "0033_roles_cleanup.sql"),
    "model_registry_admin_update": ("model_registry", "0035_model_registry.sql"),
}
PREDICATE = "(select public.is_platform_admin()) and (select public.admin_aal_ok())"
BS = chr(92)


def bodies(text):
    return {m.group(1): m.group(0) for m in
            re.finditer(r"(?m)^create or replace function public\.(\w+)\(.*?^\$\$;", text, re.S)}


def md5_of(fn):
    b = fn[fn.index("as $$") + 5: fn.rindex("$$")]
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", b).encode()).hexdigest()


OLD = {k: bodies((MIG / f).read_text(encoding="utf-8"))[k] for k, f in SOURCE_OF.items()}
NEW = bodies(NEW_TEXT)


def unhunk(name):
    """The new body with its one hunk (comment lines and the gate) taken out, and the token pattern spelled as 0115 did."""
    new = NEW[name]
    gate = TRUSTED_GATE if name in TRUSTED else GATE
    gate_at = new.index(gate)
    refusal_end = new.rindex(REFUSAL, 0, gate_at) + len(REFUSAL)
    between = new[refusal_end:gate_at]
    assert all(line.strip().startswith("--") for line in between.splitlines() if line.strip()), (name, between)
    out = new[:refusal_end] + new[gate_at + len(gate):]
    return out.replace("('^[' || chr(92) || 'x21-' || chr(92) || 'x7e]+$')", "'^[" + BS + "x21-" + BS + "x7e]+$'")


class OwnerWritesSecondFactor(unittest.TestCase):
    def test_it_replaces_exactly_the_nine_functions(self):
        self.assertEqual(sorted(NEW), sorted(SOURCE_OF))

    def test_no_later_file_replaced_a_source_body_before_0289(self):
        # The guard accepts the source body only; a later replacement would make the live body something else.
        for f in sorted(MIG.glob("*.sql")):
            if f.name[:4] <= "0020" or f.name[:4] >= "0289":
                continue
            again = set(bodies(f.read_text(encoding="utf-8"))) & set(SOURCE_OF)
            self.assertEqual(again - {k for k, v in SOURCE_OF.items() if v == f.name}, set(), f.name)

    def test_each_body_is_its_sources_plus_one_gate_right_after_the_existing_refusal(self):
        for name in SOURCE_OF:
            self.assertEqual(unhunk(name), OLD[name], name)
            gate = TRUSTED_GATE if name in TRUSTED else GATE
            self.assertEqual(NEW[name].count("admin_aal_ok()"), 1, name)
            self.assertEqual(NEW[name].count(gate), 1, name)

    def test_only_the_two_that_admitted_a_trusted_caller_exempt_it(self):
        for name in SOURCE_OF:
            self.assertEqual("credits_trusted_caller()" in OLD[name], name in TRUSTED, name)
            self.assertEqual(NEW[name].count("credits_trusted_caller()"), 2 if name in TRUSTED else 0, name)

    def test_the_refusal_is_the_one_0182s_set_internal_raises(self):
        set_internal = bodies((MIG / "0182_owner_analytics.sql").read_text(encoding="utf-8"))["owner_analytics_set_internal"]
        self.assertIn(GATE, set_internal)

    def test_settings_and_grants_are_the_sources(self):
        for name in SOURCE_OF:
            head = NEW[name][: NEW[name].index("as $$")]
            want = "set search_path = ''" if name == "store_operator_channel_token" else "set search_path = public, pg_temp"
            self.assertIn("security definer " + want, head, name)
            self.assertIn(f"grant execute on function public.{name}(", NEW_TEXT)
        self.assertIn("to authenticated, service_role;", NEW_TEXT)
        self.assertEqual(NEW_TEXT.count("to authenticated, service_role;"), 2)

    def test_every_policy_gets_the_predicate_on_every_clause_it_has(self):
        for name, (table, src) in POLICIES.items():
            m = re.search(rf"alter policy {name} on public\.{table}\n(.*?);\n", NEW_TEXT, re.S)
            self.assertIsNotNone(m, name)
            src_text = (MIG / src).read_text(encoding="utf-8")
            orig = re.search(rf"create policy {name} on public\.{table}.*?;", src_text, re.S).group(0)
            for clause in ("using", "with check"):
                self.assertEqual(f"{clause} (" in orig, f"{clause} ({PREDICATE})" in m.group(1), (name, clause))

    def test_every_guard_is_in_the_first_statement(self):
        first_do = NEW_TEXT.index("do $$")
        self.assertLess(first_do, NEW_TEXT.index("create or replace function"))
        guard = NEW_TEXT[first_do: NEW_TEXT.index("end $$;", first_do)]
        for name in SOURCE_OF:
            self.assertIn(f"public.{name}(", guard)
        for name in POLICIES:
            self.assertIn(f"'{name}'", guard)
        self.assertIn("'fd61042efbf843a75f2645c84fbefcc3'", guard)  # credits_trusted_caller() means 0020's
        self.assertNotIn("set local", NEW_TEXT.lower())  # meaningless when applied statement by statement

    def test_hashes_agree_between_the_files_and_the_lab(self):
        for name in SOURCE_OF:
            old, new = md5_of(OLD[name]), md5_of(NEW[name])
            self.assertNotEqual(old, new)
            for text in (NEW_TEXT, ROLLBACK_TEXT, LAB):
                self.assertIn(old, text, name)
                self.assertIn(new, text, name)

    def test_end_state_asserts_owner_definer_search_path_grants_and_policies(self):
        end = NEW_TEXT[NEW_TEXT.rindex("do $$"):]
        for needle in ("pg_get_userbyid(p.proowner) = 'postgres'", "p.prosecdef", "p.proconfig = array['search_path=' || pair[3]]",
                       "has_function_privilege('authenticated', fn, 'EXECUTE')", "has_function_privilege('anon', fn, 'EXECUTE')",
                       "has_function_privilege('service_role', fn, 'EXECUTE')", "a.grantee = 0", "from pg_policies"):
            self.assertIn(needle, end)

    def test_the_rollback_takes_out_exactly_the_migrations_hunks(self):
        for name in SOURCE_OF:
            gate = TRUSTED_GATE if name in TRUSTED else GATE
            new = NEW[name]
            gate_at = new.index(gate)
            start = new.rindex(REFUSAL, 0, gate_at) + len(REFUSAL)
            self.assertIn("$h$" + new[start:gate_at + len(gate)] + "$h$", ROLLBACK_TEXT, name)
        self.assertTrue(ROLLBACK_TEXT.count("do $rb$") == 1 and ROLLBACK_TEXT.rstrip().endswith("end $rb$;"))

    def test_no_backslash_anywhere(self):
        self.assertNotIn(BS, NEW_TEXT)
        self.assertNotIn(BS, ROLLBACK_TEXT)

    def test_the_docs_and_the_ledger_name_the_file(self):
        self.assertIn("## 0289", DOCS)
        self.assertIn("0289_owner_writes_second_factor.sql", DOCS)
        self.assertIn("rollback_0289_owner_writes_second_factor.sql", DOCS)
        row = [ln for ln in LEDGER.splitlines() if ln.startswith("| BR-1286-03 |")]
        self.assertEqual(len(row), 1)
        self.assertIn("| fixed |", row[0])
        self.assertIn("test_sec_owner_writes_aal_0289.py", row[0])


if __name__ == "__main__":
    unittest.main()
