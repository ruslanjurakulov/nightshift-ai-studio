"""Breach, PR #786 round 2 (migration 0280, the failed-job cap): which code an adapter writes, now that the cap counts only
'policy' and 'source_too_large'.

The narrowed rule is only as good as the claim under it: every job ending 'policy' is the vendor's safety filter refusing the
customer's prompt or result, and nothing else is. 0280's header says so ("policy  the vendor's safety filter refused the prompt or
the result"). These tests attack that claim from the side that HURTS a customer: a failure that is the vendor's own, or our own
request's, written as 'policy', so that five of them pause every creative job of the organization for 24 hours and tell the person
to change a prompt that was never the problem (CLAUDE.md rules 5 and 6).

No database, no network, no key: each adapter is driven through a fake HTTP session. Fake keys only.

OPEN (red until fixed; never skipped):
  * image.gemini writes EVERY finishReason that is not STOP as 'policy': MAX_TOKENS, OTHER, IMAGE_OTHER, MALFORMED_FUNCTION_CALL,
    FINISH_REASON_UNSPECIFIED are not safety refusals. Its siblings already use a closed list of block reasons (the describe
    adapter, image.py; google_interactions._BLOCK_REASONS)      test_gemini_image_a_non_safety_finish_reason_is_not_policy
  * base.classify_http reads ANY 4xx whose body contains "safety" / "policy" / ... as 'policy', and our own adapters send a
    parameter named safety_identifier: a 400 that names that parameter (our request shape, e.g. an OpenAI-compatible gateway on
    OPENAI_BASE_URL that does not know it) is written 'policy' and counted on every job of that model
                                                                  test_a_400_naming_our_own_safety_identifier_param_is_not_policy

PASSING (the real refusals are still written as 'policy', so the fix must not simply stop counting them):
  test_gemini_image_a_safety_block_is_still_policy, test_a_vendor_moderation_400_is_still_policy
"""

import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from modules.capabilities.base import T2I, AdapterError, CapabilityRequest, classify_http  # noqa: E402
from modules.capabilities.image import GeminiImageAdapter, OpenAIImageAdapter  # noqa: E402

FAKE_ENV = {"GEMINI_API_KEY": "lab-fake-gemini-key-000000", "OPENAI_API_KEY": "lab-fake-openai-key-000000"}
END_USER = "0123456789abcdef0123456789abcdef"  # the shape creative_worker derives: sha256(org)[:32]


class _Resp:
    def __init__(self, status, body):
        self.status_code = status
        self.text = body if isinstance(body, str) else json.dumps(body)
        self.headers = {}

    def json(self):
        return json.loads(self.text)


class _Session:
    """Answers every request with one canned response and records what was sent."""

    def __init__(self, status, body):
        self.resp = _Resp(status, body)
        self.sent = []

    def request(self, method, url, **kw):
        self.sent.append((method, url, kw))
        return self.resp


def _gemini(body):
    ad = GeminiImageAdapter(env=FAKE_ENV, session=_Session(200, body))
    with pytest.raises(AdapterError) as e:
        ad.submit(CapabilityRequest(capability=T2I, prompt="a lighthouse at dusk"), "gemini-3-pro-image")
    return e.value


# ── image.gemini: a 200 with no picture ──────────────────────────────────────

# Google's documented finishReason values that are NOT a content refusal: the model ran out of tokens, stopped for "other"
# reasons, failed to make the image for a reason it does not name, or broke its own tool call. None of them is the customer's
# prompt being refused by a safety filter, and each one, written 'policy', is now one of the five that pause the organization.
NOT_A_SAFETY_REFUSAL = ["MAX_TOKENS", "OTHER", "IMAGE_OTHER", "MALFORMED_FUNCTION_CALL", "FINISH_REASON_UNSPECIFIED"]


@pytest.mark.parametrize("reason", NOT_A_SAFETY_REFUSAL)
def test_gemini_image_a_non_safety_finish_reason_is_not_policy(reason):
    """FAILS on 0280 round 2: GeminiImageAdapter.submit raises E_POLICY for any finishReason other than STOP
    (modules/capabilities/image.py: `if reason and str(reason).upper() not in ("STOP", ""): raise AdapterError(E_POLICY, ...)`).
    A Gemini answer that ends MAX_TOKENS / OTHER / IMAGE_OTHER is Google's failure to finish, not a safety refusal; written 'policy'
    it counts toward 0280's cap, so a bad hour at Google pauses a customer's whole organization for 24 hours and tells them to
    change their prompt. Fix: read finishReason against a closed list of block reasons (google_interactions._BLOCK_REASONS:
    SAFETY, RECITATION, PROHIBITED_CONTENT, BLOCKLIST, SPII, IMAGE_SAFETY, plus IMAGE_PROHIBITED_CONTENT / IMAGE_RECITATION),
    as the describe adapter beside it already does; anything else is bad_response or unavailable."""
    e = _gemini({"candidates": [{"finishReason": reason, "content": {"parts": []}}]})
    assert e.code != "policy", (
        f"finishReason {reason} (not a safety refusal) was written 'policy', which 0280 counts against the customer")


