"""Security-lab contract for migration 0280 (the failed-job cap: 5 refused credit-paid creative jobs per organization per 24 hours).

Kept in its own module, like sec_rights_acknowledgement_0174. Two hooks wire it in:

  * sec_expectations.py, at the bottom:
        import sec_failed_job_cap_0280; sec_failed_job_cap_0280.extend(TABLES, FUNCTIONS)
  * sec_scenario.build_scenario(), after the tenants are seeded:
        sec_failed_job_cap_0280.seed(conn, sc)

0280 adds no table and writes no row: there is nothing for the isolation suite to aim at. The seed records that each tenant
starts BELOW the limit (a seeded scenario that was already refused would make every creative attack in the suite pass for the
wrong reason). The named attacks, which commit, run in a scratch database of their own: test_sec_failed_job_cap.py.
"""

from __future__ import annotations

from typing import Dict

#: The four replaced bodies: signature, the earlier file, its md5 (the live one) and 0280's (whitespace runs folded with [[:space:]]+).
BODIES = (
    ("public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)", "0231",
     "88c83aa87050731c96ce8a0a5bb28b0a", "4ec51098e77b61fdc03e3b027413eda2"),
    ("public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)", "0226",
     "04d4ac338fbce93ceec279aac3fce89d", "e5a8329f633cb446618259c3f36bc34f"),
    ("public.workflow_advance_locked(uuid, boolean)", "0231", "37fda6dc6caf182483f10314d166579c", "1f9eb83425828cb20d7061cf2b391efd"),
    ("public.api_creative_refusal(text, text, text)", "0192", "2553f7ab2715949762b6fc6fd7cf3300", "a1cb2527d6e1def5b5953c7d5b7374ae"),
)

#: Per tenant key ('a' / 'b'): the tenant's counted failures in the last 24 hours when the scenario was built.
COUNTED: Dict[str, int] = {}


def extend(tables: dict, functions: dict) -> None:
    from sec_expectations import SERVICE

    functions.update({
        # Internal: called only inside create_creative_job and start_workflow_run, under the org's account lock. No API role
        # may call the gate: it would answer another organization's count.
        "creative_failed_job_codes": SERVICE,
        "creative_failed_job_gate": SERVICE,
    })


def seed(conn, sc) -> None:
    from sec_db import as_superuser

    with as_superuser(conn) as s:
        for t in sc.tenants():
            n = s.value("select count(*) from public.creative_jobs where org_id = %s and status = 'failed' "
                        "and payer = 'credits' and finished_at > now() - interval '24 hours' "
                        "and error_code = any (public.creative_failed_job_codes())",
                        [t.org])
            assert n < 5, f"tenant {t.key} starts at the failed-job limit ({n}): every creative attack would be refused by 0280"
            COUNTED[t.key] = n
