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

ROUND 2 (head f66c1da15, after 19d348cbd). 01..04 held against variants (chunked and dripping-chunked answers, 64 KiB +/- 1,
gzip, short bodies, three concurrent uploads, chunked uploads, cgroup v1/v2/nested/parent-slice/unreadable/missing, timeouts one
hair outside their range, RIFF/ID3-fronted playlists, data URIs and lying WAV headers). The BR-S6V-04 pin above is vacuous (its
port "0" is refused on its own); Round2Held pins the timeout with a valid port. New, red until fixed (expectedFailure):
  * BR-S6V-05b (medium, 05 still open)  two 8 s sung phrases split by one quieter second evade the 10 s longest-run signal.
  * BR-S6V-06 (low)   an upload dripping inside the per-read timeout holds a slot for ever; two of them switch Lyria off.
  * BR-S6V-07 (low)   spoofed X-Music-Check-Id values grow the waiting book without bound and inflate /ready's depth.
  * BR-S6V-08 (low, latent)  vendor-side not_accepted refusals (429/401/403/404/no key) still fail a routed Lyria job over to
    another music model, which has no instrumental check.
  * BR-S6V-09 (info)  parse_signals lets OverflowError out for an integer too big for a float (still refused downstream).
  * BR-S6V-10 (low)   an own cgroup not found under a v2 root mount answers the host's MemAvailable.
Round 2 fixes (Forge, same PR): 06 (one wall-clock deadline per upload, read1 under a shrinking socket timeout), 07 (the waiting
book pruned on insert and capped at 16), 08 (Lyria's ``failover_out = False``: a routed job is never moved off it), 09
(OverflowError is CheckDidNotRun), 10 (an own cgroup not found under a mount without a limit is unknown), 11 (the child's detail
stays in the service's stderr), and caller authentication (NIGHTSHIFT_MUSIC_CHECK_TOKEN on /check and /ready, checked before a
slot, a waiting id or the body). The raw-socket attacks now carry the token (AUTH): they model a peer that has it. 05b stays red
for the burst-measurement PR.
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
from tests.music_check_fakes import TOKEN
from tools import music_check_server as srv

GIB = 1 << 30
#: The security lab installs numpy (tests/security/requirements.txt) so the classes that measure with tools/vocal_activity
#: run there. The product must still import without it, which tests/test_vocal_check.py::ImportTests proves with numpy
#: blocked; the skip only keeps a bare checkout honest.
HAVE_NUMPY = importlib.util.find_spec("numpy") is not None
NEEDS_NUMPY = "measures with tools/vocal_activity, which needs numpy"
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\xff\xfb\x90\x64" + b"\x00" * 4096
LOW = {vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0, vc.UMX_RUN_FIELD: 0}
#: Round 2's fix authenticates every caller (NIGHTSHIFT_MUSIC_CHECK_TOKEN). The raw-socket attacks below carry the header, so
#: they test what a peer WITH the token (a compromised worker) can still do; tests/test_vocal_check.py::AuthTests pins that a
#: peer without it gets 401 before anything is held.
AUTH = b"Authorization: " + vc.auth_header(TOKEN).encode() + b"\r\n"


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
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(checker, token=TOKEN))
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
        client = vc.MusicCheckClient(url, token=TOKEN, timeout_s=2.0)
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
                c.sendall(b"POST /check HTTP/1.1\r\nHost: music-check\r\n" + AUTH + b"Content-Length: %d\r\n\r\n" % declared)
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
        return vc.MusicCheckClient(url, token=TOKEN, timeout_s=3.0, sleep=lambda x: None)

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
        c = vc.MusicCheckClient(url, token=TOKEN, timeout_s=1.5, sleep=lambda x: time.sleep(min(x, 0.1)))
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
        client = vc.MusicCheckClient(f"http://127.0.0.1:{httpd.server_address[1]}", token=TOKEN, timeout_s=60.0,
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
        # Round 2 (BR-S6V-11): the exit status goes to the service's own log; the caller gets the fixed remedy.
        for expected, logged in ((srv.CHECK_FAILED_REMEDY, '"exit": -9'), ("did not finish", "")):
            with mock.patch("sys.stderr", io.StringIO()) as err, self.assertRaises(srv.Refused) as cm:
                checker.check(MP3)
            self.assertEqual(cm.exception.code, "check_failed")
            self.assertIn(expected, cm.exception.remedy)
            self.assertIn(logged, err.getvalue())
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
                                 credits=tv.FakeCredits(), library=tv.fake_library(self.tmp), enforce=True, sleep=lambda s: None, heartbeat_seconds=0)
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
        client = vc.MusicCheckClient(url, token=TOKEN, timeout_s=1.0, sleep=lambda x: time.sleep(min(x, 0.05)))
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

        # Round 2: the port is a valid one (with "0" the port alone stopped the service, so this pin was vacuous), the token is
        # set, and the refusal must name the timeout: nothing else may be what stopped it.
        for bad in ("inf", "nan", "0", "-5"):
            env = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1", "NIGHTSHIFT_MUSIC_CHECK_PORT": "8765",
                   "NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": bad, vc.TOKEN_ENV: TOKEN}
            with self.subTest(bad=bad), mock.patch.object(srv, "ThreadingHTTPServer", no_listen), \
                    mock.patch.object(srv, "preflight", lambda *a, **kw: srv.Installed({})), \
                    mock.patch("sys.stderr", io.StringIO()) as err:
                try:
                    code = srv.serve(env)
                except Started:
                    self.fail(f"the service started with NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S={bad}")
                self.assertEqual(code, 2)
                self.assertIn("NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S", err.getvalue())


