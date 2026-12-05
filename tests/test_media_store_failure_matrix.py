"""Every MediaStore._rpc failure (401, 403, 429, 5xx, a timeout, a non-JSON body) driven end to end through the REAL
MediaStore into each caller: film assembly, editor export, character swap and the member's media upload
(process_ticket). Plus the chunked PostgREST in() reads at their boundaries.

What would break:
* a refusal (401/403) treated as an outage: retried forever with its code and remedy lost (CLAUDE.md rule 6);
* an outage (429/5xx/timeout/unreadable answer) treated as a decision: a finished or PAID result recorded as a
  terminal failure, or a member's upload rejected because Supabase blinked;
* a refused key that cannot even record the rejection: the member's staged file deleted with nothing recorded;
* the URL (it carries the project ref), the key or a header leaking into an exception or a log line (rule 1);
* a chunked read that answers a partial or a doubled list as if it were the whole one (rule 5).
"""

from __future__ import annotations

import json as jsonlib
import logging
import shutil
import tempfile
import unittest
import uuid
from datetime import timedelta
from pathlib import Path
from unittest import mock

import requests

from modules import character_swap as cs
from modules import editor_export
from modules import film_assembly as fa
from modules import media_library as ml
from modules import model_registry as reg
from modules import postgrest_chunks as pc
from modules.supabase_sync import SupabaseReadError
from tests import test_character_swap_worker as tcs
from tests import test_film_assembly as tfa
from tests.operator_bot_fakes import NOW, make_ops
from tests.test_editor_export_paid_1080p import own
from tests.test_editor_hires_export import Base as ExportBase, FakeStore as ExportStore, doc

PROJECT_REF = "projref9zq"
URL = f"https://{PROJECT_REF}.supabase.co"
KEY = "sb-secret-matrix-KEY-0123456789"
REAL_STORE_GENERATED = ml.store_generated

#: answer -> (class, code). The answer is an HTTP status, or a name for a transport failure / a bad body.
REFUSED = {401: "invalid_service_key", 403: "forbidden"}
UNAVAILABLE = {429: "rate_limited", 500: "server_error", 502: "server_error", 503: "server_error",
               504: "server_error", "timeout": "timeout", "connect_timeout": "timeout", "nonjson": "unreadable_response"}
EVERY = {**REFUSED, **UNAVAILABLE}

#: Nothing of these may reach an exception message or a log line.
LEAKS = (KEY, PROJECT_REF, "supabase.co", "/rest/v1", "Bearer", "apikey")


class _Resp:
    def __init__(self, status, text):
        self.status_code, self.text = status, text

    def json(self):
        return jsonlib.loads(self.text)  # json.JSONDecodeError is a ValueError, as requests' own is


def _raise_or_respond(answer, url, payload, ok_body):
    # Transport failures carry the URL and the key in their text, as requests' do: the store must not pass it on.
    if answer == "timeout":
        raise requests.exceptions.ReadTimeout(f"HTTPSConnectionPool(host='{PROJECT_REF}.supabase.co'): {url} {KEY}")
    if answer == "connect_timeout":
        raise requests.exceptions.ConnectTimeout(f"connect to {url} with Bearer {KEY} timed out")
    if answer == "nonjson":
        return _Resp(200, f"<html>{URL} gateway {KEY}</html>")
    if answer < 300:
        return _Resp(answer, jsonlib.dumps(ok_body))
    # A refusal body that echoes things: none of it may be repeated.
    return _Resp(answer, jsonlib.dumps({"code": "42501", "message": f"permission denied {URL} {KEY}"}))


class Wire:
    """PostgREST for MediaStore._rpc. ``answers`` maps a function name to its answer (default 200)."""

    def __init__(self, answers):
        self.answers, self.sent = dict(answers), []

    def post(self, url, json=None, headers=None, timeout=None):  # noqa: A002 — requests' keyword
        name = url.rsplit("/", 1)[-1]
        self.sent.append((name, dict(json or {})))
        ok = {"id": (json or {}).get("p_asset_id"), "reused": False} if name == "register_asset" else None
        return _raise_or_respond(self.answers.get(name, 200), url, json, ok)

    def patch(self, *a, **k):  # heartbeat
        return _Resp(204, "")


