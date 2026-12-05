"""Migration 0280 (at most 5 refused credit-paid creative jobs per organization per rolling 24 hours), pinned as text.

What would break, and which test says so:

* a replaced body drifting from the live one it was built on (a price, hold, acknowledgement, spender check or refusal silently
  altered): each of the four is the latest earlier body plus ONE inserted, marked 0280 block, and nothing deleted or changed;
* the gate moving before an idempotent replay is answered (a job already made would be refused), or after the price, the
  acknowledgement, the ceiling, the hold or the job row (something would be held first: rule 6);
* a workflow started at the limit, or a waiting step reading "your plan's runs are busy" (rule 5);
* a code that is not shown to be the customer's doing counted against them (an outage, a quota, our worker or adapter, an
  unclassified provider_error, a media library this worker cannot read, a model switched off), a Film Studio take's job counted,
  or one of theirs not counted; the operator's credits-exempt organization capped;
* the API answering anything but 429 failed_job_limit, or showing a count it could not read (rule 5);
* a backslash in the file or its rollback (the live apply path rewrites them);
* md5 pins that no longer describe the files, a rollback that does not put the earlier bodies back verbatim, the replay hazard
  (0083 has no guard) not documented, the numbering or the docs not naming 0280.

The lab (tests/security/test_sec_failed_job_cap.py) runs the same file on a real PostgreSQL; this test needs none.
"""

from __future__ import annotations

import difflib
import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
M0280 = (MIG / "0280_failed_job_cap.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0280_failed_job_cap.sql").read_text(encoding="utf-8")
MIGRATIONS_DOC = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
#: How a backslash is spelled inside the EXECUTE that carries api_creative_refusal (0192's body holds two).
TOKEN = "<0280:backslash>"

# name -> (the file it was built on, md5 before (the live body), md5 after)
REPLACED = {
    "create_creative_job": ("0231_cancel_audit.sql", "88c83aa87050731c96ce8a0a5bb28b0a", "4ec51098e77b61fdc03e3b027413eda2"),
    "start_workflow_run": ("0226_org_spender_everywhere.sql", "04d4ac338fbce93ceec279aac3fce89d", "e5a8329f633cb446618259c3f36bc34f"),
    "workflow_advance_locked": ("0231_cancel_audit.sql", "37fda6dc6caf182483f10314d166579c", "1f9eb83425828cb20d7061cf2b391efd"),
    "api_creative_refusal": ("0192_adult_attestation.sql", "2553f7ab2715949762b6fc6fd7cf3300", "bc90eed67f261e1ac33a1b00a212e8b1"),
}
NEW_FUNCTIONS = {
    "creative_failed_job_codes": "d677baf7f22b8d239252159aaf3e09ca",
    "creative_failed_job_gate": "7c3d2a96ef9fdceea374acbc42a14a48",
}
COUNTED = ["policy", "source_too_large"]
# Codes the worker, the adapters or the database write that are NOT shown to be the customer's doing (modules/capabilities/base.py,
# modules/creative_worker.py, 0036, 0124, 0126). provider_error is error_code_of's default for an exception without a code;
# source_unavailable is also what the worker writes when it cannot read the media library.
NOT_THE_CUSTOMERS = ["bad_request", "invalid_params", "provider_error", "source_unavailable", "unavailable", "unreachable", "network", "rate_limited", "quota",
                     "provider_quota", "auth", "not_configured", "plan_required", "not_found", "bad_response",
                     "vendor_tool_unsupported", "adapter_missing", "worker_error", "worker_lost", "submit_interrupted",
                     "provider_timeout", "output_lost", "result_not_stored", "library_unavailable", "credits_unavailable",
                     "hold_below_quote", "no_credit_hold", "hold_not_open", "payer_not_supported", "mode_not_supported",
                     "style_unavailable", "capability_not_supported", "region_editor_off", "model_temporarily_off",
                     "no_region_applied", "region_quote_mismatch"]


def definition(text: str, name: str) -> str:
    """The function's CREATE statement, ending in $$;. One carried through EXECUTE (its body holds a backslash) is read with the
    token turned back into the backslash it stands for, the way replace(..., chr(92)) runs it."""
    m = re.search(rf"^(?:  execute replace\(\$(?:fn|rb)0280\$)?(create or replace function public\.{re.escape(name)}\(.*?^\$\$(?:;$|\$(?:fn|rb)0280\$))",
                  text, re.S | re.M)
    assert m, name
    out = m.group(1)
    if not out.endswith("$$;"):
        out = out[: out.rindex("$$$") + 2] + ";"
    return out.replace(TOKEN, chr(92))


