"""The operator's Telegram line for the vendor balance guard (0273), at its rule-5 and rule-6 edges (Probe, PR #1271).

A stale unknown row still carries the last amount (`remaining=500 ... age_s=111600`); the bot must say "unknown", never that number,
in every language. A NULL floor is "no floor set": the line must not invent a threshold of 0. Each line names the fix.
"""

import re
import unittest
from datetime import datetime, timedelta, timezone

from modules.operator_bot import reliability
from modules.operator_bot.sources import Section

NOW = datetime(2026, 12, 4, 12, 30, tzinfo=timezone.utc)
LANGS = ("en", "ru", "uz")


class Ops:
    def __init__(self, rows):
        self.rows = rows

    def balance_guard_events(self, since):
        return Section(True, self.rows)


def row(kind, body):
    return {"kind": kind, "severity": "warn", "at": (NOW - timedelta(minutes=3)).isoformat(), "body": body}


class TheUnknownLine(unittest.TestCase):
    STALE = row("provider.balance_unknown",
                "provider=runway metric=credits state=unknown remaining=500 threshold=no floor set (only empty refuses) "
                "checked_at=2026-12-03T05:30:00+00:00 age_s=111600")
    NEVER = row("provider.balance_unknown",
                "provider=runway metric=credits state=unknown remaining=unknown threshold=no floor set (only empty refuses) "
                "checked_at=never age_s=unknown")

    def test_a_stale_reading_is_said_as_unknown_never_as_its_old_amount_in_any_language(self):
        for lang in LANGS:
            out = reliability.provider_guard_alerts(Ops([self.STALE]), NOW, lang)
            self.assertEqual(len(out), 1, lang)
            line = out[0].line
            self.assertIsNone(re.search(r"\d", line), f"{lang}: a number in an unknown line: {line!r}")
            self.assertIn("runway", line, lang)

    def test_never_measured_and_stale_read_the_same_and_name_the_fix(self):
        fixes = {"en": "provider_balances.yml", "ru": "provider_balances.yml", "uz": "provider_balances"}
        for lang in LANGS:
            a = reliability.provider_guard_alerts(Ops([self.STALE]), NOW, lang)[0]
            b = reliability.provider_guard_alerts(Ops([self.NEVER]), NOW, lang)[0]
            self.assertEqual(a.line, b.line, lang)
            self.assertEqual(a.severity, "warn", "unknown proceeds: a warning, never critical")
            self.assertIn(fixes[lang], a.line, f"{lang}: rule 6, the line names where to look")

    def test_a_refusal_with_no_floor_set_never_shows_a_threshold_of_zero(self):
        r = row("provider.balance_refused",
                "provider=runway metric=credits state=empty remaining=0 threshold=no floor set (only empty refuses) "
                "checked_at=x age_s=1")
        for lang in LANGS:
            line = reliability.provider_guard_alerts(Ops([r]), NOW, lang)[0].line
            self.assertIsNone(re.search(r"\d", line), f"{lang}: {line!r}")

    def test_each_language_has_its_own_line_for_every_state(self):
        rows = [self.STALE,
                row("provider.balance_refused", "provider=runway metric=credits state=empty"),
                row("provider.balance_refused", "provider=elevenlabs metric=credits state=low")]
        lines = {lang: [a.line for a in reliability.provider_guard_alerts(Ops(rows), NOW, lang)] for lang in LANGS}
        for lang in LANGS:
            self.assertEqual(len(lines[lang]), 3, lang)
        for i in range(3):
            self.assertEqual(len({lines[lang][i] for lang in LANGS}), 3, f"line {i} is not translated")
        for line in lines["uz"]:
            self.assertNotIn("'", line, "uz uses the modifier letter ʻ, not an apostrophe")


if __name__ == "__main__":
    unittest.main()
