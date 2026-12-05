"""Migration 0272 (parameter parity) without a database: what the file is allowed to be.

What would break without each pin:
  * the end-state md5: 0228's creative_price is rebuilt here from 0228's own text, 0272's hunk is inserted at its anchor, and the fold
    0272's guard uses (0248's: comments stripped, then white space folded) must give exactly the md5s the file accepts. A hunk edited
    without updating the guard would make the live apply refuse; a guard edited without the hunk would accept a body nobody reviewed;
  * the live md5 of main's creative_price (Atlas measured it on the live project, 2026-12-04) is 0228's body: the base 0272 names;
  * no backslash anywhere in the migration or the rollback (the live apply path rewrites escapes: 0219's header);
  * the rollback carries the SAME hunk text (it removes it by text), checks the base md5s, and leaves any other body alone;
  * the file inserts one hunk into creative_price and touches nothing else (no creative_params_problem, no table, no grant);
  * the registry states every rule the hunk reads, so a model on sale is refused before the hold, not after it.
The database half (apply, replay, drift, rollback, and the parity of 3800+ cases) is tests/security/test_sec_param_parity.py.
"""

from __future__ import annotations

import hashlib
import json
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
MIG = REPO / "supabase" / "migrations"
FILE = MIG / "0272_param_parity.sql"
ROLLBACK = REPO / "docs" / "sql" / "rollback_0272_param_parity.sql"
TEXT = FILE.read_text(encoding="utf-8")
RB = ROLLBACK.read_text(encoding="utf-8")

ANCHOR = "  -- 0155: nor any shape the model does not list for this capability:"
MARKER = "-- 0272 (parameter parity"
#: (base, folded md5 before, folded md5 after). Base B is 0228 + 0265 (main's chain), measured in the security lab on 2026-12-04.
BASES = (("0228", "1a684c0853ea1851223265336c09cc85", "14dc7b4af8b57e8f7966c41bab81bcab"),
         ("0228+0265", "41f905d22c0af2b950ad856f8d8d4a7e", "8ee9d2a9e5bbaf3a38f80a887fbb5a87"))
#: film_price: 0269's body before (0264's plus 0269's assembly hunk, live), 0272's after (folded).
FILM = ("a790409533c05c7f2f33141d9e94982c", "19ced4701e60e13d3bd0b259d1958e3a")
FILM_RAW_0269 = "7ea1a432cd48729599e76cc54d72ede9"
#: Atlas's live reading of main's creative_price, 2026-12-04: folded and raw md5(prosrc).
LIVE = ("1a684c0853ea1851223265336c09cc85", "aee9d80290ab44eeda846912307c6c0b")


def fold(body: str) -> str:
    """0248's fold: '[-][-][^\\n\\r]*' removed, then '[[:space:]]+' (ASCII white space in Postgres) to one space."""
    return hashlib.md5(re.sub(r"[ \t\n\r\f\v]+", " ", re.sub(r"--[^\n\r]*", "", body)).encode()).hexdigest()


def body_0228() -> str:
    """creative_price's prosrc as 0228 writes it: the text inside its dollar quote, with 0218's regexes put back with a backslash."""
    t = (MIG / "0228_music_per_request_price.sql").read_text(encoding="utf-8")
    inner = t[t.index("execute replace($cp0228$") + len("execute replace($cp0228$"):t.index("$cp0228$, '@@0228_BACKSLASH@@'")]
    return inner[inner.index("as $$") + 5:inner.rindex("$$")].replace("@@0228_BACKSLASH@@", chr(92))


def tagged(text: str, tag: str) -> str:
    """The text between $tag$ and $tag$;, the way the file and its rollback both carry each hunk."""
    start = text.index(f"${tag}$") + len(tag) + 2
    return text[start:text.index(f"${tag}$;", start)]


def hunk(text: str) -> str:
    return tagged(text, "hunk")