# ── held: the bind ───────────────────────────────────────────────────────────────

class Bind(unittest.TestCase):
    def test_held_no_spelling_of_any_or_a_public_address_binds(self):
        for bad in ("0", "0.0.0.0", "::", "::ffff:0.0.0.0", "::ffff:8.8.8.8", "100.64.0.1", "8.8.8.8", "", " "):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                srv.internal_bind(bad.strip())



# ══ Round 2 (head f66c1da15): variants of 01..05, the new code, and odd numbers ═══════════════════════════════════════════════

def _service(checker, *, socket_timeout_s=None):
    """``_http_service`` with the handler built under a shorter socket timeout (the class attribute is read at make_handler)."""
    if socket_timeout_s is None:
        return _http_service(checker)
    with mock.patch.object(srv, "SOCKET_TIMEOUT_S", socket_timeout_s):
        handler = srv.make_handler(checker, token=TOKEN)
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    httpd.daemon_threads = True
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def _drip_upload(port, stop: threading.Event, alive: dict, key, *, every_s=0.4, declared=1 << 20):
    """A slow-loris upload that never stalls long enough for one socket read to time out: one byte every ``every_s``."""
    c = socket.create_connection(("127.0.0.1", port), timeout=5)
    c.sendall(b"POST /check HTTP/1.1\r\nHost: music-check\r\n" + AUTH + b"Content-Length: %d\r\n\r\nID3" % declared)
    alive[key] = True
    try:
        while not stop.is_set():
            time.sleep(every_s)
            c.sendall(b"\x00")
    except OSError:
        alive[key] = False
    finally:
        c.close()


class SlowDripUploads(unittest.TestCase):
    """BR-S6V-06 (low, FIXED in round 2: a deadline of SOCKET_TIMEOUT_S + Content-Length / MIN_UPLOAD_RATE per upload; the drips
    here carry the token, so they model a peer that has it). BR-S6V-02's fix bounds each socket READ (30 s) and the number of uploads (2), not how long an upload
    may take. Two peers that each send one byte every 0.4 s (well inside any per-read timeout) hold both upload slots for as long
    as they like: every real song is answered busy until its client's deadline (check_did_not_run, after Google made it), and
    /ready reports depth 2 so every new Lyria job ends music_check_unavailable. Seen: with the socket timeout at 1 s, both drips
    were still held after 8 s (8x the timeout); ready() refused; measure() ran to its deadline. Fail-closed (no song accepted, the
    person's hold released), unauthenticated, from anywhere on the worker's network, at 2.5 bytes a second.
    Fix: one wall-clock deadline per upload (e.g. SOCKET_TIMEOUT_S plus Content-Length at a floor rate), checked between reads,
    and a shared secret on /check so that only the worker can take a slot at all."""

    def test_br_s6v_06_an_upload_that_drips_inside_the_read_timeout_is_still_cut_off(self):
        checker = srv.Checker(run=lambda p: dict(LOW), memory=lambda: None)
        httpd = _service(checker, socket_timeout_s=1.0)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        stop, alive = threading.Event(), {}
        self.addCleanup(stop.set)
        port = httpd.server_address[1]
        for k in range(srv.MAX_UPLOADS):
            threading.Thread(target=_drip_upload, args=(port, stop, alive, k), daemon=True).start()
        time.sleep(8.0)
        held = [k for k, v in alive.items() if v]
        self.assertLess(len(held), srv.MAX_UPLOADS, f"{len(held)} uploads dripping one byte per 0.4 s still hold every slot "
                                                    "after 8x the socket timeout")


