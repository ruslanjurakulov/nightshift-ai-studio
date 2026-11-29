"""Render serialized splits against numbered source frames, including the final frame."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from modules import render_backend
from modules import timeline as tl
from modules import timeline_render as tr


ASSET = "11111111-1111-4111-8111-111111111111"
WIDTH, HEIGHT = 160, 96


def ffmpeg(exe, *args, raw=None):
    return subprocess.run([exe, "-v", "error", "-nostdin", "-threads", "1", *map(str, args)],
                          input=raw, capture_output=True, check=True, timeout=20).stdout


def source_video(exe, path, fps, stop_s):
    # Eight large black/white stripes carry the source frame number and survive
    # both intermediate normalization and the final lossy H.264 encode.
    raw = bytearray()
    for frame in range(stop_s * fps):
        row = b"".join(bytes([240 if frame & (1 << bit) else 16]) * (WIDTH // 8) for bit in range(8))
        raw.extend(row * HEIGHT)
    ffmpeg(exe, "-f", "rawvideo", "-pix_fmt", "gray", "-s", f"{WIDTH}x{HEIGHT}", "-r", fps, "-i", "pipe:0",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", fps, "-bf", 2, "-threads", "1", path, raw=raw)


def frame_ids(exe, path):
    pixels = ffmpeg(exe, "-i", path, "-map", "0:v:0", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1")
    stride = WIDTH * HEIGHT
    assert len(pixels) % stride == 0
    return [sum((pixels[offset + (HEIGHT // 2) * WIDTH + (WIDTH // 8) * bit + WIDTH // 16] > 128) << bit
                for bit in range(8)) for offset in range(0, len(pixels), stride)]


class FrameBoundaryRenderTest(unittest.TestCase):
    def test_a_saved_split_preserves_each_h264_frame_through_the_source_end(self):
        ff, probe = shutil.which("ffmpeg"), shutil.which("ffprobe")
        if not ff or not probe:
            self.skipTest("FFmpeg and FFprobe are required")
        for fps, trim_s, split_frame in [(30, 0, 71), (24, 1, 49), (25, 1, 60)]:
            with self.subTest(fps=fps, trim_s=trim_s), tempfile.TemporaryDirectory() as folder:
                self.check_render(Path(folder), ff, probe, fps, trim_s, split_frame)

    def check_render(self, tmp_path, ff, probe, fps, trim_s, split_frame):
        stop_s = trim_s + 4
        source = tmp_path / "source.mp4"
        source_video(ff, source, fps, stop_s)
        asset = tl.ResolvedAsset(ASSET, "video", str(source), float(stop_s), False)
        split_s = round(split_frame / fps, 3)
        source_split_s = round(trim_s + split_frame / fps, 3)
        base = {"asset_id": ASSET, "start_s": 0, "in_s": trim_s, "out_s": stop_s, "audio": False}
        original = [{**base, "id": "original"}]
        split = [{**base, "id": "left", "out_s": source_split_s},
                 {**base, "id": "right", "start_s": split_s, "in_s": source_split_s}]
        expected = list(range(trim_s * fps, stop_s * fps))

        for name, clips in [("original", original), ("split", split)]:
            doc = {"version": 1, "width": WIDTH, "height": HEIGHT, "fps": fps,
                   "tracks": [{"id": "picture", "kind": "V", "clips": clips}]}
            output = tmp_path / f"{name}.mp4"
            tr.render(doc, lambda _aid: asset, str(output), ffmpeg=ff, jobs=1, timeout_s=40)
            self.assertEqual(frame_ids(ff, output), expected)
            file = json.loads(subprocess.check_output([probe, "-v", "error", "-select_streams", "v:0",
                "-show_entries", "frame=best_effort_timestamp_time:stream=duration", "-of", "json", output], timeout=15))
            self.assertAlmostEqual(float(file["streams"][0]["duration"]), 4.0, delta=1e-5)
            pts = [float(f["best_effort_timestamp_time"]) for f in file["frames"]]
            self.assertEqual(len(pts), len(expected))
            for index, timestamp in enumerate(pts):
                self.assertAlmostEqual(timestamp, index / fps, delta=1e-5)

    def test_only_the_rounded_frame_grid_seek_uses_finer_input_precision(self):
        self.assertEqual(render_backend._video_seek(2.367, 30), ["-ss", "2366666us"])
        self.assertEqual(render_backend._video_seek(2.367, 25), ["-ss", "2.367"])
        self.assertEqual(render_backend._video_seek(2.370, 30), ["-ss", "2.370"])
        self.assertEqual(render_backend._video_seek(2.367), ["-ss", "2.367"])