def pg_md5(defn: str) -> str:
    """md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')), the hash this file's drift guard uses."""
    body = defn.split("as $$", 1)[1].rsplit("$$;", 1)[0]
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", body).encode()).hexdigest()


def code(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


def latest(name: str, before: str = "0280") -> str:
    out = None
    for p in sorted(MIG.glob("*.sql")):
        if p.name[:4] >= before:
            continue
        if re.search(rf"create or replace function public\.{re.escape(name)}\(", p.read_text(encoding="utf-8")):
            out = p.name
    return out


class BuiltOnTheEarlierBodies(unittest.TestCase):
    def test_each_replaced_body_is_the_earlier_one_plus_one_inserted_marked_block(self):
        for name, (src, _old, _new) in REPLACED.items():
            old = definition((MIG / src).read_text(encoding="utf-8"), name).splitlines()
            new = definition(M0280, name).splitlines()
            ops = [op for op in difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes() if op[0] != "equal"]
            self.assertEqual([op[0] for op in ops], ["insert"], name)
            self.assertIn("0280", "\n".join(new[ops[0][3]:ops[0][4]]), f"{name}: the inserted block names 0280")

    def test_the_earlier_body_is_the_latest_one_before_0280(self):
        for name, (src, *_rest) in REPLACED.items():
            self.assertEqual(latest(name), src, f"{name} was redefined after {src}: rebuild 0280 on the newer body")

    def test_the_md5_pins_describe_the_bodies(self):
        for name, (src, old, new) in REPLACED.items():
            self.assertEqual(pg_md5(definition((MIG / src).read_text(encoding="utf-8"), name)), old, name)
            self.assertEqual(pg_md5(definition(M0280, name)), new, name)
            # The drift guard, the end state and the rollback all name both.
            self.assertIn(f"'{old}', '{new}'", M0280, name)
            self.assertIn(f"'{new}'", ROLLBACK, name)
            self.assertIn(f"'{old}'", ROLLBACK, name)
        for name, want in NEW_FUNCTIONS.items():
            self.assertEqual(pg_md5(definition(M0280, name)), want, name)
            self.assertIn(f"'{want}'", M0280)

    def test_it_defines_exactly_these_functions_and_one_index_and_no_table(self):
        self.assertEqual(sorted(re.findall(r"create or replace function public\.(\w+)\(", M0280)),
                         sorted([*REPLACED, *NEW_FUNCTIONS]))
        self.assertEqual(re.findall(r"create index if not exists (\w+) on public\.creative_jobs \(([^)]*)\)", M0280),
                         [("creative_jobs_failed_window_idx", "org_id, status, finished_at")])
        outside = re.sub(r"(?ms)^create or replace function public\.\w+\(.*?^\$\$(?:;$|\$fn0280\$)", "", code(M0280))
        self.assertNotRegex(outside, r"(?i)\b(create table|alter table|insert into|update public|delete from|drop )")

    def test_the_grants_are_restated_and_the_new_functions_are_nobodys(self):
        self.assertIn("grant execute on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) to authenticated;", M0280)
        self.assertIn("grant execute on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) to authenticated;", M0280)
        for sig in ("creative_failed_job_codes()", "creative_failed_job_gate(uuid)", "workflow_advance_locked(uuid, boolean)",
                    "api_creative_refusal(text, text, text)"):
            self.assertIn(f"revoke all on function public.{sig} from public, anon, authenticated, service_role;", M0280)
            self.assertNotRegex(M0280, rf"grant execute on function public\.{re.escape(sig)}")


class TheGate(unittest.TestCase):
    def test_the_job_gate_comes_after_the_replay_and_before_the_price_the_hold_and_the_job(self):
        body = definition(M0280, "create_creative_job")
        gate = body.index("perform public.creative_failed_job_gate(p_org);")
        self.assertLess(body.index("return jsonb_build_object('job', public.creative_job_json(prior), 'replay', true);"), gate)
        self.assertLess(body.index("perform public.credit_account_lock(p_org);"), gate, "counted under the account lock")
        for later in ("q := public.creative_price(", "public.rights_acknowledgement_missing(", "price > p_max_credits",
                      "public.creative_platform_reserve(", "insert into public.creative_jobs"):
            self.assertLess(gate, body.index(later), later)

    def test_the_workflow_gate_comes_after_the_replay_and_before_the_run_row(self):
        body = definition(M0280, "start_workflow_run")
        gate = body.index("perform public.creative_failed_job_gate(w.org_id);")
        self.assertLess(body.index("return public.workflow_run_json(prior.id) || jsonb_build_object('replay', true);"), gate)
        self.assertLess(body.index("perform public.credit_account_lock(w.org_id);"), gate)
        self.assertLess(gate, body.index("insert into public.workflow_runs"))

    def test_a_waiting_step_keeps_waiting_under_its_own_word(self):
        body = definition(M0280, "workflow_advance_locked")
        self.assertIn("wait_ := sqlstate in ('NS429', 'NS402');", body, "the cap passes like the run limit: the step waits")
        own = body.index("when sqlstate = 'NS429' and sqlerrm = 'failed_job_limit' then 'failed_job_limit'")
        self.assertLess(own, body.index("when sqlstate = 'NS429' then 'run_limit_reached'"), "the narrower word is read first")

    def test_the_counted_codes_are_the_customers_and_nothing_else(self):
        gate = definition(M0280, "creative_failed_job_codes")
        listed = re.findall(r"'([a-z_]+)'", gate.split("array[", 1)[1].split("]", 1)[0])
        self.assertEqual(listed, COUNTED)
        for c in NOT_THE_CUSTOMERS:
            self.assertNotIn(c, listed, c)
            self.assertIn(c, M0280.split("CHANGE (additive", 1)[0], f"the header says why {c} is not counted")

    def test_the_codes_left_out_are_written_for_our_own_failures_too(self):
        """Why provider_error and source_unavailable are not counted: the worker writes them for failures that are ours."""
        worker = (ROOT / "modules" / "creative_worker.py").read_text(encoding="utf-8")
        self.assertIn('def error_code_of(exc: BaseException, default: str = "provider_error")', worker)
        self.assertIn('raise _Refused("source_unavailable", "this worker cannot read the media library")', worker)

    def test_the_counted_codes_exist_in_the_worker_and_the_adapters(self):
        src = "\n".join(p.read_text(encoding="utf-8") for p in
                        [ROOT / "modules" / "creative_worker.py", ROOT / "modules" / "capabilities" / "base.py",
                         ROOT / "modules" / "media_library.py", ROOT / "modules" / "region_edit.py"])
        for c in COUNTED:
            self.assertIn(f'"{c}"', src, f"{c} is not a code anything writes: the list names a word nobody uses")

    def test_the_window_the_limit_the_exemption_and_the_refusal(self):
        gate = definition(M0280, "creative_failed_job_gate")
        self.assertIn("failed_job_limit constant integer := 5;", gate)
        # The unit is one refused vendor call: a failed job with a counted code, or each region the worker recorded as 'policy' in
        # a region edit that failed or completed (Breach, rounds 2 and 3). Both reads (the count and retry_at) say the same.
        self.assertEqual(gate.count("j.status in ('failed', 'completed') and j.finished_at > now() - interval '24 hours'"), 2)
        self.assertEqual(gate.count("and j.payer = 'credits'"), 2)
        self.assertEqual(gate.count("case when jsonb_typeof(j.result -> 'regions') = 'array' then r ->> 'code' = 'policy'"), 2)
        self.assertEqual(gate.count("else j.status = 'failed' and j.error_code = any (public.creative_failed_job_codes()) end"), 2)
        self.assertIn("public.credits_exempt(p_org)", gate)
        self.assertIn("offset n - failed_job_limit", gate, "retry_at is when the count drops below the limit")
        self.assertIn("perform public.creative_refuse('failed_job_limit',", gate)
        self.assertIn("format('failed=%s limit=%s retry_at=%s'", gate)
        self.assertIn("'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')), 'NS429');", gate)
        self.assertIn("frees at time zone 'UTC'", gate)

    def test_the_api_answer(self):
        body = definition(M0280, "api_creative_refusal")
        branch = body.split("if word = 'failed_job_limit' then", 1)[1].split("end if;\n      m :=", 1)[0]
        self.assertIn("[[:space:]]+limit=", branch, "the hunk's own pattern holds no backslash")
        self.assertEqual(branch.count("public.api_err(429, 'failed_job_limit',"), 2)
        self.assertIn("Nothing was held or charged.", branch)
        self.assertIn("contact support", branch)
        unknown = branch.split("if m is null then", 1)[1].split("end if;", 1)[0]
        self.assertNotRegex(unknown, r"\b\d+ generations|limit is|UTC|%s", "an unread count is never shown as a number (rule 5)")
        self.assertIn("'failed_jobs', m[1]::int, 'limit', m[2]::int", branch)
        # The minute the sentence names is rounded UP: a truncated hh:mm is before retry_at, and a retry then is refused again.
        self.assertIn("date_trunc('minute', (m[3] || 'T' || m[4] || ':' || m[5] || 'Z')::timestamptz + interval '59 seconds')", branch)
        # The plan's run limit keeps its own answer after the new branch.
        self.assertLess(body.index("if word = 'failed_job_limit' then"), body.index("'run_limit_reached'"))

    def test_retry_at_is_rounded_up_to_the_whole_second(self):
        gate = definition(M0280, "creative_failed_job_gate")
        rounding = gate.index("frees := date_trunc('second', frees) + case when frees > date_trunc('second', frees)")
        self.assertLess(rounding, gate.index("perform public.creative_refuse('failed_job_limit',"))


class TheRollbackAndTheDocs(unittest.TestCase):
    def test_the_rollback_puts_the_earlier_bodies_back_verbatim(self):
        for name, (src, _old, _new) in REPLACED.items():
            self.assertEqual(definition(ROLLBACK, name), definition((MIG / src).read_text(encoding="utf-8"), name), name)
            self.assertIn(f"-- {name}: {src[:4]}'s body, verbatim", ROLLBACK)
        for sig in ("creative_failed_job_gate(uuid)", "creative_failed_job_codes()"):
            self.assertIn(f"drop function if exists public.{sig};", ROLLBACK)
        self.assertIn("drop index if exists public.creative_jobs_failed_window_idx;", ROLLBACK)
        self.assertRegex(ROLLBACK, r"(?m)^begin;$")
        self.assertRegex(ROLLBACK, r"(?m)^commit;$")

    def test_the_file_says_how_to_apply_verify_and_undo_and_what_replay_does(self):
        self.assertIn("APPLY AS ONE TRANSACTION", M0280)
        self.assertIn("set local lock_timeout = '5s';", M0280)
        self.assertNotRegex(code(M0280), r"(?im)^\s*(begin|commit)\s*;")
        self.assertIn("-- Verify", M0280)
        self.assertIn("docs/sql/rollback_0280_failed_job_cap.sql", M0280)
        self.assertIn("0083, 0073 and 0036 have none", M0280)
        self.assertIn("THE RACE BOUND", M0280)

    def test_no_backslash_in_the_file_or_its_rollback_and_the_fold_is_posix(self):
        for name, text in (("migration", M0280), ("rollback", ROLLBACK)):
            self.assertNotIn(chr(92), text, f"the {name} holds a backslash: the live apply path rewrites them")
            self.assertIn("regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')", text, name)
            self.assertIn(f"'{TOKEN}', chr(92)", text, name)

    def test_the_migration_is_documented(self):
        section = re.split(r"\n## [^\n]*\(0280\)\n", MIGRATIONS_DOC, maxsplit=1)
        self.assertEqual(len(section), 2, "docs/MIGRATIONS.md has a 0280 section")
        for word in ("failed_job_limit", "rollback_0280_failed_job_cap.sql", "credits-exempt", "provider_error", "payer"):
            self.assertIn(word, section[1].split("\n## ", 1)[0], word)

    def test_the_number_is_unique_and_follows_every_file_it_is_built_on(self):
        numbers = sorted(p.name[:4] for p in MIG.glob("*.sql"))
        self.assertEqual(numbers.count("0280"), 1)
        self.assertEqual([p.name for p in MIG.glob("*_failed_job_cap.sql")], ["0280_failed_job_cap.sql"], "no older draft number")
        for n in ("0192", "0226", "0231"):
            self.assertIn(n, numbers)


if __name__ == "__main__":
    unittest.main()
