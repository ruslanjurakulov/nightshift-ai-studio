"""supabase/migrations/0286_owner_reads_second_factor.sql — the owner analytics reads of 0182, 0184 and 0185 ask 0107's gate.

SQL does not run in this suite (tests/security/test_sec_owner_reads_aal_0286.py does, against a real Postgres). These pin what must
not change by accident: each new body is its source file's plus exactly the one second-factor hunk, placed after the owner check (a non-owner
still learns nothing) and before any read or argument check; the refusal is the one 0182's own gated functions raise, so the app
can say "enter your code"; the guard, the end state and the lab agree on the hashes, recomputed from the files; the rollback puts
back the earlier text byte for byte; neither file holds a backslash; and the docs and the lab name the file.
"""

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
OLD_TEXT = (MIG / "0182_owner_analytics.sql").read_text(encoding="utf-8")
SOURCES = {
    "0182": OLD_TEXT,
    "0184": (MIG / "0184_owner_costs.sql").read_text(encoding="utf-8"),
    "0185": (MIG / "0185_owner_fx_rates.sql").read_text(encoding="utf-8"),
}
NEW_TEXT = (MIG / "0286_owner_reads_second_factor.sql").read_text(encoding="utf-8")
ROLLBACK_TEXT = (ROOT / "docs" / "sql" / "rollback_0286_owner_reads_second_factor.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "test_sec_owner_reads_aal_0286.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
# Which file last defined each read: the guard accepts that body, the rollback puts it back.
SOURCE_OF = {
    "owner_analytics_money": "0182", "owner_analytics_people": "0182", "owner_analytics_activity": "0182",
    "owner_analytics_jobs": "0182", "owner_analytics_internal_list": "0182", "owner_analytics_export_log": "0182",
    "owner_analytics_provider_spend": "0184", "owner_analytics_balances": "0184", "owner_analytics_costs": "0184",
    "owner_analytics_model_activity": "0184", "owner_analytics_fx_rates": "0185",
}
NAMES = tuple(SOURCE_OF)
OWNER_CHECK = "raise exception 'not available' using errcode = '42501';\n  end if;\n"
GATE = "  if not public.admin_aal_ok() then\n    raise exception 'mfa_required' using errcode = 'NS401';\n  end if;\n"


def bodies(text):
    out = {}
    for m in re.finditer(r"(?m)^create or replace function public\.(\w+)\(.*?^\$\$;", text, re.S):
        out[m.group(1)] = m.group(0)
    return out


def md5_of(fn):
    b = fn[fn.index("$$") + 2: fn.rindex("$$")]
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", b).encode()).hexdigest()


OLD = {k: bodies(SOURCES[src])[k] for k, src in SOURCE_OF.items()}
NEW = bodies(NEW_TEXT)
BACK = bodies(ROLLBACK_TEXT)


class SecondFactorHunk(unittest.TestCase):
    def test_it_replaces_exactly_the_eleven_reads(self):
        self.assertEqual(sorted(NEW), sorted(NAMES))
        self.assertEqual(sorted(OLD), sorted(NAMES))

    def test_each_body_is_its_sources_plus_the_gate_right_after_the_owner_check(self):
        for name in NAMES:
            new = NEW[name]
            at = new.index(OWNER_CHECK) + len(OWNER_CHECK)
            gate_at = new.index(GATE, at)
            between = new[at:gate_at]
            # Only the comment explaining the hunk sits between the owner check and the gate.
            self.assertTrue(all(line.strip().startswith("--") for line in between.splitlines() if line.strip()), (name, between))
            undone = new[:at] + new[gate_at + len(GATE):]
            self.assertEqual(undone, OLD[name], name)
            # The owner check is still the first statement: a non-owner gets 42501 before the gate is asked.
            self.assertLess(new.index("owner_analytics_is_owner()"), gate_at, name)

    def test_the_refusal_is_the_one_0182s_gated_functions_already_raise(self):
        gated = [b for n, b in bodies(OLD_TEXT).items() if "admin_aal_ok()" in b]
        self.assertEqual(sorted(n for n, b in bodies(OLD_TEXT).items() if "admin_aal_ok()" in b),
                         ["owner_analytics_record_export", "owner_analytics_set_internal"])
        for b in gated:
            self.assertIn("raise exception 'mfa_required' using errcode = 'NS401';", b)

    def test_owner_setting_and_grants_are_the_sources(self):
        for name in NAMES:
            head = NEW[name][: NEW[name].index("$$")]
            self.assertIn("security definer set search_path = public, pg_temp", head, name)
            self.assertIn(f"grant execute on function public.{name}(", NEW_TEXT)
        self.assertEqual(NEW_TEXT.count("revoke all on function public.owner_analytics_"), len(NAMES))
        self.assertEqual(NEW_TEXT.count(" to authenticated;"), len(NAMES))
        self.assertNotIn("security invoker", NEW_TEXT)

    def test_guard_end_state_and_lab_agree_on_hashes_recomputed_from_the_files(self):
        for name in NAMES:
            old, new = md5_of(OLD[name]), md5_of(NEW[name])
            self.assertNotEqual(old, new)
            for text in (NEW_TEXT, ROLLBACK_TEXT, LAB):
                self.assertIn(old, text, name)
                self.assertIn(new, text, name)
            # The end state asserts the new body, the rollback's end state the old one.
            self.assertIn(f"'public.{name}(", NEW_TEXT)

    def test_end_state_asserts_owner_definer_search_path_and_grants(self):
        for text in (NEW_TEXT, ROLLBACK_TEXT):
            for needle in ("pg_get_userbyid(p.proowner) = 'postgres'", "p.prosecdef",
                           "p.proconfig @> array['search_path=public, pg_temp']",
                           "has_function_privilege('authenticated', fn, 'EXECUTE')",
                           "has_function_privilege('anon', fn, 'EXECUTE')",
                           "has_function_privilege('service_role', fn, 'EXECUTE')", "a.grantee = 0"):
                self.assertIn(needle, text)

    def test_the_rollback_puts_the_earlier_text_back(self):
        self.assertEqual(BACK, OLD)
        for name in NAMES:
            m = re.search(rf"comment on function public\.{name}\(.*?';\n", SOURCES[SOURCE_OF[name]], re.S)
            self.assertIn(m.group(0), ROLLBACK_TEXT, name)
        self.assertTrue(ROLLBACK_TEXT.count("begin;") == 1 and ROLLBACK_TEXT.rstrip().endswith("commit;"))

    def test_no_backslash_anywhere(self):
        self.assertNotIn("\\", NEW_TEXT)
        self.assertNotIn("\\", ROLLBACK_TEXT)

    def test_the_docs_name_the_file_and_its_rollback(self):
        self.assertIn("## 0286", DOCS)
        self.assertIn("0286_owner_reads_second_factor.sql", DOCS)
        self.assertIn("rollback_0286_owner_reads_second_factor.sql", DOCS)


    def test_no_owner_analytics_read_is_left_without_the_gate(self):
        # Lens M1: the first draft gated four and left seven. Every owner_analytics_* function that is a read (not the owner
        # check, a helper, or a write that already asks the gate) must be one 0286 gates, in whichever file last defined it.
        latest = {}
        for f in sorted(MIG.glob("*.sql")):
            if f.name >= "0286":
                continue
            for name, body in bodies(f.read_text(encoding="utf-8")).items():
                if name.startswith("owner_analytics_"):
                    latest[name] = body
        helpers = {"owner_analytics_is_owner", "owner_analytics_internal_org_ids", "owner_analytics_sales_all"}
        ungated = sorted(n for n, b in latest.items()
                         if n not in helpers and "admin_aal_ok()" not in b and "owner_analytics_is_owner()" in b)
        self.assertEqual(ungated, sorted(NAMES))

    def test_the_comments_name_0286(self):
        for name in NAMES:
            m = re.search(rf"comment on function public\.{name}\(.*?';\n", NEW_TEXT, re.S)
            self.assertIn("and 0286:", m.group(0), name)
            self.assertIn("(NS401 otherwise)", m.group(0), name)


if __name__ == "__main__":
    unittest.main()
