"""supabase/migrations/0274_music_price_exempt_from_minimum.sql — music is exempt from job_minimum, Lyria 3.5 sells at 24 credits
a track to every plan (stream S6, the owner's option B).

SQL runs in tests/security/test_sec_music_price_0274.py and test_sec_breach_music_price_0274.py (a real Postgres). These pin what
must not drift by accident: 0274's six bodies are 0265's creative_price, 0231's create_creative_job, 0064's
notify_creative_job_ended, 0063's operator_margin_report, 0187's workflow_quote_steps and 0226's start_workflow_run with only the
marked hunks added (take them out and the code is the earlier text, line for line); the merge-order rule heads the file; the hashes in the drift guard, the end state, the Verify block, the rollback and the lab are the ones
recomputed here from the files; quoted_credits stays the price (the hold never reaches it); the exemption names music and nothing else;
the price row is the owner's figures in credits only; the rollback locks before its open-hold check and puts every earlier body back verbatim; neither file holds a
backslash; and the text this change wrote names no vendor price, no currency and no vendor cost.
"""

import difflib
import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
NEW_PATH = MIG / "0274_music_price_exempt_from_minimum.sql"
ROLLBACK_PATH = ROOT / "docs" / "sql" / "rollback_0274_music_price_exempt_from_minimum.sql"
NEW = NEW_PATH.read_text(encoding="utf-8")
ROLLBACK = ROLLBACK_PATH.read_text(encoding="utf-8")
T265 = (MIG / "0265_preview_price_by_image_size.sql").read_text(encoding="utf-8")
T231 = (MIG / "0231_cancel_audit.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")
EXPECT = (ROOT / "tests" / "security" / "sec_expectations.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")

#: 0230's fingerprint (comments cut, then white space folded), and the folded-only md5 0265 and 0231 pin their own bodies by.
CP_0265, CP_0274 = "41f905d22c0af2b950ad856f8d8d4a7e", "31b728b0f6714044bc5f5808bcdbb929"
FOLD_CP_0265, FOLD_CP_0274 = "8d0957652bcf8df30fdbb2b7cb81b271", "bd0fe49f1fadb4c0bf6736495568a5fe"
CCJ_0231, CCJ_0274 = "bb7c09fade56559b257d0ddb606d043d", "a965207a7bf3b1c7402cfbfe208d346c"
FOLD_CCJ_0231, FOLD_CCJ_0274 = "88c83aa87050731c96ce8a0a5bb28b0a", "82e7be2c705d4e42ee411474a71080c9"
UNIT = "model_google_lyria_3_5_request"


def _cp(text, tag, placeholder):
    """creative_price's body as Postgres stores it: the text inside execute replace($tag$...$tag$), placeholder -> backslash."""
    inner = re.search(rf"execute replace\(\${tag}\$(.*?)\${tag}\$, '{placeholder}', chr\(92\)\)", text, re.S).group(1)
    return inner.replace(placeholder, "\\")


def _ccj(text):
    return re.search(r"(?ms)^create or replace function public\.create_creative_job\(.*?^\$\$;\n", text).group(0)


def _body(fn):
    return fn[fn.index("$$") + 2: fn.rindex("$$")]


def _cut(s):
    return re.sub(r"--[^\n\r]*", "", s)


def _fold(s):
    return re.sub(r"[ \t\n\r\f\v]+", " ", s)


def cut_md5(fn):
    return hashlib.md5(_fold(_cut(_body(fn))).encode()).hexdigest()


def fold_md5(fn):
    return hashlib.md5(_fold(_body(fn)).encode()).hexdigest()


def added_and_removed(old, new):
    diff = list(difflib.ndiff(old.splitlines(), new.splitlines()))
    return ([d[2:] for d in diff if d.startswith("+ ")], [d[2:] for d in diff if d.startswith("- ")])


CP_NEW = _cp(NEW, "cp0274", "@@0274_BACKSLASH@@")
CP_OLD = _cp(T265, "cp0265", "@@0265_BACKSLASH@@")
CCJ_NEW, CCJ_OLD = _ccj(NEW), _ccj(T231)
#: 0228's creative_price fingerprint, which the lab still names (0265 sits on it).
CP_0228_LAB = "1a684c0853ea1851223265336c09cc85"