class SpoofedCheckIds(unittest.TestCase):
    """BR-S6V-07 (low, FIXED in round 2: pruned on insert, capped at WAITING_MAX; without the token nothing is noted at all). The X-Music-Check-Id header is the client's word, and every busy answer records its id as
    "waiting" (Checker.note_waiting / end(waiting=True)). ``_waiting`` is pruned only inside depth() (a GET /ready), so a peer
    that sends header-only POSTs with fresh ids grows it without bound between /ready calls, and inflates the depth /ready
    reports to whatever it likes, so ready() refuses every Lyria job. Seen: 50 spoofed busy requests -> depth 53, 51 entries.
    It cannot make ready() under-count (it can only remove its own ids, and the real client's are uuid4).
    Fix: cap the waiting book (drop the oldest beyond a small bound, e.g. 4 * MAX_QUEUE_DEPTH), prune on insert, and accept the
    id only from an authenticated caller (the shared secret of BR-S6V-06)."""

    def test_br_s6v_07_spoofed_ids_cannot_grow_the_waiting_book_without_bound(self):
        gate = threading.Event()

        def run(path):
            gate.wait(20)                      # a real song holds the lock while the spoofer works
            return dict(LOW)

        checker = srv.Checker(run=run, memory=lambda: None)
        httpd = _http_service(checker)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        self.addCleanup(gate.set)
        port = httpd.server_address[1]
        real = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.addCleanup(real.close)
        real.sendall(b"POST /check HTTP/1.1\r\nHost: x\r\n" + AUTH + b"Content-Length: %d\r\n\r\n" % len(MP3) + MP3)
        deadline = time.monotonic() + 5
        while not checker.busy and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(checker.busy)
        for k in range(300):
            c = socket.create_connection(("127.0.0.1", port), timeout=5)
            c.sendall(b"POST /check HTTP/1.1\r\nHost: x\r\n" + AUTH + b"Content-Length: 3\r\n%s: spoof%d\r\n\r\nID3"
                      % (vc.REQUEST_ID_HEADER.encode(), k))
            c.recv(256)
            c.close()
        self.assertLessEqual(len(checker._waiting), 64, f"{len(checker._waiting)} spoofed ids are kept as waiting songs")

    def test_held_spoofed_ids_never_make_ready_report_less_than_is_in_flight(self):
        # A peer can only end ids it sent: the real song in flight stays counted whatever ids are thrown at the service.
        gate = threading.Event()
        checker = srv.Checker(run=lambda p: (gate.wait(20), dict(LOW))[1], memory=lambda: None)
        checker.begin("real-song")
        for k in range(20):
            checker.begin(f"spoof{k}")
            checker.end(f"spoof{k}", waiting=False)
            checker.end("anon-" + "0" * 16, waiting=False)       # ending an id that never began
        self.assertEqual(checker.depth(), 1)
        gate.set()


class RoutedFailover(unittest.TestCase):
    """BR-S6V-08 (low, latent, FIXED in round 2: GoogleLyriaAdapter.failover_out = False, carried on the worker's refusal). Lens M1 made every music-check refusal stay on Lyria (MusicCheckUnavailableError,
    not_accepted False). The VENDOR's own pre-generation refusals still fail a routed Lyria job over: Google 429 (rate_limited),
    401/403 (auth), 404 (not_found) and a worker without GEMINI_API_KEY (not_configured) are not_accepted, so the worker asks
    reroute_creative_job, which moves the job to the next sellable music model, and no other music adapter carries the
    instrumental check (sonilo-music has none). Seen with the worker's FakeQueue: every one of the five called reroute.
    Latent today: sonilo-music is dark (unpriced), so the database has no candidate. The day a second music model is sold, a
    routed instrumental job can come back sung as a success.
    Fix: a routed job whose model carries an output check is never moved to a model that does not (the worker refuses the move
    when the source adapter has a ``ready`` gate the target lacks, or reroute_creative_job filters music candidates by an
    ``instrumental_check`` flag in the registry); or the Lyria adapter marks these refusals not_accepted=False as M1 did."""

    def setUp(self):
        if not HAVE_NUMPY:
            self.skipTest(NEEDS_NUMPY)
        from tests import test_vocal_check as tv

        self.tv = tv
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(self.tmp, ignore_errors=True))

    def run_routed(self, status, body, *, key=True):
        tv = self.tv
        vendor = tv.FakeVendor()
        self.addCleanup(vendor.close)
        env = {"GEMINI_BASE_URL": vendor.base_url + "/v1beta"}
        if key:
            env["GEMINI_API_KEY"] = tv.KEY
        adapter = tv.build_adapter("audio.google_lyria", env=env, session=vendor.session())
        tv.with_check(adapter, tv.FakeMusicCheck())
        ra = tv.ca.RegistryAdapter(tv.reg.load()[tv.LYRIA], adapter, sync_store={})
        q = tv.FakeQueue(tv.music_job(mode="auto"))
        q.reroutes = [{"model": "sonilo-music", "params": {"prompt": "a calm solo piano piece"}}]
        w = tv.cw.CreativeWorker(q, lambda m: ra if m == tv.LYRIA else None, worker_id="w1", out_dir=self.tmp,
                                 credits=tv.FakeCredits(), library=tv.fake_library(self.tmp), enforce=True, sleep=lambda s: None, heartbeat_seconds=0)
        vendor.on("POST", tv.POST, tv.Resp(status, body))
        self.assertTrue(w.run_once())
        return [c for c in q.calls if c[0] == "reroute"]

    def test_br_s6v_08_a_routed_instrumental_job_is_never_moved_to_a_model_without_the_check(self):
        cases = {"rate_limited": (429, {"error": {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "rate"}}, True),
                 "auth": (401, {"error": {"code": 401, "status": "UNAUTHENTICATED", "message": "key"}}, True),
                 "not_found": (404, {"error": {"code": 404, "status": "NOT_FOUND", "message": "model"}}, True),
                 "not_configured": (200, self.tv._answer(), False)}
        moved = {name: self.run_routed(st, body, key=key) for name, (st, body, key) in cases.items()}
        self.assertEqual({k: v for k, v in moved.items() if v}, {}, "these refusals moved a routed Lyria job to another music model")


