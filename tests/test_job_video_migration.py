"""Migration 0189 (get_job_status names the video; list_videos newest first), pinned as text.

What would break: a replaced body drifting from 0042's / 0111's (a job or video answer silently changed), the job answer guessing a
video when nothing was recorded, the slug written by anyone but the worker, the worker recording a slug for a failed run, or a
rollback that does not put the earlier bodies back verbatim. The lab (tests/security/test_sec_job_video_0189.py) runs the file.
"""

from __future__ import annotations

import difflib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
M = (MIG / "0189_job_video_and_list_order.sql").read_text(encoding="utf-8")
RB = (ROOT / "docs" / "sql" / "rollback_0189_job_video_and_list_order.sql").read_text(encoding="utf-8")
BUILT_ON = {"api_list_videos": "0042_web_api_hardening.sql", "api_get_job": "0111_video_safety.sql",
            "oauth_get_job": "0111_video_safety.sql"}


def definition(text: str, name: str) -> str:
    m = re.search(rf"^create or replace function public\.{re.escape(name)}\(.*?^\$\$;$", text, re.S | re.M)
    assert m, name
    return m.group(0)


def latest(name: str) -> tuple[str, str]:
    out = None
    for p in sorted(MIG.glob("*.sql")):
        if p.name[:4] >= "0189":
            continue
        t = p.read_text(encoding="utf-8")
        if re.search(rf"create or replace function public\.{re.escape(name)}\(", t):
            out = (p.name, definition(t, name))
    assert out
    return out


class Migration0189(unittest.TestCase):
    def test_built_on_the_latest_bodies(self):
        for name, src in BUILT_ON.items():
            self.assertEqual(latest(name)[0], src, name)

    def test_the_job_answers_only_add_video_id(self):
        for name in ("api_get_job", "oauth_get_job"):
            old, new = latest(name)[1].splitlines(), definition(M, name).splitlines()
            ops = [o for o in difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes() if o[0] != "equal"]
            self.assertEqual([o[0] for o in ops], ["insert"], name)
            self.assertIn("'video_id', public.render_job_video_id(j),", "\n".join(new[ops[0][3]:ops[0][4]]))

    def test_no_slug_means_no_video(self):
        body = definition(M, "render_job_video_id")
        self.assertIn("j.result_slug is not null and v.channel_id = j.channel_id and v.slug = j.result_slug", body)

    def test_only_the_worker_writes_the_slug_and_only_once(self):
        guard = definition(M, "render_jobs_result_slug_guard")
        self.assertIn("tg_op = 'INSERT' and new.result_slug is not null", guard)
        self.assertIn("old.result_slug is not null and new.result_slug is distinct from old.result_slug", guard)

    def test_the_rollback_puts_the_earlier_bodies_back_verbatim(self):
        for name in BUILT_ON:
            self.assertEqual(definition(RB, name), latest(name)[1], name)


M270 = (MIG / "0270_render_job_primary_video.sql").read_text(encoding="utf-8")
RB270 = (ROOT / "docs" / "sql" / "rollback_0270_render_job_primary_video.sql").read_text(encoding="utf-8")


def body_md5(text: str, name: str) -> str:
    """The drift guards' own fingerprint: md5 of prosrc (the text between the dollar quotes) with whitespace runs collapsed."""
    import hashlib  # noqa: PLC0415
    d = definition(text, name)
    src = d[d.index("$$") + 2:d.rindex("$$")]
    return hashlib.md5(re.sub(r"\s+", " ", src).encode("utf-8")).hexdigest()


class Migration0270(unittest.TestCase):
    """What would break: a drift guard that no longer matches the body it guards (the file refuses its own replay, or accepts a
    hand-edited live body), a rollback that does not give 0189's reader back, or a reader that answers a guess again."""

    def test_the_drift_guards_name_0189s_body_and_this_files_own(self):
        before, after = body_md5(M, "render_job_video_id"), body_md5(M270, "render_job_video_id")
        self.assertNotEqual(before, after)
        self.assertIn(f"array['{before}', '{after}']", M270)
        self.assertIn(f"h <> '{body_md5(M270, 'render_jobs_primary_result_guard')}'", M270)
        self.assertIn(f"= '{after}' as exact_video", M270)  # the Verify block checks the same body
        self.assertIn(f"is distinct from '{after}'", RB270)

    def test_the_rollback_gives_0189s_reader_back_verbatim(self):
        self.assertEqual(definition(RB270, "render_job_video_id"), definition(M, "render_job_video_id"))
        self.assertIn("drop trigger if exists render_jobs_primary_result_guard", RB270)
        self.assertNotIn("drop column", RB270.lower())

    def test_the_reader_answers_only_the_recorded_row_of_the_jobs_own_channel(self):
        reader = definition(M270, "render_job_video_id")
        for clause in ("v.video_id = j.result_video_id", "v.channel_id = j.channel_id", "v.slug = j.result_slug",
                       "v.video_format = 'long'", "v.parent_video_id is null", "j.status = 'succeeded'",
                       "v.held_at = j.result_held_at"):
            self.assertIn(clause, reader)
        self.assertNotIn("order by", reader)  # no ranking: one exact row or NULL, never the "best" of several

    def test_it_ends_with_a_verify_block(self):
        self.assertIn("-- Verify (every column should read true):", M270.split("revoke all on function", 1)[1])


if __name__ == "__main__":
    unittest.main()