def store(answers) -> ml.MediaStore:
    return ml.MediaStore(URL, KEY, session=Wire(answers))


class NoLeak:
    def assertNoLeak(self, *texts):
        for t in texts:
            for bad in LEAKS:
                self.assertNotIn(bad, str(t), f"{bad!r} leaked")


class _CaptureAll(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


def capture(test):
    h = _CaptureAll()
    root = logging.getLogger()
    old = root.level
    root.addHandler(h)
    root.setLevel(logging.DEBUG)

    def undo():
        root.removeHandler(h)
        root.setLevel(old)
    test.addCleanup(undo)
    return h


# ── the store itself ─────────────────────────────────────────────────────────

class RpcClassifiesEveryFailure(NoLeak, unittest.TestCase):
    def test_each_failure_gets_its_class_code_and_remedy_and_names_nothing_secret(self):
        for answer, code in EVERY.items():
            with self.subTest(answer=answer):
                with self.assertRaises(ml.MediaStoreError) as cm:
                    store({"register_asset": answer}).register(asset_id="a")
                e = cm.exception
                self.assertEqual(e.code, code)
                self.assertEqual(e.remedy, ml._STORE_REMEDIES[code])
                self.assertIn(e.remedy, str(e))
                if answer in REFUSED:
                    self.assertIsInstance(e, ml.MediaStoreRefused)
                    self.assertNotIsInstance(e, ml.StoreUnavailable)
                else:
                    self.assertIsInstance(e, ml.MediaStoreUnavailable)
                    self.assertIsInstance(e, ml.StoreUnavailable)
                # from None: the requests exception (URL, key in its text) is not chained for a traceback to print.
                self.assertIsNone(e.__cause__)
                self.assertTrue(e.__context__ is None or e.__suppress_context__)
                self.assertNoLeak(str(e), repr(e.args))

    def test_401_and_429_name_opposite_remedies(self):
        # Same "it failed" to a naive caller; one is a wrong key (fix it), the other a throttle (wait). Rule 6.
        r401 = ml._http_failure("x", 401)
        r429 = ml._http_failure("x", 429)
        self.assertNotEqual(r401.remedy, r429.remedy)
        self.assertIn("SUPABASE_SERVICE_KEY", r401.remedy)
        self.assertNotIn("SUPABASE_SERVICE_KEY", r429.remedy)

    def test_a_3xx_is_not_read_as_an_answer(self):
        with self.assertRaises(ml.MediaStoreUnavailable) as cm:
            store({"register_asset": 302}).register(asset_id="a")
        self.assertEqual(cm.exception.code, "unreadable_response")


# ── film assembly ────────────────────────────────────────────────────────────

class FilmAssemblyMatrix(NoLeak, tfa.Base):
    def assemble(self, db, media):
        return fa.assemble_segment(db.seg, worker_id="w-1", store=db, media=media, media_root=self.root,
                                   tools=ml.Tools(ffprobe="ffprobe", ffmpeg="ffmpeg"), deps=self.fake_deps(db))

    def test_an_outage_records_nothing_and_leaves_the_segment_running_for_a_reclaim(self):
        for answer in UNAVAILABLE:
            with self.subTest(answer=answer):
                db = self.film().db()
                logs = capture(self)
                with self.assertRaises(fa.DbUnavailable) as cm:
                    self.assemble(db, store({"register_asset": answer}))
                self.assertEqual(db.records(), [])
                self.assertEqual(db.seg["assembly"]["status"], "running")
                self.assertIn(UNAVAILABLE[answer], str(cm.exception))
                self.assertNoLeak(str(cm.exception), *logs.lines)

    def test_a_refusal_is_recorded_as_the_segments_failure_now(self):
        for answer, code in REFUSED.items():
            with self.subTest(answer=answer):
                db = self.film().db()
                logs = capture(self)
                with self.assertRaises(ml.MediaStoreRefused) as cm:
                    self.assemble(db, store({"register_asset": answer}))
                self.assertEqual(cm.exception.code, code)
                self.assertEqual(db.records(), [("record", False, None)])
                self.assertEqual(db.seg["assembly"]["status"], "failed")
                self.assertNoLeak(str(cm.exception), *logs.lines)


# ── editor export ────────────────────────────────────────────────────────────

class EditorExportMatrix(NoLeak, ExportBase):
    def export(self, answer):
        st = ExportStore()
        lib = store({"register_asset": answer})

        def store_file(path, **kw):
            return REAL_STORE_GENERATED(path, **{**kw, "store": lib, "tools": None})

        def render(d, res, out, **kw):
            Path(out).write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 64)
            return out

        def run():
            return editor_export.run_export(
                own(doc(4.0)), store=st, media_root=self.root, worker_id="w1", tools=ml.Tools("ffprobe", "ffmpeg"),
                render=render, store_file=store_file, has_audio=lambda p, m: True, heartbeat_s=0.01)
        return run, st

    def _run(self, answer):
        # The layout check is not what is tested (it refuses a non-POSIX path); the store path is.
        with mock.patch.object(editor_export.timeline_render, "to_render_spec", return_value=None):
            run, st = self.export(answer)
            logs = capture(self)
            try:
                return run(), st, logs, None
            except Exception as e:  # noqa: BLE001
                return None, st, logs, e

    def test_an_outage_leaves_the_render_for_a_reclaim(self):
        for answer in UNAVAILABLE:
            with self.subTest(answer=answer):
                out, st, logs, err = self._run(answer)
                self.assertIsInstance(err, ml.MediaStoreUnavailable)
                self.assertEqual(st.finished, [], "an outage recorded as a terminal store_failed")
                self.assertNoLeak(str(err), *logs.lines)

    def test_a_refusal_fails_the_export_now(self):
        for answer in REFUSED:
            with self.subTest(answer=answer):
                out, st, logs, err = self._run(answer)
                self.assertIsNone(err)
                self.assertEqual(out, "failed")
                self.assertEqual(st.finished, [(None, "store_failed")])
                self.assertNoLeak(*logs.lines)


