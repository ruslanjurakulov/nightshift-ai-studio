begin;

-- Quote and send the same source interval. Existing whole-file jobs keep their wire contract.
-- The new worker RPC is separate so a worker from before 0259 cannot submit the original file.
create or replace function public.video_edit_valid_range(r jsonb) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
begin
  if jsonb_typeof(r) is distinct from 'array' then return false; end if;
  return jsonb_array_length(r) = 2
    and jsonb_typeof(r->0) = 'number' and jsonb_typeof(r->1) = 'number'
    and (r->>0) ~ '^[0-9]{1,10}$' and (r->>1) ~ '^[0-9]{1,10}$'
    and (r->1) > (r->0);
end $$;
revoke all on function public.video_edit_valid_range(jsonb) from public, anon, authenticated, service_role;

-- Keep the installed parameter rules, including newer model-specific checks. Only remove
-- the optional range from the validator's local copy after the original request-size guard.
do $$
declare
  body text := pg_get_functiondef('public.creative_params_problem(text,jsonb)'::regprocedure);
  marker text := '  if exists (select 1 from jsonb_object_keys(p_params) j(x) where j.x <> all (known)) then';
begin
  if strpos(body, 'public.video_edit_valid_range') = 0 then
    if strpos(body, marker) = 0 then raise exception 'unrecognized creative parameter validator'; end if;
    execute replace(body, marker, $insert$
  if p_params ? 'source_range_ms' then
    if p_capability <> 'video_edit' or not public.video_edit_valid_range(p_params->'source_range_ms') then
      return 'source_range_ms requires a video edit and increasing integer millisecond boundaries';
    end if;
    p_params := p_params - 'source_range_ms';
  end if;
$insert$ || marker);
  end if;
end $$;

create or replace function public.creative_source_seconds(p_org uuid, p_params jsonb) returns numeric
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not (p_params ? 'source_range_ms') then ceil(a.duration_s)
              when public.video_edit_valid_range(r)
                and (r->>1)::numeric <= a.duration_s * 1000
              then ceil(((r->>1)::numeric - (r->>0)::numeric) / 1000) end
    from public.media_assets a cross join lateral (select p_params->'source_range_ms' as r) s
   where a.id = (p_params->>'source_asset_id')::uuid and a.org_id = p_org
     and a.deleted_at is null and a.purged_at is null and a.duration_s > 0
$$;

-- Retain the current ownership, source-type and claim checks in one shared implementation.
do $$
declare
  body text := pg_get_functiondef('public.creative_job_source(uuid,text)'::regprocedure);
begin
  -- On replay the older worker wrapper already delegates to this saved implementation.
  if to_regprocedure('public.creative_job_source_checked(uuid,text)') is not null then return; end if;
  execute replace(body, 'FUNCTION public.creative_job_source(', 'FUNCTION public.creative_job_source_checked(');
end $$;
revoke all on function public.creative_job_source_checked(uuid,text) from public, anon, authenticated, service_role;

create or replace function public.creative_job_source(p_job uuid, p_worker text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare info jsonb := public.creative_job_source_checked(p_job,p_worker);
begin
  if info->>'ok' = 'true' and exists(select 1 from public.creative_jobs where id=p_job and params ? 'source_range_ms') then
    return jsonb_build_object('ok',false,'problem','this edit requires a segment-aware worker');
  end if;
  return info;
end $$;

create or replace function public.creative_job_segment_source(p_job uuid, p_worker text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  info jsonb := public.creative_job_source_checked(p_job,p_worker);
  j public.creative_jobs;
begin
  if info->>'ok' is distinct from 'true' then return info; end if;
  select * into j from public.creative_jobs where id=p_job;
  if j.capability <> 'video_edit' or not public.video_edit_valid_range(j.params->'source_range_ms')
     or public.creative_source_seconds(j.org_id,j.params) is null then
    return jsonb_build_object('ok',false,'problem','the source interval cannot be used');
  end if;
  return info || jsonb_build_object('source_range_ms', j.params->'source_range_ms');
end $$;
revoke all on function public.creative_job_segment_source(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.creative_job_segment_source(uuid,text) to service_role;

commit;