#: The four further bodies 0274 replaces (Lens M1, Breach BR-S6P-01..03): signature, name, the file it was written on, the
#: comment-cut fingerprint before and after.
OTHERS = (
    ("public.notify_creative_job_ended()", "notify_creative_job_ended", "0064", "b9a8aabe9371f4653ce50ddcd6feb9bf",
     "f525a46443a469e3c9a1449f500296c9"),
    ("public.operator_margin_report(date, date)", "operator_margin_report", "0063", "9d8f1d6c20f5144d9cbbaa2089100a8b",
     "0ca53ced104d96cc1f791e1e8d6b6371"),
    ("public.workflow_quote_steps(public.workflows, jsonb)", "workflow_quote_steps", "0187", "5e9f15bb2e1019568f9cc0e24433e178",
     "b5e27fd54f9f06c3a089437489deb704"),
    ("public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)", "start_workflow_run", "0226", "b0a9e7fbe96d4ce89ad98698e75ff001",
     "cf5e20876893a9631e7963e1a6e4a465"),
)
SOURCES = {"notify_creative_job_ended": "0064_notifications.sql", "operator_margin_report": "0063_margin_report.sql",
           "workflow_quote_steps": "0187_rights_acknowledgement_inputs.sql", "start_workflow_run": "0226_org_spender_everywhere.sql"}


def _fn(text, name):
    return re.search(rf"(?ms)^create or replace function public\.{name}\(.*?^\$\$;\n", text).group(0)


OLD = {name: _fn((MIG / f).read_text(encoding="utf-8"), name) for name, f in SOURCES.items()}
NEWB = {name: _fn(NEW, name) for name in SOURCES}


class TheBodies(unittest.TestCase):
    def test_the_hashes_are_recomputed_from_the_files(self):
        self.assertEqual((cut_md5(CP_OLD), fold_md5(CP_OLD)), (CP_0265, FOLD_CP_0265))
        self.assertEqual((cut_md5(CP_NEW), fold_md5(CP_NEW)), (CP_0274, FOLD_CP_0274))
        self.assertEqual((cut_md5(CCJ_OLD), fold_md5(CCJ_OLD)), (CCJ_0231, FOLD_CCJ_0231))
        self.assertEqual((cut_md5(CCJ_NEW), fold_md5(CCJ_NEW)), (CCJ_0274, FOLD_CCJ_0274))

    def test_creative_price_changes_only_the_minimum_for_music(self):
        added, removed = added_and_removed(CP_OLD, CP_NEW)
        # 0265's `if price > 0 then` becomes the music branch's else (its `price := greatest(price, minimum)` stays, now for every
        # capability but music), and the answer's last line gains one more `||`. The rest of 0265's body is untouched.
        self.assertEqual(removed, ["  if price > 0 then",
                                   "    || case when preview then jsonb_build_object('preview', true) else '{}'::jsonb end;"])
        code = [ln.strip() for ln in added if not ln.strip().startswith("--")]
        self.assertEqual(code, ["hold    numeric;",
                                "if cap = 'music' then", "if price > 0 then", "hold := greatest(price, minimum);", "end if;",
                                "minimum := 0;", "elsif price > 0 then",
                                "|| case when preview then jsonb_build_object('preview', true) else '{}'::jsonb end",
                                "|| case when hold is null then '{}'::jsonb else jsonb_build_object('hold', hold) end;"])
        self.assertIn("  elsif price > 0 then\n    price := greatest(price, minimum);\n  end if;", CP_NEW)

    def test_create_creative_job_holds_the_hold_and_quotes_the_price(self):
        added, removed = added_and_removed(CCJ_OLD, CCJ_NEW)
        self.assertEqual(removed, ["    res := public.creative_platform_reserve(p_org, ref, price);"])
        code = [ln.strip() for ln in added if not ln.strip().startswith("--")]
        self.assertEqual(code, ["hold  numeric;", "hold := greatest(price, coalesce((q ->> 'hold')::numeric, price));",
                                "res := public.creative_platform_reserve(p_org, ref, hold);"])
        # The critical line: quoted_credits is still the price. Writing the hold there would charge it.
        values = re.search(r"jparams, 'queued', 'credits', ref, q ->> 'unit', \(q ->> 'quantity'\)::numeric, (\w+),", CCJ_NEW)
        self.assertEqual(values.group(1), "price")
        self.assertIn("set routed_credits = price,", CCJ_NEW)
        self.assertIn("if p_max_credits is not null and price > p_max_credits then", CCJ_NEW)

    def test_the_exemption_names_music_and_nothing_else(self):
        self.assertEqual(re.findall(r"cap = '([a-z_0-9]+)' then\n    if price > 0", CP_NEW), ["music"])
        self.assertNotIn("in ('music'", _cut(CP_NEW).replace(" ", ""))

    def test_signatures_definer_and_grants_are_the_earlier_files(self):
        for fn in (CP_NEW, CCJ_NEW):
            self.assertIn("security definer set search_path = public, pg_temp", fn)
        self.assertIn("revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, "
                      "service_role;", NEW)
        self.assertIn("grant execute on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) to "
                      "authenticated;", NEW)
        self.assertEqual(len(re.findall(r"(?m)^\s*grant ", NEW)), 3)


