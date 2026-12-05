"""The whole failure path of remote-deploy.sh's media readiness probe (step 8).

A failed probe must not end the deploy where it happens: step 8b (a sender that
was switched off is removed, with the key in its env file) and step 9 (Caddy)
still run, and only then does the script exit non-zero, naming the fix and never
the probe's own text or a secret. Runs on the fake docker of test_deploy_gha,
with the Caddy fixture's fake curl so step 9 really reloads.
"""

import os
import signal
import subprocess
import time
import unittest
import shutil
from pathlib import Path

# The module, not its classes: a TestCase imported by name would run here a second time.
from tests import test_deploy_gha as gha

REMOTE = gha.REMOTE
worker_example_keys = gha.worker_example_keys

PROBE_EXEC = "exec -T media-worker python tools/media_worker.py --probe"
PROBE_RUN = "run --rm --no-deps -T media-worker python tools/media_worker.py --probe"
GOOD = "probe: uid=1000 url_set=true key_set=true media_dir=writable staging_dir=writable ffmpeg=true heic=true report=204"
NOT_WRITABLE = GOOD.replace("media_dir=writable", "media_dir=not_writable")
SUCCESS = "web is healthy"


@unittest.skipUnless(shutil.which("bash") and shutil.which("git") and shutil.which("flock"), "bash, git, flock needed")
class MediaProbeFailurePathTests(gha._RemoteDeployFixture):
    # Distinct from the fixture's SECRET so a leak of either file is caught by value.
    NOTIFY_TOKEN = "notify-t0ken-never-printed"
    PROBE_SECRET = "probe-leak-never-printed"

    push = gha.RemoteDeployCaddyTests.push

    def setUp(self):
        super().setUp()
        # The Caddy fixture's state, so step 9 really validates and reloads.
        curl = self.tmp / "curl"
        curl.write_text(gha.FAKE_CURL)
        curl.chmod(0o755)
        self.caddyfile = (gha.ROOT / "deploy" / "Caddyfile").read_text()
        self.live = self.tmp / "caddy.live"
        self.state = self.tmp
        self.approved = {}
        self.sha = self.push("probe-path")
        # A notify worker that ran on the last deploy, switched off in this one.
        self.notify_env_file.write_text(f"TELEGRAM_BOT_TOKEN={self.NOTIFY_TOKEN}\n")
        Path(str(self.notify_env_file) + ".prev").write_text(f"TELEGRAM_BOT_TOKEN={self.NOTIFY_TOKEN}\n")

    def run_deploy(self, **extra):
        vals = {k: "" for k in worker_example_keys()}
        vals.update(SUPABASE_URL="https://abc.supabase.co", SUPABASE_SERVICE_KEY=self.SECRET)
        stdin = self.payload(sha=self.sha) + "NIGHTSHIFT_WORKER_ENV=on\n" + "".join(f"{k}={v}\n" for k, v in vals.items())
        proc = self.deploy(
            stdin,
            NIGHTSHIFT_CADDYFILE_APPROVED_SHA256=self.approved[self.sha],
            NIGHTSHIFT_CURL=str(self.tmp / "curl"),
            FAKE_CADDY_LIVE=str(self.live),
            NIGHTSHIFT_CADDY_VERIFY_TIMEOUT="0",
            NIGHTSHIFT_CADDY_RETRY_SLEEP="0",
            **extra,
        )
        out = proc.stdout + proc.stderr
        for secret in (self.SECRET, self.NOTIFY_TOKEN, self.PROBE_SECRET):
            self.assertNotIn(secret, out)
        return proc

    def index_of(self, calls, suffix):
        hits = [i for i, c in enumerate(calls) if c.endswith(suffix)]
        self.assertEqual(len(hits), 1, f"expected one '{suffix}' call, got {len(hits)}")
        return hits[0]

    def assertFailedLateWith(self, proc, remedy):
        calls = self.docker_calls()
        probe = self.index_of(calls, PROBE_EXEC)
        # (a) 8b ran after the probe: the switched-off sender and its key are gone.
        self.assertLess(probe, self.index_of(calls, "rm --stop --force notify-worker"))
        self.assertFalse(self.notify_env_file.exists())
        self.assertFalse(Path(str(self.notify_env_file) + ".prev").exists())
        # (b) Caddy was really applied after the probe: a reload call and the loaded file.
        reloads = [i for i, c in enumerate(calls) if " exec -T caddy caddy reload" in c]
        self.assertTrue(reloads and reloads[0] > probe, "Caddy was not reloaded after the probe")
        self.assertIn("probe-path", (self.state / ".caddyfile.loaded").read_text())
        # (c) non-zero, (d) no success line, (e) the remedy in the final message.
        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn(SUCCESS, proc.stdout + proc.stderr)
        last = proc.stderr.strip().splitlines()[-1]
        self.assertIn("media-worker readiness failed", last)
        self.assertIn(remedy, last)

    def test_exec_with_no_valid_line_still_runs_8b_and_caddy_then_fails_naming_the_fix(self):
        proc = self.run_deploy(FAKE_MEDIA_PROBE=f"Error: container is restarting {self.PROBE_SECRET}",
                               FAKE_MEDIA_PROBE_RC="1", FAKE_MEDIA_RUN_PROBE=NOT_WRITABLE)
        self.assertFailedLateWith(proc, "alpine chown 1000 /v")
        self.assertNotIn("container is restarting", proc.stdout + proc.stderr)

    def test_a_valid_not_writable_line_still_runs_8b_and_caddy_then_fails_naming_the_fix(self):
        for rc in ("0", "2"):
            with self.subTest(rc=rc):
                self.setUp()
                proc = self.run_deploy(FAKE_MEDIA_PROBE=NOT_WRITABLE, FAKE_MEDIA_PROBE_RC=rc)
                self.assertFailedLateWith(proc, "make both media volumes writable by uid 1000")
                self.assertIn(NOT_WRITABLE, proc.stdout)

    def test_the_fresh_container_fallback_runs_exactly_once_and_only_without_a_valid_line(self):
        cases = {
            # exec gave nothing usable: one diagnosis, however it answers.
            "no line, fallback answers": (dict(FAKE_MEDIA_PROBE="garbage", FAKE_MEDIA_PROBE_RC="1",
                                               FAKE_MEDIA_RUN_PROBE=NOT_WRITABLE), 1),
            "no line, fallback silent": (dict(FAKE_MEDIA_PROBE="", FAKE_MEDIA_PROBE_RC="125",
                                              FAKE_MEDIA_RUN_PROBE="", FAKE_MEDIA_RUN_PROBE_RC="1"), 1),
            # exec answered with a valid line: no second container, pass or fail.
            "valid failing line": (dict(FAKE_MEDIA_PROBE=NOT_WRITABLE, FAKE_MEDIA_PROBE_RC="2"), 0),
            "valid good line": (dict(), 0),
        }
        for name, (extra, runs) in cases.items():
            with self.subTest(name):
                self.setUp()
                self.run_deploy(**extra)
                calls = self.docker_calls()
                self.assertEqual(sum(c.endswith(PROBE_RUN) for c in calls), runs)
                if runs:
                    self.assertLess(self.index_of(calls, PROBE_EXEC), self.index_of(calls, PROBE_RUN))

    def test_a_passing_probe_succeeds_prints_the_success_line_and_runs_no_fallback(self):
        proc = self.run_deploy()
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn(f"deployed {self.sha}; {SUCCESS}", proc.stdout)
        self.assertIn(GOOD, proc.stdout)
        self.assertNotIn("fresh container", proc.stdout)
        self.assertNotIn("readiness failed", proc.stderr)
        self.assertFalse(any(c.endswith(PROBE_RUN) for c in self.docker_calls()))
        self.assertFalse(self.notify_env_file.exists())

    def test_two_valid_lines_count_as_no_result_and_fail(self):
        # Two lines cannot both be the container's answer; neither may pass the gate.
        proc = self.run_deploy(FAKE_MEDIA_PROBE=f"{GOOD}\n{GOOD}")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("probe: no valid result exit=0", proc.stdout)
        self.assertNotIn(SUCCESS, proc.stdout + proc.stderr)
        self.assertIn("media-worker readiness failed", proc.stderr)

    def test_two_lines_from_the_fallback_are_not_used_as_the_diagnosis(self):
        proc = self.run_deploy(FAKE_MEDIA_PROBE="", FAKE_MEDIA_PROBE_RC="1",
                               FAKE_MEDIA_RUN_PROBE=f"{NOT_WRITABLE}\n{GOOD}")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("probe (fresh container): no valid result exit=0", proc.stdout)
        self.assertNotIn("alpine chown", proc.stderr)
        self.assertNotIn(SUCCESS, proc.stdout + proc.stderr)

    def test_a_probe_killed_by_a_timeout_counts_as_failed(self):
        # What `timeout` leaves behind: a healthy-looking line already printed, then 124.
        proc = self.run_deploy(FAKE_MEDIA_PROBE=GOOD, FAKE_MEDIA_PROBE_RC="124")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("media-worker readiness failed", proc.stderr)
        self.assertNotIn(SUCCESS, proc.stdout + proc.stderr)
        self.assertFalse(self.notify_env_file.exists())

    def test_a_probe_that_hangs_is_bounded_and_the_deploy_still_finishes(self):
        # `docker compose exec` into a wedged container can block forever; the
        # deploy holds the server lock, so a hung probe would block every later one.
        real = self.tmp / "docker"
        wrapped = self.tmp / "docker.real"
        real.rename(wrapped)
        real.write_text(
            "#!/usr/bin/env bash\n"
            f'if [[ "$*" == *" {PROBE_EXEC}" ]]; then printf "%s\\n" "$*" >>"$FAKE_DOCKER_LOG"; exec sleep 300; fi\n'
            f'exec "{wrapped}" "$@"\n'
        )
        real.chmod(0o755)
        vals = {k: "" for k in worker_example_keys()}
        vals.update(SUPABASE_URL="https://abc.supabase.co", SUPABASE_SERVICE_KEY=self.SECRET)
        stdin = self.payload(sha=self.sha) + "NIGHTSHIFT_WORKER_ENV=on\n" + "".join(f"{k}={v}\n" for k, v in vals.items())
        env = dict(
            self.gitenv,
            NIGHTSHIFT_APP_DIR=str(self.app), NIGHTSHIFT_ENV_FILE=str(self.env_file),
            NIGHTSHIFT_WORKER_ENV_FILE=str(self.worker_env_file), NIGHTSHIFT_NOTIFY_ENV_FILE=str(self.notify_env_file),
            NIGHTSHIFT_EMAIL_ENV_FILE=str(self.email_env_file), NIGHTSHIFT_OPERATOR_ENV_FILE=str(self.operator_env_file),
            NIGHTSHIFT_MARKETING_ENV_FILE=str(self.marketing_env_file),
            NIGHTSHIFT_BRANDSCAN_ENV_FILE=str(self.brandscan_env_file),
            NIGHTSHIFT_LOCK_FILE=str(self.tmp / ".deploy.lock"), NIGHTSHIFT_DOCKER=str(real),
            NIGHTSHIFT_HEALTH_TIMEOUT="10", NIGHTSHIFT_WORKER_SETTLE_SECONDS="0",
            FAKE_DOCKER_LOG=str(self.docker_log),
            # The bound is what is under test, not its size: a short one keeps CI from sleeping a minute per run.
            NIGHTSHIFT_MEDIA_PROBE_TIMEOUT="2",
            NIGHTSHIFT_CADDYFILE_APPROVED_SHA256=self.approved[self.sha], NIGHTSHIFT_CURL=str(self.tmp / "curl"),
            FAKE_CADDY_LIVE=str(self.live), NIGHTSHIFT_CADDY_VERIFY_TIMEOUT="0", NIGHTSHIFT_CADDY_RETRY_SLEEP="0",
        )
        p = subprocess.Popen(["bash", str(REMOTE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, env=env, text=True, start_new_session=True)
        started = time.monotonic()
        try:
            out, err = p.communicate(stdin, timeout=90)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.communicate()
            self.fail(f"deploy still blocked on the media probe after {time.monotonic() - started:.0f}s; "
                      "the probe exec has no time limit")
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("media-worker readiness failed", err)
        self.assertNotIn(SUCCESS, out + err)
        self.assertFalse(self.notify_env_file.exists())
        self.assertNotIn(self.SECRET, out + err)


if __name__ == "__main__":
    unittest.main()