class OddNumbersRound2(unittest.TestCase):
    """BR-S6V-09 (info, FIXED in round 2). ``parse_signals`` promises CheckDidNotRun for anything that is not three numbers, but an integer too
    large for a float (``1`` followed by 400 zeros is valid JSON and a Python int) raises OverflowError from ``float()``. Nothing
    is accepted: the adapter's ``except Exception`` and the server's handler both turn it into a refusal (pinned below as held).
    Fix: catch OverflowError in ``_share``/``_seconds`` (or test ``isinstance(value, int)`` against the range before float())."""

    BIG = "1" + "0" * 400

    def body(self, umx="0.0", panns="0.0", run="0"):
        return '{"%s": %s, "%s": %s, "%s": %s}' % (vc.UMX_FIELD, umx, vc.PANNS_FIELD, panns, vc.UMX_RUN_FIELD, run)

    def test_br_s6v_09_an_integer_too_big_for_a_float_is_check_did_not_run(self):
        for field in ("umx", "panns", "run"):
            with self.subTest(field), self.assertRaises(vc.CheckDidNotRun):
                vc.parse_signals(json.loads(self.body(**{field: self.BIG})))

    def test_held_an_integer_too_big_for_a_float_never_reaches_a_user(self):
        from modules.capabilities.google_interactions import CheckDidNotRunError, GoogleLyriaAdapter

        raw = self.body(umx=self.BIG).encode()
        s, url = _raw_server(lambda c: c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(raw) + raw))
        self.addCleanup(s.close)
        with self.assertRaises(CheckDidNotRunError):
            GoogleLyriaAdapter._check_audio(vc.MusicCheckClient(url, token=TOKEN, timeout_s=3.0), MP3)
        # And the service never forwards a child line like it: run_child refuses it, check_path answers 500.
        checker = srv.Checker(run=lambda p: srv.run_child(p, timeout_s=30.0, command=lambda q: [
            sys.executable, "-c", f"print({json.dumps(self.body(run=self.BIG))!r})"]), memory=lambda: None)
        with self.assertRaises(Exception) as cm:
            checker.check(MP3)
        self.assertNotIsInstance(cm.exception, AssertionError)

    def test_held_every_odd_answer_shape_is_a_refusal_or_the_exact_numbers(self):
        u, p, r = vc.UMX_FIELD, vc.PANNS_FIELD, vc.UMX_RUN_FIELD
        low = json.dumps(LOW).encode()
        sung = json.dumps({u: 0.9, p: 0.9, r: 60}).encode()

        def fixed(raw, extra=b""):
            return lambda c: c.sendall(b"HTTP/1.1 200 OK\r\n%sContent-Length: %d\r\n\r\n" % (extra, len(raw)) + raw)

        def chunked_drip(c):
            c.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
            for ch in low:
                time.sleep(0.3)
                c.sendall(b"1\r\n%s\r\n" % bytes([ch]))
            c.sendall(b"0\r\n\r\n")

        def pad_to(n, doc=low):
            out = doc[:-1] + b', "p": "' + b"x" * (n - len(doc) - len(', "p": ""')) + b'"}'
            assert len(out) == n
            return out
        refused = {
            "chunked drip past the deadline": chunked_drip,
            "one byte over 64 KiB": fixed(pad_to(vc.MAX_ANSWER_BYTES + 1)),
            "gzip-encoded numbers (read raw, never inflated)": fixed(__import__("gzip").compress(low), b"Content-Encoding: gzip\r\n"),
            "Content-Length longer than the body": lambda c: c.sendall(
                b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % (len(low) + 50) + low),
            "two JSON documents": fixed(low + b"\n" + sung),
            "BOM in front": fixed(b"\xef\xbb\xbf" + low),
            "string run": fixed(json.dumps({u: 0.0, p: 0.0, r: "0"}).encode()),
            "null run": fixed(json.dumps({u: 0.0, p: 0.0, r: None}).encode()),
            "negative run": fixed(json.dumps({u: 0.0, p: 0.0, r: -1}).encode()),
            "run over 600 s": fixed(json.dumps({u: 0.0, p: 0.0, r: 601}).encode()),
            "run NaN": fixed(self.body(run="NaN").encode()),
            "run -Infinity": fixed(self.body(run="-Infinity").encode()),
            "run missing": fixed(json.dumps({u: 0.0, p: 0.0}).encode()),
        }
        for name, h in refused.items():
            s, url = _raw_server(h)
            self.addCleanup(s.close)
            with self.subTest(name), self.assertRaises(vc.CheckDidNotRun):
                vc.MusicCheckClient(url, token=TOKEN, timeout_s=2.0, sleep=lambda x: None).measure(MP3)
        # Read exactly: a chunked answer, and an answer of exactly 64 KiB, are the numbers they carry, nothing else.
        def chunked(c):
            c.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
            for i in range(0, len(sung), 5):
                c.sendall(b"%x\r\n%s\r\n" % (len(sung[i:i + 5]), sung[i:i + 5]))
            c.sendall(b"0\r\n\r\n")

        for name, h in {"chunked": chunked, "exactly 64 KiB": fixed(pad_to(vc.MAX_ANSWER_BYTES, sung))}.items():
            s, url = _raw_server(h)
            self.addCleanup(s.close)
            with self.subTest(name):
                got = vc.MusicCheckClient(url, token=TOKEN, timeout_s=2.0, sleep=lambda x: None).measure(MP3)
                self.assertTrue(vc.refused_as_sung(False, got))

    def test_held_a_run_just_under_ten_seconds_with_nothing_else_is_the_only_acceptance_at_the_edge(self):
        # -0.0 and subnormals are numbers, and they are below every threshold: accepted is correct for them. 9.999 s is under the
        # provisional 10 s (BR-S6V-05 stays open for the burst measurement); 10.0 is refused.
        self.assertEqual(vc.sung_by(vc.parse_signals({vc.UMX_FIELD: -0.0, vc.PANNS_FIELD: 5e-324, vc.UMX_RUN_FIELD: 9.999})), [])
        self.assertTrue(vc.sung_by(vc.parse_signals({vc.UMX_FIELD: 0.0, vc.PANNS_FIELD: 0.0, vc.UMX_RUN_FIELD: 10.0})))


