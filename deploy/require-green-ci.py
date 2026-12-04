#!/usr/bin/env python3
"""Wait until Tests (tests.yml), Frontend (frontend.yml) and Security lab (security.yml) have succeeded for THIS commit;
fail otherwise.

Why it exists: deploy_web.yml used to deploy on every push to main at once, beside the test suites rather than after
them, and #1064 reached the server with failing unit tests. The deploy job now `needs:` the job that runs this, so
the server only ever receives a commit whose own Tests, Frontend and Security lab runs concluded `success`. Security lab
joined after #1267: it ran on main only when supabase/ or tests/security/ changed, so a commit whose RLS lab was red
still deployed.

What counts. Only main: the gate refuses to run unless $GITHUB_REF is refs/heads/main, and for each workflow it counts only
the runs whose head_sha is exactly $GITHUB_SHA, whose head_branch is main and whose event is push or workflow_dispatch
(the push run, or a manual run of that workflow on main). A green pull_request run, or a run on another branch whose tip
happens to be this commit, is not a pass for main: a pull_request run tested refs/pull/N/merge, not this commit, and a
dispatch of Deploy web on an unmerged branch must never reach the production environment on such a run. The newest
qualifying run's verdict is the verdict:
  success                         -> green
  not yet completed (any status)  -> wait and ask again
  anything else (failure, cancelled, timed_out, skipped, ...) -> red, the deploy does not run
  no qualifying run               -> wait a few minutes (a run can be registered after this job starts), then red:
                                     "did not run" is never read as "passed" (CLAUDE.md rule 5).
All three run on every push to main (their path filters apply to pull requests only), so on a push a missing
run is a real gap, not a filter. When the Actions API itself keeps failing until the wait limit, the error says so
(the API, not the suite), because the remedy differs: re-run later, not "fix the suite".

It reads only the Actions API with the job's own GITHUB_TOKEN (actions: read). The token is read from the
environment and sent only in the Authorization header: it is never printed, and neither is any part of it.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

REQUIRED = (("tests.yml", "Tests"), ("frontend.yml", "Frontend"), ("security.yml", "Security lab"))
MAIN_REF = "refs/heads/main"
MAIN_BRANCH = "main"
#: The events whose run tested this commit on main itself. pull_request runs test a merge ref and belong to a branch.
MAIN_EVENTS = ("push", "workflow_dispatch")
#: tests.yml may run 40 minutes, frontend.yml 35 and security.yml 30 (their timeout-minutes), after a runner queue: 55
#: outwaits all three, and
#: deploy_web.yml's ci-green job (65) outwaits this, so the gate's own message is what a slow day ends with.
DEFAULT_WAIT_MINUTES = 55


def verdict(runs, sha):
    """("green" | "wait" | "missing" | "red", detail) for one workflow, from the API's workflow_runs list.

    Any status other than "completed" is waited for, whatever GitHub calls it (queued, waiting, action_required, a new
    one): the wait limit ends it, and only a completed run's conclusion can make it green."""
    same = [r for r in runs if r.get("head_sha") == sha]
    mine = [r for r in same if r.get("head_branch") == MAIN_BRANCH and r.get("event") in MAIN_EVENTS]
    if not mine:
        if same:
            return "missing", (f"no push or manual run on main for this commit ({len(same)} run(s) on another branch or "
                               "event do not count)")
        return "missing", "no run for this commit"
    newest = max(mine, key=lambda r: (r.get("created_at") or "", r.get("id") or 0))
    url = newest.get("html_url") or ""
    status = newest.get("status")
    if status != "completed":
        return "wait", f"{status or 'unknown status'} {url}".strip()
    conclusion = newest.get("conclusion")
    if conclusion == "success":
        return "green", url
    return "red", f"concluded {conclusion or 'without a conclusion'} {url}".strip()


class ApiError(Exception):
    def __init__(self, message, retry):
        super().__init__(message)
        self.retry = retry


