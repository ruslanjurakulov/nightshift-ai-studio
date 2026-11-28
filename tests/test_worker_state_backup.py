"""Exercise the backup helper's success boundary without a Docker daemon."""

import os
from pathlib import Path
import subprocess

import tempfile
import unittest


HELPER = Path(__file__).resolve().parents[1] / "deploy/backup-worker-state.sh"
SNAPSHOT = "ab" * 32


def make_config(tmp_path):
    cfg = tmp_path / "config"
    cfg.mkdir()
    (cfg / "env").touch()
    binary = tmp_path / "docker"
    binary.write_text(
        """#!/bin/sh
case "$1 $2" in
  "volume inspect") exit 0 ;;
esac
case " $* " in
  *" snapshots "*)
    echo '[{"id":"'"$SNAPSHOT"'","tags":["nightshift-worker-state-v1"],"paths":["/state/media"]}]'
    ;;
  *" backup "*)
    printf '%s\\n' '{"message_type":"summary","snapshot_id":"'"$SNAPSHOT"'"}'
    exit "$BACKUP_STATUS"
    ;;
  *) exit 9 ;;
esac
"""
    )
    binary.chmod(0o700)
    return cfg


def run_helper(config, *args, status=0):
    action, *operands = args
    env = {
        **os.environ,
        "PATH": f"{config.parent}:{os.environ['PATH']}",
        "SNAPSHOT": SNAPSHOT,
        "BACKUP_STATUS": str(status),
    }
    return subprocess.run(
        [HELPER, action, config, *operands], env=env, text=True, capture_output=True
    )


class WorkerStateBackupTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.config = make_config(self.root)

    def test_backup_prints_id_only_after_a_complete_read(self):
        for status in (0, 3):
            with self.subTest(status=status):
                result = run_helper(self.config, "backup", "test-db", status=status)
                self.assertEqual(result.returncode, status)
                self.assertEqual(result.stdout.strip(), SNAPSHOT if status == 0 else "")

    def test_incomplete_snapshot_never_creates_target(self):
        target = self.root / "restore"
        result = run_helper(self.config, "restore", SNAPSHOT, target)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(target.exists())
