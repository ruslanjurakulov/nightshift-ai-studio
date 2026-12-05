"""Breach, PR #786 round 4 (e64cd6d3c): the conservative last-resort word rule and the vendor phrases, attacked.

OPEN (red until fixed; never skipped):
  * FALSE TRIGGER: a validation 400 that NAMES a field content_filter / content_moderation / nsfw, or a "safety filter level"
    setting, matches `content[ _-]?(filter|moderation)` / `\\bnsfw\\b` / `safety filters?` and is written 'policy' (the round-3
    class, through field names)                      test_a_400_naming_a_safety_setting_field_is_not_policy
  * FALSE TRIGGER: Kling's `risk[ _-]?control` reads ANY risk-control text, including an account's or an IP's (ours, not the
    customer's prompt)                                test_kling_account_or_ip_risk_control_is_not_policy
  * FALSE TRIGGER: xAI's `blocked by moderation` matches inside "blocked by moderation proxy timeout" (no end anchor on a noun)
                                                     test_xai_moderation_phrase_needs_a_content_refusal

PASSING: the vendors' documented phrases stay 'policy'; a "no credits"/"account" rider no longer hides a refusal.
"""

import json
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from modules.capabilities import video, xai  # noqa: E402
from modules.capabilities.base import classify_http, safety_refusal_text  # noqa: E402


def _msg(m):
    return json.dumps({"error": {"message": m}})


@pytest.mark.parametrize("m", [
    "Unknown parameter: content_filter",
    "Invalid value for 'content_moderation': expected a boolean",
    "Parameter 'nsfw' must be a boolean",
    "safety filter level must be one of block_low_and_above, block_only_high",
], ids=["content_filter", "content_moderation", "nsfw-param", "safety-filter-level"])
def test_a_400_naming_a_safety_setting_field_is_not_policy(m):
    """FAILS at e64cd6d3c. Fix: do not let '_' join the phrase (content[ -]?...), require a refusal verb/noun next to bare
    'nsfw' ('nsfw content', 'flagged as nsfw'), and not match 'safety filter' followed by 'level|setting|threshold'."""
    assert classify_http(400, _msg(m)) != "policy", m


@pytest.mark.parametrize("m", [
    "Your account has triggered risk control, please contact customer service",
    "Request rejected by IP risk control (too many requests)",
], ids=["account", "ip"])
def test_kling_account_or_ip_risk_control_is_not_policy(m):
    """FAILS at e64cd6d3c: video._KLING_RISK_CONTROL = r'\\brisk[ _-]?control\\b'. Fix: Kling's documented content wording only
    ('failed to pass the risk control system' / 'pass the risk control'), and never with account / ip / request-rate words."""
    assert not video._KLING_RISK_CONTROL.search(m), m


def test_kling_documented_risk_control_is_policy():
    assert video._KLING_RISK_CONTROL.search("Failure to pass the risk control system")


def test_xai_moderation_phrase_needs_a_content_refusal():
    """FAILS at e64cd6d3c (low): 'blocked by moderation' inside a proxy/transport text."""
    assert not xai._MODERATION.search("Image URL blocked by moderation proxy timeout")


@pytest.mark.parametrize("m", ["Content blocked by moderation.", "The generated content violates our usage guidelines."])
def test_xai_documented_phrases_are_policy(m):
    assert xai._MODERATION.search(m)


@pytest.mark.parametrize("m", [
    "Your prompt violates our content policy. Repeated violations may result in your account being suspended.",
    "The output was flagged as NSFW by our moderation system. No credits were charged.",
    "Your request was rejected as a result of our safety system.",
])
def test_real_refusals_with_riders_are_policy(m):
    assert safety_refusal_text(m) and classify_http(400, _msg(m)) == "policy"
