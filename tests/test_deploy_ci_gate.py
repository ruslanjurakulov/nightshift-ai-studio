"""The web deploy waits for Tests and Frontend on the same commit (#1064 shipped with failing unit tests).

deploy_web.yml used to start on push beside the suites, not after them. These pin the gate's verdicts (a red, cancelled
or missing suite never deploys) and the wiring (deploy needs the gate, the gate holds no secret, the suites run on
every main commit so a path filter can never stand in for a pass).
"""

import contextlib
import importlib.util
import io
import os
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parent.parent
GATE = ROOT / "deploy" / "require-green-ci.py"
WORKFLOWS = ROOT / ".github" / "workflows"
SHA = "a" * 40
TOKEN = "ghs_" + "Z9" * 18


def load():
    spec = importlib.util.spec_from_file_location("require_green_ci", GATE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


gate = load()


def run(status, conclusion=None, sha=SHA, created="2026-12-04T10:00:00Z", rid=1, event="push", branch="main"):
    return {"id": rid, "head_sha": sha, "status": status, "conclusion": conclusion, "created_at": created,
            "event": event, "head_branch": branch, "html_url": f"https://github.com/o/r/actions/runs/{rid}"}


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


def drive(answers, env=None):
    """answers: {workflow: [runs-list per poll, ...]} (the last entry repeats). Returns (exit code, output, polls)."""
    # A workflow a test does not mention answers green, so each test speaks only about the suite it is about.
    answers = {**{w: [[run("completed", "success")]] for w, _ in gate.REQUIRED}, **answers}
    polls = {w: 0 for w in answers}

    def fetch(api, repo, workflow, sha, token):
        assert token == TOKEN
        seq = answers[workflow]
        item = seq[min(polls[workflow], len(seq) - 1)]
        polls[workflow] += 1
        if isinstance(item, Exception):
            raise item
        return item

    clock = Clock()
    base = {"GITHUB_SHA": SHA, "GITHUB_REPOSITORY": "o/r", "GH_TOKEN": TOKEN, "GITHUB_STEP_SUMMARY": "",
            "GITHUB_REF": "refs/heads/main"}
    out = io.StringIO()
    with mock.patch.dict(os.environ, {**base, **(env or {})}, clear=False), contextlib.redirect_stdout(out):
        code = gate.main(fetch=fetch, sleep=clock.sleep, clock=clock)
    return code, out.getvalue(), polls


class VerdictTest(unittest.TestCase):
    def test_only_runs_of_this_exact_commit_count(self):
        self.assertEqual(gate.verdict([run("completed", "success", sha="b" * 40)], SHA)[0], "missing")

    def test_the_newest_run_of_the_commit_decides(self):
        older_green = run("completed", "success", created="2026-12-04T10:00:00Z", rid=1)
        newer_red = run("completed", "failure", created="2026-12-04T11:00:00Z", rid=2)
        self.assertEqual(gate.verdict([older_green, newer_red], SHA)[0], "red")
        self.assertEqual(gate.verdict([run("completed", "failure", rid=1), run("in_progress", rid=2,
                                       created="2026-12-04T11:00:00Z")], SHA)[0], "wait")

    def test_cancelled_skipped_and_timed_out_are_not_a_pass(self):
        for c in ("cancelled", "skipped", "timed_out", "neutral", None):
            with self.subTest(c):
                self.assertEqual(gate.verdict([run("completed", c)], SHA)[0], "red")

    def test_a_green_run_of_another_branch_or_a_pull_request_is_not_a_pass_for_main(self):
        # Breach #1267: a PR's green runs carry the branch tip's sha; a dispatch of Deploy web on that branch must not ride them.
        for kw in ({"event": "pull_request", "branch": "attacker/unreviewed"}, {"event": "pull_request", "branch": "main"},
                   {"event": "push", "branch": "feature"}, {"event": "workflow_dispatch", "branch": "feature"},
                   {"event": "schedule", "branch": "main"}):
            with self.subTest(**kw):
                state, detail = gate.verdict([run("completed", "success", **kw)], SHA)
                self.assertEqual(state, "missing")
                self.assertIn("do not count", detail)

    def test_a_manual_run_on_main_counts_like_the_push_run(self):
        self.assertEqual(gate.verdict([run("completed", "success", event="workflow_dispatch")], SHA)[0], "green")

    def test_a_newer_pull_request_run_does_not_hide_the_main_verdict(self):
        main_red = run("completed", "failure", rid=1)
        pr_green = run("completed", "success", rid=2, created="2026-12-04T11:00:00Z", event="pull_request", branch="b")
        self.assertEqual(gate.verdict([main_red, pr_green], SHA)[0], "red")

    def test_an_unknown_not_completed_status_is_waited_for_never_read_as_a_verdict(self):
        for status in ("action_required", "waiting", "requested", "pending", "some_new_status", None):
            with self.subTest(status):
                self.assertEqual(gate.verdict([run(status)], SHA)[0], "wait")


class GateTest(unittest.TestCase):
    def test_both_green_deploys(self):
        code, out, _ = drive({"tests.yml": [[run("completed", "success")]],
                              "frontend.yml": [[run("completed", "success")]]})
        self.assertEqual(code, 0, out)

    def test_a_failing_unit_suite_stops_the_deploy_at_once(self):
        code, out, polls = drive({"tests.yml": [[run("completed", "failure")]],
                                  "frontend.yml": [[run("in_progress")]]})
        self.assertEqual(code, 1)
        self.assertIn("Tests did not pass", out)
        self.assertEqual(polls["tests.yml"], 1)

    def test_it_waits_for_a_suite_still_running_then_deploys(self):
        code, out, polls = drive({"tests.yml": [[run("queued")], [run("in_progress")], [run("completed", "success")]],
                                  "frontend.yml": [[run("completed", "success")]]})
        self.assertEqual(code, 0, out)
        self.assertEqual(polls["tests.yml"], 3)

    def test_a_red_security_lab_stops_the_deploy(self):
        code, out, _ = drive({"security.yml": [[run("completed", "failure")]]})
        self.assertEqual(code, 1)
        self.assertIn("Security lab did not pass", out)

    def test_a_missing_run_names_the_newer_commit_as_the_remedy(self):
        code, out, _ = drive({"security.yml": [[]]})
        self.assertEqual(code, 1)
        self.assertIn("deploy main's newest commit instead", out)

    def test_a_suite_that_never_ran_for_the_commit_is_not_a_pass(self):
        code, out, _ = drive({"tests.yml": [[run("completed", "success")]], "frontend.yml": [[]]})
        self.assertEqual(code, 1)
        self.assertIn("Frontend has no run on main for", out)

    def test_a_run_on_another_ref_fails_before_reading_any_suite(self):
        for ref in ("refs/heads/attacker/unreviewed", "refs/pull/7/merge", ""):
            with self.subTest(ref=ref):
                code, out, polls = drive({"tests.yml": [[run("completed", "success")]],
                                          "frontend.yml": [[run("completed", "success")]]}, env={"GITHUB_REF": ref})
                self.assertEqual(code, 1)
                self.assertIn("runs only on main", out)
                self.assertEqual(set(polls.values()), {0})

    def test_a_run_registered_after_the_gate_started_is_waited_for(self):
        code, out, _ = drive({"tests.yml": [[], [run("completed", "success")]],
                              "frontend.yml": [[run("completed", "success")]]})
        self.assertEqual(code, 0, out)

    def test_a_suite_still_running_at_the_limit_fails_rather_than_deploys(self):
        code, out, _ = drive({"tests.yml": [[run("in_progress")]], "frontend.yml": [[run("completed", "success")]]},
                             env={"GATE_WAIT_MINUTES": "2"})
        self.assertEqual(code, 1)
        self.assertIn("Tests still not finished", out)
        self.assertNotIn("Actions API", out)

    def test_an_api_that_never_answers_names_the_api_not_the_suite(self):
        err = gate.ApiError("GitHub answered HTTP 502 for tests.yml", retry=True)
        code, out, _ = drive({"tests.yml": [err], "frontend.yml": [[run("completed", "success")]]},
                             env={"GATE_WAIT_MINUTES": "2"})
        self.assertEqual(code, 1)
        self.assertIn("The Actions API did not answer for Tests", out)
        self.assertIn("HTTP 502", out)
        self.assertNotIn("still not finished", out)

    def test_a_permission_error_fails_at_once_and_never_prints_the_token(self):
        err = gate.ApiError("GitHub answered HTTP 403 for tests.yml", retry=False)
        code, out, _ = drive({"tests.yml": [err], "frontend.yml": [[run("completed", "success")]]})
        self.assertEqual(code, 1)
        self.assertIn("actions: read", out)
        self.assertNotIn(TOKEN, out)
        self.assertNotIn(TOKEN[:8], out)

    def test_a_github_outage_is_retried_not_read_as_green(self):
        err = gate.ApiError("GitHub answered HTTP 502 for tests.yml", retry=True)
        code, out, _ = drive({"tests.yml": [err, err, [run("completed", "success")]],
                              "frontend.yml": [[run("completed", "success")]]})
        self.assertEqual(code, 0, out)

    def test_the_http_error_message_carries_no_token(self):
        def boom(req, timeout):
            raise urllib.error.HTTPError(req.full_url, 401, "Bad credentials", {}, None)
        with mock.patch.object(gate.urllib.request, "urlopen", boom):
            with self.assertRaises(gate.ApiError) as ctx:
                gate.fetch_runs("https://api.github.com", "o/r", "tests.yml", SHA, TOKEN)
        self.assertFalse(ctx.exception.retry)
        self.assertNotIn(TOKEN, str(ctx.exception))


def wf(name):
    return yaml.safe_load((WORKFLOWS / name).read_text())


class WiringTest(unittest.TestCase):
    def test_deploy_needs_the_gate_and_the_gate_holds_no_secret(self):
        doc = wf("deploy_web.yml")
        self.assertEqual(doc["jobs"]["deploy"]["needs"], "ci-green")
        # Exactly the ref pin: an `always()` / `!cancelled()` / `failure()` here would deploy after a red gate.
        self.assertEqual(doc["jobs"]["deploy"]["if"], "github.ref == 'refs/heads/main'")
        for name, job in doc["jobs"].items():
            if name != "ci-green":
                with self.subTest(job=name):
                    needs = job.get("needs")
                    self.assertIn("ci-green", [needs] if isinstance(needs, str) else (needs or []))
        g = doc["jobs"]["ci-green"]
        self.assertNotIn("environment", g)
        self.assertEqual(g["permissions"], {"actions": "read", "contents": "read"})
        text = yaml.safe_dump(g)
        self.assertNotIn("secrets.", text)
        self.assertNotIn("vars.", text)
        self.assertEqual([s.get("run") for s in g["steps"] if "run" in s], ["python3 deploy/require-green-ci.py"])
        self.assertEqual(g["steps"][0]["with"]["persist-credentials"], False)

    def test_the_deploy_still_never_runs_for_a_pull_request(self):
        on = wf("deploy_web.yml")[True]
        self.assertNotIn("pull_request", on)
        self.assertNotIn("pull_request_target", on)
        self.assertNotIn("workflow_run", on)

    def test_every_required_suite_runs_on_every_main_commit(self):
        # security.yml had a path filter on push: a commit whose RLS lab went red deployed (S7 on #1003).
        for name, _ in gate.REQUIRED:
            with self.subTest(name):
                push = wf(name)[True]["push"]
                self.assertEqual(push["branches"], ["main"])
                self.assertNotIn("paths", push)
                self.assertNotIn("paths-ignore", push)

    def test_the_gate_names_the_workflows_that_exist(self):
        self.assertEqual(wf("tests.yml")["name"], "Tests")
        self.assertEqual(wf("frontend.yml")["name"], "Frontend")
        self.assertEqual(wf("security.yml")["name"], "Security lab")
        self.assertEqual(gate.REQUIRED, (("tests.yml", "Tests"), ("frontend.yml", "Frontend"), ("security.yml", "Security lab")))

    def test_no_required_suite_ever_cancels_a_main_run(self):
        # A cancelled run is a red gate: superseding main commits would stop every deploy but the newest.
        for name, _ in gate.REQUIRED:
            with self.subTest(name):
                doc = wf(name)
                for conc in [doc.get("concurrency"), *(j.get("concurrency") for j in doc["jobs"].values())]:
                    if conc is None:
                        continue
                    self.assertIsInstance(conc, dict)
                    self.assertIn(conc.get("cancel-in-progress", False), (False, "${{ github.ref != 'refs/heads/main' }}"))

    def test_the_gate_outwaits_the_suites_own_limits(self):
        tests_limit = max(j.get("timeout-minutes", 360) for j in wf("tests.yml")["jobs"].values())
        frontend_limit = max(j.get("timeout-minutes", 360) for j in wf("frontend.yml")["jobs"].values())
        security_limit = max(j.get("timeout-minutes", 360) for j in wf("security.yml")["jobs"].values())
        wait = gate.DEFAULT_WAIT_MINUTES
        self.assertGreater(wait, max(tests_limit, frontend_limit, security_limit))
        self.assertGreater(wf("deploy_web.yml")["jobs"]["ci-green"]["timeout-minutes"], wait)

    def test_frontend_never_cancels_a_main_run(self):
        conc = wf("frontend.yml")["concurrency"]
        self.assertEqual(conc["cancel-in-progress"], "${{ github.ref != 'refs/heads/main' }}")
        # one group per main commit: a newer pending run would otherwise replace an older pending one
        self.assertIn("github.sha", conc["group"])


if __name__ == "__main__":
    unittest.main()
