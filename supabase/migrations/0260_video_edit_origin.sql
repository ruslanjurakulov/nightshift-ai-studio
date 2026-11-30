begin;

-- Keep the address in the same job parameters as the source interval, including on replay.
-- Older cuts have no recorded project. They can still be opened as separate media.
do $$
declare
  body text := pg_get_functiondef('public.creative_params_problem(text,jsonb)'::regprocedure);
  marker text := '  if p_params ? ''source_range_ms'' then';
begin
  if strpos(body, 'editor_cut') = 0 then
    if strpos(body, marker) = 0 then raise exception 'missing segment validation from 0259'; end if;
    execute replace(body, marker, $insert$  if p_params ? 'editor_cut' then
    if not (p_params ? 'source_range_ms') or jsonb_typeof(p_params->'editor_cut') <> 'string'
       or (p_params->>'editor_cut') !~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}:[A-Za-z0-9_-]{1,64}$' then
      return 'editor_cut requires a saved project and clip for a segment edit';
    end if;
    p_params := p_params - 'editor_cut';
  end if;
$insert$ || marker);
  end if;
end $$;

-- Called by quote and create before the credit hold. Validate the saved document the user sent.
-- Do not leak whether a missing clip, another workspace's project, or an archived project exists.
create or replace function public.creative_source_seconds(p_org uuid, p_params jsonb) returns numeric
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  r jsonb := p_params->'source_range_ms';
  origin text := p_params->>'editor_cut';
begin
  if origin is not null and not exists (
    select 1 from public.editor_projects p
    cross join lateral jsonb_array_elements(p.doc->'tracks') track
    cross join lateral jsonb_array_elements(track->'clips') clip
    where p.id = split_part(origin, ':', 1)::uuid and p.org_id = p_org and p.deleted_at is null
      and track->>'kind' = 'V' and clip->>'id' = split_part(origin, ':', 2)
      and clip->>'asset_id' = p_params->>'source_asset_id'
      and clip->'in_s' = to_jsonb((r->>0)::numeric / 1000)
      and clip->'out_s' = to_jsonb((r->>1)::numeric / 1000)
  ) then
    perform public.creative_refuse('source_unavailable', 'Reopen the saved timeline clip to review its current source and trim.');
  end if;
  return (
    select case when not (p_params ? 'source_range_ms') then ceil(a.duration_s)
                when public.video_edit_valid_range(r) and (r->>1)::numeric <= a.duration_s * 1000
                then ceil(((r->>1)::numeric - (r->>0)::numeric) / 1000) end
    from public.media_assets a where a.id = (p_params->>'source_asset_id')::uuid and a.org_id = p_org
      and a.deleted_at is null and a.purged_at is null and a.duration_s > 0
  );
end $$;

-- After acceptance the worker executes the immutable source interval. Editing or deleting the
-- project in the meantime affects where the result can be used, not what was already approved.
do $$
declare
  body text := pg_get_functiondef('public.creative_job_segment_source(uuid,text)'::regprocedure);
  marker text := 'public.creative_source_seconds(j.org_id,j.params)';
begin
  if strpos(body, marker) > 0 then
    execute replace(body, marker, 'public.creative_source_seconds(j.org_id,j.params - ''editor_cut'')');
  elsif strpos(body, 'j.params - ''editor_cut''') = 0 then
    raise exception 'missing segment worker from 0259';
  end if;
end $$;

commit;
