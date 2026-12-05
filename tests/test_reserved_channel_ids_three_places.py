"""A channel id may not be a page of the site's own (/privacy, /ru): three places that agree (CLAUDE.md rule 7's pattern).

1. The wizard: command-center/lib/public-paths.ts RESERVED_ROOT_SEGMENTS, read by isValidChannelId.
2. The database: the newest migration that defines public.is_reserved_channel_id (0279), behind a CHECK on
   public.channels.channel_id and create_channel's refusal.
3. The bot: modules/channels.py RESERVED_CHANNEL_IDS, read by validate_channel_id (so a stored row with such an id is
   skipped by the registry with a logged reason) and by SupabaseSync.mirror_channels (so the bootstrap never sends one).

If the lists drift, a word refused in one place is accepted in another: a channel the bot runs but nobody can open, or
a bootstrap batch the database rejects whole. command-center/tests/reserved-channel-ids.test.ts holds 1 and 2 equal
too; this file holds all three.
"""

import logging
import re
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from modules.channels import (
    RESERVED_CHANNEL_IDS,
    ChannelRegistry,
    is_reserved_channel_id,
    legacy_default_channel,
    new_channel,
    validate_channel_id,
)
from modules.supabase_sync import SupabaseSync

REPO = Path(__file__).resolve().parent.parent
MIGRATIONS = REPO / "supabase" / "migrations"
DEFINES = re.compile(r"create\s+(or\s+replace\s+)?function\s+public\.is_reserved_channel_id\s*\(", re.I)


def _strip_sql_comments(sql: str) -> str:
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


def app_list() -> set[str]:
    ts = (REPO / "command-center" / "lib" / "public-paths.ts").read_text(encoding="utf-8")
    m = re.search(r"export const RESERVED_ROOT_SEGMENTS = \[(.*?)\] as const;", ts, re.S)
    assert m, "RESERVED_ROOT_SEGMENTS is not in a form this test can read"
    body = "\n".join(line.split("//", 1)[0] for line in m.group(1).splitlines())
    return set(re.findall(r'"([^"]+)"', body))


def sql_list() -> set[str]:
    newest = None
    for f in sorted(MIGRATIONS.glob("*.sql")):
        code = _strip_sql_comments(f.read_text(encoding="utf-8"))
        m = DEFINES.search(code)
        if m:
            newest = code[m.end():]
    assert newest is not None, "no migration defines public.is_reserved_channel_id"
    body = newest[: newest.index("$$;")]
    array = re.search(r"array\[(.*?)\]", body, re.S)
    assert array, "is_reserved_channel_id has no array literal this test can read"
    return set(re.findall(r"'([^']+)'", array.group(1)))


class TheThreeListsAreOne(unittest.TestCase):
    def test_the_bot_the_database_and_the_wizard_refuse_the_same_words(self):
        app, sql, bot = app_list(), sql_list(), set(RESERVED_CHANNEL_IDS)
        self.assertEqual(app, sql, "RESERVED_ROOT_SEGMENTS and the newest is_reserved_channel_id differ")
        self.assertEqual(bot, app, "modules/channels.py RESERVED_CHANNEL_IDS and RESERVED_ROOT_SEGMENTS differ")

    def test_the_lists_are_not_empty_by_accident(self):
        # A parser that silently matched nothing would make three empty sets "equal".
        self.assertIn("privacy", app_list())
        self.assertIn("ru", sql_list())
        self.assertGreaterEqual(len(RESERVED_CHANNEL_IDS), 30)