@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class SungBurstRound2(unittest.TestCase):
    """BR-S6V-05 (medium, still OPEN as the ledger says). The longest-run signal needs 10 CONSECUTIVE seconds above -10 dB. A sung
    hook of 16 s whose phrases are split by one quieter second (a breath, a held instrumental beat, a dip to -12 dB) reads as two
    runs of 8 s; its share is 16/180 = 0.089; so it is again caught by PANNs alone, the gap BR-S6V-05 was about. Phrase gaps are
    normal in singing, and the per-second grid puts a gap wherever a breath straddles a second boundary.
    Fix (provisional, like the 10 s itself): count sung seconds in any sliding 20 s window (>= 10 of them refuses), or a run that
    tolerates one or two seconds below the step; confirm with the burst measurement before beta (rule 8).

    KEPT RED ON PURPOSE (Sentinel, round 2): the rule is the owner's approved one, and it is not changed on a synthetic case
    (rule 8: diagnose before fixing). This is the acceptance case for the burst-measurement PR, which must emit the per-second
    ratios plus BOTH candidate signals (the bridged run, and the most sung seconds in any 20 s) and measure N1/N2 with them too,
    so a new signal is set from real negatives as well as real bursts. Tracked in the LEDGER under BR-S6V-05."""

    @unittest.expectedFailure
    def test_br_s6v_05b_a_sixteen_second_hook_split_by_one_quieter_second_is_refused(self):
        from tools import vocal_activity as va

        ratios = [-57.0] * 60 + [-6.0] * 8 + [-12.0] + [-6.0] * 8 + [-57.0] * 103
        summary = va.ratio_summary(ratios, 0)
        self.assertEqual(summary["thresholds"]["-10"]["longest_run_s"], 8)
        signals = vc.signals_from_measurement({"umx_vocal_to_mix": summary, "panns": {"voice_max": 0.09}})
        self.assertTrue(vc.sung_by(signals), "16 s of singing at -6 dB with one breath is accepted as instrumental")


