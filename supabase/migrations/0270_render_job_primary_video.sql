-- 0270_render_job_primary_video.sql — get_job_status names the exact primary video its run made (BR-LIVE-05, P1-09).
--
-- EVIDENCE (docs/security/LEDGER.md BR-LIVE-05): 0189's render_job_video_id matches `videos` on channel + result_slug only and
--   prefers an uploaded row. A slug is per channel and topic (modules/run_slug.py), so a second job of the same topic names the
--   first job's upload, and a run's own Short (same slug, uploaded later) can be named instead of its long video. api_get_job and
--   oauth_get_job return that id, so the MCP tool get_job_status hands a customer a video this job did not make.
--
-- CHANGE (additive; one function body replaced, two columns, one trigger function and its trigger added):
--   render_jobs.result_video_id  the id main.py acknowledged for this run's primary (long) video: the YouTube id of the upload, or
--     the held row's stand-in id `run-<20 hex>` (modules/held_video.held_video_id). Written by the queue worker (service key) in the
--     same update that marks the job succeeded, and only then.
--   render_jobs.result_held_at   for a held id only: the held row's exact held_at. A held id is reused by every run of a topic on
--     the channel, so the time is what names THIS run's hold; a later hold or a promotion of that row makes the link expire (NULL,
--     "not known"), never point at another cut.
--   render_jobs_primary_result_guard()  an insert must leave both empty; they are written once, in the update that takes a running
--     daily job to succeeded, with a result_slug, a non-null worker_id left unchanged, and a consistent (held id <=> held_at) pair.
--     It does NOT prove which worker wrote them: the service key can write any row. Ownership is the worker's own PostgREST filter
--     (tools/queue_worker.py: worker_id = me AND status = running), and a browser has no update grant on render_jobs at all.
--   render_job_video_id(job)  0189's body replaced: the row whose id the worker recorded, in the job's own channel (so never another
--     channel's or organization's video), with the recorded slug, long format, no parent (never the Short); an upload only for an
--     upload id, the exact hold only for a held id. Anything else is NULL. Jobs that recorded only a slug (before this file) read
--     NULL: a slug does not identify a run, and an unknown is not rendered as a guess.
-- NOT CHANGED: api_get_job and oauth_get_job (0189's bodies, which call this helper; api_list_videos does not), what a job, video or
--   key may see,
--   every price, hold and capture, and every publish and privacy rule. Nothing here publishes or changes a video.
--
-- NUMBER. 0270, assigned by Atlas. Needs 0003 (video_format, parent_video_id), 0016 (held_at) and 0189 (result_slug, the helper).
-- ROLLOUT. The Supabase integration applies this file on merge, as one implicit transaction, about a minute before the worker
--   deploy the same merge starts; nothing is applied by hand. A worker ahead of this file finishes its jobs without a
--   video id (tools/queue_worker.py drops the result fields when the update is refused); an older worker after it keeps working
--   and its jobs read NULL.
-- REPLAY. Replays onto itself.
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only):
--   select md5(regexp_replace(prosrc, '\s+', ' ', 'g')) from pg_proc
--    where oid = to_regprocedure('public.render_job_video_id(public.render_jobs)');
--   expected BEFORE 09646e55258e153d277f40e7bf03f1c3 (0189); AFTER a7dacbe13554039513d5cc3eca3e4058 (this file).
-- Undo: docs/sql/rollback_0270_render_job_primary_video.sql (owner-applied). It keeps both columns and their values (a record).

-- Applied by the Supabase integration as one implicit transaction (no begin/commit here): the guard below runs first, and
-- everything after it is idempotent, so a replay changes nothing.
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  if to_regclass('public.render_jobs') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'render_jobs' and column_name = 'result_slug') then
    raise exception '0270 needs render_jobs.result_slug: apply 0189 first';
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'videos'
        and column_name in ('held_at', 'video_format', 'parent_video_id')) <> 3 then
    raise exception '0270 needs videos.held_at, video_format and parent_video_id: apply 0003 and 0016 first';
  end if;
  select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.render_job_video_id(public.render_jobs)');
  if h is null or h <> all (array['09646e55258e153d277f40e7bf03f1c3', 'a7dacbe13554039513d5cc3eca3e4058']) then
    raise exception '0270 found render_job_video_id with a body that is neither 0189''s nor 0270''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.render_jobs_primary_result_guard()');
  if h is not null and h <> 'b69dda1fb7186cbe1cc310d3eb43b36f' then
    raise exception '0270 found render_jobs_primary_result_guard with a body that is not this file''s (md5 %): read the live body first', h;
  end if;
