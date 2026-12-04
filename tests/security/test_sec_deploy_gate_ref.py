"""Breach, PR #1267: the deploy gate (deploy/require-green-ci.py) accepts green runs of ANY event and ANY branch for $GITHUB_SHA.

Exploit path (needs only push access to a non-main branch, which every agent branch has; no workflow edit needed):
  1. push branch B (unreviewed code) and open a PR to main, so Tests/Frontend run on `pull_request` and go green
     (for a backend-only PR, Frontend has no run; dispatch frontend.yml on B to make one);
  2. Actions -> Deploy web -> Run workflow, "Use workflow from: B".
GITHUB_SHA is then B's tip. Those pull_request runs carry head_sha == B's tip and head_branch == B, so the gate prints
"Tests and Frontend passed" and `deploy` gets the production environment, secrets and ssh key for code nobody merged.
(A pull_request run also tested refs/pull/N/merge, not B's tip itself.)

The workflow comment "A manual run is gated the same way" is true only of the sha, not of main. Nothing in deploy_web.yml
pins the ref, and whether the `production` environment has a deployment-branch rule is not in the repository.

Fixed in the same PR: the gate counts only push or manual runs on main and fails on any ref but refs/heads/main, and the deploy
job carries `if: github.ref == 'refs/heads/main'`. These tests keep it so. The complete fix also needs the owner to restrict the
`production` environment to the main branch (Settings -> Environments -> Deployment branches), because a dispatch on B runs B's
copy of deploy_web.yml, which B's author can edit; that setting is not in the repository and cannot be tested from it.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / "deploy" / "require-green-ci.py"
DEPLOY = ROOT / ".github" / "workflows" / "deploy_web.yml"
SHA = "b" * 40


def _gate():
    spec = importlib.util.spec_from_file_location("require_green_ci_breach", GATE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _pr_run(rid: int) -> dict:
    # What GET /actions/workflows/{tests,frontend}.yml/runs?head_sha=<branch tip> returns for a green PR run.
    return {"id": rid, "head_sha": SHA, "status": "completed", "conclusion": "success", "event": "pull_request",
            "head_branch": "attacker/unreviewed", "created_at": "2026-12-04T10:00:00Z",
            "html_url": f"https://github.com/o/r/actions/runs/{rid}"}


def test_a_green_pull_request_run_on_an_unmerged_branch_does_not_open_the_deploy(monkeypatch, capsys):
    gate = _gate()
    monkeypatch.setenv("GITHUB_SHA", SHA)
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    monkeypatch.setenv("GH_TOKEN", "lab-token-not-a-secret")
    monkeypatch.setenv("GITHUB_REF", "refs/heads/attacker/unreviewed")
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    runs = {"tests.yml": [_pr_run(1)], "frontend.yml": [_pr_run(2)], "security.yml": [_pr_run(3)]}
    code = gate.main(fetch=lambda api, repo, wf, sha, token: runs[wf], sleep=lambda s: None, clock=lambda: 0.0)
    out = capsys.readouterr().out
    assert code != 0, f"the gate let an unmerged branch's PR runs through to production:\n{out}"


def test_the_deploy_job_cannot_run_on_a_ref_other_than_main():
    wf = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))
    jobs = wf["jobs"]
    guards = " ".join(str(jobs[j].get("if", "")) for j in ("ci-green", "deploy"))
    assert "refs/heads/main" in guards, (
        "deploy_web.yml takes workflow_dispatch on any ref and neither ci-green nor deploy checks github.ref; "
        "a run on an unmerged branch reaches environment `production`")
