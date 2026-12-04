"""Security-lab contract for migration 0274 (music exempt from job_minimum; Lyria 3.5 priced and open to every plan).

Wired in at the bottom of sec_expectations.py. 0274 adds no table and no function: it replaces creative_price (0228's body) and
create_creative_job (0231's body) and keeps their grants. Restated here so that a later file which opened creative_price to a role
(a member could then price without the gates create_creative_job asks) or closed create_creative_job to members fails this contract
by name. Attacked in tests/security/test_sec_music_price_0274.py.
"""

from __future__ import annotations


def extend(tables: dict, functions: dict) -> None:
    from sec_expectations import SERVICE, USER

    functions.update({
        "creative_price": SERVICE,
        "create_creative_job": USER,
    })
