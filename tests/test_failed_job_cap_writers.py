"""Who writes the codes 0280's failed-job cap counts ('policy', 'source_too_large'), pinned in the unit suite.

Since round 2 of PR #786 only these two codes pause an organization for 24 hours, so every place that writes one decides whether a
customer is paused. What would break, and which test says so:
  * a new writer of source_too_large appears (a download cap, our own size limit) without a review against the cap
                                                                    test_source_too_large_is_written_only_by_the_region_editor
  * the region editor's other source refusals (unreadable, unsupported mode, too many BYTES) are written as source_too_large
                                                                    test_only_too_many_pixels_is_source_too_large
  * a Krea job that failed for a reason of OUR account (blocked key, unpaid account) is written 'policy' because its text
    contains a word on krea._POLICY_WORDS, and counted against the customer
                                                                    test_krea_an_account_block_is_not_the_customers_policy_refusal

No database: python3 -m unittest discover -s tests.
"""

from __future__ import annotations

import io
import re
import unittest
from pathlib import Path
from unittest import mock

from modules.capabilities import build_adapter
from modules.capabilities.base import E_POLICY, FAILED, ProviderTask

ROOT = Path(__file__).resolve().parent.parent
KEY = "test-NOT-A-REAL-KEY-0123456789abcdef"


class SourceTooLargeWriters(unittest.TestCase):
    def test_source_too_large_is_written_only_by_the_region_editor(self):
        # Every Python file under modules/ and tools/ that names the code as a string. The region editor raises it
        # (region_edit.py) and the worker writes it as the job's code (creative_worker.py): nothing else may, until it is
        # reviewed against 0280's header ("the input picture has more pixels than the region editor takes").
        writers = sorted(
            str(p.relative_to(ROOT))
            for d in ("modules", "tools")
            for p in (ROOT / d).rglob("*.py")
            if re.search(r"""["']source_too_large["']""", p.read_text(encoding="utf-8", errors="replace"))
        )
        self.assertEqual(writers, ["modules/creative_worker.py", "modules/region_edit.py"])

    def test_the_worker_writes_it_only_for_the_editors_own_code(self):
        src = (ROOT / "modules" / "creative_worker.py").read_text(encoding="utf-8")
        lines = [ln.strip() for ln in src.splitlines() if "source_too_large" in ln]
        self.assertEqual(len(lines), 1, lines)
        self.assertIn('"source_too_large" if e.code == "source_too_large" else "source_unavailable"', lines[0])

    def test_only_too_many_pixels_is_source_too_large(self):
        try:
            from PIL import Image
            from modules import region_edit as re_
        except ImportError as e:  # pragma: no cover - the unit suite has Pillow and numpy
            self.fail(f"region_edit needs {e.name}")

        def png(size, mode="RGB"):
            buf = io.BytesIO()
            Image.new(mode, size).save(buf, format="PNG", compress_level=1)
            return buf.getvalue()

        cases = [
            (b"not a picture", "source_unreadable"),
            (png((64, 48))[:40], "source_unreadable"),     # a truncated header
            (png((64, 48), "I;16"), "source_unsupported"),  # a mode that cannot be edited without changing values
        ]
        for data, code in cases:
            with self.assertRaises(re_.RegionEditError) as cm:
                re_.inspect_source(data)
            self.assertEqual(cm.exception.code, code)
            self.assertNotEqual(cm.exception.code, "source_too_large")
        # At the ceiling: edited. One pixel row over: the counted code.
        self.assertEqual(re_.inspect_source(png((4000, 4000))), (4000, 4000))
        with self.assertRaises(re_.RegionEditError) as cm:
            re_.inspect_source(png((4000, 4001)))
        self.assertEqual(cm.exception.code, "source_too_large")


class KreaPolicyWords(unittest.TestCase):
    def poll(self, error_text, status="failed"):
        ad = build_adapter("image.krea", env={"KREA_API_KEY": KEY, "KREA_BASE_URL": "https://api.krea.ai"})
        with mock.patch.object(type(ad), "get", return_value={"status": status, "result": {"error": error_text}}):
            return ad.poll(ProviderTask("image.krea", "krea-3", "550e8400-e29b-41d4-a716-446655440000"))

    def test_krea_a_safety_refusal_is_still_policy(self):
        for text in ("Content blocked by NSFW moderation", "The prompt violates our content policy"):
            res = self.poll(text)
            self.assertEqual((res.state, res.error.code), (FAILED, E_POLICY), text)

    def test_krea_an_account_block_is_not_the_customers_policy_refusal(self):
        """FAILS on c49d823a3. krea._POLICY_WORDS holds "blocked" and "policy", matched as substrings of Krea's free text: a job
        failed because OUR Krea account or key is blocked, or by a rate-limit or billing POLICY, is written 'policy', which 0280
        now counts: five such jobs pause the organization for 24 hours and tell the customer to change the prompt (rule 6: the
        remedy is ours, top up or unblock the account). Fix: match safety words only (moderat, nsfw, safety, prohibited content),
        or Krea's structured code when it has one, and read account/billing wording as quota/auth first."""
        for text in ("Your account has been blocked: payment required",
                     "API key blocked",
                     "Request rejected under the fair-use rate limit policy"):
            res = self.poll(text)
            self.assertEqual(res.state, FAILED)
            self.assertNotEqual(res.error.code, E_POLICY, f"{text!r} counted as the customer's safety refusal")


if __name__ == "__main__":
    unittest.main()
