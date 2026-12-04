"""supabase/migrations/0274_music_price_exempt_from_minimum.sql — music is exempt from job_minimum, Lyria 3.5 sells at 24 credits
a track to every plan (stream S6, the owner's option B).

SQL runs in tests/security/test_sec_music_price_0274.py (a real Postgres). These pin what must not drift by accident: 0274's two
bodies are 0228's creative_price and 0231's create_creative_job with only the marked hunks added (take them out and the code is the
earlier text, line for line); the hashes in the drift guard, the end state, the Verify block, the rollback and the lab are the ones
recomputed here from the files; quoted_credits stays the price (the hold never reaches it); the exemption names music and nothing else;
the price row is the owner's figures in credits only; the rollback puts both earlier bodies back verbatim; neither file holds a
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
T228 = (MIG / "0228_music_per_request_price.sql").read_text(encoding="utf-8")
T231 = (MIG / "0231_cancel_audit.sql").read_text(encoding="utf-8")
LAB = (ROOT / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")
EXPECT = (ROOT / "tests" / "security" / "sec_expectations.py").read_text(encoding="utf-8")
DOCS = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")

#: 0230's fingerprint (comments cut, then white space folded), and the folded-only md5 0228 and 0231 pin their own bodies by.
CP_0228, CP_0274 = "1a684c0853ea1851223265336c09cc85", "585c4a6ad777b9103bf80ea53997b5f8"
FOLD_CP_0228, FOLD_CP_0274 = "33bb0ea77aedd1ffc3df339034adc6d3", "836bb0c310a702aa67ee1d5b5ec6c676"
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
CP_OLD = _cp(T228, "cp0228", "@@0228_BACKSLASH@@")
CCJ_NEW, CCJ_OLD = _ccj(NEW), _ccj(T231)


class TheBodies(unittest.TestCase):
    def test_the_hashes_are_recomputed_from_the_files(self):
        self.assertEqual((cut_md5(CP_OLD), fold_md5(CP_OLD)), (CP_0228, FOLD_CP_0228))
        self.assertEqual((cut_md5(CP_NEW), fold_md5(CP_NEW)), (CP_0274, FOLD_CP_0274))
        self.assertEqual((cut_md5(CCJ_OLD), fold_md5(CCJ_OLD)), (CCJ_0231, FOLD_CCJ_0231))
        self.assertEqual((cut_md5(CCJ_NEW), fold_md5(CCJ_NEW)), (CCJ_0274, FOLD_CCJ_0274))

    def test_creative_price_changes_only_the_minimum_for_music(self):
        added, removed = added_and_removed(CP_OLD, CP_NEW)
        # 0228's `if price > 0 then` becomes the music branch's else (its `price := greatest(price, minimum)` stays, now for every
        # capability but music), and the answer's last line gains one more `||`. The rest of 0228's body is untouched.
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
        self.assertEqual(len(re.findall(r"(?m)^\s*grant ", NEW)), 1)


class TheFile(unittest.TestCase):
    def test_the_drift_guard_accepts_the_earlier_body_and_its_own_only(self):
        self.assertIn(f"array['{CP_0228}', '{CP_0274}']", NEW)
        self.assertIn(f"array['{CCJ_0231}', '{CCJ_0274}']", NEW)
        self.assertIn("raise exception '0274 needs 0267", NEW)
        fp = "md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))"
        self.assertGreaterEqual(NEW.count(fp), 4)

    def test_the_end_state_and_the_verify_block_assert_the_new_hashes(self):
        end = NEW[NEW.index("-- End state"):]
        for h in (CP_0274, CCJ_0274):
            self.assertIn(f"is distinct from '{h}'", end)
        verify = NEW[NEW.index("-- Verify"):]
        self.assertIn(f"'{CP_0274}' as price_is_0274s", verify)
        self.assertIn(f"'{CCJ_0274}' as create_is_0274s", verify)
        self.assertIn("lyria_sold_at_24", verify)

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
        # The repository is public: credits only. The copied bodies keep 0228's and 0231's own text (the rollback must restore it
        # byte for byte), so they are checked by their added lines only; everything else in both files is 0274's own.
        banned = r"(?i)usd|\bcents?\b|dollar|\$\s*[0-9]|0\.08|vendor cost|provider cost|per song"
        for ln in added_and_removed(CP_OLD, CP_NEW)[0] + added_and_removed(CCJ_OLD, CCJ_NEW)[0]:
            self.assertNotRegex(ln, banned)
        own = NEW.replace(CP_NEW.replace("\\", "@@0274_BACKSLASH@@"), "").replace(CCJ_NEW, "")
        rb_own = ROLLBACK.replace(CP_OLD.replace("\\", "@@0228_BACKSLASH@@"), "").replace(CCJ_OLD, "")
        self.assertLess(len(own), len(NEW) // 2)
        self.assertLess(len(rb_own), len(ROLLBACK) // 2)
        for text in (own, rb_own):
            self.assertNotRegex(text, banned)


class TheRollback(unittest.TestCase):
    def test_it_puts_0228s_and_0231s_bodies_back_verbatim(self):
        self.assertEqual(_cp(ROLLBACK, "cp0228", "@@0228_BACKSLASH@@"), CP_OLD)
        self.assertEqual(_ccj(ROLLBACK), CCJ_OLD)

    def test_it_refuses_while_a_music_job_holds_and_on_an_unknown_body(self):
        self.assertIn("where j.capability = 'music' and r.status = 'open'", ROLLBACK)
        self.assertIn(f"array['{CP_0274}', '{CP_0228}']", ROLLBACK)
        self.assertIn(f"array['{CCJ_0274}', '{CCJ_0231}']", ROLLBACK)
        end = ROLLBACK[ROLLBACK.rindex("do $$"):]
        self.assertIn(f"is distinct from '{CP_0228}'", end)
        self.assertIn(f"is distinct from '{CCJ_0231}'", end)

    def test_it_removes_only_0274s_price_and_restores_the_entitlement(self):
        self.assertIn("if found and (cp.credits_per_unit, cp.margin) = (8::numeric, 2::numeric) then\n    delete from "
                      "public.credit_prices where unit = 'model_google_lyria_3_5_request';", ROLLBACK)
        self.assertIn("set entitlement = 'models_audio:premium'", ROLLBACK)


class TheLabAndDocs(unittest.TestCase):
    def test_the_lab_knows_the_hashes_and_the_chain(self):
        for h in (CP_0228, CP_0274, CCJ_0231, CCJ_0274, FOLD_CP_0274):
            self.assertIn(h, LAB)
        self.assertIn("take_off_0274(conn)  # 0274 replaces 0231's create_creative_job", LAB)
        self.assertIn("return rollback_0274_if_on() + ", LAB)
        self.assertIn("sec_music_price_0274.extend(TABLES, FUNCTIONS)", EXPECT)

    def test_the_owner_step_is_documented(self):
        section = DOCS[DOCS.index("(0274)"):]
        self.assertIn("after 0267", section)
        self.assertIn("rollback_0274_music_price_exempt_from_minimum.sql", section)


if __name__ == "__main__":
    unittest.main()
