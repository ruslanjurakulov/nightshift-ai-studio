"""0264 (supabase/migrations/0264_film_scene_dialogue.sql), read as text: what would break if these failed is a film_save_scenes that
differs from 0239's, or a film_price that differs from 0239's, in more than their marked hunks (an unreviewed change to how every
storyboard is saved or every film is priced), a backslash the live apply path could rewrite, a column an API role may write, or a
rollback that does not put both bodies back byte for byte. The database behaviour is pinned in
tests/security/test_sec_film_dialogue_0264.py."""

import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIGRATION = (ROOT / "supabase" / "migrations" / "0264_film_scene_dialogue.sql").read_text(encoding="utf-8")
ROLLBACK = (ROOT / "docs" / "sql" / "rollback_0264_film_scene_dialogue.sql").read_text(encoding="utf-8")
M0239 = (ROOT / "supabase" / "migrations" / "0239_film_keyframe_refs_quote.sql").read_text(encoding="utf-8")
SAVE = r"(create or replace function public\.film_save_scenes\(p_film public\.films, p_scenes jsonb\).*?\n\$\$;)"

SAVE_OLD, SAVE_NEW = "4115ba8800b1b1a702585267d27af17c", "420d937da2cb58700bfafb4e76394a12"
PRICE_OLD, PRICE_NEW = "02016cc4a695a54c5693a5066247269b", "0a290ff6a655cbd2a930257027926892"


def price_of(text: str, tag: str) -> str:
    m = re.search(rf"\${tag}\$(create or replace function public\.film_price\(.*?\n\$\$;?)\${tag}\$", text, re.S)
    assert m, "no film_price body"
    return m.group(1).replace(f"@@{tag[2:]}_BACKSLASH@@", "\\")


def undo(body: str) -> str:
    lines = body.splitlines(keepends=True)
    return "".join(ln for ln in lines if not ln.rstrip().endswith("-- 0264") and not ln.lstrip().startswith("-- 0264:"))


def marked(body: str) -> int:
    return sum(1 for ln in body.splitlines() if ln.rstrip().endswith("-- 0264"))


