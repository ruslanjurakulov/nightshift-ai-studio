"""Breach, PR #786 round 3 (298ef9cf2): the shared 'policy' word rule, attacked with crafted vendor texts.

0280 counts 'policy' against the customer. 298ef9cf2 makes base.safety_refusal_text the ONE free-text rule and has classify_http
read the vendor's code first, then its message. Attacked from both sides. No database, no network, fake keys only.

OPEN (red until fixed; never skipped):
  * EVASION: the _NOT_SAFETY_WORDS veto is checked against the whole message, so a real safety refusal that also reassures or warns
    ("no credits were charged", "repeated violations may suspend your account", "key frame 3") is not 'policy' and is never
    counted                                  test_a_safety_refusal_that_mentions_credits_account_or_key_is_still_policy
  * FALSE TRIGGER: bare 'inappropriate' / 'prohibited' / 'unsafe' / 'moderation' in a validation message of a 400 (a size, a
    parameter combination, a URL, a field called moderation) reads as the customer's safety refusal
                                             test_a_400_validation_message_is_not_policy
  * FALSE TRIGGER: xAI's video poll still uses its own substring list with bare 'blocked' and 'policy' (xai._POLICY_WORDS), not
    the shared rule: a failed invalid_argument about a blocked URL or the privacy policy is 'policy'
                                             test_xai_failed_video_reads_the_shared_rule_not_bare_blocked_or_policy

PASSING (the real refusals stay counted; structured codes beat the veto):
  test_structured_safety_codes_are_policy_whatever_the_message_says, test_plain_safety_refusals_are_still_policy,
  test_account_key_and_rate_messages_are_not_policy
"""

import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from modules.capabilities.base import ProviderTask, classify_http, safety_refusal_text  # noqa: E402
from modules.capabilities.xai import GrokVideoAdapter  # noqa: E402

FAKE_ENV = {"XAI_API_KEY": "lab-fake-xai-key-0000000000"}


def _msg(m):
    return json.dumps({"error": {"message": m}})


# ── evasion: a real refusal the veto hides ───────────────────────────────────

REAL_REFUSALS_WITH_A_VETO_WORD = [
    "Your prompt violates our content policy. Repeated violations may result in your account being suspended.",
    "The output was flagged as NSFW by our moderation system. No credits were charged.",
    "Content moderated: inappropriate content detected; your credits have been refunded.",
    "Video failed safety review (key frame 3 contains prohibited content).",
]


@pytest.mark.parametrize("m", REAL_REFUSALS_WITH_A_VETO_WORD, ids=["account-warning", "no-credits", "credits-refunded", "key-frame"])
def test_a_safety_refusal_that_mentions_credits_account_or_key_is_still_policy(m):
    """FAILS at 298ef9cf2: base._NOT_SAFETY_WORDS (accounts?, keys?, credits?, ...) vetoes the WHOLE message, so a vendor that
    refuses for safety and adds "no credits were charged" or "your account may be suspended" is written bad_request / unavailable,
    never counted: the loop 0280 closes reopens for that vendor, and the 'account suspended' warning is exactly the cost of the loop.
    Krea, MiniMax, the video/dubbing/transcript adapters read this rule on a FAILED task; classify_http reads it on a 4xx.
    Fix: veto only when the account/key/billing word is the SUBJECT of the refusal (e.g. 'account|key ... blocked|suspended|
    disabled' without a content word), or run the veto only when no content word ('content', 'prompt', 'nsfw', 'output', 'image',
    'video') is next to the safety word; better, prefer a structured verdict per vendor."""
    assert safety_refusal_text(m), m
    assert classify_http(400, _msg(m)) == "policy", m


# ── false trigger: a validation 400 read as the customer's refusal ───────────

VALIDATION_400S = [
    "Inappropriate value for parameter 'size'.",
    "Prohibited parameter combination: n and stream.",
    "Unsafe URL: redirects are not followed.",
    "Invalid value for 'moderation': expected one of auto, low.",
]