# ── character swap (a paid vendor result) ────────────────────────────────────

class CharacterSwapMatrix(NoLeak, tcs.Patched):
    def swap(self, answer):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        st = tcs.Store(tcs.claimed())
        adapter = tcs.Adapter(polls=[tcs.done()])
        w = cs.CharacterSwapWorker(st, worker_id="w-1",
                                   library=cs.Library(store=store({"register_asset": answer}), media_root=tmp,
                                                      tools=tcs.Tools()),
                                   scratch=tmp / "s", origin=tcs.ORIGIN, secret=tcs.SECRET, registry=reg.registry(),
                                   build_adapter=lambda key: adapter, sleep=lambda s: None)
        logs = capture(self)
        with mock.patch("modules.media_library.store_generated",
                        lambda path, **kw: REAL_STORE_GENERATED(path, **{**kw, "tools": None})):
            self.assertTrue(w.run_once())
        return [c[0] if c[0] != "fail" else c for c in st.calls], logs

    def test_every_outage_and_a_refused_key_leave_the_paid_result_for_a_reclaim(self):
        for answer in EVERY:
            with self.subTest(answer=answer):
                calls, logs = self.swap(answer)
                self.assertNotIn(("fail", "store_failed"), calls)
                self.assertNotIn("finish", calls)
                self.assertNoLeak(*logs.lines)

    def test_a_refused_key_names_its_remedy_in_the_log(self):
        for answer, code in REFUSED.items():
            with self.subTest(answer=answer):
                _calls, logs = self.swap(answer)
                said = "\n".join(logs.lines)
                self.assertIn(code, said)
                self.assertIn(ml._STORE_REMEDIES[code], said)


# ── the member's media upload (process_ticket) ───────────────────────────────