def fetch_runs(api, repo, workflow, sha, token):
    url = f"{api}/repos/{repo}/actions/workflows/{workflow}/runs?head_sha={sha}&per_page=50"
    req = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "nightshift-deploy-gate",
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp).get("workflow_runs") or []
    except urllib.error.HTTPError as e:
        # 401/403/404 do not get better by waiting: the job lacks `actions: read`, or the workflow file was renamed.
        retry = e.code >= 500 or e.code == 429
        raise ApiError(f"GitHub answered HTTP {e.code} for {workflow}", retry) from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise ApiError(f"GitHub did not answer for {workflow} ({type(e).__name__})", True) from None


def summary(lines):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")


def main(fetch=fetch_runs, sleep=time.sleep, clock=time.monotonic):
    sha = os.environ.get("GITHUB_SHA", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    token = os.environ.get("GH_TOKEN", "")
    if not (sha and repo and token):
        print("::error::GITHUB_SHA, GITHUB_REPOSITORY and GH_TOKEN must be set (the workflow passes github.token as GH_TOKEN).")
        return 1
    ref = os.environ.get("GITHUB_REF", "")
    if ref != MAIN_REF:
        # deploy_web.yml pins the ref too; this is the same rule where the verdict is made, for a copy that lost its `if`.
        print(f"::error::Deploy web runs only on main, and this run is on {ref or 'an unknown ref'}. Merge the change, then "
              "deploy from main. Nothing was deployed.")
        summary([f"Deploy web: **not deployed** — started on `{ref or 'unknown'}`, not main."])
        return 1
    deadline = clock() + 60 * float(os.environ.get("GATE_WAIT_MINUTES", DEFAULT_WAIT_MINUTES))
    missing_until = clock() + 60 * float(os.environ.get("GATE_MISSING_MINUTES", "5"))
    interval = float(os.environ.get("GATE_POLL_SECONDS", "30"))

    while True:
        results = {}
        for workflow, name in REQUIRED:
            try:
                results[name] = verdict(fetch(api, repo, workflow, sha, token), sha)
            except ApiError as e:
                if not e.retry:
                    print(f"::error::{e}. The job needs `permissions: actions: read`, and {workflow} must exist on this commit.")
                    return 1
                results[name] = ("api", str(e))
        for name, (state, detail) in results.items():
            print(f"{name}: {state} {detail}".rstrip())

        red = [(n, d) for n, (s, d) in results.items() if s == "red"]
        if red:
            for name, detail in red:
                print(f"::error::{name} did not pass for {sha}: {detail}. Fix it on main (or re-run {name} if it was a flake), "
                      "then re-run this deploy. Nothing was deployed.")
            summary([f"Deploy web: **not deployed** — {n} did not pass for `{sha}` ({d})." for n, d in red])
            return 1
        missing = [n for n, (s, _) in results.items() if s == "missing"]
        if missing and clock() >= missing_until:
            for name in missing:
                # A manual run of a workflow always tests main's newest commit, never an older one: for a commit main has
                # moved past, "run it on this commit" can never be satisfied, so the remedy is the newer commit's deploy.
                print(f"::error::{name} has no run on main for {sha} ({results[name][1]}). If {sha} is still main's newest "
                      f"commit, run {name} on main (Actions -> {name} -> Run workflow), then re-run this deploy; if main has "
                      "moved on, deploy main's newest commit instead. Nothing was deployed.")
            summary([f"Deploy web: **not deployed** — {n} did not run for `{sha}`." for n in missing])
            return 1
        if all(s == "green" for s, _ in results.values()):
            print(f"{', '.join(n for _, n in REQUIRED)} passed for {sha}: deploying.")
            return 0
        if clock() >= deadline:
            lines = []
            for name, (state, detail) in results.items():
                if state == "api":
                    # The suite may well have finished green: what failed is the question, not the answer.
                    print(f"::error::The Actions API did not answer for {name} until the wait limit (last: {detail}). Check "
                          f"{name}'s run for {sha}; once GitHub answers again, re-run this deploy. Nothing was deployed.")
                    lines.append(f"Deploy web: **not deployed** — the Actions API did not answer for {name} ({detail}).")
                elif state != "green":
                    print(f"::error::{name} still not finished for {sha} after the wait limit ({detail}). Re-run this deploy "
                          "once it has finished green. Nothing was deployed.")
                    lines.append(f"Deploy web: **not deployed** — {name} had not finished for `{sha}`.")
            summary(lines)
            return 1
        sleep(interval)


if __name__ == "__main__":
    sys.exit(main())
