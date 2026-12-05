"""Every registry row priced by picture size, on every adapter (Gemini, Nano Banana, FLUX 3, Krea), is sent the job's size or nothing.

tests/test_by_size_job_reaches_vendor_at_its_size.py reads the Google request bodies. This file covers the seam for every by-size row
whatever its adapter: the worker's RegistryAdapter hands the vendor adapter exactly params.image_size, and a job without a size, or with
one the row does not list, is refused as a free bad_request before the vendor adapter is called at all. FLUX 3 and Nano Banana refuse a
missing size inside the adapter too; Gemini 3 Pro would have sent none (Google's 1K default) and Krea its own 1K, which is why the check
sits in front of all of them. Rows are read from the registry file, so a new by-size row is covered when it is added.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from modules import creative_adapters as ca
from modules import model_registry as reg
from modules.capabilities.base import Output, ProviderTask
from modules.creative_worker import GenerationRequest

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def _rows():
    return [e for e in reg.load().values() if e.variants_by == "image_size" and not e.registry_only]


def _env(entry):
    ra = ca.resolve(entry.id, env={})
    return {k: "lab-not-a-key-0123456789" for k in ra.adapter.key_env}


class EveryBySizeRow(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.pic = Path(d.name) / "source.png"
        self.pic.write_bytes(PNG)

    def _job(self, entry, cap, params):
        return GenerationRequest(job_id="00000000-0000-0000-0000-000000000265", org_id="00000000-0000-0000-0000-000000000001",
                                 capability=cap, model=entry.id,
                                 params={"prompt": "a lighthouse at dawn", "aspect_ratio": entry.aspects_for(cap)[0], **params},
                                 input_files=(self.pic,) if cap == "edit" else (), quantity=1)

    def _caps(self, entry):
        return [c for c in ("t2i", "edit") if c in entry.capabilities]

    def test_the_rows_cover_every_by_size_adapter(self):
        self.assertTrue({"image.gemini", "image.gemini_interactions", "image.bfl3", "image.krea"} <= {e.adapter for e in _rows()})

    def test_each_listed_size_reaches_the_vendor_adapter_unchanged(self):
        for e in _rows():
            for cap in self._caps(e):
                for size in e.image_sizes:
                    with self.subTest(model=e.id, cap=cap, size=size):
                        ra = ca.resolve(e.id, env=_env(e))
                        task = ProviderTask(ra.adapter.key, e.vendor_model, None, outputs=[Output(mime="image/png", data=PNG)])
                        with mock.patch.object(ra.adapter, "submit", return_value=task) as sub:
                            ra.submit(self._job(e, cap, {"image_size": size}))
                        (req, _vm), _ = sub.call_args
                        self.assertEqual(req.image_size, size)

    def test_a_job_with_no_size_or_an_unlisted_one_is_refused_before_the_vendor_adapter(self):
        for e in _rows():
            for cap in self._caps(e):
                for params in ({}, {"image_size": "8K"}, {"image_size": ""}, {"image_size": 4}):
                    with self.subTest(model=e.id, cap=cap, params=params):
                        ra = ca.resolve(e.id, env=_env(e))
                        with mock.patch.object(ra.adapter, "submit", side_effect=AssertionError("sent")) as sub:
                            with self.assertRaises(ca.CreativeAdapterError) as cm:
                                ra.submit(self._job(e, cap, params))
                        self.assertFalse(sub.called)
                        self.assertEqual(cm.exception.code, "bad_request")
                        self.assertIn("size", str(cm.exception))
                        self.assertIn(", ".join(e.image_sizes), str(cm.exception))     # the remedy names the sizes on sale

    def test_a_row_not_sold_by_size_is_not_asked_for_one(self):
        # The check reads the row's price, not its size list: Seedream lists one size and is priced flat, and runs without one.
        flat = [e for e in reg.load().values() if e.image_sizes and e.variants_by != "image_size" and "t2i" in e.capabilities]
        self.assertTrue(flat)
        for e in flat:
            with self.subTest(model=e.id):
                ra = ca.resolve(e.id, env=_env(e))
                task = ProviderTask(ra.adapter.key, e.vendor_model, None, outputs=[Output(mime="image/png", data=PNG)])
                params = {"quality": e.qualities[0]} if e.qualities else {}
                with mock.patch.object(ra.adapter, "submit", return_value=task), \
                        mock.patch.object(ra.adapter, "problems", return_value=[]):
                    ra.submit(self._job(e, "t2i", params))


if __name__ == "__main__":
    unittest.main()
