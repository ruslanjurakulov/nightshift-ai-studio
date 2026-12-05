"""Security-lab contract for migration 0275 (a failure never costs a Nightshift AI turn, and says why).

Wired in at the bottom of sec_expectations.py, like sec_film_lease_0232. ai_chat_calls stays closed to every API role (0199); the new
error_code column is written only by ai_chat_call_failure. The predicate, the forgiven count and the ceiling's count are internal. Behaviour:
tests/security/test_sec_brain_m1_0275.py.

GUARD is the one list the tests, the static pins (tests/test_brain_m1_migration.py) and sec_db's put_back_0275 read: each body 0275
replaces, with the md5 it is written on (whitespace runs read as one space, the way the file's own guard reads them) and its own.
"""

from __future__ import annotations

#: (signature, the md5 0275 is written on, 0275's own md5).
GUARD = (
    ("public.ai_chat_used(uuid)", "fe5ef9dd20a20de48d022406e2621fb3", "f1c1d2f8e06847e01e49470088754e9a"),
    ("public.ai_chat_trial_left(uuid)", "ec3fc5ff3303d80274626a4b31a6ea2d", "ec404312dedda396de901cee42e85ccf"),
    ("public.ai_chat_reserve_turn(uuid, text, boolean, text)", "3a54f4b6d57d159d18b5ba8b33e2183b", "2e8a8d3793cf62472f6f7e57f82bcde2"),
    ("public.ai_chat_plan_begin(uuid, bigint, integer)", "2002d73eb60ad129f7318416ba560da6", "6627c878c63242bce632b24c9f5eebc3"),
    ("public.ai_chat_film_plan_begin(uuid, uuid, integer)", "743606973b9bdb655a151d5e43cfae47", "6b62ef5c0b30e77b986543d2fb241693"),
    ("brain_private.ai_chat_research_attempt(uuid, text, text)", "718cb9c97eb2fd030f52b883a8470d86", "dd9548480ff4b02b7389d39a636f7620"),
)

#: {sig: 0275's md5}.
REPLACED = {sig: now_ for sig, _was, now_ in GUARD}

#: The closed error_code set (lib/brain/failure.ts FAILURE_CODES must agree; tests/test_brain_m1_migration.py checks both).
CODES = ("vendor_auth", "vendor_quota", "vendor_rate_limited", "vendor_unavailable", "timeout", "model_not_found", "vendor_region",
         "vendor_error", "fake_vendor_unflagged")

#: How long a pending call may stay pending before it is an orphan (ai_chat_call_charged), in seconds.
ORPHAN_AFTER_S = 600


def extend(tables: dict, functions: dict) -> None:
    from sec_expectations import SERVICE, USER

    functions.update({
        # The route's label of its own failed call: a signed-in person, their own call only.
        "ai_chat_call_failure": USER,
        # The predicate and a person's forgiven count: internal, read by the replaced bodies.
        "ai_chat_call_charged": SERVICE,
        "ai_chat_forgiven_by": SERVICE,
        # What the ceiling counts (forgiven plus in flight): internal, read by the reserve and both plan begins.
        "ai_chat_ceiling_by": SERVICE,
    })
