"""Exercise deploy/backup-worker-state.sh against a fake `docker`, no daemon.

Each test names what would go wrong on the host: a snapshot of half-written
files, a partial restic run recorded as good, a drill writing into a live
volume or filling the disk, a backup repo pointed at Supabase Storage.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).resolve().parents[1] / "deploy/backup-worker-state.sh"
SNAPSHOT = "ab" * 32
GOOD_PATHS = ["/state/media", "/state/worker_output", "/state/worker_history"]

# A fake docker driven by FAKE_* variables; every call is logged as JSON.
FAKE_DOCKER = r'''#!PYTHON
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(json.dumps(args) + "\n")
env = os.environ.get
if args[:2] == ["volume", "inspect"]:
    if "--format" in args:
        fmt = args[args.index("--format") + 1]
        if fmt == '{{index .Labels "com.docker.compose.project"}}':
            print(env("FAKE_VOLUME_PROJECT", "nightshift"))
        elif fmt == "{{.Mountpoint}}":
            print(env("FAKE_VOLUME_MOUNTPOINT", ""))
        else:
            sys.exit(8)
    sys.exit(0)
if args[0] == "ps":
    assert "--all" in args, "exited containers must be listed too"
    print(" ".join(c["Id"] for c in json.loads(env("FAKE_CONTAINERS", "[]"))))
    sys.exit(0)
if args[0] == "inspect":
    # Like `docker inspect ID...`: the full JSON objects, Mounts included.
    wanted = set(args[args.index("--") + 1:])
    print(json.dumps([c for c in json.loads(env("FAKE_CONTAINERS", "[]")) if c["Id"] in wanted]))
    sys.exit(0)
if args[0] == "info":
    print(env("FAKE_DOCKER_ROOT", "/var/lib/docker"))
    sys.exit(0)
if args[0] == "run":
    i = next(i for i, a in enumerate(args) if a.startswith("restic/restic"))
    cmd = args[i + 1]
    if cmd == "backup":
        print(json.dumps({"message_type": "status", "percent_done": 1}))
        if env("FAKE_SUMMARY", "1") == "1":
            print(json.dumps({"message_type": "summary", "snapshot_id": env("SNAPSHOT")}))
        sys.exit(int(env("FAKE_BACKUP_STATUS", "0")))
    if cmd == "tag":
        sys.exit(int(env("FAKE_TAG_STATUS", "0")))
    if cmd == "snapshots":
        print(env("FAKE_SNAPSHOTS"))
        sys.exit(0)
    if cmd == "stats":
        print(json.dumps({"total_size": int(env("FAKE_SIZE", "1000"))}))
        sys.exit(0)
    if cmd == "restore":
        spec = [a for a in args if a.startswith("type=bind") and "dst=/restore" in a][0]
        src = spec.split("src=")[1].split(",")[0]
        for v in ("media", "worker_output", "worker_history"):
            os.makedirs(os.path.join(src, v), exist_ok=True)
        sys.exit(int(env("FAKE_RESTORE_STATUS", "0")))
sys.exit(9)
'''.replace("#!PYTHON", "#!" + sys.executable)


def container(volume="nightshift_media", rw=True, running=True, started="2020-01-01T00:00:00.123456789Z"):
    return {
        "Id": "abc123", "Name": "/nightshift-worker-1",
        "State": {"Running": running, "StartedAt": started},
        "Mounts": [{"Type": "volume", "Name": volume, "RW": rw, "Destination": "/app/media"}],
    }


def containers(*items):
    return json.dumps(list(items))


def snapshots(paths=GOOD_PATHS, tags=("nightshift-worker-state-v1",)):
    return json.dumps([{"id": SNAPSHOT, "tags": list(tags), "paths": list(paths)}])


class WorkerStateBackupTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.config = self.root / "config"
        self.config.mkdir(mode=0o700)
        self.env_file = self.config / "env"
        self.env_file.write_text("RESTIC_REPOSITORY=s3:s3.example.com/b\nRESTIC_PASSWORD_FILE=/run/backup/password\n")
        self.env_file.chmod(0o600)
        self.bindir = self.root / "bin"
        self.bindir.mkdir()
        fake = self.bindir / "docker"
        fake.write_text(FAKE_DOCKER)
        fake.chmod(0o700)
        self.log = self.root / "docker.log"
        self.drill = self.root / "drill"
        self.drill.mkdir()

    def run_helper(self, *args, **fake):
        env = {
            **os.environ,
            "PATH": f"{self.bindir}:{os.environ['PATH']}",
            "SNAPSHOT": SNAPSHOT,
            "FAKE_LOG": str(self.log),
            "FAKE_SNAPSHOTS": snapshots(),
            "FAKE_DOCKER_ROOT": str(self.root / "docker-root"),
        }
        env.pop("COMPOSE_PROJECT_NAME", None)
        env.update({k: str(v) for k, v in fake.items()})
        return subprocess.run([str(HELPER), *map(str, args)], env=env, text=True, capture_output=True)

    def calls(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def restic_cmds(self):
        out = []
        for call in self.calls():
            if call[0] == "run":
                i = next(i for i, a in enumerate(call) if a.startswith("restic/restic"))
                out.append(call[i + 1])
        return out

    # backup

    def test_clean_backup_prints_only_the_snapshot_id(self):
        r = self.run_helper("backup", self.config, "2026-12-04T10:00Z")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), SNAPSHOT)
        run = next(c for c in self.calls() if c[0] == "run")
        mounts = [run[i + 1] for i, a in enumerate(run) if a == "--mount"]
        for v in ("media", "worker_output", "worker_history"):
            self.assertIn(f"type=volume,src=nightshift_{v},dst=/state/{v},readonly,volume-nocopy", mounts)

    def test_partial_backup_is_retagged_so_restore_cannot_pick_it(self):
        r = self.run_helper("backup", self.config, "db1", FAKE_BACKUP_STATUS=3)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(r.stdout, "")
        self.assertIn("partial", r.stderr)
        tag_call = next(c for c in self.calls() if c[0] == "run" and "--set" in c)
        self.assertIn("nightshift-worker-state-incomplete", tag_call)
        self.assertIn(SNAPSHOT, tag_call)

    def test_partial_backup_that_cannot_be_retagged_says_forget_it(self):
        r = self.run_helper("backup", self.config, "db1", FAKE_BACKUP_STATUS=3, FAKE_TAG_STATUS=1)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn(f"forget {SNAPSHOT}", r.stderr)

    def test_restic_failures_name_the_remedy(self):
        for status, words in ((10, "init"), (11, "locked"), (12, "password")):
            with self.subTest(status=status):
                r = self.run_helper("backup", self.config, "db1", FAKE_BACKUP_STATUS=status, FAKE_SUMMARY=0)
                self.assertNotEqual(r.returncode, 0)
                self.assertEqual(r.stdout, "")
                self.assertIn(words, r.stderr)

    def test_zero_exit_without_a_snapshot_id_is_a_failure(self):
        r = self.run_helper("backup", self.config, "db1", FAKE_SUMMARY=0)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(r.stdout, "")

    def test_backup_refuses_while_a_worker_can_still_write(self):
        r = self.run_helper("backup", self.config, "db1", FAKE_CONTAINERS=containers(container()))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("nightshift-worker-1", r.stderr)
        self.assertNotIn("backup", self.restic_cmds())

    def test_read_only_reader_does_not_block_backup(self):
        # The web container mounts media read-only; it may keep serving.
        for c in (container(rw=False), container(volume="nightshift_media_staging"), container(running=False)):
            with self.subTest(c=c["Mounts"][0]["Name"]):
                r = self.run_helper("backup", self.config, "db1", FAKE_CONTAINERS=containers(c))
                self.assertEqual(r.returncode, 0, r.stderr)

    def test_writer_started_during_the_snapshot_quarantines_it(self):
        # An auto-deploy restarted a worker mid-backup; it has since exited.
        late = container(running=False, started="2999-01-01T00:00:00.5Z")
        r = self.run_helper("backup", self.config, "db1", FAKE_CONTAINERS=containers(late))
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(r.stdout, "")
        self.assertIn("started during the backup", r.stderr)
        self.assertEqual(self.restic_cmds(), ["backup", "tag"])
        tag_call = next(c for c in self.calls() if c[0] == "run" and "--set" in c)
        self.assertIn("nightshift-worker-state-incomplete", tag_call)

    def test_volume_of_another_compose_project_is_refused(self):
        r = self.run_helper("backup", self.config, "db1", FAKE_VOLUME_PROJECT="nightshift-old")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("COMPOSE_PROJECT_NAME", r.stderr)
        self.assertEqual(self.restic_cmds(), [])

    def test_supabase_repository_file_is_refused_without_echoing_it(self):
        (self.config / "repository").write_text("s3:https://abc.supabase.co/storage/v1/s3/b\n")
        (self.config / "repository").chmod(0o600)
        self.env_file.write_text("RESTIC_REPOSITORY_FILE=/run/backup/repository\n")
        r = self.run_helper("backup", self.config, "db1")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Supabase", r.stderr)
        self.assertNotIn("abc.supabase.co", r.stderr + r.stdout)
        self.assertEqual(self.calls(), [])

    def test_loose_config_permissions_are_refused(self):
        self.env_file.chmod(0o644)
        r = self.run_helper("backup", self.config, "db1")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("chmod", r.stderr)
        self.assertEqual(self.calls(), [])

    def test_supabase_repository_is_refused_without_echoing_it(self):
        self.env_file.write_text("RESTIC_REPOSITORY=s3:https://abc.supabase.co/storage/v1/s3/b\nAWS_SECRET_ACCESS_KEY=topsecret\n")
        r = self.run_helper("backup", self.config, "db1")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Supabase", r.stderr)
        self.assertNotIn("abc.supabase.co", r.stderr + r.stdout)
        self.assertNotIn("topsecret", r.stderr + r.stdout)
        self.assertEqual(self.calls(), [])

    def test_secrets_never_reach_the_docker_command_line(self):
        self.env_file.write_text("RESTIC_REPOSITORY=s3:s3.example.com/b\nAWS_SECRET_ACCESS_KEY=topsecret\n")
        r = self.run_helper("backup", self.config, "db1")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertNotIn("topsecret", self.log.read_text())

    # restore drill

    def test_restore_verifies_into_a_new_private_directory(self):
        target = self.drill / "r1"
        r = self.run_helper("restore", self.config, SNAPSHOT, target)
        self.assertEqual(r.returncode, 0, r.stderr)
        restore = next(c for c in self.calls() if c[0] == "run" and "restore" in c)
        self.assertIn("--verify", restore)
        self.assertEqual(target.stat().st_mode & 0o777, 0o700)

    def test_wrong_or_partial_snapshot_never_creates_target(self):
        cases = {
            "missing-paths": snapshots(paths=["/state/media"]),
            "incomplete-tag": snapshots(tags=["nightshift-worker-state-incomplete"]),
            "null-tags": json.dumps([{"id": SNAPSHOT, "tags": None, "paths": GOOD_PATHS}]),
        }
        for name, listing in cases.items():
            with self.subTest(name):
                target = self.drill / name
                r = self.run_helper("restore", self.config, SNAPSHOT, target, FAKE_SNAPSHOTS=listing)
                self.assertNotEqual(r.returncode, 0)
                self.assertFalse(target.exists())
                self.assertNotIn("restore", self.restic_cmds())

    def test_restore_refuses_a_target_inside_docker_or_a_live_volume(self):
        live = self.root / "live-media"
        live.mkdir()
        for parent, extra in ((self.root / "docker-root" / "volumes", {}), (live, {"FAKE_VOLUME_MOUNTPOINT": live})):
            with self.subTest(parent=parent.name):
                parent.mkdir(parents=True, exist_ok=True)
                target = parent / "drill"
                r = self.run_helper("restore", self.config, SNAPSHOT, target, **extra)
                self.assertNotEqual(r.returncode, 0)
                self.assertFalse(target.exists())

    def test_comma_in_target_cannot_inject_a_second_mount_source(self):
        target = self.drill / "x,src=live"
        r = self.run_helper("restore", self.config, SNAPSHOT, target)
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(target.exists())
        self.assertEqual(self.calls(), [])

    def test_comma_through_a_symlink_cannot_inject_a_mount_source(self):
        # link -> a,src=<live>/vol: the typed path is clean, its realpath is not.
        live = self.root / "live" / "vol"
        live.mkdir(parents=True)
        # A real directory chain named "a,src=" followed by the live path.
        evil = Path(f"{self.root}/a,src={live}")
        evil.mkdir(parents=True)
        link = self.drill / "link"
        link.symlink_to(evil)
        r = self.run_helper("restore", self.config, SNAPSHOT, link / "drill")
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse((evil / "drill").exists())
        self.assertNotIn("restore", self.restic_cmds())
        self.assertEqual(list(live.iterdir()), [])

    def test_comma_in_config_realpath_is_refused(self):
        evil = self.root / "c,src=x"
        self.config.rename(evil)
        link = self.root / "cfg"
        link.symlink_to(evil)
        r = self.run_helper("backup", link, "db1")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.calls(), [])

    def test_restore_refuses_when_the_disk_cannot_hold_it(self):
        target = self.drill / "big"
        r = self.run_helper("restore", self.config, SNAPSHOT, target, FAKE_SIZE=10**18)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Not enough space", r.stderr)
        self.assertFalse(target.exists())

    def test_existing_directory_is_never_restored_into(self):
        r = self.run_helper("restore", self.config, SNAPSHOT, self.drill)
        self.assertNotEqual(r.returncode, 0)
        self.assertNotIn("restore", self.restic_cmds())

    def test_failed_verification_is_loud(self):
        r = self.run_helper("restore", self.config, SNAPSHOT, self.drill / "bad", FAKE_RESTORE_STATUS=1)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("do not use it", r.stderr)


if __name__ == "__main__":
    unittest.main()
