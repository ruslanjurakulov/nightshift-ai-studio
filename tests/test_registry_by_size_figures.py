"""What the registry validator refuses in a by-size price table, which 0265's preview rate reads as it is
(pricing.variants.prices[image_size], cast only when it is a JSON number in (0, 100]).

0265 refuses `unpriced` any listed size whose figure is not usable, so a bad table never becomes a wrong price; the validator is what
stops a bad table from reaching the database at all (tools/probe_models.py --sync copies the file's pricing unchanged). Pinned here:

* a figure keyed by a size the row does not list is refused (a size nobody can be quoted, and a unit nobody sells);
* a figure that is not a number (a string, a boolean) or is negative is refused by the schema;
* a null or absent figure is ALLOWED by design (0060: a table may state no price yet), so the validator alone does not catch a listed
  size with no figure; for the operator-preview rows that is held by
  tests/test_preview_price_by_image_size_migration.TheRegistry.test_every_size_a_size_priced_preview_lists_has_its_own_figure,
  and pinned here as the validator's current answer so a change to it is a decision, not an accident.
"""

from __future__ import annotations

import copy
import json
import unittest

from modules import model_registry as reg

GOOGLE = ("gemini-3-pro-image", "gemini-nano-banana-2.1")


def _with(mid, change):
    doc = json.loads(reg.REGISTRY_PATH.read_text(encoding="utf-8"))
    doc = copy.deepcopy(doc)
    row = next(m for m in doc["models"] if m["id"] == mid)
    change(row["pricing"]["variants"]["prices"])
    return reg.validate(doc)


class TheValidator(unittest.TestCase):
    def test_a_figure_for_a_size_the_row_does_not_list_is_refused(self):
        for mid in GOOGLE:
            for size in ("8K", "512", "1k", " 1K"):
                with self.subTest(mid=mid, size=size):
                    errors = _with(mid, lambda p, s=size: p.__setitem__(s, 0.05))
                    self.assertIn(f"{mid}: price variants must be listed image_sizes", errors)

    def test_a_figure_that_is_not_a_non_negative_number_is_refused(self):
        for mid in GOOGLE:
            for bad in ("0.134", True, [0.134], {"usd": 0.134}, -0.1):
                with self.subTest(mid=mid, figure=bad):
                    errors = _with(mid, lambda p, b=bad: p.__setitem__("4K", b))
                    self.assertTrue(any(e.endswith(".pricing.variants.prices.4K: expected number/null")
                                        or e.endswith(".pricing.variants.prices.4K: below 0") for e in errors), errors)

    def test_a_listed_size_with_no_figure_is_left_to_the_file_test_and_to_the_quote(self):
        # Allowed by the validator (0060's "no price stated yet"); 0265 answers such a size `unpriced`, and the preview rows' own file
        # test refuses it. If the validator starts refusing it, this pin is the one to update.
        for change in (lambda p: p.pop("4K"), lambda p: p.__setitem__("4K", None)):
            self.assertEqual(_with("gemini-3-pro-image", change), [])


if __name__ == "__main__":
    unittest.main()
