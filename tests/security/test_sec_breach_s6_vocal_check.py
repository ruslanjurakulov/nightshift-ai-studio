"""Breach on PR #1000 (S6 layer 4: the Lyria vocal-activity check), attacked locally only: loopback sockets, fake cgroup trees,
synthetic audio. Nothing reaches Google or any vendor.

What the change promises (modules/vocal_check.py, tools/music_check_server.py): a sung song is never accepted; a check that did not
run is a refusal; the service checks one song at a time, refuses under 1.5 GB of free memory in ITS OWN cgroup, binds only to an
internal address; the client gives up within NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S.

OPEN (red here until fixed):
  * BR-S6V-01 (low)  The client's deadline is not a deadline. ``requests``' read timeout is per socket read, so a service (or a
    half-dead proxy on the worker's network) that sends its answer one byte at a time keeps ``measure()`` inside one POST long
    after ``timeout_s`` -- and then ACCEPTS the late numbers. Seen: timeout_s=2, answer accepted after 23.7 s. With the default
    900 s, a drip holds a creative-worker slot (and the job's hold) without bound.
  * BR-S6V-02 (medium)  Bodies are buffered before the lock, with no socket timeout and no limit on concurrent uploads.
    ``do_POST`` does ``rfile.read(Content-Length)`` (up to 48 MB) in a fresh thread per connection BEFORE ``Checker.check``
    tries the lock. Seen: 12 uploads that stall at 40 MB each took the server from 34 MB to 516 MB RSS, and stayed open 10 s
    later (forever: no timeout). Any peer on the internal network (no auth) can push the service's cgroup to its limit, so the
    memory pre-check refuses every real song, or the kernel OOM-kills a real check mid-song. Fail-closed (songs are refused,
    never accepted), but a cheap, unauthenticated way to switch Lyria off and to make Google-paid songs refused.
  * BR-S6V-03 (medium)  The memory pre-check reads the cgroup ROOT it finds at /sys/fs/cgroup, never this process's own cgroup
    (/proc/self/cgroup). Outside a cgroup namespace (systemd unit with MemoryMax, a v1 host's hierarchy, cgroupns=host, the
    Actions runner, this very lab: memory:/process_api/.../claude-code-bash) it reads the root's "unlimited" and answers the host's
    MemAvailable, so a check starts in a cgroup that has far less than 1.5 GB free. On a pure v2 host the root has no
    memory.max/current at all and the code falls through to the host number the same way.
  * BR-S6V-04 (low)  NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S is float()ed with no range: "inf" lets one hung child hold the lock
    for ever, "nan" makes every check a ValueError (500), "0"/"-5" time every child out. The service starts and /ready says ready.
    Rule 6: refuse to start and name the fix (as the client's own NIGHTSHIFT_MUSIC_CHECK_TIMEOUT_S already does).
  * BR-S6V-05 (medium, plausible: not shown on real audio)  A song sung for only 10 to 20 s of 2 to 3 minutes is caught by
    PANNs alone: the UMX share is the burst's fraction of the song (0.08 for 15 s of 180), and PANNs then has one to three
    windows, whose values for a sung song average 0.12 to 0.16 in the run (only the max over the whole song reached 0.20+). The
    run had no burst sample, so the margin for this case is unmeasured (rule 8: a measurement first). UMX's own longest run above
    -10 dB sees the burst (15 s; the run's worst negative N2 was 4 s), but the rule does not use it. Synthetic audio with the real
    models (chunked UMX + PANNs from /var/tmp/s6dl/cache, a 90 s synth bed, 12 cases): a formant-synth singer is heard by UMX
    (share 0.90 sung throughout, refused) but bursts of it read 0.07 (6 s), 0.10 to 0.11 (10 s), 0.16 (15 s), 0.19 (20 s) and
    are all ACCEPTED, because PANNs reads the synth singer under 0.011 inside a mix (0.18 alone). Whisper (PANNs 0.28),
    humming, a choir pad and the singer at -10/-16 dB were refused; a crude vocoder (saw-chord carrier through moving formants)
    was ACCEPTED (UMX 0.17, PANNs 0.03). PANNs' blindness to a synth singer means synthetic audio cannot show what PANNs does
    with a real sung burst: that needs real samples.

HELD (passing here, pinned): every odd answer (NaN, Infinity, 1e999, negative, >1, string, bool, list, missing, 200 with an error
body, 200 with "busy", 3xx with Location, oversized padded body) is check_did_not_run; a busy-forever service ends at the deadline;
a shared client under four threads never gets another song's numbers; a child killed like the OOM killer does (SIGKILL) or that
hangs releases the lock and the next song is checked; an HLS playlist / ffconcat list / SDP behind an ID3 tag (which passes the
sniff and DOES reach ffmpeg's concat demuxer) never fetches a URL or reads a file; the bind check refuses 0.0.0.0, "::",
::ffff:0.0.0.0, CGNAT and public addresses.
"""

