"""Static pins on migration 0275 (a failure never costs a Nightshift AI turn, and says why) and its rollback.

What would break, and which test says so: a backslash an apply tool could rewrite; a body that is not the one the lab's guard list
(tests/security/sec_brain_m1_0275.py) names, in the file or in its rollback; the closed code set drifting from the app's
(command-center/lib/brain/failure.ts) or from the table's CHECK; the orphan interval drifting from the routes' maxDuration it is
derived from; a grant that opens the internal helpers or closes the label to the person. The behaviour is the lab's
(tests/security/test_sec_brain_m1_0275.py); these run without a database.
"""

from __future__ import annotations

import hashlib
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests" / "security"))

import sec_brain_m1_0275 as m1  # noqa: E402

MIGRATION = ROOT / "supabase" / "migrations" / "0275_ai_chat_failure_forgiveness.sql"
ROLLBACK = ROOT / "docs" / "sql" / "rollback_0275_ai_chat_failure_forgiveness.sql"
TOKEN = "<0275:backslash>"


def fold_md5(body: str) -> str:
    """The guard's md5: regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')."""
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", body).encode()).hexdigest()


def bodies(text: str) -> dict[str, str]:
    """{signature head: prosrc} of every create-or-replace of a replaced function in a file, the EXECUTE'd one with its token
    turned back into a backslash."""
    out = {}
    for sig in m1.REPLACED:
        name = sig.split("(")[0]
        i = text.find(f"create or replace function {name}(")
        assert i >= 0, (name, "not in the file")
        a = text.index("as $$", i) + len("as $$")
        end = text.find("$$$fn0275$", a)
        b = end if end >= 0 and end < text.find("\n$$;", a) + 10 else text.index("\n$$;", a) + 1
        out[sig] = text[a:b].replace(TOKEN, "\\")
    return out