class UploadMatrix(NoLeak, unittest.TestCase):
    def ticket(self, answers):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp, True)
        staging, media = tmp / "s", tmp / "m"
        staging.mkdir()
        media.mkdir()
        tid = str(uuid.uuid4())
        data = "WEBVTT\n\n00:00.000 --> 00:01.000\nпривет, salom 🎬\n".encode()
        ml.staged_path(staging, tid).write_bytes(data)
        t = {"id": tid, "declared_mime": "text/vtt", "original_name": "ü.vtt", "declared_bytes": len(data)}
        s = store(answers)
        logs = capture(self)
        out = ml.process_ticket(t, store=s, staging_root=staging, media_root=media, worker_id="w",
                                tools=ml.Tools("ffprobe", "ffmpeg"))
        self.assertEqual([p for p in media.rglob("*") if p.is_file()], [], "no orphaned files")
        rejects = [p for n, p in s.http().sent if n == "reject_media_upload"]
        return out, ml.staged_path(staging, tid).exists(), rejects, logs

    def test_an_outage_is_a_retry_that_keeps_the_upload_and_records_nothing(self):
        for answer in UNAVAILABLE:
            with self.subTest(answer=answer):
                out, staged, rejects, logs = self.ticket({"register_asset": answer})
                self.assertEqual(out, "retry")
                self.assertTrue(staged)
                self.assertEqual(rejects, [])
                self.assertNoLeak(*logs.lines)

    def test_a_refusal_is_rejected_once_with_the_code_and_remedy(self):
        for answer, code in REFUSED.items():
            with self.subTest(answer=answer):
                out, staged, rejects, logs = self.ticket({"register_asset": answer, "reject_media_upload": 200})
                self.assertEqual(out, "rejected")
                self.assertFalse(staged)
                self.assertEqual(len(rejects), 1)
                self.assertEqual(rejects[0]["p_reason"], "worker_error")
                self.assertEqual(rejects[0]["p_error"], f"{code}: {ml._STORE_REMEDIES[code]}")
                self.assertNoLeak(rejects[0]["p_error"], *logs.lines)

    def test_a_refused_key_that_also_refuses_the_rejection_keeps_the_upload(self):
        for answer in REFUSED:
            for reject_answer in (*REFUSED, 503, "timeout"):
                with self.subTest(answer=answer, reject=reject_answer):
                    out, staged, rejects, logs = self.ticket({"register_asset": answer,
                                                              "reject_media_upload": reject_answer})
                    self.assertEqual(out, "refused")
                    self.assertTrue(staged, "the member's file was deleted with nothing recorded")
                    self.assertEqual(len(rejects), 1)
                    self.assertNoLeak(*logs.lines)


# ── chunked in() reads ───────────────────────────────────────────────────────

class _InSync:
    """select_strict that honours ``in.()`` on one column the way PostgREST does: a row matches once however many
    times its id is listed. ``fail_on`` is the 1-based number of the read that fails."""

    enabled = True

    def __init__(self, rows, column, fail_on=None):
        self.rows, self.column, self.fail_on, self.reads = rows, column, fail_on, []

    def select_strict(self, table, params=None):
        self.reads.append(dict(params or {}))
        if self.fail_on == len(self.reads):
            raise SupabaseReadError(table, 500, "")
        flt = params[self.column]
        allowed = set(flt[4:-1].split(","))
        out = [dict(r) for r in self.rows if r[self.column] in allowed]
        order = params.get("order", "")
        if order:
            col, _, d = order.partition(".")
            out.sort(key=lambda r: r[col], reverse=d.startswith("desc"))
        limit = int(params.get("limit") or 0)
        return out[:limit] if limit else out


def _ids(n):
    return [f"ch-{i:04d}" for i in range(n)]


