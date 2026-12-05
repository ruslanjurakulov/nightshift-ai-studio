"""Breach on #1004 (0268), the worker's side: a delivery that fails half way must not leave paid media behind for free.

_to_library registers output 0 (register_asset: a live library row the member can open and download) before it stores output 1.
When output 1 is refused (IngestReject: a type the library does not take, a mismatch, a frame or decode budget) the job ends
'delivery_failed' and finish_creative_job(ok=false) releases the WHOLE hold, while output 0 stays registered. Before #1004 the same
run captured. Database side: tests/security/test_sec_creative_delivery_0268_breach.py (BREACH-0268-1).

This test fails until a failed delivery either takes back what it registered or is charged for it.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from modules import creative_worker as cw
from tests.test_creative_media_inputs import FakeStore, SourceQueue
from tests.test_creative_worker import FakeAdapter, FakeCredits, job

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


class TwoOutputs(FakeAdapter):
    """A provider answer with two files: a good picture, then one the library refuses."""

    def poll(self, task_id, request, out_dir):
        self.log.append(("poll", task_id))
        out_dir.mkdir(parents=True, exist_ok=True)
        good = out_dir / "output_0.png"
        good.write_bytes(PNG)
        bad = out_dir / "output_1.bin"
        bad.write_bytes(b"this is not an image the library accepts" * 4)
        return cw.ProviderPoll(cw.SUCCEEDED, files=[good, bad])


class PartialDelivery(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.out, self.media = root / "jobs", root / "media"
        self.media.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def test_a_refused_second_output_does_not_leave_the_first_free_in_the_library(self):
        store = FakeStore()
        q = SourceQueue(job())
        worker = cw.CreativeWorker(q, lambda m: TwoOutputs(), worker_id="w1", out_dir=self.out, credits=FakeCredits(),
                                   enforce=True, sleep=lambda s: None, heartbeat_seconds=0,
                                   media_root=self.media, library=cw.Library(store, self.media))
        self.assertEqual(worker.run_once(), True)
        finished = [c for c in q.calls if c[0] == "finish"]
        self.assertEqual(finished, [("finish", False, "delivery_failed")])  # the whole hold is released
        self.assertIsNone(q.attached)
        registered = [r["asset_id"] for r in store.rows]
        # Released in full, so nothing it produced may remain the member's: today output 0 is registered and kept.
        self.assertEqual(registered, [], "BREACH-0268-1: output 0 stays a live library asset of a job released in full")


class CheckpointTampering(unittest.TestCase):
    """A checkpoint names only files inside its own delivery-<hex> folder, for this job's stored task (goal 6)."""

    TASK = "task-1"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.folder = Path(self.tmp.name) / "jobs" / "job"
        self.dirname = "delivery-" + "a" * 32
        (self.folder / self.dirname).mkdir(parents=True)
        (self.folder / self.dirname / "output_0.png").write_bytes(PNG)
        self.secret = Path(self.tmp.name) / "outside.png"
        self.secret.write_bytes(PNG)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, **over):
        import json  # noqa: PLC0415
        data = {"task": cw._delivery_task(self.TASK), "output_dir": self.dirname, "files": ["output_0.png"],
                "usage": None, "provenance": {}, "style": None, "end_frame_verified": False}
        data.update(over)
        (self.folder / cw.DELIVERY_CHECKPOINT).write_text(json.dumps(data), encoding="utf-8")

    def test_an_honest_checkpoint_loads(self):
        self.write()
        self.assertIsNotNone(cw._load_delivery(self.folder, self.TASK))

    def test_traversal_absolute_and_odd_names_are_refused(self):
        for files in (["../../outside.png"], [str(self.secret)], ["..", "output_0.png"], [""], ["a/../output_0.png"],
                      ["output_0.png\x00"], [1], ["output_0.png"] * 17, []):
            self.write(files=files)
            self.assertIsNone(cw._load_delivery(self.folder, self.TASK), files)

    def test_a_folder_outside_the_job_or_not_its_own_shape_is_refused(self):
        for d in ("..", "../..", str(Path(self.tmp.name)), "delivery-" + "a" * 31, "delivery-" + "A" * 32,
                  "delivery-" + "a" * 32 + "/..", None):
            self.write(output_dir=d)
            self.assertIsNone(cw._load_delivery(self.folder, self.TASK), d)

    def test_another_tasks_checkpoint_or_symlinks_are_refused(self):
        self.write()
        self.assertIsNone(cw._load_delivery(self.folder, "task-2"))
        link = self.folder / self.dirname / "linked.png"
        link.symlink_to(self.secret)
        self.write(files=["linked.png"])
        self.assertIsNone(cw._load_delivery(self.folder, self.TASK))
        other = "delivery-" + "b" * 32
        (self.folder / other).symlink_to(self.folder / self.dirname)
        self.write(output_dir=other)
        self.assertIsNone(cw._load_delivery(self.folder, self.TASK))


if __name__ == "__main__":
    unittest.main()