class TheReadersOfTheHold(unittest.TestCase):
    """Lens M1 and BR-S6P-01..03: what a failed job says came back, what the report counts as released, and what a workflow needs."""

    def test_the_hashes_are_recomputed_from_the_files(self):
        for _sig, name, _was, before, after in OTHERS:
            self.assertEqual((cut_md5(OLD[name]), cut_md5(NEWB[name])), (before, after), name)

    def code_added_removed(self, name):
        added, removed = added_and_removed(OLD[name], NEWB[name])
        return [ln.strip() for ln in added if not ln.strip().startswith("--")], removed

    def test_the_notification_names_the_reservation_not_the_quote(self):
        added, removed = self.code_added_removed("notify_creative_job_ended")
        self.assertEqual(removed, ["                                   then new.quoted_credits end)));"])
        self.assertEqual(added, ["then (select r.amount - coalesce(r.captured, 0) from public.credit_reservations r",
                                 "where r.job_id = new.credit_ref and r.org_id = new.org_id",
                                 "and r.status in ('open', 'released')) end)));"])

    def test_the_margin_report_sums_the_release_rows(self):
        added, removed = self.code_added_removed("operator_margin_report")
        self.assertEqual(len(removed), 2)
        self.assertIn("coalesce(sum(pj.released_amt) filter (where pj.is_released and pj.payer = 'credits'), 0) as credits_released,",
                      added)
        self.assertIn("where t.kind = 'release'", added)
        self.assertNotIn("sum(pj.quoted_credits)", NEWB["operator_margin_report"])

    def test_a_workflow_needs_its_peak_and_names_it_only_when_it_is_above_the_total(self):
        added, _removed = self.code_added_removed("workflow_quote_steps")
        self.assertIn("needs := greatest(needs, total + hold);", added)
        body = NEWB["workflow_quote_steps"]
        self.assertLess(body.index("needs := greatest(needs, total + hold);"), body.index("total := total + (q ->> 'credits')::numeric;"))
        self.assertIn("|| case when cardinality(bad) = 0 and needs > total then jsonb_build_object('needs', needs) else '{}'::jsonb end;",
                      added)
        added, removed = self.code_added_removed("start_workflow_run")
        self.assertEqual(len(removed), 2)
        self.assertIn("if coalesce(acc.balance - acc.reserved, 0) < coalesce((q ->> 'needs')::numeric, total) then", added)

    def test_the_grants_are_the_earlier_files(self):
        self.assertIn("revoke all on function public.notify_creative_job_ended() from public, anon, authenticated, service_role;", NEW)
        self.assertIn("revoke all on function public.workflow_quote_steps(public.workflows, jsonb) from public, anon, authenticated, "
                      "service_role;", NEW)
        self.assertIn("grant execute on function public.operator_margin_report(date, date) to authenticated;", NEW)
        self.assertIn("grant execute on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) to authenticated;", NEW)

    def test_the_api_and_mcp_quote_paths_are_left_alone_on_purpose(self):
        # Music is web-only (0267): neither path can meet a quote with a hold, so no function of theirs is replaced.
        for name in ("oauth_creative_quote_json", "oauth_creative_quote", "api_creative_quote"):
            self.assertNotIn(f"function public.{name}(", NEW)
        self.assertIn("the API and the connected assistants never quote music", NEW)