class TheBotRefusesAReservedId(unittest.TestCase):
    def test_validate_names_the_reason(self):
        with self.assertRaisesRegex(ValueError, r"^reserved_channel_id: 'privacy'"):
            validate_channel_id("privacy")
        with self.assertRaisesRegex(ValueError, "reserved_channel_id"):
            new_channel("ru", "Russian", "History")

    def test_an_ordinary_id_that_merely_contains_a_word_still_passes(self):
        for ok in ("privacy-history", "docs-daily", "uz-tarix", "default"):
            self.assertEqual(validate_channel_id(ok), ok)

    def test_the_check_is_case_insensitive_like_the_database(self):
        self.assertTrue(is_reserved_channel_id("Privacy"))
        self.assertFalse(is_reserved_channel_id("privacy-history"))

    def test_a_stored_row_with_a_reserved_id_is_skipped_and_named_in_the_log(self):
        row = legacy_default_channel().to_dict()
        row["channel_id"] = "trust"
        sync = MagicMock(enabled=True)
        sync.select.return_value = [row]
        with self.assertLogs("modules.channels", level=logging.WARNING) as logs:
            ids = [str(i) for i in ChannelRegistry(sync=sync).ids()]
        self.assertNotIn("trust", ids)
        self.assertTrue(any("reserved_channel_id" in line and "'trust'" in line for line in logs.output), logs.output)

    def test_a_context_built_directly_is_skipped_too(self):
        ctx = legacy_default_channel()
        object.__setattr__(ctx, "channel_id", "owner")   # bypasses validate_channel_id, as an explicit list could
        with self.assertLogs("modules.channels", level=logging.WARNING) as logs:
            ids = [str(i) for i in ChannelRegistry(channels=[ctx]).ids()]
        self.assertNotIn("owner", ids)
        self.assertTrue(any("reserved_channel_id" in line and "'owner'" in line for line in logs.output), logs.output)


class TheBootstrapNeverSendsOne(unittest.TestCase):
    def test_a_reserved_id_is_left_out_and_named_and_the_rest_still_go(self):
        reserved = legacy_default_channel()
        object.__setattr__(reserved, "channel_id", "docs")
        reg = MagicMock()
        reg.list.return_value = [legacy_default_channel(), reserved]
        sync = SupabaseSync(url="https://demo.supabase.co", service_key="service-key-123")
        empty = MagicMock(status_code=200, text="")
        empty.json.return_value = []
        created = MagicMock(status_code=201, text="")
        created.json.return_value = []
        with patch("modules.supabase_sync.requests.get", return_value=empty), \
             patch("modules.supabase_sync.requests.post", return_value=created) as post, \
             patch("modules.channel_credentials.credential_status"), \
             self.assertLogs("modules.supabase_sync", level=logging.WARNING) as logs:
            sync.mirror_channels(registry=reg)
        sent = [c.kwargs["json"] for c in post.call_args_list if (c.args[0] if c.args else "").endswith("/rest/v1/channels")]
        self.assertEqual([[r["channel_id"] for r in batch] for batch in sent], [["default"]])
        self.assertTrue(any("reserved_channel_id" in line and "docs" in line for line in logs.output), logs.output)

    def test_the_credential_mirror_leaves_it_out_too(self):
        # channel_credentials is keyed by channel_id: one row for a reserved id must not cost every channel its mirror.
        reserved = legacy_default_channel()
        object.__setattr__(reserved, "channel_id", "docs")
        reg = MagicMock()
        reg.list.return_value = [legacy_default_channel(), reserved]
        sync = SupabaseSync(url="https://demo.supabase.co", service_key="service-key-123")
        stored = MagicMock(status_code=200, text="")
        stored.json.return_value = [{"channel_id": "default"}]
        created = MagicMock(status_code=201, text="")
        created.json.return_value = []
        seen = []

        def status(ctx):
            seen.append(ctx.channel_id)
            return MagicMock(to_dict=lambda: {"channel_id": ctx.channel_id, "provider": "youtube"})

        with patch("modules.supabase_sync.requests.get", return_value=stored), \
             patch("modules.supabase_sync.requests.post", return_value=created), \
             patch("modules.channel_credentials.credential_status", side_effect=status), \
             self.assertLogs("modules.supabase_sync", level=logging.WARNING):
            sync.mirror_channels(registry=reg)
        self.assertEqual(seen, ["default"])


if __name__ == "__main__":
    unittest.main()