class ChunkedReads(unittest.TestCase):
    def read(self, ids, rows, fail_on=None, limit="1000"):
        ops, _ = make_ops({})
        sync = _InSync(rows, "channel_id", fail_on)
        ops.sync = sync
        sec = ops._read_in("storyboards", {"select": "id,channel_id,created_at", "order": "created_at.desc",
                                          "limit": limit}, "channel_id", ids)
        return sec, sync.reads

    def rows_for(self, ids):
        return [{"id": f"sb-{c}", "channel_id": c, "created_at": f"2026-10-{1 + i % 28:02d}T00:00:{i % 60:02d}Z"}
                for i, c in enumerate(ids)]

    def test_boundaries_send_ceil_n_over_chunk_reads_and_return_every_row_once(self):
        size = pc.CHUNK_SIZE
        for n, reads in ((0, 0), (1, 1), (size, 1), (size + 1, 2)):
            with self.subTest(n=n):
                ids = _ids(n)
                sec, sent = self.read(ids, self.rows_for(ids))
                self.assertTrue(sec.ok)
                self.assertEqual(len(sent), reads)
                self.assertEqual(sorted(r["channel_id"] for r in sec.data), ids)
                for p in sent:
                    self.assertLessEqual(len(p["channel_id"][4:-1].split(",")), size)
                stamps = [r["created_at"] for r in sec.data]
                self.assertEqual(stamps, sorted(stamps, reverse=True), "merged chunks lost the order")

    def test_the_limit_still_applies_to_the_merged_answer_and_says_it_was_cut(self):
        ids = _ids(pc.CHUNK_SIZE + 1)
        sec, _ = self.read(ids, self.rows_for(ids), limit="10")
        self.assertEqual(len(sec.data), 10)
        self.assertEqual(sec.cap, 10)

    def test_a_duplicate_id_inside_one_chunk_reads_its_rows_once(self):
        ids = _ids(3) + ["ch-0000"]
        sec, sent = self.read(ids, self.rows_for(_ids(3)))
        self.assertEqual(len(sent), 1)
        self.assertEqual(len(sec.data), 3)

    def test_one_failing_chunk_fails_the_whole_read(self):
        ids = _ids(pc.CHUNK_SIZE * 2 + 1)
        for fail_on in (1, 2, 3):
            with self.subTest(fail_on=fail_on):
                sec, sent = self.read(ids, self.rows_for(ids), fail_on=fail_on)
                self.assertFalse(sec.ok, "a partial list answered as the whole one")
                self.assertFalse(sec.data)

    def test_select_in_propagates_a_failing_chunk_and_update_in_still_tries_every_chunk(self):
        ids = _ids(pc.CHUNK_SIZE + 1)
        calls = []

        def read(flt):
            calls.append(flt)
            if len(calls) == 2:
                raise RuntimeError("chunk 2 down")
            return [flt]

        with self.assertRaises(RuntimeError):
            pc.select_in(ids, read)
        seen = []
        self.assertFalse(pc.update_in(ids, lambda f: seen.append(f) or len(seen) != 1))
        self.assertEqual(len(seen), 2)

    def test_film_spend_reads_keep_every_row_past_the_limit(self):
        # _in_chunks (cut=False): a sum over the rows must not lose rows a chunk already returned.
        ops, _ = make_ops({})
        ids = _ids(pc.CHUNK_SIZE + 1)
        rows = [{"channel_id": c, "created_at": "2026-10-01T00:00:00Z"} for c in ids]
        ops.sync = _InSync(rows, "channel_id")
        with mock.patch.object(type(ops), "FILM_SPEND_ROWS_LIMIT", 60):
            sec = ops._in_chunks("film_takes", "channel_id", "channel_id", ids + [ids[0]])
        self.assertTrue(sec.ok)
        # 101 distinct ids (the duplicate dropped): chunk 1 is cut at its own limit (60 of 100), chunk 2 adds its 1,
        # and the merged answer is NOT cut again to 60.
        self.assertEqual(len(sec.data), 61)
        self.assertTrue(sec.cap)

    def test_run_events_through_the_public_reader_at_chunk_size_plus_one(self):
        from modules.operator_bot import sources
        ids = _ids(pc.CHUNK_SIZE + 1)
        rows = [{"event": sources.RUN_EVENTS[0], "channel_id": c, "ts": f"2026-10-14T0{i % 10}:00:00Z"}
                for i, c in enumerate(ids)]
        ops, _ = make_ops({})
        ops.sync = _InSync(rows, "channel_id")
        sec = ops.run_events(NOW - timedelta(days=1), ids)
        self.assertTrue(sec.ok)
        self.assertEqual(len(ops.sync.reads), 2)
        self.assertEqual(sorted(r["channel_id"] for r in sec.data), ids)


if __name__ == "__main__":
    unittest.main()