def body_0264() -> str:
    """film_price's prosrc as 0264 writes it (its one backslash put back, as its chr(92) does)."""
    t = (MIG / "0264_film_scene_dialogue.sql").read_text(encoding="utf-8")
    inner = t[t.index("execute replace($fp0264$") + len("execute replace($fp0264$"):t.index("$fp0264$, '@@0264_BACKSLASH@@'")]
    return inner[inner.index("as $$") + 5:inner.rindex("$$")].replace("@@0264_BACKSLASH@@", chr(92))


def body_0269() -> str:
    """film_price's prosrc as 0269 leaves it: 0264's with 0269's one assembly hunk, put in the way 0269's do block puts it."""
    t = (MIG / "0269_film_output_preflight.sql").read_text(encoding="utf-8")
    before = t[t.index("$before$") + len("$before$"):t.index("$before$;")]
    after = t[t.index("$after$") + len("$after$"):t.index("$after$;")]
    body = body_0264()
    assert body.count(before) == 1
    return body.replace(before, after)


def code(text: str) -> str:
    return "\n".join(ln for ln in text.splitlines() if not ln.lstrip().startswith("--"))


class ParamParityMigration(unittest.TestCase):
    def test_main_live_creative_price_is_0228s_body(self):
        body = body_0228()
        self.assertEqual((fold(body), hashlib.md5(body.encode()).hexdigest()), LIVE)

    def test_the_hunk_at_the_anchor_gives_exactly_the_end_state_md5_on_0228s_body(self):
        body = body_0228()
        self.assertEqual(body.count(ANCHOR), 1, "the anchor is one line of 0155's, kept by 0228 (and by 0265)")
        self.assertEqual(fold(body.replace(ANCHOR, hunk(TEXT) + ANCHOR)), BASES[0][2])

    def test_the_film_hunks_give_exactly_the_end_state_md5_on_0269s_body(self):
        # 0269 (live) is film_price's only base: 0264's body with 0269's assembly hunk.
        body = body_0269()
        self.assertEqual((fold(body), hashlib.md5(body.encode()).hexdigest()), (FILM[0], FILM_RAW_0269))
        for tag in ("old1", "anchor2", "anchor3"):
            self.assertEqual(body.count(tagged(TEXT, tag)), 1, tag)
        patched = body.replace(tagged(TEXT, "old1"), tagged(TEXT, "new1")).replace(
            tagged(TEXT, "anchor2"), tagged(TEXT, "hunk2") + tagged(TEXT, "anchor2")).replace(
            tagged(TEXT, "anchor3"), tagged(TEXT, "hunk3") + tagged(TEXT, "anchor3"))
        self.assertEqual(fold(patched), FILM[1])

    def test_the_guard_and_the_end_state_name_both_bases_and_nothing_else(self):
        guard = re.search(r"if h <> all \(array\[([^\]]*)\]\) then\s+raise exception '0272 found a creative_price", TEXT)
        self.assertIsNotNone(guard)
        self.assertEqual(sorted(re.findall(r"'([0-9a-f]{32})'", guard.group(1))), sorted(h for _, b, a in BASES for h in (b, a)))
        film = re.search(r"if h <> all \(array\[([^\]]*)\]\) then\s+raise exception '0272 found a film_price", TEXT)
        self.assertEqual(sorted(re.findall(r"'([0-9a-f]{32})'", film.group(1))), sorted(FILM))
        end = re.search(r"if h <> all \(array\[([^\]]*)\]\) or who is distinct from 'postgres' then\s+raise exception '0272 end state", TEXT)
        self.assertIsNotNone(end)
        self.assertEqual(sorted(re.findall(r"'([0-9a-f]{32})'", end.group(1))), sorted(a for _, _, a in BASES))
        self.assertIn(f"if h is distinct from '{FILM[1]}' or who is distinct from 'postgres' then", TEXT)
        # The guards and the end states read 0248's fold, the one Atlas checks live: two each, for two functions.
        self.assertEqual(TEXT.count("regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), "
                                    "'[[:space:]]+', ' ', 'g')"), 4)

    def test_no_transaction_of_its_own_and_postgres_owns_both_functions(self):
        """The integration applies a merged migration as ONE implicit transaction with its version row (supabase/cli#6224): an
        explicit begin / commit in the file would split them, so the migration has none, and its guard DO block runs first. The
        rollback is applied by hand and keeps its own begin / commit. BR-0243-02: a body owned by another role is drift, checked
        before (both functions), at the end state, and by the rollback."""
        mig = [ln.strip() for ln in code(TEXT).splitlines() if ln.strip()]
        self.assertNotIn("begin;", mig)
        self.assertNotIn("commit;", mig)
        first_do = next(i for i, ln in enumerate(mig) if ln.startswith("do $$"))
        self.assertTrue(all(ln.startswith("set local ") for ln in mig[:first_do]), mig[:first_do])
        rb = [ln.strip() for ln in code(RB).splitlines() if ln.strip()]
        self.assertEqual(rb[0], "begin;")
        self.assertEqual(rb[-1], "commit;")
        self.assertEqual(TEXT.count("pg_get_userbyid(p.proowner)"), 4)
        self.assertEqual(TEXT.count("who is distinct from 'postgres'"), 4)
        self.assertEqual(RB.count("who is distinct from 'postgres'"), 2)

    def test_no_backslash_anywhere(self):
        self.assertNotIn(chr(92), TEXT)
        self.assertNotIn(chr(92), RB)

    def test_it_inserts_one_marked_hunk_into_creative_price_and_touches_nothing_else(self):
        c = code(TEXT).lower()
        self.assertEqual(hunk(TEXT).count(MARKER), 1)
        self.assertEqual(tagged(TEXT, "new1").count("-- 0272 (parameter parity, film)"), 1)
        self.assertEqual(tagged(TEXT, "hunk2").count("-- 0272 (parameter parity, film)"), 1)
        self.assertEqual(tagged(TEXT, "hunk3").count("-- 0272 (parameter parity, film)"), 1)
        self.assertIn("execute replace(body, anchor, hunk || anchor)", TEXT)
        self.assertIn("execute replace(replace(replace(body, old1, new1), anchor2, hunk2 || anchor2), anchor3, hunk3 || anchor3)", TEXT)
        self.assertIn("if strpos(body, '-- 0272 (parameter parity') > 0 then", TEXT)
        self.assertIn("if strpos(body, '-- 0272 (parameter parity, film)') > 0 then", TEXT)
        self.assertNotIn("function public.creative_params_problem", c)
        for word in ("create table", "alter table", "drop ", "grant ", "insert into", "update public.", "delete from", "create policy"):
            self.assertNotIn(word, c, word)
        self.assertEqual(re.findall(r"create or replace function", c), [])
        self.assertIn("set local lock_timeout", c)
        self.assertIn("revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role", c)
        self.assertIn("revoke all on function public.film_price(public.films) from public, anon, authenticated, service_role", c)

    def test_the_hunk_refuses_with_the_fix_named_and_reads_only_registry_fields(self):
        h = hunk(TEXT)
        for field in ("'aspect_ratios_by_capability' -> cap = '[]'::jsonb", "'limits' -> 'durations_s_by_capability'",
                      "'limits' -> 'durations_s_by_resolution'", "'inputs' -> 'end_frame_required'", "'inputs' -> 'voice_required'",
                      "'inputs' -> 'prompt_required'"):
            self.assertIn(field, h)
        for fix in ("remove the shape", "choose one of those lengths", "add an end frame", "name voice_id", "describe the motion or the shot",
                    "region %s: words are required", "prompt is required: white space and invisible characters are not words",
                    "registry row is malformed"):
            self.assertIn(fix, h)
        # The blank class is written once, for the request's words and each region's (BR-0272-01).
        self.assertEqual(h.count("chr(65279)"), 1)
        self.assertEqual(h.count("regexp_replace(coalesce(p_params ->> 'prompt', ''),"), 1)
        self.assertIn("perform public.creative_refuse('prompt_required',", h)
        # The blank test is the adapters': the zero-width characters MiniMax strips, built with chr(), not a backslash escape.
        for piece in ("chr(8192) || '-' || chr(8205)", "chr(8288)", "chr(65279)"):
            self.assertIn(piece, h)

    def test_a_spoken_scene_too_long_is_never_told_to_take_more_shots(self):
        """0264 keeps a spoken scene to one shot, so scene_too_long_for_model's "more shots" would name a fix the save refuses (rule
        6). The spoken branch must come before it, read 0264's dialogue marker, and name only fixes that work."""
        h3 = tagged(TEXT, "hunk3")
        self.assertIn("sc.sound_role is not distinct from 'dialogue'", h3)
        self.assertIn("'reason', 'dialogue_too_long_for_model'", h3)
        self.assertNotIn("more shots", code(h3))
        self.assertIn("fewer seconds", h3)
        self.assertIn("longer clips at this resolution", h3)
        self.assertIn("'reason', 'scene_too_long_for_model'", tagged(TEXT, "anchor3"))

    def test_the_rollback_removes_the_same_hunk_and_checks_the_base(self):
        for tag in ("hunk", "old1", "new1", "anchor2", "hunk2", "anchor3", "hunk3"):
            self.assertEqual(tagged(RB, tag), tagged(TEXT, tag), tag)
        self.assertIn("execute replace(body, hunk || anchor, anchor)", RB)
        self.assertIn("execute replace(replace(replace(body, new1, old1), hunk2 || anchor2, anchor2), hunk3 || anchor3, anchor3)", RB)
        self.assertIn(FILM[0], RB)
        self.assertIn(FILM[1], RB)
        for _, before, after in BASES:
            self.assertIn(before, RB)
            self.assertIn(after, RB)
        self.assertIn("nothing changed", RB)
        self.assertIn("raise notice", RB)

    def test_the_registry_states_each_rule_on_the_models_measured(self):
        models = {m["id"]: m for m in json.loads((REPO / "schemas" / "model_registry.json").read_text(encoding="utf-8"))["models"]}
        for mid in ("minimax-h3", "minimax-h3-highspeed", "minimax-h3-lite", "minimax-h3-max", "happyhorse-1.1", "vidu-q3-pro",
                    "vidu-q3-turbo", "grok-imagine-video-1.5", "grok-imagine-video-1.5-lite", "seedance-2.5"):
            self.assertEqual(models[mid]["aspect_ratios_by_capability"], {"i2v": []}, mid)       # G2
        for mid in ("ltx-2.5-pro", "ltx-2.5-fast", "ltx-2.3-pro", "ltx-2.3-fast"):
            self.assertEqual(models[mid]["inputs"]["prompt_required"], ["t2v", "i2v"], mid)    # G3
        self.assertEqual(models["luma-ray-3.2"]["limits"]["durations_s_by_capability"], {"i2v": [5]})  # G4
        self.assertIs(models["pika-pikaframes"]["inputs"]["end_frame_required"], True)          # G5
        self.assertNotIn("i2v", models["wan-2.7"]["capabilities"])                               # G6
        self.assertLessEqual(len(models["wan-2.7"]["api_documented"]["note"]), 300)
        for mid in ("ltx-2.5-fast", "ltx-2.3-fast"):                                             # G7
            self.assertEqual(models[mid]["limits"]["durations_s_by_resolution"], {"1440p": [6, 8, 10], "4k": [6, 8, 10]}, mid)
        for mid in ("elevenlabs-v4", "elevenlabs-v3", "elevenlabs-multilingual-v2", "elevenlabs-flash-v2.5"):
            self.assertEqual(models[mid]["inputs"]["voice_required"], ["tts"], mid)            # G8

    def test_the_lab_puts_0272_back_last_after_0228(self):
        sec = (REPO / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")
        self.assertIn('MIGRATION_0272 = MIGRATIONS / "0272_param_parity.sql"', sec)
        self.assertIn("take_off_0272(conn)", sec)
        self.assertIn("put_back_0272(conn)", sec)


if __name__ == "__main__":
    unittest.main()