@pytest.mark.parametrize("body", [
    {"candidates": [{"finishReason": "IMAGE_SAFETY"}]},
    {"candidates": [{"finishReason": "SAFETY"}]},
    {"candidates": [{"finishReason": "PROHIBITED_CONTENT"}]},
    {"promptFeedback": {"blockReason": "SAFETY"}},
    {"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}},
], ids=["IMAGE_SAFETY", "SAFETY", "PROHIBITED_CONTENT", "prompt-SAFETY", "prompt-PROHIBITED_CONTENT"])
def test_gemini_image_a_safety_block_is_still_policy(body):
    """The loop 0280 exists for: Google answers 200 (billed) and withholds the picture for safety. It must stay 'policy'."""
    assert _gemini(body).code == "policy"


# ── base.classify_http: a 4xx body that names our own parameter ─────────────

OUR_PARAM_REFUSED = [
    # OpenAI's shape for a parameter a model or endpoint does not take.
    (400, {"error": {"message": "Unknown parameter: 'safety_identifier'.", "type": "invalid_request_error",
                     "param": "safety_identifier", "code": "unknown_parameter"}}),
    # An OpenAI-compatible gateway's shape (Azure OpenAI wording) for the same field.
    (400, {"error": {"code": "BadRequest", "message": "Unrecognized request argument supplied: safety_identifier"}}),
    # A validation error that echoes the field name back (FastAPI / pydantic style, as several vendors answer).
    (422, {"detail": [{"loc": ["body", "safety_identifier"], "msg": "Extra inputs are not permitted", "type": "extra_forbidden"}]}),
    # A validation error on a field WE failed to send, echoing our whole request body back as `input` (pydantic does this for a
    # body-level error): the echo carries our safety_identifier key, so ANY such 4xx reads as a safety refusal.
    (422, {"detail": [{"loc": ["body", "resolution"], "msg": "Field required", "type": "missing",
                       "input": {"model": "m", "prompt": "a lighthouse", "safety_identifier": END_USER}}]}),
]


@pytest.mark.parametrize("status,body", OUR_PARAM_REFUSED, ids=["openai-unknown-param", "gateway-unrecognized", "422-extra", "422-echo-of-our-body"])
def test_a_400_naming_our_own_safety_identifier_param_is_not_policy(status, body):
    """FAILS on 0280 round 2: classify_http (modules/capabilities/base.py) returns E_POLICY for any 4xx whose body contains one
    of _POLICY_WORDS ("safety", ...), and OpenAIImageAdapter, the describe adapters, ModelArk video, Meta and character swap all
    SEND a field called safety_identifier. A 400 that refuses that field is our request's shape, the same on every job of the
    model, never the customer's prompt. Written 'policy', 0280 counts it: five jobs on such a deployment and the organization is
    paused for 24 hours with "change the prompt". Fix: before the word scan, a 4xx whose structured `param` (or validation `loc`)
    names a field we set ourselves is bad_request (or its own code, like meta.py's param == "tools" -> vendor_tool_unsupported);
    scan the vendor's message, not the whole body that echoes our field names."""
    text = json.dumps(body)
    assert classify_http(status, text) != "policy", f"HTTP {status} refusing OUR field safety_identifier read as the customer's safety refusal"
    # End to end through the image adapter the region editor and the Studio use: the code a job row would get.
    ad = OpenAIImageAdapter(env=FAKE_ENV, session=_Session(status, body))
    with pytest.raises(AdapterError) as e:
        ad.submit(CapabilityRequest(capability=T2I, prompt="a lighthouse at dusk", quality="low", end_user=END_USER), "gpt-image-1")
    sent = ad.session.sent[0][2]
    assert (sent.get("json") or sent.get("data") or {}).get("safety_identifier") == END_USER, "the adapter no longer sends it?"
    assert e.value.code != "policy", e.value.code


@pytest.mark.parametrize("status,body", [
    (400, {"error": {"message": "Your request was rejected as a result of our safety system.", "type": "image_generation_user_error",
                     "param": None, "code": "moderation_blocked"}}),
    (400, {"error": {"message": "Your request was rejected by our content policy.", "code": "content_policy_violation"}}),
], ids=["moderation_blocked", "content_policy_violation"])
def test_a_vendor_moderation_400_is_still_policy(status, body):
    """A real safety refusal must still be counted: a fix for the case above must not read every 400 as bad_request."""
    assert classify_http(status, json.dumps(body)) == "policy"
    ad = OpenAIImageAdapter(env=FAKE_ENV, session=_Session(status, body))
    with pytest.raises(AdapterError) as e:
        ad.submit(CapabilityRequest(capability=T2I, prompt="x", quality="low"), "gpt-image-1")
    assert e.value.code == "policy"
