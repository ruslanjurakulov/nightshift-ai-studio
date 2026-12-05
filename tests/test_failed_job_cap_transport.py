"""Our own transport failures are never written as a code 0280's failed-job cap counts against the customer.

Breach, PR #786: HttpAdapter._download mapped the status of OUR fetch of an output the vendor had already made through
classify_http, so an expired signed link (400), a 410 Gone or a 408 became 'bad_request', which the worker writes as the job's
error_code. And classify_http made 408 Request Timeout and 425 Too Early (the transport, not the prompt) 'bad_request' too.

What would break, and which test says so:
  * a failed download of a finished output counted as the customer's    test_a_failed_download_is_never_a_counted_code
  * 408 / 425 from a vendor counted as the customer's                     test_a_transport_status_is_unavailable
  * the two downloaders disagreeing on a status                           test_both_downloaders_read_one_rule
  * our refused KEY on an authenticated download read as "the link is gone" test_an_authenticated_download_refused_is_auth
  * a 4xx naming our own safety_identifier field, or "case-sensitive", read as the vendor's safety filter
                                                                          test_a_4xx_about_our_own_request_is_not_policy
  * a vendor's real moderation answer no longer read as one              test_a_vendor_moderation_answer_is_still_policy
  * a Gemini answer that stopped for a reason other than safety read as policy
                                                                          test_gemini_only_a_safety_reason_is_policy
  * a free-text failure about our account, key, billing or rate read as policy
                                                                          test_the_safety_words_rule

No database: these run in the unit suite (python3 -m unittest discover -s tests).
"""

from __future__ import annotations

import re
import tempfile
import unittest
from pathlib import Path

from modules.capabilities import safe_fetch
import json

from modules.capabilities.base import (
    E_AUTH,
    E_BAD_RESPONSE,
    E_POLICY,
    E_UNAVAILABLE,
    AdapterError,
    HttpAdapter,
    classify_http,
    download_code,
    google_no_output_error,
    safety_refusal_text,
)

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
    def __init__(self, status, text=""):
        self.status_code = status
        self.headers = {}
        self.text = text

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def iter_content(self, chunk_size=1):
        return iter(())


class _Session:
    def __init__(self, status, text=""):
        self.status = status
        self.text = text

    def get(self, *a, **k):
        return _Resp(self.status, self.text)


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


    def test_an_authenticated_download_refused_is_auth(self):
        # A file endpoint that takes our API key: its 401, or a 403 naming the key, is the key refused, the operator's remedy, never
        # "the link is gone". A bare 403 there is still an expired file (Google answers so).
        key_refused = '{"error": {"code": 403, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT"}}'
        self.assertEqual(download_code(403, authenticated=True, text='{"error": "expired"}'), "not_found")
        for status, text in ((401, ""), (403, key_refused)):
            self.assertEqual(download_code(status, authenticated=True, text=text), E_AUTH)
            self.assertNotIn(download_code(status, authenticated=True, text=text), EVER_COUNTED)
            with tempfile.TemporaryDirectory() as d:
                a = HttpAdapter(env={}, session=_Session(status, text))
                with self.assertRaises(AdapterError) as e:
                    a._download("https://vendor.example/files/1", Path(d) / "o", {"x-goog-api-key": "test-NOT-A-KEY"})
                self.assertEqual(e.exception.code, E_AUTH)
        # A signed link (no key sent) stays "gone".
        self.assertNotEqual(download_code(403), E_AUTH)


