"""The voice video is NOT sellable until the owner has ElevenLabs' written answer on the OEM terms.

Its words are transcribed by ElevenLabs Scribe, an ElevenLabs Service inside a product we sell. Until the owner has the written
OEM answer, nothing in this repository may make it sellable to a customer, on any surface, by any default. Each test below names
one door that must stay shut; the database side of the same doors is attacked in tests/security/test_sec_voice_video.py
(test_the_shipped_entry_*). Opening the model is the owner's own, reviewed act (docs/VOICE_EXPLAINER.md, "Opening it"), and
that change updates this file on purpose.
"""

import re
import unittest
from pathlib import Path

from modules import model_registry as reg

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
MODEL = "nightshift-voice-explainer"
UNIT = "model_nightshift_voice_explainer_second"
CAPABILITY = "voice_explainer"


def _code(sql: str) -> str:
    """SQL with every `--` comment cut: what runs."""
    return "\n".join(line.split("--", 1)[0] for line in sql.splitlines())


class TheRegistryEntryShipsDark(unittest.TestCase):
    def setUp(self):
        self.e = reg.load()[MODEL]

    def test_it_is_terms_gated_until_the_oem_answer_not_just_by_plan(self):
        # plan_required:scale would be cleared by a Scale plan alone; the OEM answer is a separate, written condition.
        self.assertEqual(self.e.terms_gate, "terms_review_required")
        self.assertIn(self.e.terms_gate, reg.TERMS_GATES)
        self.assertIn("written answer on the OEM terms", self.e.raw["terms_notes"][0])

    def test_it_has_no_price_no_availability_and_no_operator_preview(self):
        pricing = self.e.raw["pricing"]
        self.assertFalse(pricing["confirmed"])
        self.assertIsNone(pricing["provider_usd_per_unit"])
        self.assertNotIn("availability", self.e.raw)
        # 0139's operator preview would let the platform's own workspace run it hidden, at the vendor share alone.
        self.assertNotIn("operator_preview", self.e.raw)
        (row,) = [r for r in reg.sync_rows(list(reg.load().values())) if r["id"] == MODEL]
        self.assertNotIn("availability", row)
        self.assertEqual(row["spec"]["terms_gate"], "terms_review_required")

    def test_it_is_web_only(self):
        self.assertEqual(self.e.api_exposure, "web_only")


class NoPriceShips(unittest.TestCase):
    def test_no_migration_writes_or_names_its_price_row(self):
        for path in sorted(MIG.glob("*.sql")):
            self.assertNotIn(UNIT, _code(path.read_text(encoding="utf-8")), path.name)

    def test_no_owner_script_prices_it(self):
        for path in sorted((ROOT / "docs" / "sql").glob("*.sql")):
            text = path.read_text(encoding="utf-8")
            self.assertNotIn(UNIT, _code(text), path.name)
            self.assertNotRegex(path.name, r"voice_explainer", path.name)

    def test_the_database_refuses_a_gated_model_on_sale(self):
        # 0035's CHECK, the one the gate leans on: beta / ga only with no terms_gate. No later migration drops it.
        sql = (MIG / "0035_model_registry.sql").read_text(encoding="utf-8")
        self.assertIn("add constraint model_registry_terms_before_sale\n"
                      "  check (availability not in ('beta', 'ga') or coalesce(spec ->> 'terms_gate', '') = '');", sql)
        for path in sorted(MIG.glob("*.sql")):
            if path.name[:4] > "0035":
                self.assertNotIn("drop constraint if exists model_registry_terms_before_sale",
                                 _code(path.read_text(encoding="utf-8")).replace("\n", " "), path.name)


class NotOnTheApiOrTheMcp(unittest.TestCase):
    def test_the_apps_api_capability_list_leaves_it_out(self):
        ts = (ROOT / "command-center" / "lib" / "api" / "operations.ts").read_text(encoding="utf-8")
        api = re.search(r"API_CREATIVE_CAPABILITIES\s*=\s*\[([^\]]*)\]", ts).group(1)
        self.assertNotIn(CAPABILITY, api)
        mcp = (ROOT / "command-center" / "lib" / "api" / "mcp.ts").read_text(encoding="utf-8")
        self.assertNotIn(CAPABILITY, mcp)

    def test_the_databases_api_list_leaves_it_out(self):
        # api_creative_models is what the API and the MCP Studio tools list from; its newest body must not name the capability.
        newest = [p for p in sorted(MIG.glob("*.sql"))
                  if "create or replace function public.api_creative_models(" in _code(p.read_text(encoding="utf-8"))][-1]
        self.assertEqual(newest.name, "0162_api_creative_models.sql")
        self.assertNotIn(CAPABILITY, _code(newest.read_text(encoding="utf-8")))


class NoSilentStandIn(unittest.TestCase):
    def test_the_adapter_needs_the_elevenlabs_key_and_never_whisper(self):
        # Rule 4: when Scribe cannot run the job fails with a named fix; there is no quieter transcription to fall back on.
        from modules.capabilities import voice_video as vv

        src = Path(vv.__file__).read_text(encoding="utf-8")
        self.assertNotRegex(src, r"(?m)^\s*(import whisper|from whisper|.*whisper\.load_model)")
        self.assertEqual(vv.KEY_ENV, "ELEVENLABS_API_KEY")


if __name__ == "__main__":
    unittest.main()
