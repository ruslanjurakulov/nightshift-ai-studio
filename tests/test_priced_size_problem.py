"""One wording for "this job cannot be sent at the size it was priced at" (#988 Lens).

The worker reads "sold by picture size" from its own registry file; the database prices from its synced spec. If the two
ever disagree (a sync lag, a row priced flat in the database but by size in the file), the job is refused before any vendor
call, never sent at the vendor's own default size under a price nobody quoted (rule 4)."""
from __future__ import annotations

import dataclasses
import unittest

from modules import model_registry as mr
from modules.creative_adapters import priced_size_problem


class PricedSizeProblem(unittest.TestCase):
    def test_a_by_size_model_with_no_size_or_an_unlisted_one_is_refused_by_name(self):
        e = mr.get("gemini-3-pro-image")
        for size in (None, "", "8K", "1k", 4):
            with self.subTest(size=size):
                why = priced_size_problem(e, size)
                self.assertIsNotNone(why)
                self.assertIn("gemini-3-pro-image", why)
                self.assertIn("sold by picture size: 1K, 2K, 4K", why)
                self.assertIn("nothing was charged", why)

    def test_each_listed_size_passes(self):
        e = mr.get("gemini-3-pro-image")
        for size in e.image_sizes:
            with self.subTest(size=size):
                self.assertIsNone(priced_size_problem(e, size))

    def test_a_model_not_sold_by_size_is_never_asked_for_one(self):
        base = mr.get("gemini-3-pro-image")
        pricing = {k: v for k, v in base.raw["pricing"].items() if k != "variants"}
        flat = dataclasses.replace(base, raw={**base.raw, "pricing": pricing})
        self.assertIsNone(priced_size_problem(flat, None))

    def test_the_worker_and_the_seam_share_the_wording(self):
        # creative_worker's region edit and RegistryAdapter.submit both call this helper; neither builds its own message.
        import inspect
        from modules import creative_adapters, creative_worker
        for mod in (creative_adapters, creative_worker):
            self.assertIn("priced_size_problem(", inspect.getsource(mod))
            self.assertEqual(inspect.getsource(mod).count("it is sold by picture size"),
                             1 if mod is creative_adapters else 0)


if __name__ == "__main__":
    unittest.main()
