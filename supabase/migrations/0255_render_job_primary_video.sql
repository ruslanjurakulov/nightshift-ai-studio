-- REST and MCP both use render_job_video_id. Slugs are reusable, even for a
-- single channel and a single current video. Historical rows have no reliable
-- job-specific ID, so leave their output unknown.
set local lock_timeout = '5s';

-- Refuse to replace a newer or independently changed implementation.
do $$
declare
  body_hash text;
begin
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into body_hash
    from pg_proc where oid = to_regprocedure('public.render_job_video_id(public.render_jobs)');
  if body_hash is null or body_hash not in ('09646e55258e153d277f40e7bf03f1c3', 'def5da78e18ef67776b82b91d5aff4b7') then
    raise exception '0255 requires the render_job_video_id body from 0189 or 0255';
  end if;
end
$$;

alter table public.render_jobs
  add column if not exists result_video_id text,
  add column if not exists result_held_at timestamptz;

-- A published ID can be acknowledged before the video mirror arrives. Held
-- IDs, by contrast, are reused per topic: the row's timestamp identifies the
-- particular hold. A foreign key cannot represent either lifecycle.
create or replace function public.render_jobs_primary_result_guard() returns trigger
  language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' then
    if (new.result_video_id, new.result_held_at) is not distinct from
       (old.result_video_id, old.result_held_at) then
      return new;
    end if;
    if old.result_video_id is null and old.result_held_at is null
       and old.status = 'running' and new.status = 'succeeded'
       and old.worker_id is not null and new.worker_id = old.worker_id
       and new.kind = 'daily' and new.result_slug is not null
       and new.result_video_id ~ '^[A-Za-z0-9_-]{1,128}$'
       and ((new.result_video_id ~ '^run-[0-9a-f]{20}$') = (new.result_held_at is not null)) then
      return new;
    end if;
  elsif new.result_video_id is null and new.result_held_at is null then
    return new;
  end if;
  raise exception 'the primary render result is written once when its worker finishes the job' using errcode = '42501';
end
$$;

drop trigger if exists render_jobs_primary_result_guard on public.render_jobs;
create trigger render_jobs_primary_result_guard
  before insert or update of result_video_id, result_held_at on public.render_jobs
  for each row execute function public.render_jobs_primary_result_guard();
revoke all on function public.render_jobs_primary_result_guard() from public, anon, authenticated, service_role;

create or replace function public.render_job_video_id(j public.render_jobs) returns text
  language sql stable security definer set search_path = public, pg_temp as $$
  select v.video_id from public.videos v
   where j.status = 'succeeded' and j.kind = 'daily'
     and v.video_id = j.result_video_id and v.channel_id = j.channel_id and v.slug = j.result_slug
     and v.video_format = 'long' and v.parent_video_id is null
     and ((j.result_held_at is null and v.published_at is not null)
       or (j.result_held_at = v.held_at and v.published_at is null))
$$;

revoke all on function public.render_job_video_id(public.render_jobs) from public, anon, authenticated, service_role;