from __future__ import annotations

import builtins
import importlib.util
import io
import json
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from modules import vocal_check as vc
from tools import music_check_server as srv

GIB = 1 << 30
#: The security lab installs no numpy (tests/security/requirements.txt), and the product must import without it
#: (tests/test_vocal_check.py::ImportTests). The classes that measure with tools/vocal_activity or drive the worker suite's own
#: fixtures (which import numpy) run where it is installed: tests.yml, and a lab with numpy.
HAVE_NUMPY = importlib.util.find_spec("numpy") is not None
NEEDS_NUMPY = "measures with tools/vocal_activity (numpy), which the security lab does not install"
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x64" + b"\x00" * 4096
LOW = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0, vc.UMX_RUN_FIELD: 0}


def tearDownModule():
    from tests.loopback_vendor import cleanup_certificate

    cleanup_certificate()


def _raw_server(handle):
    """A one-shot raw TCP server on loopback: ``handle(conn)`` answers the first connection however it likes."""
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen(4)

    def run():
        while True:
            try:
                c, _ = s.accept()
            except OSError:
                return
            c.settimeout(5)
            try:
                buf = b""
                while b"\r\n\r\n" not in buf:
                    got = c.recv(65536)
                    if not got:
                        break
                    buf += got
                head, _, rest = buf.partition(b"\r\n\r\n")
                n = 0
                for line in head.split(b"\r\n"):
                    if line.lower().startswith(b"content-length:"):
                        n = int(line.split(b":", 1)[1])
                while len(rest) < n:
                    got = c.recv(65536)
                    if not got:
                        break
                    rest += got
                handle(c)
            except OSError:
                pass
            finally:
                try:
                    c.close()
                except OSError:
                    pass

    threading.Thread(target=run, daemon=True).start()
    return s, f"http://127.0.0.1:{s.getsockname()[1]}"


def _http_service(checker):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(checker))
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


# ── BR-S6V-01: the client's deadline ─────────────────────────────────────────────

class ClientDeadline(unittest.TestCase):
    def test_br_s6v_01_a_dripping_answer_cannot_outlast_the_client_timeout(self):
        body = json.dumps(LOW).encode()

        def drip(c):
            c.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n" % len(body))
            for ch in body:                      # one byte every 0.3 s: each read is fast, the whole answer is not
                time.sleep(0.3)
                c.sendall(bytes([ch]))

        s, url = _raw_server(drip)
        self.addCleanup(s.close)
        client = vc.MusicCheckClient(url, timeout_s=2.0)
        t = time.monotonic()
        try:
            got = client.measure(MP3)
        except vc.CheckDidNotRun:
            got = None
        elapsed = time.monotonic() - t
        self.assertLess(elapsed, 4.0, f"measure() ran {elapsed:.1f} s against a 2 s timeout")
        self.assertIsNone(got, "numbers that arrived after the deadline were accepted")


# ── BR-S6V-02: memory buffered before the lock ───────────────────────────────────

class StalledUploads(unittest.TestCase):
    def test_br_s6v_02_stalled_uploads_are_cut_off_and_never_buffered_without_bound(self):
        checker = srv.Checker(run=lambda p: dict(LOW), memory=lambda: None)
        httpd = _http_service(checker)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        port = httpd.server_address[1]
        k, declared, sent = 6, 8 * 1024 * 1024, 4 * 1024 * 1024
        socks = []
        ended = set()
        for i in range(k):
            c = socket.create_connection(("127.0.0.1", port), timeout=5)
            socks.append(c)
            try:
                c.sendall(b"POST /check HTTP/1.1\r\nHost: music-check\r\nContent-Length: %d\r\n\r\n" % declared)
                c.sendall(b"ID3" + b"\x00" * (sent - 3))         # then stall, as a slowloris does
            except OSError:
                ended.add(i)          # answered busy and closed before the body was read: the server let go of it at once
        self.addCleanup(lambda: [c.close() for c in socks])
        # The service may cut stalled uploads off (a socket timeout) or refuse uploads beyond the one it can check (busy before the
        # body is read). Either way, within 15 s at most two of six may still be held open and buffering.
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline and len(ended) < k - 2:
            for i, c in enumerate(socks):
                if i in ended:
                    continue
                c.settimeout(0.2)
                try:
                    c.recv(1)                         # an answer or EOF: the server let go of this upload
                    ended.add(i)
                except socket.timeout:
                    pass
                except OSError:
                    ended.add(i)
        self.assertGreaterEqual(len(ended), k - 2, f"{k - len(ended)} of {k} stalled uploads still held after 15 s")