class PolicyIsTheVendorsSafetyFilterOnly(unittest.TestCase):
    def test_a_4xx_about_our_own_request_is_not_policy(self):
        bodies = [
            {"error": {"message": "Unknown parameter: 'safety_identifier'.", "param": "safety_identifier", "code": "unknown_parameter"}},
            {"error": {"message": "Invalid value for 'safety_identifier'", "param": "safety_identifier"}},
            {"detail": [{"loc": ["body", "safety_identifier"], "msg": "Extra inputs are not permitted"}]},
            {"error": {"message": "The field 'mode' is case-sensitive"}},
        ]
        for body in bodies:
            self.assertEqual(classify_http(400, json.dumps(body)), "bad_request", body)
        self.assertEqual(classify_http(400, "the 'mode' value is case-sensitive"), "bad_request")

    def test_a_vendor_moderation_answer_is_still_policy(self):
        for body in ({"error": {"message": "Your request was rejected as a result of our safety system.", "code": "moderation_blocked"}},
                     {"error": {"message": "rejected", "code": "content_policy_violation"}},
                     {"error": {"message": "Your prompt was flagged by our content moderation"}}):
            self.assertEqual(classify_http(400, json.dumps(body)), E_POLICY, body)
        self.assertEqual(classify_http(400, "moderation_blocked: safety system"), E_POLICY)

    def test_gemini_only_a_safety_reason_is_policy(self):
        for reason in ("SAFETY", "IMAGE_SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_PROHIBITED_CONTENT"):
            self.assertEqual(google_no_output_error(reason, "image", str).code, E_POLICY, reason)
        for reason in ("MAX_TOKENS", "OTHER", "IMAGE_OTHER", "NO_IMAGE", "RECITATION", "MALFORMED_FUNCTION_CALL",
                       "FINISH_REASON_UNSPECIFIED", "STOP", "", None):
            self.assertEqual(google_no_output_error(reason, "image", str).code, E_BAD_RESPONSE, reason)

    def test_the_safety_words_rule(self):
        for text in ("Content blocked by NSFW moderation", "The prompt violates our content policy",
                     "video description contains sensitive content", "Your request was rejected as a result of our safety system",
                     "The output was flagged as NSFW. No credits were charged; repeated violations may suspend your account."):
            self.assertTrue(safety_refusal_text(text), text)
        for text in ("Your account has been blocked: payment required", "API key blocked", "case-sensitive value",
                     "Request rejected under the fair-use rate limit policy", "safety_identifier is not allowed",
                     "the request was blocked", "high risk of timeout", "Inappropriate value for parameter 'size'",
                     "Prohibited parameter combination", "Unsafe URL", "Invalid value for 'moderation'",
                     "connection blocked by firewall policy", "see our privacy policy",
                     # Round 4 (Lens): the safety machinery failing, or a setting of it refused, is not a verdict on the content.
                     "safety check service unavailable", "content filter error: upstream timeout",
                     "sensitive content detection timed out", "invalid content filter parameter",
                     # Accepted misses, uncounted in the safe direction and named in the PR's vendor table.
                     "failed moderation check", "blocked due to safety reasons", "image is not safe"):
            self.assertFalse(safety_refusal_text(text), text)


