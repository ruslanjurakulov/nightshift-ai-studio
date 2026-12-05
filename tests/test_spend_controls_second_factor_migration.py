"""supabase/migrations/0289_spend_controls_second_factor.sql — the platform's spend controls ask 0107's second-factor gate
(ledger BR-1286-03's spend-control part, BR-1289-04).

SQL does not run in this suite (tests/security/test_sec_owner_writes_aal_0289.py does, against a real Postgres). These pin what
must not change by accident: each new body is its source file's plus exactly one second-factor hunk, placed right after the
existing refusal (a non-admin still gets 42501 and learns nothing of the gate); the refusal is the one 0182's set_internal
raises; every guard sits in the first statement; the rollback takes out exactly the hunks the migration put in; neither file
holds a backslash or a BEGIN/COMMIT; nothing outside the six functions is touched; and the docs, the lab and the ledger name
the file.
"""

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
NEW_TEXT = (MIG / "0289_spend_controls_second_factor.sql").read_text(encoding="utf-8")
ROLLBACK_TEXT = (ROOT / "docs" / "sql" / "rollback_0289_spend_controls_second_factor.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "test_sec_owner_writes_aal_0289.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
LEDGER = (ROOT / "docs" / "security" / "LEDGER.md").read_text(encoding="utf-8")

SOURCE_OF = {
    "ai_chat_set_limits": "0199_studio_ai_chat.sql",
    "ai_chat_set_model": "0199_studio_ai_chat.sql",
    "ai_chat_set_pilot": "0199_studio_ai_chat.sql",
    "ai_chat_set_plan_cap": "0199_studio_ai_chat.sql",
    "set_inbox_quota_ceiling": "0081_comment_inbox.sql",
    "set_inbox_org_share": "0090_inbox_followups.sql",
}
GATE = "  if not public.admin_aal_ok() then\n    raise exception 'mfa_required' using errcode = 'NS401';\n  end if;\n"
REFUSAL = "using errcode = '42501';\n  end if;\n"


def bodies(text):
    return {m.group(1): m.group(0) for m in
            re.finditer(r"(?m)^create or replace function public\.(\w+)\(.*?^\$\$;", text, re.S)}


def md5_of(fn):
    b = fn[fn.index("as $$") + 5: fn.rindex("$$")]
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", b).encode()).hexdigest()


OLD = {k: bodies((MIG / f).read_text(encoding="utf-8"))[k] for k, f in SOURCE_OF.items()}
NEW = bodies(NEW_TEXT)


def split(name):
    new = NEW[name]
    gate_at = new.index(GATE)
    start = new.rindex(REFUSAL, 0, gate_at) + len(REFUSAL)
    return new, start, gate_at


class SpendControlsSecondFactor(unittest.TestCase):
    def test_it_replaces_exactly_the_six_functions_and_nothing_else(self):
        self.assertEqual(sorted(NEW), sorted(SOURCE_OF))
        low = NEW_TEXT.lower()
        for word in ("policy", "grant_credits", "api_adjust_balance", "friend_invite", "channel_token", "create table",
                     "alter table", "drop "):
            self.assertNotIn(word, re.sub(r"--[^\n]*", "", low), word)

    def test_no_later_file_replaced_a_source_body_before_0289(self):
        for f in sorted(MIG.glob("*.sql")):
            if f.name[:4] >= "0289":
                continue
            again = set(bodies(f.read_text(encoding="utf-8"))) & set(SOURCE_OF)
            self.assertEqual(again - {k for k, v in SOURCE_OF.items() if v == f.name}, set(), f.name)

    def test_each_body_is_its_sources_plus_one_gate_right_after_the_existing_refusal(self):
        for name in SOURCE_OF:
            new, start, gate_at = split(name)
            between = new[start:gate_at]
            self.assertTrue(all(ln.strip().startswith("--") for ln in between.splitlines() if ln.strip()), name)
            self.assertEqual(new[:start] + new[gate_at + len(GATE):], OLD[name], name)
            self.assertEqual(new.count("admin_aal_ok()"), 1, name)
            self.assertNotIn("credits_trusted_caller", new, name)

    def test_the_refusal_is_the_one_0182s_set_internal_raises(self):
        set_internal = bodies((MIG / "0182_owner_analytics.sql").read_text(encoding="utf-8"))["owner_analytics_set_internal"]
        self.assertIn(GATE, set_internal)

    def test_settings_and_grants_are_the_sources(self):
        for name in SOURCE_OF:
            self.assertIn("security definer set search_path = public, pg_temp", NEW[name][: NEW[name].index("as $$")], name)
            self.assertIn(f"revoke all on function public.{name}(", NEW_TEXT)
            self.assertIn(f"grant execute on function public.{name}(", NEW_TEXT)
        self.assertEqual(NEW_TEXT.count(" to authenticated;"), len(SOURCE_OF))
        self.assertNotIn("service_role;", NEW_TEXT.split("-- 1.")[1].replace("from public, anon, authenticated, service_role;", ""))

    def test_every_guard_is_in_the_first_statement(self):
        first_do = NEW_TEXT.index("do $$")
        self.assertLess(first_do, NEW_TEXT.index("create or replace function"))
        guard = NEW_TEXT[first_do: NEW_TEXT.index("end $$;", first_do)]
        for name in SOURCE_OF:
            self.assertIn(f"public.{name}(", guard)
            self.assertIn(md5_of(OLD[name]), guard)
            self.assertIn(md5_of(NEW[name]), guard)
        for needle in ("pg_get_userbyid(p.proowner) = 'postgres'", "p.prosecdef", "p.proconfig = array['search_path=public, pg_temp']"):
            self.assertIn(needle, guard)

    def test_hashes_agree_between_the_files_and_the_lab(self):
        for name in SOURCE_OF:
            old, new = md5_of(OLD[name]), md5_of(NEW[name])
            self.assertNotEqual(old, new)
            for text in (NEW_TEXT, ROLLBACK_TEXT, LAB):
                self.assertIn(old, text, name)
                self.assertIn(new, text, name)

    def test_end_state_asserts_owner_definer_search_path_and_grants(self):
        end = NEW_TEXT[NEW_TEXT.rindex("do $$"):]
        for needle in ("pg_get_userbyid(p.proowner) = 'postgres'", "p.prosecdef", "p.proconfig = array['search_path=public, pg_temp']",
                       "has_function_privilege('authenticated', fn, 'EXECUTE')", "has_function_privilege('anon', fn, 'EXECUTE')",
                       "has_function_privilege('service_role', fn, 'EXECUTE')", "a.grantee = 0"):
            self.assertIn(needle, end)

    def test_the_rollback_takes_out_exactly_the_migrations_hunks(self):
        for name in SOURCE_OF:
            new, start, gate_at = split(name)
            self.assertIn("$h$" + new[start:gate_at + len(GATE)] + "$h$", ROLLBACK_TEXT, name)
        self.assertTrue(ROLLBACK_TEXT.count("do $rb$") == 1 and ROLLBACK_TEXT.rstrip().endswith("end $rb$;"))

    def test_no_backslash_and_no_transaction_statements(self):
        for text in (NEW_TEXT, ROLLBACK_TEXT):
            self.assertNotIn(chr(92), text)
            self.assertIsNone(re.search(r"(?im)^\s*(begin|commit)\s*;", text))

    def test_the_docs_and_the_ledger_name_the_file(self):
        self.assertIn("## 0289", DOCS)
        self.assertIn("0289_spend_controls_second_factor.sql", DOCS)
        self.assertIn("rollback_0289_spend_controls_second_factor.sql", DOCS)
        for rid in ("BR-1286-03", "BR-1289-04"):
            row = [ln for ln in LEDGER.splitlines() if ln.startswith(f"| {rid} |")]
            self.assertEqual(len(row), 1, rid)
        self.assertIn("| fixed |", [ln for ln in LEDGER.splitlines() if ln.startswith("| BR-1289-04 |")][0])


if __name__ == "__main__":
    unittest.main()