# ── BR-S6V-03: whose cgroup the pre-check reads ─────────────────────────────────

class OwnCgroup(unittest.TestCase):
    """The process sits in a nested cgroup with 2 GiB, 1.8 GiB of it used (anonymous); the hierarchy root is unlimited and the host
    has 12 GiB available. 0.2 GiB is free for this process: the check must refuse."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.meminfo = self.root / "meminfo"
        self.meminfo.write_text(f"MemTotal: {16 * GIB // 1024} kB\nMemAvailable: {12 * GIB // 1024} kB\n")
        self.cg = self.root / "cg"

    def write(self, rel, text):
        p = self.cg / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)

    def free_as_if_in(self, self_cgroup: str):
        fake = self.root / "self_cgroup"
        fake.write_text(self_cgroup)
        real_open = builtins.open

        def redirected(file, *a, **kw):
            if str(file) == "/proc/self/cgroup":
                file = fake
            return real_open(file, *a, **kw)

        with mock.patch("builtins.open", redirected), mock.patch("io.open", redirected):
            return srv.free_memory_bytes(self.cg, self.meminfo)

    def test_br_s6v_03_v1_reads_this_processs_own_memory_cgroup_not_the_root(self):
        self.write("memory/memory.limit_in_bytes", "9223372036854771712")          # the root: unlimited
        self.write("memory/memory.usage_in_bytes", str(10 * GIB))
        self.write("memory/memory.stat", "total_inactive_file 0\n")
        self.write("memory/job/memory.limit_in_bytes", str(2 * GIB))
        self.write("memory/job/memory.usage_in_bytes", str(int(1.8 * GIB)))
        self.write("memory/job/memory.stat", "total_inactive_file 0\n")
        free = self.free_as_if_in("4:memory:/job\n1:name=systemd:/\n0::/\n")
        self.assertIsNotNone(srv.memory_refusal(lambda: free),
                             f"answered {free / GIB if free is not None else None:.2f} GiB free; this cgroup has 0.2 GiB")

    def test_br_s6v_03_v2_reads_this_processs_own_cgroup_not_the_root(self):
        # A v2 root has memory.stat but no memory.max or memory.current; the limit lives on the process's own cgroup.
        self.write("cgroup.controllers", "cpu memory pids\n")
        self.write("memory.stat", "anon 1\ninactive_file 0\n")
        self.write("system.slice/music-check.service/memory.max", str(2 * GIB))
        self.write("system.slice/music-check.service/memory.current", str(int(1.8 * GIB)))
        self.write("system.slice/music-check.service/memory.stat", "anon 1\ninactive_file 0\n")
        free = self.free_as_if_in("0::/system.slice/music-check.service\n")
        self.assertIsNotNone(srv.memory_refusal(lambda: free),
                             f"answered {free / GIB if free is not None else None:.2f} GiB free; this cgroup has 0.2 GiB")


# ── BR-S6V-05: a short sung burst ────────────────────────────────────────────────

@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class SungBurst(unittest.TestCase):
    """Run 46132895972's own numbers (commit 7c362ab39, docs/MEASUREMENT.md section 10 on claude/nsai-s6-vocal-results): the sung
    positives' PANNs voice MEAN over 10 s windows is 0.158 / 0.124 / 0.142, i.e. a typical window of a fully sung song sits barely
    above 0.10 and many sit below it; only the MAX over 12 to 18 windows reaches 0.20 to 0.35. A song sung for 15 s gets one to
    three windows (two half-filled ones when the burst straddles a window edge), so its maximum is a draw from the window
    distribution, not the song's maximum. The UMX arm cannot help by construction: its share is the burst's fraction of the song
    (15 / 180 = 0.083, far under 0.30) however perfectly UMX hears it. So a 15 s vocal hook is caught by PANNs alone, at a margin
    the run never measured."""

    def test_br_s6v_05_a_song_sung_for_15_seconds_of_180_is_refused(self):
        from tools import vocal_activity as va

        # UMX at its best: the 15 sung seconds at the positives' p50 (-6 dB), every other second at N1's (-57 dB).
        ratios = [-6.0] * 15 + [-57.0] * 165
        summary = va.ratio_summary(ratios, 0)
        self.assertEqual(summary["thresholds"]["-10"]["longest_run_s"], 15)      # the burst IS measured...
        measured = {"umx_vocal_to_mix": summary,
                    # ...and PANNs' two windows over it read like ordinary sung windows below the positives' mean.
                    "panns": {"voice_max": 0.09}}
        signals = vc.signals_from_measurement(measured)
        self.assertLess(signals.umx_share_above, vc.UMX_SHARE_REFUSED_AT)
        self.assertTrue(vc.sung_by(signals) or vc.refused_as_sung(False, signals),
                        "15 s of singing at -6 dB under the mix is accepted as instrumental")


# ── held: every odd answer is a check that did not run ───────────────────────────

class OddAnswers(unittest.TestCase):
    def answer(self, status, raw: bytes, extra_headers=b""):
        def h(c):
            c.sendall(b"HTTP/1.1 %d X\r\nContent-Length: %d\r\n%s\r\n" % (status, len(raw), extra_headers) + raw)

        s, url = _raw_server(h)
        self.addCleanup(s.close)
        return vc.MusicCheckClient(url, timeout_s=3.0, sleep=lambda x: None)

    def test_held_no_odd_number_reads_as_no_vocals(self):
        u, p = vc.UMX_FIELD, vc.PANNS_FIELD
        cases = {
            "NaN": f'{{"{u}": NaN, "{p}": 0.0}}',
            "Infinity": f'{{"{u}": 0.0, "{p}": Infinity}}',
            "huge": f'{{"{u}": 1e999, "{p}": 0.0}}',
            "negative": f'{{"{u}": -0.5, "{p}": 0.0}}',
            "over one": f'{{"{u}": 0.0, "{p}": 1.5}}',
            "string": f'{{"{u}": "0.0", "{p}": 0.0}}',
            "bool": f'{{"{u}": false, "{p}": false}}',
            "list": f'{{"{u}": [0.0], "{p}": 0.0}}',
            "nested": f'{{"result": {{"{u}": 0.0, "{p}": 0.0}}}}',
            "array": f'[{{"{u}": 0.0, "{p}": 0.0}}]',
            "error body": '{"error": "check_failed", "ok": false}',
            "busy as 200": '{"code": "busy"}',
            "empty": "",
            "padded past 64 KiB": f'{{"{u}": 0.0, "{p}": 0.0, "pad": "{"x" * 70000}"}}',
            "utf-16": None,
        }
        for name, raw in cases.items():
            data = json.dumps(LOW).encode("utf-16") if raw is None else raw.encode()
            with self.subTest(name), self.assertRaises(vc.CheckDidNotRun):
                self.answer(200, data).measure(MP3)

    def test_held_a_redirect_to_a_service_that_says_instrumental_is_not_followed(self):
        s2, good = _raw_server(lambda c: c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s"
                                                   % (len(json.dumps(LOW)), json.dumps(LOW).encode())))
        self.addCleanup(s2.close)
        for status in (301, 302, 303, 307, 308):
            with self.subTest(status), self.assertRaises(vc.CheckDidNotRun):
                self.answer(status, b"", b"Location: " + good.encode() + b"/check\r\n").measure(MP3)

    def test_held_busy_forever_ends_at_the_deadline(self):
        body = b'{"code": "busy"}'
        s, url = _raw_server(lambda c: c.sendall(b"HTTP/1.1 503 X\r\nContent-Length: %d\r\n\r\n%s" % (len(body), body)))
        self.addCleanup(s.close)
        c = vc.MusicCheckClient(url, timeout_s=1.5, sleep=lambda x: time.sleep(min(x, 0.1)))
        t = time.monotonic()
        with self.assertRaises(vc.CheckDidNotRun):
            c.measure(MP3)
        self.assertLess(time.monotonic() - t, 3.0)


# ── held: the right song's numbers, and the lock after a dead child ─────────────

class Service(unittest.TestCase):
    def test_held_a_shared_client_under_four_threads_never_gets_another_songs_numbers(self):
        def run(path):
            b = path.read_bytes()
            v = b[3] / 255.0
            time.sleep(0.002)
            return {vc.UMX_FIELD: v, vc.PANNS_FIELD: v, vc.UMX_RUN_FIELD: 0}

        httpd = _http_service(srv.Checker(run=run, memory=lambda: None))
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        client = vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", timeout_s=60.0,
                                     sleep=lambda s: time.sleep(0.001))
        wrong = []

        def worker(k):
            for i in range(25):
                x = (k * 61 + i * 7) % 256
                got = client.measure(b"ID3" + bytes([x]) + b"\x00" * (100 + 997 * i))
                if abs(got.umx_share_above - x / 255.0) > 1e-9:
                    wrong.append((k, i))

        ts = [threading.Thread(target=worker, args=(k,)) for k in range(4)]
        for t in ts:
            t.start()
        for t in ts:
            t.join(60)
        self.assertEqual(wrong, [])

    def test_held_a_child_killed_like_the_oom_killer_releases_the_lock_and_the_next_song_runs(self):
        kill = "import os, signal; os.kill(os.getpid(), signal.SIGKILL)"
        ok = f"import json; print(json.dumps({json.dumps(LOW)}))"
        hang = "import time; time.sleep(60)"
        codes = iter([kill, hang, ok])
        checker = srv.Checker(run=lambda p: srv.run_child(p, timeout_s=1.0,
                                                          command=lambda q: [sys.executable, "-c", next(codes), str(q)]),
                              memory=lambda: None)
        for expected in ("exit -9", "did not finish"):
            with self.assertRaises(srv.Refused) as cm:
                checker.check(MP3)
            self.assertEqual(cm.exception.code, "check_failed")
            self.assertIn(expected, cm.exception.remedy)
            self.assertFalse(checker.busy)
        self.assertEqual(checker.check(MP3), LOW)


# ── held: what ffmpeg is handed behind an ID3 tag ────────────────────────────────

@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class HostileContainers(unittest.TestCase):
    def test_held_a_playlist_or_concat_list_behind_an_id3_tag_never_fetches_or_reads(self):
        from tools import vocal_activity as va

        try:
            va.ffmpeg_exe()
        except Exception:
            self.skipTest("no ffmpeg on this machine")
        hits = []

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                hits.append(self.path)
                self.send_response(404)
                self.end_headers()

        h = HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=h.serve_forever, daemon=True).start()
        self.addCleanup(h.server_close)
        self.addCleanup(h.shutdown)
        port = h.server_address[1]
        id3 = b"ID3\x04\x00\x00\x00\x00\x00\x00"
        bodies = {
            "hls": f"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://127.0.0.1:{port}/hls.ts\n#EXT-X-ENDLIST\n",
            "concat url": f"ffconcat version 1.0\nfile 'http://127.0.0.1:{port}/concat.mp3'\n",
            "concat file": "ffconcat version 1.0\nfile '/etc/passwd'\n",
            "concat relative": "ffconcat version 1.0\nfile '../../../../etc/passwd'\n",
            "sdp": f"v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio {port} RTP/AVP 0\n",
        }
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(tmp, ignore_errors=True))
        for name, text in bodies.items():
            data = id3 + text.encode()
            self.assertEqual(srv.sniff(data[:16]), ".mp3")          # the sniff lets it through: ffmpeg is the last line
            p = tmp / "song.mp3"
            p.write_bytes(data)
            with self.subTest(name), self.assertRaises(va.MeasurementError):
                va.decode(p, va.UMX_RATE, 2)
        self.assertEqual(hits, [])


# ── held: money ──────────────────────────────────────────────────────────────────

@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class Money(unittest.TestCase):
    """The worker's FakeQueue and the loopback Google of the PR's own tests: a refusal from the check, at either end, never
    reaches finish(ok=true), and a ready() that blows up in any way never lets the paid call out."""

    def setUp(self):
        from tests import test_vocal_check as tv

        self.tv = tv
        self.vendor = tv.FakeVendor()
        self.addCleanup(self.vendor.close)
        self.env = {"GEMINI_API_KEY": tv.KEY, "GEMINI_BASE_URL": self.vendor.base_url + "/v1beta"}
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))

    def run_job(self, check, **job):
        tv = self.tv
        adapter = tv.build_adapter("audio.google_lyria", env=self.env, session=self.vendor.session())
        tv.with_check(adapter, check)
        ra = tv.ca.RegistryAdapter(tv.reg.load()[tv.LYRIA], adapter, sync_store={})
        q = tv.FakeQueue(tv.music_job(**job))
        w = tv.cw.CreativeWorker(q, lambda m: ra if m == tv.LYRIA else None, worker_id="w1", out_dir=self.tmp,
                                 credits=tv.FakeCredits(), enforce=True, sleep=lambda s: None, heartbeat_seconds=0)
        self.assertTrue(w.run_once())
        return q

    def test_held_a_ready_that_raises_anything_never_lets_google_be_called(self):
        tv = self.tv

        class Broken(tv.FakeMusicCheck):
            def ready(self):
                raise RuntimeError("client bug")

        for mode in ("exact", "routed"):
            with self.subTest(mode=mode):
                self.vendor.on("POST", tv.POST, tv.Resp(200, tv._answer()))
                q = self.run_job(Broken(), mode=mode)
                self.assertEqual([c[1] for c in q.calls if c[0] == "finish"], [False])
                self.assertNotIn(("advance", "submitting", None), q.calls)
                self.assertEqual(self.vendor.seen("POST", tv.POST), [])

    def test_held_a_song_one_hair_over_either_threshold_is_never_captured(self):
        tv = self.tv
        for sig in (vc.Signals(vc.UMX_SHARE_REFUSED_AT, 0.0), vc.Signals(0.0, vc.PANNS_VOICE_MAX_REFUSED_AT),
                    vc.Signals(1.0, 1.0)):
            with self.subTest(sig=sig):
                self.vendor.on("POST", tv.POST, tv.Resp(200, tv._answer()))
                q = self.run_job(tv.FakeMusicCheck(sig))
                self.assertEqual([c[1:] for c in q.calls if c[0] == "finish"], [(False, "bad_response")])
                self.assertIsNone(q.finished["charge"])

    def test_held_a_service_busy_for_ever_ends_the_job_uncaptured(self):
        tv = self.tv
        body = b'{"code": "busy"}'
        s, url = _raw_server(lambda c: c.sendall(b"HTTP/1.1 503 X\r\nContent-Length: %d\r\n\r\n%s" % (len(body), body)))
        self.addCleanup(s.close)
        client = vc.MusicCheckClient(url, timeout_s=1.0, sleep=lambda x: time.sleep(min(x, 0.05)))
        client.ready = lambda: None                      # ready passed a moment ago; the lock never frees after it
        self.vendor.on("POST", tv.POST, tv.Resp(200, tv._answer()))
        q = self.run_job(client)
        self.assertEqual([c[1:] for c in q.calls if c[0] == "finish"], [(False, vc.CHECK_DID_NOT_RUN)])
        self.assertIsNone(q.finished["charge"])


# ── BR-S6V-04: the service's own config ──────────────────────────────────────────

class ServiceConfig(unittest.TestCase):
    def test_br_s6v_04_a_child_timeout_that_is_not_a_finite_positive_number_refuses_to_start(self):
        # "inf" means a hung child holds the lock forever (every later song: busy until the client's deadline, refused); "nan"
        # makes subprocess.run raise ValueError on every song; "0"/"-5" time every child out at once. serve() accepts all four.
        class Started(Exception):
            pass

        def no_listen(*a, **kw):
            raise Started()

        for bad in ("inf", "nan", "0", "-5"):
            env = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1", "NIGHTSHIFT_MUSIC_CHECK_PORT": "0",
                   "NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": bad}
            with self.subTest(bad=bad), mock.patch.object(srv, "ThreadingHTTPServer", no_listen), \
                    mock.patch("sys.stderr", io.StringIO()):
                try:
                    code = srv.serve(env)
                except Started:
                    self.fail(f"the service started with NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S={bad}")
                self.assertEqual(code, 2)


# ── held: the bind ───────────────────────────────────────────────────────────────

class Bind(unittest.TestCase):
    def test_held_no_spelling_of_any_or_a_public_address_binds(self):
        for bad in ("0", "0.0.0.0", "::", "::ffff:0.0.0.0", "::ffff:8.8.8.8", "100.64.0.1", "8.8.8.8", "", " "):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                srv.internal_bind(bad.strip())


if __name__ == "__main__":
    unittest.main()
