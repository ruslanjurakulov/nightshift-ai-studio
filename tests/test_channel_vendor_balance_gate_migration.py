"""supabase/migrations/0285_channel_vendor_balance_gate.sql and its rollback, read as text (BR-L-235).

SQL does not run here: tests/security/test_sec_channel_vendor_balance_gate_0285.py runs it against a real Postgres. These pins say what
would break without a database: the file taking a transaction of its own (the Supabase integration applies merged migrations in its
own), the guard moving below the first change, a hunk losing its marker (the rollback finds hunks by their markers), a door dropped
from the list, the record becoming readable by members, the browser reaching the state, or the refusal naming the vendor's money.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SQL = (ROOT / "supabase" / "migrations" / "0285_channel_vendor_balance_gate.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0285_channel_vendor_balance_gate.sql").read_text(encoding="utf-8")
MIGRATIONS_DOC = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
MARKER, CLOSE = "-- 0285 channel vendor balance gate {", "-- } 0285"
DOORS = ("approve_storyboard", "request_scene_regenerate", "start_series_episode", "api_create_video", "oauth_create_video")


def code(text: str) -> list[str]:
    return [ln for ln in text.splitlines() if ln.strip() and not ln.lstrip().startswith("--")]


class TheFile(unittest.TestCase):
    def test_no_transaction_of_its_own_and_the_guard_first(self):
        for text in (SQL, ROLLBACK):
            self.assertFalse([ln for ln in code(text) if re.fullmatch(r"(?i)(begin|commit|start transaction|rollback)\s*;", ln.strip())])
        lines = code(SQL)
        self.assertEqual(lines[0].strip(), "set local lock_timeout = '5s';")
        self.assertEqual(lines[1].strip(), "do $$")
        first_change = min(SQL.index(w) for w in ("create or replace function", "create table", "alter table"))
        self.assertLess(SQL.index("0285 needs 0273"), first_change)

    def test_everything_after_the_guard_is_written_to_run_twice(self):
        self.assertNotRegex(SQL, r"(?im)^\s*create (table|trigger|function|index) (?!if not exists|or replace)")
        self.assertIn("create table if not exists public.render_job_vendor_balance", SQL)
        self.assertIn("create or replace trigger render_jobs_vendor_balance", SQL)
        self.assertIn("on conflict (render_job_id) do nothing", SQL)
        # A replay skips a body that carries its hunk intact, and refuses one whose hunk was altered, naming it.
        self.assertIn("elsif strpos(def, r.hunk || r.anchor) = 0 then", SQL)
        self.assertIn("carries the 0285 marker but not 0285''s hunk", SQL)

    def test_every_door_gets_one_marked_hunk_and_repurpose_is_named_as_not_gated(self):
        for fn in DOORS:
            self.assertIn(f"'{fn}',\n", SQL, fn)
        self.assertEqual(len(re.findall(r"\$h\$ +" + re.escape(MARKER), SQL)), len(DOORS))
        self.assertEqual(len(re.findall(r"\n +" + re.escape(CLOSE) + r"\n\$h\$\)", SQL)), len(DOORS))
        self.assertIn("request_repurpose ('rp-' hold) cuts clips from the existing master", SQL)

    def test_the_api_doors_answer_a_typed_503_and_never_raise_inside_their_when_others(self):
        self.assertEqual(SQL.count("public.api_err(503, 'provider_unavailable'"), 2)
        hunks = re.findall(r"\$h\$ +" + re.escape(MARKER) + r".*?" + re.escape(CLOSE), SQL, re.S)
        api = [h for h in hunks if "api_err" in h]
        self.assertEqual(len(api), 2)
        for h in api:
            self.assertNotIn("run_vendor_balance_gate", h)

    def test_who_may_reach_what(self):
        self.assertIn("grant execute on function public.run_vendor_balance_state(text, text, jsonb, text, text) to service_role;", SQL)
        self.assertIn("grant execute on function public.run_vendor_balance_check(text, jsonb) to authenticated;", SQL)
        self.assertNotRegex(SQL, r"grant execute on function public\.run_vendor_balance_(state|gate)\([^)]*\) to (anon|authenticated)")
        self.assertIn("alter table public.render_job_vendor_balance enable row level security;", SQL)
        self.assertIn("using ((select public.is_platform_admin()))", SQL)
        self.assertNotRegex(SQL, r"grant (insert|update|delete)[^;]*render_job_vendor_balance")
        self.assertIn("accessible_channel_ids('admin')", SQL)

    def test_the_words_name_the_role_never_the_money(self):
        for m in re.findall(r"'((?:the %s service|A service)[^']*)'", SQL):
            self.assertNotRegex(m.lower(), r"fund|balance|top.?up|credit")
        self.assertIn("'provider_unavailable'", SQL)

    def test_unknown_and_unresolved_are_recorded_never_counted_as_enough(self):
        self.assertIn("check (state in ('ok', 'low', 'empty', 'unknown', 'unresolved', 'unchecked'))", SQL)
        self.assertIn("perform public.provider_balance_alert('provider.balance_unknown', v);", SQL)
        self.assertIn("'unresolved'", SQL)

    def test_it_ends_with_a_verify_block(self):
        self.assertIn("-- Verify (the SQL editor, after applying; every column should read true):", SQL)
        self.assertIn("-- Verify (every column should read true):", ROLLBACK)


class TheRollback(unittest.TestCase):
    def test_it_takes_each_hunk_out_by_its_markers_and_refuses_rather_than_break_a_body(self):
        for fn in DOORS:
            self.assertIn(f"public.{fn}(", ROLLBACK, fn)
        self.assertIn("carries the opening marker but not a closing one after it", ROLLBACK)
        self.assertIn("still call a run vendor gate function, so nothing is dropped", ROLLBACK)
        self.assertIn("drop trigger if exists render_jobs_vendor_balance on public.render_jobs;", ROLLBACK)
        self.assertNotIn("drop table", ROLLBACK.lower(), "the recorded states are kept")


class TheDocs(unittest.TestCase):
    def test_the_migrations_doc_says_where_it_goes_and_what_it_changes(self):
        self.assertIn("## 0285 — The channel pipeline's vendor balance gate (BR-L-235)", MIGRATIONS_DOC)
        self.assertIn("after 0273", MIGRATIONS_DOC[MIGRATIONS_DOC.index("## 0285"):][:600])
        self.assertIn("**No effect today.**", MIGRATIONS_DOC)


if __name__ == "__main__":
    unittest.main()
