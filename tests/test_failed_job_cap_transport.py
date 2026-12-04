"""Our own transport failures are never written as a code 0280's failed-job cap counts against the customer.

Breach, PR #786: HttpAdapter._download mapped the status of OUR fetch of an output the vendor had already made through
classify_http, so an expired signed link (400), a 410 Gone or a 408 became 'bad_request', which the worker writes as the job's
error_code. And classify_http made 408 Request Timeout and 425 Too Early (the transport, not the prompt) 'bad_request' too.

What would break, and which test says so:
  * a failed download of a finished output counted as the customer's    test_a_failed_download_is_never_a_counted_code
  * 408 / 425 from a vendor counted as the customer's                     test_a_transport_status_is_unavailable
  * the two downloaders disagreeing on a status                           test_both_downloaders_read_one_rule

No database: these run in the unit suite (python3 -m unittest discover -s tests).
"""

from __future__ import annotations

import re
import tempfile
import unittest
from pathlib import Path

from modules.capabilities import safe_fetch
from modules.capabilities.base import E_UNAVAILABLE, AdapterError, HttpAdapter, classify_http, download_code

ROOT = Path(__file__).resolve().parent.parent
MIGRATION = ROOT / "supabase" / "migrations" / "0280_failed_job_cap.sql"


def counted_codes() -> list:
    """The closed list as the migration writes it (creative_failed_job_codes)."""
    m = re.search(r"select array\[([^\]]+)\]::text\[\]", MIGRATION.read_text(encoding="utf-8"))
    return [c.strip().strip("'") for c in m.group(1).split(",")]


#: Every code that was ever on 0280's list, drafts included: our transport must not write one even if a later migration counts
#: bad_request again (the follow-up 0280's header names).
EVER_COUNTED = {"policy", "bad_request", "invalid_params", "source_too_large", "source_unavailable", "provider_error"}


class _Resp:
    def __init__(self, status):
        self.status_code = status
        self.headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def iter_content(self, chunk_size=1):
        return iter(())


class _Session:
    def __init__(self, status):
        self.status = status

    def get(self, *a, **k):
        return _Resp(self.status)


class TransportIsNeverTheCustomers(unittest.TestCase):
    def test_a_failed_download_is_never_a_counted_code(self):
        for status in (400, 401, 403, 404, 408, 410, 425, 429, 500, 503):
            with self.subTest(status=status), tempfile.TemporaryDirectory() as d:
                a = HttpAdapter(env={}, session=_Session(status))
                with self.assertRaises(AdapterError) as e:
                    a._download("https://cdn.vendor.example/out.png", Path(d) / "out.png")
                self.assertNotIn(e.exception.code, counted_codes(), f"HTTP {status} fetching a finished output")
                self.assertNotIn(e.exception.code, EVER_COUNTED, f"HTTP {status} fetching a finished output")

    def test_a_transport_status_is_unavailable(self):
        for status in (408, 425):
            with self.subTest(status=status):
                self.assertEqual(classify_http(status, ""), E_UNAVAILABLE)
                self.assertNotIn(classify_http(status, ""), counted_codes())

    def test_both_downloaders_read_one_rule(self):
        for status in (400, 401, 403, 404, 408, 410, 425, 429, 500, 503):
            self.assertEqual(safe_fetch._download_code(status), download_code(status), status)


if __name__ == "__main__":
    unittest.main()