class FilmSceneDialogueMigration(unittest.TestCase):
    def test_film_save_scenes_is_0239s_plus_only_the_marked_hunks(self):
        ours = re.search(SAVE, MIGRATION, re.S).group(1)
        self.assertEqual(marked(ours), 23)
        self.assertEqual(undo(ours), re.search(SAVE, M0239, re.S).group(1))

    def test_film_price_is_0239s_plus_only_the_marked_hunks(self):
        ours = price_of(MIGRATION, "fp0264")
        self.assertEqual(marked(ours), 6 + 4 + 7)  # 0264 (1) and (2); (3) the style guide counted at the key frame and the clip
        self.assertEqual(undo(ours), price_of(M0239, "fp0239"))
        # 0236's own hunk is still there, untouched, and named first.
        self.assertLess(ours.index("'clip_sound_not_kept'"), ours.index("public.film_sound_problem("))

    def test_the_rollback_puts_0239s_bodies_back_byte_for_byte(self):
        self.assertEqual(re.search(SAVE, ROLLBACK, re.S).group(1), re.search(SAVE, M0239, re.S).group(1))
        self.assertEqual(price_of(ROLLBACK, "fp0264"), price_of(M0239, "fp0239"))
        for what in ("drop column if exists dialogue", "drop column if exists sound_role",
                     "drop constraint if exists film_scenes_sound_check", "drop function if exists public.film_dialogue(jsonb, text)",
                     "drop function if exists public.film_sound_problem(text, jsonb, jsonb, text, text)",
                     "nightshift.rollback_0264_discard_sound"):
            self.assertIn(what, ROLLBACK)

    def test_no_backslash_anywhere(self):
        self.assertNotIn("\\", MIGRATION)
        self.assertNotIn("\\", ROLLBACK)

    def test_the_guards_end_states_header_and_rollback_name_the_same_md5s(self):
        self.assertIn(f"array['{SAVE_OLD}', '{SAVE_NEW}']", MIGRATION)
        self.assertIn(f"array['{PRICE_OLD}', '{PRICE_NEW}']", MIGRATION)
        self.assertIn(f"if got <> '{SAVE_NEW}' then", MIGRATION)
        self.assertIn(f"if got <> '{PRICE_NEW}' then", MIGRATION)
        self.assertIn(f"0239 {SAVE_OLD} -> 0264 {SAVE_NEW}", MIGRATION)
        self.assertIn(f"0239 {PRICE_OLD} -> 0264 {PRICE_NEW}", MIGRATION)
        self.assertIn(f"array['{SAVE_NEW}', '{SAVE_OLD}']", ROLLBACK)
        self.assertIn(f"array['{PRICE_NEW}', '{PRICE_OLD}']", ROLLBACK)
        # 0239's own end state names the bodies this file replaces.
        self.assertIn(SAVE_OLD, M0239)
        self.assertIn(PRICE_OLD, M0239)

    def test_no_api_role_is_granted_anything_and_the_helpers_are_revoked(self):
        self.assertNotRegex(MIGRATION, r"(?im)^\s*grant\s")
        for sig in ("film_dialogue_prompt(jsonb)", "film_clip_prompt(text, jsonb)", "film_dialogue(jsonb, text)",
                    "film_sound_problem(text, jsonb, jsonb, text, text)", "film_save_scenes(public.films, jsonb)",
                    "film_price(public.films)"):
            self.assertIn(f"revoke all on function public.{sig} from public, anon, authenticated, service_role;", MIGRATION)

    def test_the_columns_are_additive_nullable_and_checked(self):
        self.assertIn("add column if not exists sound_role text;", MIGRATION)
        self.assertIn("add column if not exists dialogue jsonb;", MIGRATION)
        self.assertIn("sound_role in ('dialogue', 'ambience', 'muted')", MIGRATION)
        self.assertIn("((dialogue is not null) = (sound_role is not distinct from 'dialogue'))", MIGRATION)

    def test_the_header_states_the_dependency_the_overlap_and_the_limits_sources(self):
        self.assertIn("ORDER: 0235 -> 0236 -> 0239 -> 0264", MIGRATION)
        self.assertIn("PR #981", MIGRATION)
        self.assertIn("apply 0239_film_keyframe_refs_quote.sql first", MIGRATION)
        self.assertIn("CAP.name, CAP.line", MIGRATION)
        self.assertIn("max_prompt_chars", MIGRATION)

    def test_0264_keeps_br_0236_01_audio_is_still_booleans_only(self):
        # film_save_scenes' clip_params branch is 0166's, unchanged: clip_params.audio must be true or false.
        ours = re.search(SAVE, MIGRATION, re.S).group(1)
        self.assertIn("clip_params.audio must be true or false", ours)
        self.assertNotIn("-- 0264", ours[ours.index("if r.v ? 'clip_params' then"):ours.index("if r.v ? 'transition_in' then")])

    def test_the_style_guide_is_counted_only_on_a_priced_line_and_never_truncates(self):
        """Review of 0239, finding (a): the composed prompt is refused at the quote, by the worker's unit, with the cut in the sentence.
        The helper only ever answers null or a refusal: it never hands back a shorter prompt for the take to send (rule 4)."""
        ours = price_of(MIGRATION, "fp0264")
        self.assertEqual(ours.count("if coalesce((q ->> 'priced')::boolean, false) then  -- 0264"), 2)
        self.assertIn("public.film_prompt_problem(f, label, kmodel, spec, sc.visual_prompt, sc.visual_prompt, true, slots)", ours)
        self.assertIn("public.film_prompt_problem(f, label, cmodel, spec, params ->> 'prompt', sc.visual_prompt, false,", ours)
        helper = MIGRATION[MIGRATION.index("create or replace function public.film_prompt_problem("):]
        helper = helper[:helper.index("\n$$;") + 4]
        self.assertIn("'reason', 'prompt_too_long'", helper)
        self.assertIn("shorten %s by %s character%s", helper)
        self.assertIn("2 * char_length(sent) - char_length(regexp_replace(sent, '[' || chr(65536) || '-' || chr(1114111) || ']'", helper)
        self.assertNotIn("left(", helper)
        self.assertIn("revoke all on function public.film_prompt_problem(public.films, text, text, jsonb, text, text, boolean, integer)",
                      MIGRATION)

    def test_film_take_job_is_0198s_plus_only_the_marked_hunks_and_the_rollback_puts_it_back(self):
        """Review of 0239, finding (b): a key frame's references come from the snapshot taken when the film was queued, and the worker
        is handed the style part; nothing else of 0198's take job moves."""
        m0198 = (ROOT / "supabase" / "migrations" / "0198_film_studio_org_switch.sql").read_text(encoding="utf-8")
        take = r"(create or replace function public\.film_take_job\(p_take uuid, p_worker text\).*?\n\$\$;)"
        ours = re.search(take, MIGRATION, re.S).group(1)
        theirs = re.search(take, m0198, re.S).group(1)
        self.assertEqual(marked(ours), 14)  # 8 for the pictures, 6 for a spoken clip's recorded prompt (Lens L2)
        restored = "".join(ln for ln in ours.splitlines(keepends=True)
                           if "-- 0264" not in ln and not ln.lstrip().startswith("-- character given"))
        self.assertEqual(restored.replace("narr,\n", "narr);\n"), theirs)
        self.assertEqual(re.search(take, ROLLBACK, re.S).group(1), theirs)
        self.assertEqual(ours.count("'style_refs', f.ref_snapshot -> 'style'"), 2)
        # Lens L2: the spoken prompt is recorded for a clip only, as the worker sends it (film_orchestrator.with_dialogue refuses a
        # spoken scene's extend before the paid call, so an extend never sends the lines and must not record them).
        self.assertIn("if t.kind = 'clip' and sc.sound_role = 'dialogue' then  -- 0264", ours)
        self.assertNotIn("t.kind in ('clip', 'extend') and sc.sound_role", ours)
        for what in ("before update of status on public.films for each row",
                     "when (new.status = 'queued' and old.status is distinct from 'queued')",
                     "add column if not exists ref_snapshot jsonb;", "revoke all (ref_snapshot) on public.films from public, anon, authenticated;",
                     "'8a28484a7992a4aa2195d78878f3b399', '0ed3dd0349a56bb0cd585e53c3e3953a'"):
            self.assertIn(what, MIGRATION)
        for what in ("drop trigger if exists films_ref_snapshot on public.films;", "alter table public.films drop column if exists ref_snapshot;",
                     "drop function if exists public.film_ref_snapshot(public.films);"):
            self.assertIn(what, ROLLBACK)


if __name__ == "__main__":
    unittest.main()
