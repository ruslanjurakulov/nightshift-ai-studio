"""A job priced by picture size is sent to the vendor at exactly the size it was priced at (0208 sells by size, 0265 previews by size).

The database settles the size at the quote (creative_price: vsize, the request's image_size, refused when absent or unlisted),
writes it into the job's params (create_creative_job), and prices the job at that size's figure. What the worker sends is decided
by modules/creative_adapters.capability_request: the job's params in the capability layer's terms. If that seam drops
params.image_size, then

* gemini-3-pro-image (image.gemini) is sent no imageSize and Google renders and bills its own default (1K) under a quote for 2K or
  4K: what was billed is not what was made (CLAUDE.md #4, no silent quality fallback);
* gemini-nano-banana-2.1 (image.gemini_interactions) refuses every job "image size (none) is not offered", after the operator's
  quote and create succeeded: a dead end in the Studio for every size 0265 prices.

These tests drive the real resolver (`modules.creative_adapters.resolve`, the one NIGHTSHIFT_CREATIVE_ADAPTERS names) with the
job params create_creative_job writes, stop at the HTTP call (no network, no key, no spend) and read what would have gone out.
The rows and sizes are read from the registry file, never written here, so a new by-size row is covered when it is added.
"""

from __future__ import annotations

import base64
import unittest
from unittest import mock

from modules import creative_adapters as ca
from modules import model_registry as reg
from modules.creative_worker import GenerationRequest

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
ENV = {"GEMINI_API_KEY": "lab-not-a-key"}


#: The adapters whose request body these tests read. Every Google picture row priced by size uses one of them; the by-size rows on
#: other adapters (image.bfl3, image.krea) take other keys and are not read here.
GOOGLE_ADAPTERS = ("image.gemini", "image.gemini_interactions")


def _by_size_rows():
    """Every Google registry model priced by picture size: the rows whose job params carry image_size."""
    return [e for e in reg.load().values()
            if e.variants_by == "image_size" and "t2i" in e.capabilities and e.adapter in GOOGLE_ADAPTERS]


def _job(mid, size, **extra):
    # The params exactly as create_creative_job stores them for a by-size quote: the prompt, the shape, the settled size.
    params = {"prompt": "a lighthouse at dawn", "aspect_ratio": "1:1", **extra}
    if size is not None:
        params["image_size"] = size
    return GenerationRequest(job_id="00000000-0000-0000-0000-000000000265", org_id="00000000-0000-0000-0000-000000000001",
                             capability="t2i", model=mid, params=params, quantity=1)


def _sent_size(mid, size):
    """Submit the job through the worker's resolver and return the size that reached the vendor's request body (None = no size
    sent at all). Raises what the adapter raises."""
    ra = ca.resolve(mid, env=ENV)
    assert ra is not None, mid
    inner = ra.adapter
    seen = {}
    if inner.key == "image.gemini":
        def post(url, body, **_kw):
            seen["body"] = body
            return {"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "image/png",
                                                                          "data": base64.b64encode(PNG).decode()}}]}}]}
        with mock.patch.object(inner, "post", side_effect=post):
            ra.submit(_job(mid, size))
        return seen["body"]["generationConfig"]["imageConfig"].get("imageSize")
    if inner.key == "image.gemini_interactions":
        def create(body, **_kw):
            seen["body"] = body
            return {"status": "completed",
                    "outputs": [{"type": "image", "data": base64.b64encode(PNG).decode(), "mime_type": "image/png"}]}
        with mock.patch.object(inner, "_create", side_effect=create), mock.patch.object(inner, "_image") as img:
            img.return_value = mock.Mock(outputs=[mock.Mock()])
            ra.submit(_job(mid, size))
        return seen["body"]["response_format"].get("image_size")
    raise AssertionError(f"no wire reader here for adapter {inner.key}")


class TheSizeTheJobWasPricedAtIsTheSizeSent(unittest.TestCase):
    def test_there_are_by_size_rows_to_check(self):
        # The two cleared Google rows 0265 previews. If this list empties, the tests below prove nothing.
        ids = {e.id for e in _by_size_rows()}
        self.assertTrue({"gemini-3-pro-image", "gemini-nano-banana-2.1"} <= ids, ids)

    def test_the_seam_carries_the_jobs_image_size(self):
        # capability_request is the only place params become the vendor's request: a by-size job's size must survive it.
        for size in ("1K", "2K", "4K"):
            req = ca.capability_request(_job("gemini-3-pro-image", size))
            self.assertEqual(req.image_size, size, "params.image_size dropped between the job and the adapter")

    def test_every_listed_size_of_every_by_size_row_reaches_the_vendor_unchanged(self):
        for e in _by_size_rows():
            for size in e.image_sizes:
                with self.subTest(model=e.id, size=size):
                    self.assertEqual(_sent_size(e.id, size), size,
                                     f"{e.id} priced at {size} but the vendor was asked for another (or none)")

    def test_the_largest_size_is_never_sent_as_the_vendors_default(self):
        # The case that costs the most: a 4K quote rendered (and billed by Google) at its 1K default reads as a 4K cost.
        self.assertEqual(_sent_size("gemini-3-pro-image", "4K"), "4K")

    def test_a_job_without_a_size_never_reaches_the_vendor(self):
        # The database refuses a by-size quote with no size (0208); a job that somehow carries none is refused by the worker,
        # never sent at the vendor's default (which would bill a size nobody priced).
        for e in _by_size_rows():
            with self.subTest(model=e.id):
                ra = ca.resolve(e.id, env=ENV)
                with mock.patch.object(ra.adapter, "post", side_effect=AssertionError("sent")) as p, \
                        mock.patch.object(ra.adapter, "_create", side_effect=AssertionError("sent"), create=True) as c:
                    with self.assertRaises(Exception) as cm:
                        ra.submit(_job(e.id, None))
                    self.assertFalse(p.called or c.called, f"{e.id}: a job with no size was sent to the vendor")
                    # Refused before the paid call, as a free bad_request that names the size: the hold is released.
                    self.assertIsInstance(cm.exception, ca.CreativeAdapterError, repr(cm.exception))
                    self.assertEqual(cm.exception.code, "bad_request")
                    self.assertIn("size", str(cm.exception))


if __name__ == "__main__":
    unittest.main()