class StructuredVerdictsPerVendor(unittest.TestCase):
    """Round 3: 'policy' comes from each vendor's own verdict, mapped in its adapter."""

    def test_kling_risk_control_is_policy(self):
        # Kling's documented failure text for its content check; any other failure stays unavailable.
        from unittest import mock

        from modules.capabilities.base import FAILED, ProviderTask
        from modules.capabilities.video import KlingAdapter

        ad = KlingAdapter(env={"KLING_API_KEY": "test-NOT-A-REAL-KEY-0123"})
        for msg, want in (("Failure to pass the risk control system", E_POLICY),
                          ("internal error, please retry", E_UNAVAILABLE)):
            with mock.patch.object(KlingAdapter, "get", return_value={"code": 0, "data": {"task_status": "failed",
                                                                                          "task_status_msg": msg}}):
                r = ad.poll(ProviderTask("video.kling", "kling-v2-6", "text2video/abc123"))
            self.assertEqual((r.state, r.error.code), (FAILED, want), msg)

    def test_minimax_h3_reads_all_three_content_safety_codes(self):
        from modules.capabilities import minimax

        for code in (1026, 1027, 1042):
            self.assertEqual(minimax._CODES[code], E_POLICY, code)
            ad = minimax.MiniMaxH3Adapter(env={"MINIMAX_API_KEY": "test-NOT-A-REAL-KEY-0123"})
            err = ad._failure({"error": {"code": code, "message": "the request was refused"}}, "failed")
            self.assertEqual(err.code, E_POLICY, code)

    def test_a_safe_fetch_download_with_our_key_refused_is_auth(self):
        # Google's file URI takes our key (download_headers): a revoked key there is the operator's remedy, not "the link is gone".
        key_refused = '{"error": {"message": "API key expired. Please renew the API key.", "status": "INVALID_ARGUMENT"}}'
        self.assertEqual(safe_fetch._download_code(401, authenticated=True), E_AUTH)
        self.assertEqual(safe_fetch._download_code(403, authenticated=True, text=key_refused), E_AUTH)
        self.assertEqual(safe_fetch._download_code(403, authenticated=True, text='{"error": "expired"}'), "not_found")
        for status in (401, 403):
            self.assertNotEqual(safe_fetch._download_code(status, text=key_refused), E_AUTH)

    def test_a_safe_fetch_adapter_passes_whether_the_key_went(self):
        from modules.capabilities import google_interactions as gi

        ad = gi.GeminiNanoBananaAdapter(env={"GEMINI_API_KEY": "test-NOT-A-REAL-KEY-0123"},
                                        session=_Session(403, '{"error": {"message": "API key not valid.", "status": "INVALID_ARGUMENT"}}'))
        url = ad.base_url.rstrip("/") + "/files/abc:download"
        self.assertTrue(ad.download_headers(url), "the key rides the API's own file URI")
        with tempfile.TemporaryDirectory() as d, self.assertRaises(AdapterError) as e:
            ad._download(url, Path(d) / "out.png")
        self.assertEqual(e.exception.code, E_AUTH)

    def test_google_reads_its_own_block_names_not_bare_words(self):
        from modules.capabilities import google_interactions as gi

        ad = gi.GeminiNanoBananaAdapter(env={"GEMINI_API_KEY": "test-NOT-A-REAL-KEY-0123"})

        def code(msg):
            return ad.vendor_error_code(400, json.dumps({"error": {"code": 400, "status": "INVALID_ARGUMENT", "message": msg}}))

        for msg in ("The prompt was blocked: PROHIBITED_CONTENT", "Output blocked: recitation", "blocked by safety filters"):
            self.assertEqual(code(msg), E_POLICY, msg)
        # A validation message with a bare safety word is the request's shape, not Google's verdict on the content.
        for msg in ("Invalid value at 'safety_settings[0].threshold'", "The request violates the parameter policy for 'seed'",
                    "Requested URL is blocked", "prohibited value for aspect_ratio"):
            self.assertNotEqual(code(msg), E_POLICY, msg)

    def test_meta_reads_its_exact_policy_codes_only(self):
        from modules.capabilities.meta import MuseImageAdapter

        ad = MuseImageAdapter(env={"META_API_KEY": "test-NOT-A-REAL-KEY-0123"})
        for err_code, counted in (("content_policy_violation", True), ("usage_policy_limit", False)):
            with self.assertRaises(AdapterError) as e:
                ad._images({"status": "failed", "output": [], "error": {"code": err_code, "message": "refused"}})
            self.assertEqual(e.exception.code == E_POLICY, counted, err_code)

class GoogleInvalidKeyOnADownload(unittest.TestCase):
    """Round 4 (Lens, rule 6): Google answers an invalid key with HTTP 400, not 401/403."""

    BODY = json.dumps({"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.",
                                 "status": "INVALID_ARGUMENT",
                                 "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID",
                                              "domain": "googleapis.com",
                                              "metadata": {"service": "generativelanguage.googleapis.com"}}]}})

    def test_googles_invalid_key_400_on_a_keyed_download_is_auth(self):
        self.assertEqual(download_code(400, authenticated=True, text=self.BODY), E_AUTH)
        self.assertEqual(safe_fetch._download_code(400, authenticated=True, text=self.BODY), E_AUTH)
        with tempfile.TemporaryDirectory() as d:
            a = HttpAdapter(env={}, session=_Session(400, self.BODY))
            with self.assertRaises(AdapterError) as e:
                a._download("https://generativelanguage.googleapis.com/v1beta/files/x", Path(d) / "o", {"x-goog-api-key": "test-NOT-A-KEY"})
            self.assertEqual(e.exception.code, E_AUTH)

    def test_a_bare_400_or_403_stays_not_found_and_an_unkeyed_one_never_auth(self):
        for status in (400, 403):
            self.assertEqual(download_code(status, authenticated=True, text='{"error": "expired"}'), "not_found")
            self.assertNotEqual(download_code(status, authenticated=False, text=self.BODY), E_AUTH)


if __name__ == "__main__":
    unittest.main()