class Migration0275Test(unittest.TestCase):
    def setUp(self):
        self.sql = MIGRATION.read_text(encoding="utf-8")
        self.rb = ROLLBACK.read_text(encoding="utf-8")

    def test_neither_file_holds_a_backslash(self):
        self.assertNotIn("\\", self.sql)
        self.assertNotIn("\\", self.rb)

    def test_each_body_in_the_file_is_the_lab_guards_new_body(self):
        for sig, md5 in ((s, now_) for s, _was, now_ in m1.GUARD):
            self.assertEqual(fold_md5(bodies(self.sql)[sig]), md5, sig)

    def test_each_body_in_the_rollback_is_the_earlier_one(self):
        for sig, was, _now in m1.GUARD:
            self.assertEqual(fold_md5(bodies(self.rb)[sig]), was, sig)

    def test_the_files_guards_name_both_md5s_of_every_body(self):
        for sig, was, now_ in m1.GUARD:
            self.assertIn(f"('{sig}', '{was}', '{now_}')", self.sql, sig)
            self.assertIn(f"('{sig}', '{now_}')", self.rb, sig)
            self.assertIn(f"('{sig}', '{was}')", self.rb, sig)

    def test_the_earlier_bodies_are_the_ones_on_main(self):
        """The md5 each body is written on is the body its own file on main creates: 0199, 0226, 0232 and 0261."""
        src = {
            "public.ai_chat_used(uuid)": "0199_studio_ai_chat.sql",
            "public.ai_chat_trial_left(uuid)": "0199_studio_ai_chat.sql",
            "public.ai_chat_plan_begin(uuid, bigint, integer)": "0226_org_spender_everywhere.sql",
            "public.ai_chat_film_plan_begin(uuid, uuid, integer)": "0232_ai_chat_film_plan_leases.sql",
            "brain_private.ai_chat_research_attempt(uuid, text, text)": "0261_ai_chat_research_attempt.sql",
        }
        for sig, was, _now in m1.GUARD:
            if sig not in src:
                continue
            text = (ROOT / "supabase" / "migrations" / src[sig]).read_text(encoding="utf-8")
            # 0226 holds more than one body of the name only for reserve_turn (excluded here); the last one is the live one.
            name = sig.split("(")[0]
            i = text.rfind(f"create or replace function {name}(")
            a = text.index("as $$", i) + len("as $$")
            b = text.index("\n$$;", a) + 1
            self.assertEqual(fold_md5(text[a:b]), was, sig)
        text = (ROOT / "supabase" / "migrations" / "0232_ai_chat_film_plan_leases.sql").read_text(encoding="utf-8")
        i = text.index("create or replace function public.ai_chat_reserve_turn(")
        a = text.index("as $$", i) + len("as $$")
        b = text.index("$$$fn0232$", a)
        self.assertEqual(fold_md5(text[a:b].replace("<0232:backslash>", "\\")), m1.GUARD[2][1])

    def test_the_closed_codes_are_the_apps_and_the_checks(self):
        check = re.search(r"add constraint ai_chat_calls_error_code_check check \((.*?)\)\);", self.sql, re.S).group(1)
        self.assertEqual(set(re.findall(r"'([a-z_]+)'", check)), set(m1.CODES))
        label = re.search(r"if p_code is null or p_code not in \((.*?)\) then", self.sql, re.S).group(1)
        self.assertEqual(set(re.findall(r"'([a-z_]+)'", label)), set(m1.CODES))
        ts = (ROOT / "command-center" / "lib" / "brain" / "failure.ts").read_text(encoding="utf-8")
        block = re.search(r"export const FAILURE_CODES = \[(.*?)\] as const;", ts, re.S).group(1)
        self.assertEqual(set(re.findall(r'"([a-z_]+)"', block)), set(m1.CODES))
        # Every LlmFailure the routes finish as vendor_error is a code: all but the three finished otherwise.
        llm = (ROOT / "command-center" / "lib" / "server" / "brain" / "llm.ts").read_text(encoding="utf-8")
        union = re.search(r"export type LlmFailure =(.*?);", llm, re.S).group(1)
        names = set(re.findall(r'"([a-z_]+)"', union))
        self.assertEqual(names - {"not_configured", "vendor_refused", "output_too_long"}, set(m1.CODES))

    def test_the_orphan_interval_is_twice_the_routes_max_duration(self):
        self.assertIn(f"p_created_at < now() - interval '{m1.ORPHAN_AFTER_S} seconds'", self.sql)
        for route in ("turn", "film"):
            text = (ROOT / "command-center" / "app" / "api" / "brain" / route / "route.ts").read_text(encoding="utf-8")
            self.assertEqual(int(re.search(r"export const maxDuration = (\d+);", text).group(1)) * 2, m1.ORPHAN_AFTER_S, route)

    def test_the_predicate_reads_the_databases_clock_against_the_rows_own_time(self):
        pred = re.search(r"create or replace function public\.ai_chat_call_charged\(.*?\$\$;", self.sql, re.S).group(0)
        self.assertIn("now()", pred)
        self.assertNotIn("clock_timestamp", pred)
        self.assertNotIn("current_setting", pred)
        self.assertIn("language sql stable", pred)

    def test_the_platforms_global_count_still_counts_every_row(self):
        self.assertIn("if (select count(*) from public.ai_chat_calls c where c.created_at > now() - interval '24 hours') "
                      ">= st.global_daily then", re.sub(r"\s+", " ", self.sql))

    def test_the_grants_open_the_label_to_a_signed_in_person_and_nothing_else_new(self):
        flat = re.sub(r"\s+", " ", self.sql)
        self.assertIn("grant execute on function public.ai_chat_call_failure(uuid, text) to authenticated;", flat)
        for internal in ("public.ai_chat_call_charged(text, integer, timestamptz)", "public.ai_chat_forgiven_by(uuid)",
                         "public.ai_chat_ceiling_by(uuid)"):
            self.assertIn(f"revoke all on function {internal} from public, anon, authenticated, service_role;", flat)
            self.assertNotIn(f"grant execute on function {internal}", flat)
        self.assertNotRegex(flat, r"grant [a-z, ]+ on (table )?public\.ai_chat_calls")
        self.assertIn("grant execute on function brain_private.ai_chat_research_attempt(uuid, text, text) to authenticated;", flat)

    def test_the_label_function_is_a_definer_with_a_pinned_search_path(self):
        fn = re.search(r"create or replace function public\.ai_chat_call_failure\(.*?\$\$;", self.sql, re.S).group(0)
        self.assertIn("security definer set search_path = public, pg_temp", fn)
        for word in ("call_not_found", "call_not_failed", "call_already_labeled", "call_label_expired", "interval '15 minutes'",
                     "x.user_id = v_user", "for update"):
            self.assertIn(word, fn)

    def test_the_ceiling_is_keyed_on_the_person_alone(self):
        fn = re.search(r"create or replace function public\.ai_chat_forgiven_by\(.*?\$\$;", self.sql, re.S).group(0)
        where = re.search(r"where (.*)\$\$;", fn, re.S).group(1)
        self.assertIn("c.user_id = p_user", where)
        for scope in ("org_id", "session_id", "channel"):
            self.assertNotIn(scope, where)
        self.assertIn("perform public.creative_refuse('chat_model_failing'", self.sql)

    def test_only_not_configured_a_zero_output_failure_and_an_orphan_are_forgiven(self):
        # Lens L-M3: not_sent, refused and vendor_refused stay charged to the person and on the trial (0232 and Breach on 0199).
        fn = re.search(r"create or replace function public\.ai_chat_call_charged\(.*?\$\$;", self.sql, re.S).group(0)
        for kept in ("not_sent", "'refused'", "vendor_refused"):
            self.assertNotIn(kept, fn)
        trial = re.search(r"create or replace function public\.ai_chat_trial_left\(.*?\$\$;", self.sql, re.S).group(0)
        self.assertNotIn("or c.outcome in", trial)

    def test_the_ceiling_counts_calls_in_flight_and_every_begin_checks_it(self):
        # Breach BR-M1-01: pending calls count toward the ceiling; ai_chat_forgiven_by (the charged count's deduction) does not.
        fn = re.search(r"create or replace function public\.ai_chat_ceiling_by\(.*?\$\$;", self.sql, re.S).group(0)
        self.assertIn("c.outcome = 'pending' or not public.ai_chat_call_charged", fn)
        self.assertIn("c.user_id = p_user", fn)
        forgiven = re.search(r"create or replace function public\.ai_chat_forgiven_by\(.*?\$\$;", self.sql, re.S).group(0)
        self.assertNotIn("pending", forgiven)
        for name in ("ai_chat_reserve_turn", "ai_chat_plan_begin", "ai_chat_film_plan_begin"):
            body = re.search(rf"create or replace function public\.{name}\(.*?\n\$\$", self.sql, re.S).group(0)
            self.assertIn("ai_chat_ceiling_by(v_user) >=", re.sub(r"\s+", " ", body).replace("v_ceiling >=", "ai_chat_ceiling_by(v_user) >="), name)
            self.assertIn("'failed=%s in_flight=%s limit=%s until=%s'", body, name)

    def test_the_finish_turn_body_is_not_touched(self):
        self.assertNotIn("create or replace function public.ai_chat_finish_turn", self.sql)
        self.assertNotIn("create or replace function public.ai_chat_finish_turn", self.rb)

    def test_it_is_one_transaction_with_a_verify_block_and_names_its_rollback(self):
        self.assertIn("APPLY AS ONE TRANSACTION", self.sql)
        self.assertIn("-- Verify (read-only", self.sql)
        self.assertIn("docs/sql/rollback_0275_ai_chat_failure_forgiveness.sql", self.sql)
        self.assertTrue(self.rb.lstrip().startswith("-- rollback_0275"))
        self.assertIn("begin;", self.rb)
        self.assertIn("commit;", self.rb)

    def test_no_model_or_vendor_is_named_in_the_new_comments(self):
        # The new lines only (the replaced bodies keep their earlier text, and the predicate names no model).
        new = "\n".join(ln for ln in self.sql.splitlines() if ln.lstrip().startswith("--") and "0275" in ln)
        for word in ("claude", "sonnet", "gpt", "gemini", "anthropic", "openai"):
            self.assertNotIn(word, new.lower())


if __name__ == "__main__":
    unittest.main()