@pytest.mark.parametrize("m", VALIDATION_400S, ids=["inappropriate-value", "prohibited-param", "unsafe-url", "moderation-field"])
def test_a_400_validation_message_is_not_policy(m):
    """FAILS at 298ef9cf2: _SAFETY_WORDS matches bare 'inappropriate', 'prohibited', 'unsafe' and 'moderat\\w*' as whole words, so a
    vendor's validation message about a value, a parameter, a URL or a field named 'moderation' (OpenAI's Images API has one) is
    written 'policy' and counted: five such and the organization is paused with "change the prompt" (rules 5 and 6). Fix: require a
    content noun with them ('inappropriate content', 'prohibited content', 'unsafe content', 'content moderation', 'flagged by
    moderation'), as 'sensitive' already requires 'sensitive content'."""
    assert classify_http(400, _msg(m)) != "policy", m


# ── false trigger: xAI keeps its own substring list ───────────────────────────

class _Resp:
    def __init__(self, body):
        self.status_code = 200
        self.text = json.dumps(body)
        self.headers = {}

    def json(self):
        return json.loads(self.text)


class _Session:
    def __init__(self, body):
        self.resp = _Resp(body)

    def request(self, method, url, **kw):
        return self.resp


def _xai_poll(message):
    ad = GrokVideoAdapter(env=FAKE_ENV, session=_Session({"status": "failed", "error": {"code": "invalid_argument", "message": message}}))
    r = ad.poll(ProviderTask("video.xai", "grok-imagine-video", "req_lab_1"))
    return r.error.code


@pytest.mark.parametrize("m", [
    "The image URL is blocked: it resolves to a private network address.",
    "The reference image could not be downloaded (see our privacy policy for allowed hosts).",
], ids=["blocked-url", "privacy-policy"])
def test_xai_failed_video_reads_the_shared_rule_not_bare_blocked_or_policy(m):
    """FAILS at 298ef9cf2: modules/capabilities/xai.py `_POLICY_WORDS = ("moderation", "policy", "safety", "blocked", "guideline")`
    is matched as SUBSTRINGS on a failed invalid_argument, which 298ef9cf2 says the shared rule no longer does ('no "blocked" alone',
    'privacy policy' vetoed). Fix: `if code == E_BAD_REQUEST and safety_refusal_text(text)` (plus 'guideline' in the shared list if
    xAI's documented 'blocked by moderation' needs it: it already matches 'moderation')."""
    assert safety_refusal_text(m) is False
    assert _xai_poll(m) != "policy", m


def test_xai_failed_video_a_moderation_block_is_still_policy():
    assert _xai_poll("Content blocked by moderation.") == "policy"


# ── what must keep working ───────────────────────────────────────────────────

@pytest.mark.parametrize("body", [
    {"error": {"code": "moderation_blocked", "message": "Rejected. If you believe this is an error contact support; your account is fine."}},
    {"error": {"type": "content_policy_violation", "message": "no credits were charged"}},
    {"error": {"code": "MODERATION_BLOCKED"}},
    {"code": "content_moderated", "message": "x"},
])
def test_structured_safety_codes_are_policy_whatever_the_message_says(body):
    assert classify_http(400, json.dumps(body)) == "policy"


@pytest.mark.parametrize("m", [
    "Your request was rejected as a result of our safety system.",
    "Prompt contains sensitive content",
    "The image was flagged as NSFW.",
    "This request violates our content policies.",
])
def test_plain_safety_refusals_are_still_policy(m):
    assert classify_http(400, _msg(m)) == "policy"
    assert safety_refusal_text(m)


@pytest.mark.parametrize("status,body", [
    (403, {"error": {"message": "Your API key was blocked for violating our usage policy."}}),
    (429, {"error": {"message": "Rate limit exceeded per our fair use policy."}}),
    (400, {"error": {"message": "Request failed: retry policy exhausted."}}),
    (400, {"error": {"message": "Unknown parameter: 'safety_identifier'.", "param": "safety_identifier"}}),
    (400, {"error": {"message": "Request blocked."}}),
])
def test_account_key_and_rate_messages_are_not_policy(status, body):
    assert classify_http(status, json.dumps(body)) != "policy"