@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class ChunkSeams(unittest.TestCase):
    def test_held_the_crossfade_reconstructs_any_context_free_stem_exactly_at_every_length(self):
        # A sung second can only be hidden in a seam if the two windows DISAGREE about it (a context effect of the model), never
        # by the stitching: with weights that sum to exactly 1 the stitched stem of a context-free separator is the stem.
        import numpy as np
        from modules import vocal_chunks as vch

        rng = np.random.default_rng(7)
        for rate, chunk_s, overlap_s in ((1, 30, 5), (3, 30, 15), (7, 10, 5), (11, 3, 1), (100, 30, 5)):
            size, ov = int(round(chunk_s * rate)), int(round(overlap_s * rate))
            for n in sorted({1, size - 1, size, size + 1, size + ov - 1, size + ov, size + ov + 1, 2 * size - ov - 1,
                             2 * size - ov, 2 * size - ov + 1, 5 * size + 7, *map(int, rng.integers(1, 8 * size, 12))}):
                if n <= 0:
                    continue
                mix = rng.standard_normal((2, n)).astype(np.float32)
                out = vch.chunked_separate(lambda x: x * 0.5, mix, rate, chunk_s, overlap_s)
                with self.subTest(rate=rate, n=n):
                    self.assertLess(float(np.abs(out - 0.5 * mix).max()), 1e-5)

    def test_held_a_window_with_one_nan_or_a_short_stem_fails_the_song(self):
        import numpy as np
        from modules import vocal_chunks as vch

        mix = np.ones((2, 100), dtype=np.float32)
        for name, sep in {"nan in the last window": lambda x: np.where(np.arange(x.shape[1]) == x.shape[1] - 1, np.nan, x),
                          "inf": lambda x: x * np.inf, "one sample short": lambda x: x[:, :-1],
                          "mono stem": lambda x: x[:1]}.items():
            with self.subTest(name), self.assertRaises(vc.CheckDidNotRun):
                vch.chunked_separate(sep, mix, 1, 30, 5)
        for bad in ((30, 0), (30, 16), (30, -1)):
            with self.subTest(overlap=bad), self.assertRaises(ValueError):
                vch.chunked_separate(lambda x: x, mix, 1, *bad)


