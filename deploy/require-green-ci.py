#!/usr/bin/env python3
"""Wait until Tests (tests.yml) and Frontend (frontend.yml) have succeeded for THIS commit; fail otherwise.

Why it exists: deploy_web.yml used to deploy on every push to main at once, beside the test suites rather than after
them, and #1064 reached the server with failing unit tests. The deploy job now `needs:` the job that runs this, so
the server only ever receives a commit whose own Tests and Frontend runs concluded `success`.

What counts. For each workflow, the newest run whose head_sha is exactly $GITHUB_SHA (any event: the push run, or a
manual run of that workflow on the same commit). Its verdict is the verdict:
  success                         -> green
  queued / in_progress / waiting  -> wait and ask again
  anything else (failure, cancelled, timed_out, skipped, ...) -> red, the deploy does not run
  no run at all for this commit   -> wait a few minutes (a run can be registered after this job starts), then red:
                                     "did not run" is never read as "passed" (CLAUDE.md rule 5).
Both suites run on every push to main (their path filters apply to pull requests only), so on a push a missing
run is a real gap, not a filter.

It reads only the Actions API with the job's own GITHUB_TOKEN (actions: read). The token is read from the
environment and sent only in the Authorization header: it is never printed, and neither is any part of it.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request

REQUIRED = (("tests.yml", "Tests"), ("frontend.yml", "Frontend"))
PENDING = {"queued", "in_progress", "waiting", "requested", "pending"}


def verdict(runs, sha):
    """("green" | "wait" | "missing" | "red", detail) for one workflow, from the API's workflow_runs list."""
    mine = [r for r in runs if r.get("head_sha") == sha]
    if not mine:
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
    deadline = clock() + 60 * float(os.environ.get("GATE_WAIT_MINUTES", "50"))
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
                results[name] = ("wait", str(e))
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
                print(f"::error::{name} has no run for {sha}. Run it on this commit (Actions -> {name} -> Run workflow, "
                      "on main), then re-run this deploy. Nothing was deployed.")
            summary([f"Deploy web: **not deployed** — {n} did not run for `{sha}`." for n in missing])
            return 1
        if all(s == "green" for s, _ in results.values()):
            print(f"Tests and Frontend passed for {sha}: deploying.")
            return 0
        if clock() >= deadline:
            waiting = ", ".join(n for n, (s, _) in results.items() if s != "green")
            print(f"::error::{waiting} still not finished for {sha} after the wait limit. Re-run this deploy once it has "
                  "finished green. Nothing was deployed.")
            summary([f"Deploy web: **not deployed** — {waiting} had not finished for `{sha}`."])
            return 1
        sleep(interval)


if __name__ == "__main__":
    sys.exit(main())
