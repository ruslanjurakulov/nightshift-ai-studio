"""0269: the quote's idea of a renderable film must stay the renderer's.

If modules/film_timeline.py gains a frame or a longer MAX_FILM_S and 0269 is not followed by a file that says the same, the quote
refuses a film the renderer could make (or, the other way, prices one it refuses after the takes were bought). These pins fail
first.
"""

import re
import unittest
from pathlib import Path

from modules import film_timeline as ft

REPO = Path(__file__).resolve().parent.parent
MIGRATION = REPO / "supabase" / "migrations" / "0269_film_output_preflight.sql"
ROLLBACK = REPO / "docs" / "sql" / "rollback_0269_film_output_preflight.sql"
SEC_DB = REPO / "tests" / "security" / "sec_db.py"
FILM_PRICE_0239 = "02016cc4a695a54c5693a5066247269b"


def _hunk(text: str) -> str:
    return text[text.index("$after$") + len("$after$"):text.rindex("$after$")]


class FilmOutputPreflightMigration(unittest.TestCase):
    sql = MIGRATION.read_text(encoding="utf-8")
    rollback = ROLLBACK.read_text(encoding="utf-8")

    def test_the_quote_allows_exactly_the_renderers_frames(self):
        hunk = _hunk(self.sql)
        aspects = re.search(r"f\.aspect not in \(([^)]*)\)", hunk).group(1)
        resolutions = re.search(r"'1080p'\) not in \(([^)]*)\)", hunk).group(1)
        self.assertEqual({a.strip(" '") for a in aspects.split(",")}, {a for a, _ in ft.FRAMES})
        self.assertEqual({r.strip(" '") for r in resolutions.split(",")}, {r for _, r in ft.FRAMES})
        # A film with no saved resolution is rendered at the default; the quote must read it the same way.
        self.assertIn(f"coalesce(nullif(f.resolution, ''), '{ft.DEFAULT_RESOLUTION}')", hunk)

    def test_the_quote_allows_exactly_the_renderers_length(self):
        self.assertIn(f"elsif seconds > {int(ft.MAX_FILM_S)} then", _hunk(self.sql))
        self.assertEqual(ft.MAX_FILM_S, 600.0)
        ft.check_film_duration(600)
        with self.assertRaises(ft.FilmTimelineRefused) as e:
            ft.check_film_duration(601)
        self.assertEqual(e.exception.reason, "film_too_long")

    def test_the_rollback_removes_exactly_the_hunk_the_file_adds(self):
        self.assertEqual(_hunk(self.sql), _hunk(self.rollback))
        before = re.compile(r"\$before\$(.*?)\$before\$", re.S)
        self.assertEqual(before.search(self.sql).group(1), before.search(self.rollback).group(1))

    def test_the_drift_guards_name_0239s_body_and_this_files_and_agree_with_the_lab(self):
        own = re.search(r'^FILM_PRICE_0269 = "([0-9a-f]{32})"$', SEC_DB.read_text(encoding="utf-8"), re.M).group(1)
        for text in (self.sql, self.rollback):
            self.assertIn(FILM_PRICE_0239, text)
            self.assertIn(own, text)
        self.assertNotIn("@@", self.sql)

    def test_the_file_is_one_guarded_transaction_with_a_verify_block_and_no_backslash(self):
        self.assertIn("set local lock_timeout", self.sql)
        self.assertNotIn(chr(92), self.sql)
        self.assertNotIn(chr(92), self.rollback)
        verify = self.sql[self.sql.rindex("-- Verify"):]
        for words in ("prosecdef", "search_path=public, pg_temp", "has_function_privilege"):
            self.assertIn(words, verify)
        # The lab embeds the rollback inside these dollar quotes (sec_db.rollback_0239_if_on).
        self.assertNotIn("$rb0269$", self.rollback)
        self.assertNotIn("$if0269$", self.rollback)


if __name__ == "__main__":
    unittest.main()