class Round2Held(unittest.TestCase):
    def test_held_three_concurrent_real_uploads_two_upload_and_the_third_is_told_busy_unread(self):
        gate = threading.Event()
        checker = srv.Checker(run=lambda p: (gate.wait(10), dict(LOW))[1], memory=lambda: None)
        httpd = _http_service(checker)
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        self.addCleanup(gate.set)
        port = httpd.server_address[1]
        body = MP3 + b"\x00" * (1 << 20)
        socks = []
        for _ in range(2):
            c = socket.create_connection(("127.0.0.1", port), timeout=5)
            c.sendall(b"POST /check HTTP/1.1\r\nHost: x\r\n" + AUTH + b"Content-Length: %d\r\n\r\n" % len(body))
            c.sendall(body[: len(body) // 2])               # both mid-upload: both slots taken
            socks.append(c)
        self.addCleanup(lambda: [c.close() for c in socks])
        time.sleep(0.3)
        third = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.addCleanup(third.close)
        third.sendall(b"POST /check HTTP/1.1\r\nHost: x\r\n" + AUTH + b"Content-Length: %d\r\n\r\n" % len(body))
        head = third.recv(4096)
        self.assertIn(b" 503 ", head.split(b"\r\n", 1)[0] + b" ")
        self.assertIn(b'"busy"', head + third.recv(4096) if b'"busy"' not in head else head)

    def test_held_a_chunked_upload_without_content_length_is_refused_unread(self):
        httpd = _http_service(srv.Checker(run=lambda p: dict(LOW), memory=lambda: None))
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        c = socket.create_connection(("127.0.0.1", httpd.server_address[1]), timeout=5)
        self.addCleanup(c.close)
        c.sendall(b"POST /check HTTP/1.1\r\nHost: x\r\n" + AUTH + b"Transfer-Encoding: chunked\r\n\r\n3\r\nID3\r\n0\r\n\r\n")
        self.assertIn(b" 411 ", c.recv(4096))

    def test_held_both_timeouts_refuse_a_value_one_hair_outside_their_range(self):
        for raw in ("29.999", "3600.001", "1e309", "-inf", "nan", "0x20", ""):
            env = {"NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": raw or "x"}
            with self.subTest(service=raw), self.assertRaises(ValueError):
                srv.config_from(env)
        for raw in ("29.999", "3600.001", "1e309", "-inf", "nan", "0x20"):
            with self.subTest(client=raw), self.assertRaises(ValueError):
                vc.timeout_from({vc.TIMEOUT_ENV: raw})
        self.assertEqual(srv.config_from({"NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": "30"})[2], 30.0)
        self.assertEqual(srv.config_from({"NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": "3600"})[2], 3600.0)

    def test_br_s6v_04_pin_a_bad_child_timeout_alone_stops_the_service(self):
        # The original BR-S6V-04 pin sets NIGHTSHIFT_MUSIC_CHECK_PORT=0, which config_from refuses ON ITS OWN ("must be a port
        # number from 1 to 65535"), so that test stays green even with the timeout range check removed. Here the port is valid.
        class Started(Exception):
            pass

        def no_listen(*a, **kw):
            raise Started()

        for bad in ("inf", "nan", "0", "-5", "29.9", "3600.5"):
            env = {"NIGHTSHIFT_MUSIC_CHECK_BIND": "127.0.0.1", "NIGHTSHIFT_MUSIC_CHECK_PORT": "8765",
                   "NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S": bad, vc.TOKEN_ENV: TOKEN}
            with self.subTest(bad=bad), mock.patch.object(srv, "ThreadingHTTPServer", no_listen), \
                    mock.patch.object(srv, "preflight", lambda *a, **kw: srv.Installed({})), \
                    mock.patch("sys.stderr", io.StringIO()) as err:
                try:
                    code = srv.serve(env)
                except Started:
                    self.fail(f"the service started with NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S={bad}")
                self.assertEqual(code, 2)
                self.assertIn("NIGHTSHIFT_MUSIC_CHECK_CHILD_TIMEOUT_S", err.getvalue())


class OwnCgroupRound2(unittest.TestCase):
    """BR-S6V-03 variants: the fix holds for nested v1 and v2 limits, a parent slice, a limit file that cannot be read, and no
    own line. One layout still answers the host's number (BR-S6V-10 below)."""

    setUp, write, free_as_if_in = OwnCgroup.setUp, OwnCgroup.write, OwnCgroup.free_as_if_in

    def free(self, self_cgroup, files):
        for rel, text in files.items():
            self.write(rel, text)
        return self.free_as_if_in(self_cgroup)

    def test_held_layouts_that_limit_this_process_are_refused(self):
        cases = {
            "v2 parent slice limits, own unlimited": ({"s/memory.max": str(2 * GIB), "s/memory.current": str(int(1.8 * GIB)),
                                                      "s/a/memory.max": "max", "s/a/memory.current": "1"}, "0::/s/a\n"),
            "v1 docker parent limits, own unlimited": ({"memory/docker/memory.limit_in_bytes": str(2 * GIB),
                                                        "memory/docker/memory.usage_in_bytes": str(int(1.9 * GIB)),
                                                        "memory/docker/abc/memory.limit_in_bytes": "9223372036854771712",
                                                        "memory/docker/abc/memory.usage_in_bytes": "1"},
                                                       "5:memory:/docker/abc\n0::/\n"),
            "v2 limit but no current": ({"x/memory.max": str(8 * GIB)}, "0::/x\n"),
            "v2 limit not a number": ({"x/memory.max": "lots", "x/memory.current": "1"}, "0::/x\n"),
            "v2 negative limit": ({"x/memory.max": "-5", "x/memory.current": "1"}, "0::/x\n"),
            "v1 line, no memory mount": ({}, "5:memory:/docker/abc\n"),
            "empty /proc/self/cgroup": ({"memory.max": str(8 * GIB)}, ""),
        }
        for name, (files, line) in cases.items():
            shutil.rmtree(self.cg, ignore_errors=True)
            with self.subTest(name):
                free = self.free(line, files)
                self.assertIsNotNone(srv.memory_refusal(lambda: free), f"{name}: answered {free} bytes free")

    def test_br_s6v_10_an_own_cgroup_that_is_not_under_the_mount_is_unknown_not_the_hosts_number(self):
        # BR-S6V-10 (low, FIXED in round 2): /proc/self/cgroup names /docker/abc, no suffix of it exists under the v2 mount, and the mount
        # is a hierarchy root (no memory.max). _levels falls back to the mount, which has no limit file, so "no level limits" and
        # the host's 12 GiB MemAvailable is the answer: the own cgroup was never found, and an unknown read as "enough" (rule 5).
        # Fix: when the own path is not found (only the mount is left, and the path was not "/"), and the mount has no limit file,
        # return None.
        free = self.free("0::/docker/abc\n", {"memory.stat": "anon 1\ninactive_file 0\n"})
        # (The message is built even when the assertion holds, so it must format None too.)
        self.assertIsNone(free, f"answered {(free or 0) / GIB:.1f} GiB free for a cgroup it never found")


@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class HostileContainersRound2(unittest.TestCase):
    def test_held_riff_or_id3_fronted_playlists_data_uris_and_lying_wavs_never_fetch_or_read(self):
        import struct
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

        def wav(tag=1, ch=1, rate=8000, bits=16, data=b"\x00" * 16000, data_size=None, riff_size=None):
            fmt = struct.pack("<HHIIHH", tag, ch, rate, rate * ch * bits // 8, ch * bits // 8, bits)
            body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + b"data" + \
                struct.pack("<I", len(data) if data_size is None else data_size) + data
            return b"RIFF" + struct.pack("<I", len(body) if riff_size is None else riff_size) + body

        hls = f"#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nhttp://127.0.0.1:{port}/hls.ts\n#EXT-X-ENDLIST\n".encode()
        concat = f"ffconcat version 1.0\nfile 'http://127.0.0.1:{port}/c.mp3'\nfile '/etc/passwd'\n".encode()
        refused = {
            "RIFF + hls": b"RIFF\x00\x00\x00\x00WAVE" + hls,
            "RIFF + concat": b"RIFF\x00\x00\x00\x00WAVE" + concat,
            "RIFF + data URI": b"RIFF\x00\x00\x00\x00WAVE" + b"data:audio/mpeg;base64,SUQzBAAAAAAAAA==",
            "ID3 + data URI": b"ID3\x04\x00\x00\x00\x00\x00\x00data:audio/mpeg;base64,SUQzBAAAAAAAAA==",
            "ID3 with a huge tag size + concat": b"ID3\x04\x00\x00\x7f\x7f\x7f\x7f" + concat,
            "MPEG sync + hls": b"\xff\xfb\x90\x64" + hls,
            "WAV whose mp3 payload is a playlist": wav(tag=0x55, data=b"ID3\x04\x00\x00\x00\x00\x00\x00" + hls),
            "WAV with 0 channels": wav(ch=0),
            "WAV at 0 Hz": wav(rate=0),
            "WAV declaring 1 Hz (a million seconds)": wav(rate=1, bits=8, data=b"\x80" * 1000000),
        }
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: shutil.rmtree(tmp, ignore_errors=True))
        p = tmp / "song.bin"
        for name, data in refused.items():
            p.write_bytes(data)
            with self.subTest(name), self.assertRaises(va.MeasurementError):
                va.decode(p, va.UMX_RATE, 2)
        # A WAV that declares 4 GiB of data decodes what is there (1 s), never what it claims.
        p.write_bytes(wav(data_size=0xFFFFFFFF, riff_size=0xFFFFFFFF))
        self.assertEqual(va.decode(p, va.UMX_RATE, 2).shape, (2, va.UMX_RATE))
        self.assertEqual(hits, [])


@unittest.skipUnless(HAVE_NUMPY, NEEDS_NUMPY)
class MoneyRound2(unittest.TestCase):
    setUp, run_job = Money.setUp, Money.run_job

    def answer(self, resp):
        # FakeVendor answers from the FIRST route that matches: each case gets its own.
        with self.vendor._lock:
            self.vendor._routes.clear()
        self.vendor.on("POST", self.tv.POST, resp)

    def test_held_one_failed_call_row_without_usd_for_every_after_completion_refusal_and_none_before(self):
        tv = self.tv
        refusals = {
            "sung (run only)": tv.FakeMusicCheck(vc.Signals(0.0, 0.0, 10)),
            "check did not run": tv.FakeMusicCheck(error=vc.CheckDidNotRun("x")),
            "client bug": tv.FakeMusicCheck(error=OverflowError("int too large to convert to float")),
        }
        for name, check in refusals.items():
            for mode in ("exact", "auto"):
                with self.subTest(name, mode=mode):
                    self.answer(tv.Resp(200, tv._answer()))
                    q = self.run_job(check, mode=mode)
                    self.assertEqual([c[1] for c in q.calls if c[0] == "finish"], [False])
                    self.assertIsNone(q.finished["charge"])
                    self.assertFalse([c for c in q.calls if c[0] == "reroute"])
                    self.assertEqual(len(q.costs), 1)
                    self.assertEqual((q.costs[0].usd, q.costs[0].price_source), (None, tv.cw.FAILED_CALL_PRICE_SOURCE))
        # Google sang in its text block: refused before the audio check, still one row and no USD.
        self.answer(tv.Resp(200, tv._answer("Verse 1: la la la, I sing to you")))
        q = self.run_job(tv.FakeMusicCheck())
        self.assertEqual([c[1] for c in q.calls if c[0] == "finish"], [False])
        self.assertEqual([(u.usd, u.price_source) for u in q.costs], [(None, tv.cw.FAILED_CALL_PRICE_SOURCE)])
        # Refused before submitting (the music check not ready): nothing was sent, so no row.
        self.answer(tv.Resp(200, tv._answer()))
        q = self.run_job(tv.FakeMusicCheck(not_ready="full"))
        self.assertEqual(q.costs, [])


if __name__ == "__main__":
    unittest.main()