end $$;

alter table public.render_jobs
  add column if not exists result_video_id text,
  add column if not exists result_held_at timestamptz;
comment on column public.render_jobs.result_video_id is
  'The id of the primary video this run acknowledged (an upload, or a held row''s run- id), written once by the queue worker with the succeeded status (0270). NULL: not recorded.';
comment on column public.render_jobs.result_held_at is
  'For a held result_video_id only: the held row''s exact held_at, which names this run''s hold of a reusable held id (0270).';

-- A foreign key cannot hold either lifecycle: an upload's id is acknowledged before its videos row is mirrored, and a held id is
-- re-used (and re-keyed on promotion) per topic. So the write itself is what is guarded: its shape and its moment (the finish of a
-- running daily job), not its author. worker_id = old.worker_id only says the finish does not re-assign the job; which worker may
-- finish it is decided by the worker's PostgREST filter (worker_id = me AND status = running), not here.
create or replace function public.render_jobs_primary_result_guard() returns trigger
  language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.result_video_id, new.result_held_at) is not distinct from (old.result_video_id, old.result_held_at) then
      return new;
    end if;
    if old.result_video_id is null and old.result_held_at is null
       and old.status = 'running' and new.status = 'succeeded'
       and new.worker_id is not null and new.worker_id = old.worker_id
       and new.kind = 'daily' and new.result_slug is not null
       and new.result_video_id ~ '^[A-Za-z0-9_-]{1,128}$'
       and ((new.result_video_id ~ '^run-[0-9a-f]{20}$') = (new.result_held_at is not null)) then
      return new;
    end if;
  elsif new.result_video_id is null and new.result_held_at is null then
    return new;
  end if;
  raise exception 'the primary render result is written once, when a running daily job succeeds' using errcode = '42501';
end
$$;

drop trigger if exists render_jobs_primary_result_guard on public.render_jobs;
create trigger render_jobs_primary_result_guard
  before insert or update of result_video_id, result_held_at on public.render_jobs
  for each row execute function public.render_jobs_primary_result_guard();

-- The video a job made: the exact row the worker recorded, in the job's own channel. NULL when nothing was recorded (a job still
-- running, failed, or finished by a worker older than this file), when the upload is not mirrored yet, or when the held row has
-- since been held again or promoted (it is no longer this run's cut).
create or replace function public.render_job_video_id(j public.render_jobs) returns text
  language sql stable security definer set search_path = public, pg_temp as $$
  select v.video_id from public.videos v
   where j.status = 'succeeded' and j.kind = 'daily' and j.result_video_id is not null
     and v.video_id = j.result_video_id and v.channel_id = j.channel_id and v.slug = j.result_slug
     and v.video_format = 'long' and v.parent_video_id is null
     and ((j.result_held_at is null and v.published_at is not null)
       or (j.result_held_at is not null and v.published_at is null and v.held_at = j.result_held_at))
   limit 1
$$;

revoke all on function public.render_jobs_primary_result_guard() from public, anon, authenticated, service_role;
revoke all on function public.render_job_video_id(public.render_jobs) from public, anon, authenticated, service_role;

-- Verify (every column should read true):
-- select (select md5(regexp_replace(prosrc, '\s+', ' ', 'g')) from pg_proc
--          where oid = 'public.render_job_video_id(public.render_jobs)'::regprocedure) = 'a7dacbe13554039513d5cc3eca3e4058' as exact_video,
--        (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'render_jobs'
--          and column_name in ('result_video_id', 'result_held_at')) = 2 as columns_added,
--        exists (select 1 from pg_trigger where tgname = 'render_jobs_primary_result_guard'
--                  and tgrelid = 'public.render_jobs'::regclass and not tgisinternal) as guard_on,
--        not has_function_privilege('anon', 'public.render_job_video_id(public.render_jobs)', 'EXECUTE') as helper_internal;
