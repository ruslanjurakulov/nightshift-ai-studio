-- rollback_0270_render_job_primary_video.sql — 0189's render_job_video_id back, verbatim; the 0270 write guard off.
-- OWNER-APPLY. KEEPS render_jobs.result_video_id and result_held_at and their values (a record of which run made which video).
-- Refuses (changes nothing) if render_job_video_id is not 0270's body. After it, get_job_status names a video by slug again,
-- which is BR-LIVE-05: a later run of the same topic, or the run's Short, can be named. Roll back only to undo a broken 0270.
begin;
set local lock_timeout = '5s';
do $$
declare
  h text;
begin
  select md5(regexp_replace(p.prosrc, '\s+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.render_job_video_id(public.render_jobs)');
  if h is distinct from 'a7dacbe13554039513d5cc3eca3e4058' then
    raise exception 'rollback 0270: render_job_video_id is not 0270''s body (md5 %)', h;
  end if;
end $$;

drop trigger if exists render_jobs_primary_result_guard on public.render_jobs;
drop function if exists public.render_jobs_primary_result_guard();

-- render_job_video_id: 0189's body, verbatim.
create or replace function public.render_job_video_id(j public.render_jobs) returns text
  language sql stable security definer set search_path = public, pg_temp as $$
  select v.video_id from public.videos v
   where j.result_slug is not null and v.channel_id = j.channel_id and v.slug = j.result_slug
   order by (v.published_at is not null) desc, public.video_listed_at(v.published_at, v.held_at) desc nulls last, v.video_id
   limit 1
$$;
revoke all on function public.render_job_video_id(public.render_jobs) from public, anon, authenticated, service_role;
commit;

-- Verify (should read true):
-- select md5(regexp_replace(prosrc, '\s+', ' ', 'g')) = '09646e55258e153d277f40e7bf03f1c3' from pg_proc
--  where oid = 'public.render_job_video_id(public.render_jobs)'::regprocedure;