class TheMergeOrder(unittest.TestCase):
    def test_the_precondition_heads_the_file(self):
        head = NEW[:NEW.index("-- *** LIVE ON APPLY")]
        for words in ("do NOT merge until", "#1000", "music-check service", "paid Lyria probe", "merging applies this file"):
            self.assertIn(words, head)


class TheFile(unittest.TestCase):
    def test_the_drift_guard_accepts_the_earlier_body_and_its_own_only(self):
        self.assertIn(f"array['{CP_0265}', '{CP_0274}']", NEW)
        self.assertIn(f"array['{CCJ_0231}', '{CCJ_0274}']", NEW)
        self.assertIn("raise exception '0274 needs 0267", NEW)
        fp = "md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))"
        self.assertGreaterEqual(NEW.count(fp), 12)
        for sig, name, was, before, after in OTHERS:
            self.assertIn(f"array['{before}', '{after}']", NEW)
            self.assertIn(f"0274 found a {name}() that is neither {was}''s body", NEW)

    def test_the_end_state_and_the_verify_block_assert_the_new_hashes(self):
        end = NEW[NEW.index("-- End state"):]
        for h in (CP_0274, CCJ_0274, *(o[4] for o in OTHERS)):
            self.assertIn(f"is distinct from '{h}'", end)
        verify = NEW[NEW.index("-- Verify"):]
        self.assertIn(f"'{CP_0274}' as price_is_0274s", verify)
        self.assertIn(f"'{CCJ_0274}' as create_is_0274s", verify)
        self.assertIn("lyria_sold_at_24", verify)
        for _sig, name, _was, _before, after in OTHERS:
            self.assertIn(f"'{after}' as {name}_is_0274s", verify)

    def test_the_price_row_is_the_owners_in_credits(self):
        rows = re.findall(r"values \('([a-z0-9_]+)', ([0-9.]+), ([0-9.]+),", NEW)
        self.assertEqual(rows, [(UNIT, "8", "2.0")])
        # creative_price's arithmetic: ceil_cent(1 x 8 x (1 + 2.0)) = 24, never a figure written by hand.
        self.assertEqual(8 * (1 + 2.0), 24)
        self.assertEqual(len(re.findall(r"(?i)insert into public\.credit_prices", NEW)), 1)
        self.assertIn("on conflict (unit) do update", NEW)

    def test_the_entitlement_is_none_as_the_registry_file_says(self):
        self.assertIn("update public.model_registry set entitlement = null\n   where id = 'google-lyria-3.5'", NEW)
        self.assertEqual(len(re.findall(r"update public\.model_registry", _cut(NEW))), 1)

    def test_no_backslash_in_either_file(self):
        self.assertNotIn("\\", NEW)
        self.assertNotIn("\\", ROLLBACK)

    def test_what_this_change_wrote_names_no_vendor_price_currency_or_cost(self):
        # The repository is public: credits only. The copied bodies keep the earlier files' own text (the rollback must restore it
        # byte for byte), so they are checked by their added lines only; everything else in both files is 0274's own.
        banned = r"(?i)usd|\bcents?\b|dollar|\$\s*[0-9]|0\.08|vendor cost|provider cost|per song"
        pairs = [(CP_OLD, CP_NEW), (CCJ_OLD, CCJ_NEW), *((OLD[o[1]], NEWB[o[1]]) for o in OTHERS)]
        for ln in [a for old, new in pairs for a in added_and_removed(old, new)[0]]:
            self.assertNotRegex(ln, banned)
        own = NEW.replace(CP_NEW.replace("\\", "@@0274_BACKSLASH@@"), "").replace(CCJ_NEW, "")
        rb_own = ROLLBACK.replace(CP_OLD.replace("\\", "@@0265_BACKSLASH@@"), "").replace(CCJ_OLD, "")
        for o in OTHERS:
            own, rb_own = own.replace(NEWB[o[1]], ""), rb_own.replace(OLD[o[1]], "")
        self.assertLess(len(own), len(NEW) // 2)
        self.assertLess(len(rb_own), len(ROLLBACK) // 2)
        for text in (own, rb_own):
            self.assertNotRegex(text, banned)


class TheRollback(unittest.TestCase):
    def test_it_puts_every_earlier_body_back_verbatim(self):
        self.assertEqual(_cp(ROLLBACK, "cp0265", "@@0265_BACKSLASH@@"), CP_OLD)
        self.assertEqual(_ccj(ROLLBACK), CCJ_OLD)
        for _sig, name, _was, before, _after in OTHERS:
            self.assertEqual(_fn(ROLLBACK, name), OLD[name])
            self.assertEqual(cut_md5(OLD[name]), before)

    def test_it_refuses_while_a_music_job_holds_and_on_an_unknown_body(self):
        self.assertIn("where j.capability = 'music' and r.status = 'open'", ROLLBACK)
        # Lens (re-review): and while a running workflow run has a music step still to come (priced under 0274's rule).
        self.assertIn("where r.status = 'running' and s.status = 'pending' and s.capability = 'music';", ROLLBACK)
        # BR-S6P-04: the locks come before the check, or a create in flight commits a 0274-shaped hold after the rollback.
        check = ROLLBACK.index("select string_agg(j.id::text")
        self.assertLess(ROLLBACK.index("lock table public.credit_accounts in share mode;"), check)
        self.assertLess(ROLLBACK.index("lock table public.credit_reservations in share mode;"), check)

    def test_it_says_a_pre_existing_price_row_is_deleted_not_restored(self):
        self.assertIn("A row that existed BEFORE 0274 and that 0274 overwrote is NOT restored", ROLLBACK)
        self.assertIn("raise notice '0274: model_google_lyria_3_5_request was % credits per unit", NEW)
        self.assertIn(f"array['{CP_0274}', '{CP_0265}']", ROLLBACK)
        for _sig, _name, _was, before, after in OTHERS:
            self.assertIn(f"array['{after}', '{before}']", ROLLBACK)
        self.assertIn(f"array['{CCJ_0274}', '{CCJ_0231}']", ROLLBACK)
        end = ROLLBACK[ROLLBACK.rindex("do $$"):]
        self.assertIn(f"is distinct from '{CP_0265}'", end)
        for o in OTHERS:
            self.assertIn(f"is distinct from '{o[3]}'", end)
        self.assertIn(f"is distinct from '{CCJ_0231}'", end)

    def test_it_removes_only_0274s_price_and_restores_the_entitlement(self):
        self.assertIn("if found and (cp.credits_per_unit, cp.margin) = (8::numeric, 2::numeric) then\n    delete from "
                      "public.credit_prices where unit = 'model_google_lyria_3_5_request';", ROLLBACK)
        self.assertIn("set entitlement = 'models_audio:premium'", ROLLBACK)


class TheLabAndDocs(unittest.TestCase):
    def test_the_lab_knows_the_hashes_and_the_chain(self):
        for h in (CP_0228_LAB, CP_0265, CP_0274, CCJ_0231, CCJ_0274, FOLD_CP_0274, *(x for o in OTHERS for x in o[3:])):
            self.assertIn(h, LAB)
        self.assertIn("take_off_0274(conn)  # 0274 replaces 0231's create_creative_job", LAB)
        self.assertIn("return rollback_0274_if_on() + ", LAB)
        self.assertIn("take_off_0274(conn)  # 0274 sits on 0265's creative_price", LAB)
        self.assertIn("sec_music_price_0274.extend(TABLES, FUNCTIONS)", EXPECT)

    def test_the_owner_step_is_documented(self):
        section = DOCS[DOCS.index("(0274)"):]
        self.assertIn("after 0267", section)
        self.assertIn("rollback_0274_music_price_exempt_from_minimum.sql", section)


if __name__ == "__main__":
    unittest.main()
