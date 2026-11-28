-- Stage the exact editable source in the same transaction as Film assembly completion.
-- Both tables are private to these functions. The Film identities are checked against
-- Film rows before use, and remain available for independent Editor projects afterward.
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.create_editor_project(uuid,text,jsonb)') is null
     or to_regprocedure('public.film_studio_on_for(uuid)') is null
     or to_regprocedure('public.film_record_assembly(uuid,text,boolean,uuid)') is null then
    raise exception '0257 requires Editor projects and Film assembly with the workspace switch';
  end if;
end $$;

create table if not exists public.film_editor_cuts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  film_id uuid not null,
  segment_id uuid not null unique,
  film_version integer not null check (film_version > 0),
  master_asset_id uuid not null unique,
  vtt_asset_id uuid,
  asset_ids uuid[] not null check (cardinality(asset_ids) between 1 and 256),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and pg_column_size(snapshot) <= 1048576),
  editor_doc jsonb not null check (jsonb_typeof(editor_doc) = 'object' and pg_column_size(editor_doc) <= 262144),
  project_id uuid unique references public.editor_projects (id),
  created_at timestamptz not null default now()
);

create index if not exists film_editor_cuts_org_idx on public.film_editor_cuts (org_id);

create table if not exists public.film_editor_import_requests (
  org_id uuid not null references public.organizations (id) on delete cascade,
  request_id uuid not null,
  snapshot_id uuid not null references public.film_editor_cuts (id) on delete cascade,
  primary key (org_id, request_id)
);

create index if not exists film_editor_import_requests_snapshot_idx on public.film_editor_import_requests (snapshot_id);

alter table public.film_editor_cuts enable row level security;
alter table public.film_editor_import_requests enable row level security;
revoke all on public.film_editor_cuts, public.film_editor_import_requests from public, anon, authenticated, service_role;

comment on table public.film_editor_cuts is 'Immutable successful Film assembly source and its optional independent Editor project. The request and snapshot links survive Editor document saves.';

-- Existing claim RPCs return the complete export row. Old queued exports have
-- no Film authorization even if their document happens to contain the new key.
alter table public.editor_exports add column if not exists film_mix_authorized boolean not null default false;

create or replace function public.editor_film_mix_guard() returns trigger
  language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  doc_ jsonb;
  org uuid;
  project uuid;
  linked boolean;
  mix jsonb;
  sound jsonb;
  fields constant text[] := array['format', 'caption_mode', 'dialogue', 'sound'];
  sound_fields constant text[] := array['stem', 'gain_db', 'attack_s', 'release_s',
      'ambience_duck_db', 'ambience_duck_spans', 'dialogue_duck_db', 'dialogue_duck_spans', 'music_duck_db', 'music_duck_spans'];
begin
  if tg_relid = 'public.editor_projects'::regclass then
    -- Read the final revision. The import links it after create_editor_project,
    -- and a transaction may update a newly created project before this check runs.
    select p.org_id, p.doc into org, doc_ from public.editor_projects p where p.id = new.id;
    if not found then
      return null;
    end if;
    project := new.id;
  else
    org := new.org_id;
    doc_ := new.doc;
    project := new.project_id;
  end if;

  select exists (select 1 from public.film_editor_cuts c where c.project_id = project and c.org_id = org) into linked;
  if linked is distinct from (doc_ ? 'film_mix') then
    raise exception 'invalid_doc' using errcode = 'NS400';
  end if;

  if linked then
    mix := doc_ -> 'film_mix';
    if jsonb_typeof(mix) is distinct from 'object' then
      raise exception 'invalid_doc' using errcode = 'NS400';
    end if;
    if not (mix ?& fields) or mix - fields <> '{}'::jsonb or mix -> 'format' is distinct from '2'::jsonb
       or coalesce(mix ->> 'caption_mode', '') not in ('none', 'burn', 'sidecar', 'both')
       or jsonb_typeof(mix -> 'dialogue') is distinct from 'array' then
      raise exception 'invalid_doc' using errcode = 'NS400';
    end if;
    sound := mix -> 'sound';
    if jsonb_array_length(mix -> 'dialogue') > 180
       or (sound = 'null'::jsonb and mix -> 'dialogue' <> '[]'::jsonb)
       or exists (
         select 1 from jsonb_array_elements(mix -> 'dialogue') r
          where case when jsonb_typeof(r) = 'object' then
            r - array['clip', 'in_s', 'out_s'] <> '{}'::jsonb
            or jsonb_typeof(r -> 'clip') is distinct from 'string'
            or coalesce(r ->> 'clip', '') !~ '^[A-Za-z0-9_-]{1,64}$'
            or jsonb_typeof(r -> 'in_s') is distinct from 'number'
            or jsonb_typeof(r -> 'out_s') is distinct from 'number'
            or r -> 'in_s' < '0'::jsonb or r -> 'out_s' > '14400'::jsonb or r -> 'out_s' <= r -> 'in_s'
          else true end
       ) then
      raise exception 'invalid_doc' using errcode = 'NS400';
    end if;
    if sound <> 'null'::jsonb then
      if jsonb_typeof(sound) is distinct from 'object' then
        raise exception 'invalid_doc' using errcode = 'NS400';
      end if;
      if not (sound ?& sound_fields) or sound - sound_fields <> '{}'::jsonb
         or jsonb_typeof(sound -> 'stem') is distinct from 'array'
         or exists (
           select 1 from (values ('gain_db', -60::numeric, 12::numeric), ('attack_s', 0.05, 2), ('release_s', 0.1, 5),
               ('ambience_duck_db', 0, 40), ('dialogue_duck_db', 0, 40), ('music_duck_db', 0, 40)) r(key, lo, hi)
            where jsonb_typeof(sound -> r.key) is distinct from 'number' or (sound -> r.key) not between to_jsonb(r.lo) and to_jsonb(r.hi)
         ) or exists (
           select 1 from unnest(array['ambience_duck_spans', 'dialogue_duck_spans', 'music_duck_spans']) r(key)
            where jsonb_typeof(sound -> r.key) is distinct from 'array'
         ) then
        raise exception 'invalid_doc' using errcode = 'NS400';
      end if;
      if jsonb_array_length(sound -> 'stem') not between 1 and 180
         or exists (
           select 1 from jsonb_array_elements(sound -> 'stem') s
            where case when jsonb_typeof(s) = 'object' then
               s - array['clip', 'role'] <> '{}'::jsonb or jsonb_typeof(s -> 'clip') is distinct from 'string'
               or coalesce(s ->> 'role', '') not in ('ambience', 'dialogue')
               or coalesce(s ->> 'clip', '') !~ '^[A-Za-z0-9_-]{1,64}$'
            else true end
         ) or exists (
           select 1 from jsonb_each(sound) as env(key, spans)
            where key in ('ambience_duck_spans', 'dialogue_duck_spans', 'music_duck_spans')
              and (jsonb_array_length(spans) > 180 or exists (
                select 1 from jsonb_array_elements(spans) span
                 where case when jsonb_typeof(span) = 'array' then
                   jsonb_array_length(span) <> 2 or jsonb_typeof(span -> 0) is distinct from 'number'
                   or jsonb_typeof(span -> 1) is distinct from 'number' or span -> 0 < '0'::jsonb
                   or span -> 1 > '14400'::jsonb or span -> 1 <= span -> 0
                 else true end
              ))
         ) then
        raise exception 'invalid_doc' using errcode = 'NS400';
      end if;
    end if;
  end if;

  if tg_relid = 'public.editor_exports'::regclass then
    new.film_mix_authorized := linked;
  end if;
  return new;
end
$$;

revoke all on function public.editor_film_mix_guard() from public, anon, authenticated, service_role;

drop trigger if exists editor_projects_film_mix_guard on public.editor_projects;
create constraint trigger editor_projects_film_mix_guard
  after insert or update of doc, org_id on public.editor_projects
  deferrable initially deferred for each row execute function public.editor_film_mix_guard();

drop trigger if exists editor_exports_film_mix_guard on public.editor_exports;
create trigger editor_exports_film_mix_guard
  before insert or update of doc, org_id, project_id, film_mix_authorized on public.editor_exports
  for each row execute function public.editor_film_mix_guard();

create or replace function public.film_editor_media_ready(p_cut public.film_editor_cuts) returns boolean
  language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.media_assets m
     where m.id = p_cut.master_asset_id and m.org_id = p_cut.org_id and m.kind = 'video' and m.source = 'generated'
       and m.deleted_at is null and m.purged_at is null
       and m.provenance @> jsonb_build_object('tool', 'film_assembly', 'film_segment_id', p_cut.segment_id,
             'film_id', p_cut.film_id, 'film_version', p_cut.film_version, 'cut_sha256', p_cut.snapshot -> 'cut_sha256',
             'cut_format', p_cut.snapshot -> 'cut_format', 'mix_format', p_cut.snapshot -> 'mix_format')
       and (m.provenance ->> 'captions_asset_id') is not distinct from p_cut.vtt_asset_id::text
  ) and (p_cut.vtt_asset_id is null or exists (
    select 1 from public.media_assets v
     where v.id = p_cut.vtt_asset_id and v.org_id = p_cut.org_id and v.kind = 'caption' and v.mime = 'text/vtt'
       and v.source = 'generated' and v.deleted_at is null and v.purged_at is null
       and v.provenance @> jsonb_build_object('tool', 'film_assembly', 'role', 'captions',
             'film_segment_id', p_cut.segment_id, 'film_id', p_cut.film_id, 'film_version', p_cut.film_version,
             'cut_sha256', p_cut.snapshot -> 'cut_sha256', 'cut_format', p_cut.snapshot -> 'cut_format',
             'mix_format', p_cut.snapshot -> 'mix_format')
  )) and not exists (
    select 1 from unnest(p_cut.asset_ids) ids(asset_id)
      left join public.media_assets a on a.id = ids.asset_id and a.org_id = p_cut.org_id
        and a.deleted_at is null and a.purged_at is null and a.kind in ('audio', 'video')
     where a.id is null
  ) and not exists (
    select 1 from jsonb_array_elements(p_cut.editor_doc -> 'tracks') t
    cross join lateral jsonb_array_elements(t -> 'clips') c
      join public.media_assets a on a.id = (c ->> 'asset_id')::uuid
     where a.kind is distinct from (case t ->> 'kind' when 'V' then 'video' when 'A' then 'audio' end)
  )
$$;

-- The producer validates the canonical cut with the Film serializer before this call.
-- Here the stored master/VTT provenance and exact chosen, tenant-scoped sources are checked.
create or replace function public.film_record_editor_assembly(p_segment uuid, p_worker text, p_master uuid, p_snapshot jsonb)
  returns jsonb language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  s public.film_segments := public.film_lock_segment(p_segment, p_worker, false);
  cut public.film_editor_cuts;
  film public.films;
  tracks jsonb := p_snapshot #> '{doc,tracks}';
  editor_doc jsonb := p_snapshot -> 'doc';
  sound jsonb := p_snapshot -> 'sound';
  caption_mode text := p_snapshot ->> 'caption_mode';
  cues jsonb := p_snapshot -> 'caption_cues';
  dialogue jsonb;
  ids uuid[];
  vtt uuid;
  completed jsonb;
begin
  select * into cut from public.film_editor_cuts where segment_id = s.id;
  if found then
    if (cut.master_asset_id, cut.snapshot) is distinct from (p_master, p_snapshot) then
      raise exception 'idempotency_conflict' using errcode = 'NS409';
    end if;
    if s.assembly_status = 'completed' and s.assembly_asset_id = p_master
       and s.status in ('settled', 'released') and s.settle_reason = 'completed' then
      return public.film_segment_json(s);
    end if;
    return public.film_record_assembly(p_segment, p_worker, true, p_master);
  end if;

  if s.worker_id is distinct from left(btrim(coalesce(p_worker, '')), 120) then
    raise exception 'lease_lost' using errcode = 'NS409';
  end if;
  if s.status not in ('running', 'draining') or s.assembly_status <> 'running' then
    raise exception 'not_running' using errcode = 'NS409';
  end if;
  select * into film from public.films where id = s.film_id and org_id = s.org_id;

  if p_master is null or film.version is distinct from s.film_version
     or jsonb_typeof(p_snapshot) is distinct from 'object' or pg_column_size(p_snapshot) > 1048576
     or p_snapshot -> 'version' is distinct from '1'::jsonb
     or p_snapshot -> 'cut_format' is distinct from '1'::jsonb
     or p_snapshot -> 'mix_format' is distinct from '2'::jsonb
     or coalesce(p_snapshot ->> 'cut_sha256', '') !~ '^[0-9a-f]{64}$'
     or jsonb_typeof(p_snapshot -> 'duration_s') is distinct from 'number'
     or public.editor_doc_duration(editor_doc) is distinct from
        (case when jsonb_typeof(p_snapshot -> 'duration_s') = 'number' then (p_snapshot ->> 'duration_s')::numeric end)
     or jsonb_typeof(tracks) is distinct from 'array'
     or jsonb_typeof(p_snapshot #> '{plan,scenes}') is distinct from 'array'
     or jsonb_typeof(p_snapshot -> 'dialogue_regions') is distinct from 'array'
     or jsonb_typeof(p_snapshot -> 'asset_ids') is distinct from 'array'
     or jsonb_typeof(cues) is distinct from 'array'
     or coalesce(caption_mode, '') not in ('none', 'burn', 'sidecar', 'both')
     or caption_mode not in ('none', film.captions_mode)
     or p_snapshot #>> '{plan,captions,mode}' is distinct from caption_mode
     or editor_doc ? 'film_mix'
     or coalesce(jsonb_typeof(sound), '') not in ('object', 'null')
     or (jsonb_typeof(sound) = 'object' and jsonb_typeof(sound -> 'stem') is distinct from 'array')
     or not (p_snapshot ? 'vtt_asset_id')
     or (p_snapshot ->> 'vtt_asset_id' is not null
         and p_snapshot ->> 'vtt_asset_id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     or public.editor_doc_problem(s.org_id, editor_doc) is not null then
    raise exception 'snapshot_invalid' using errcode = 'NS400';
  end if;

  vtt := (p_snapshot ->> 'vtt_asset_id')::uuid;
  if (vtt is not null) <> (caption_mode in ('sidecar', 'both'))
     or (caption_mode in ('burn', 'both') and editor_doc #> '{captions,cues}' is distinct from cues)
     or (caption_mode in ('none', 'sidecar') and editor_doc ? 'captions')
     or (caption_mode = 'none') <> (cues = '[]'::jsonb) then
    raise exception 'snapshot_invalid' using errcode = 'NS400';
  end if;

  -- Derive the complete file set from timeline references. The sound stem references
  -- picture clip IDs, so it adds no independent file to this set.
  select array_agg(distinct asset order by asset) into ids
    from (select (x #>> '{}')::uuid as asset from jsonb_path_query(editor_doc, 'lax $.**.asset_id') x) files;
  if ids is null or cardinality(ids) > 256 or p_master = any(ids)
     or (vtt is not null and vtt = any(ids))
     or to_jsonb(ids) is distinct from p_snapshot -> 'asset_ids'
     or exists (select 1 from jsonb_array_elements(p_snapshot #> '{plan,scenes}') sc
                 where jsonb_typeof(sc -> 'shots') is distinct from 'array')
     or exists (select 1 from jsonb_array_elements(p_snapshot -> 'dialogue_regions') r
                 where jsonb_typeof(r -> 'start_s') is distinct from 'number'
                    or jsonb_typeof(r -> 'end_s') is distinct from 'number')
     or exists (
       select 1 from jsonb_array_elements(tracks) t
        where t ->> 'kind' is null or t ->> 'kind' not in ('V', 'A')
          or exists (select 1 from jsonb_array_elements(t -> 'clips') c where not (c ? 'asset_id'))
     ) then
    raise exception 'snapshot_invalid' using errcode = 'NS400';
  end if;

  -- Verify that every picture clip is assigned to a completed take of this exact segment.
  -- Resumed segments carry their own completed rows for parts paid for by a prior segment.
  if exists (
    with shots as (
      select sc ->> 'scene_id' as scene_id, sh.*
        from jsonb_array_elements(p_snapshot #> '{plan,scenes}') sc
        cross join lateral jsonb_to_recordset(sc -> 'shots') sh(timeline_clip_id text, take_id text, asset_id text)
    ), picture as (
      select c ->> 'id' as clip_id, c ->> 'asset_id' as asset_id
        from jsonb_array_elements(tracks) t cross join lateral jsonb_array_elements(t -> 'clips') c
       where t ->> 'kind' = 'V'
    )
    select 1 from picture p full join shots sh on sh.timeline_clip_id = p.clip_id
      left join public.film_takes t on t.id::text = sh.take_id and t.segment_id = s.id and t.org_id = s.org_id
        and t.scene_id::text = sh.scene_id and t.status = 'completed' and t.kind in ('clip', 'extend')
        and t.result_asset_id::text = sh.asset_id
    where p.clip_id is null or t.id is null or sh.asset_id is distinct from p.asset_id
  ) or exists (
    select 1 from jsonb_array_elements(tracks) t cross join lateral jsonb_array_elements(t -> 'clips') c
     where t ->> 'kind' = 'A' and (
       (t ->> 'id' = 'music' and c ->> 'asset_id' = film.music_asset_id::text)
       or (t ->> 'id' = 'narration' and exists (
         select 1 from public.film_takes n where n.segment_id = s.id and n.org_id = s.org_id
           and n.id::text = p_snapshot #>> '{plan,audio,narration,take_id}'
           and n.kind = 'narration' and n.status = 'completed' and n.result_asset_id::text = c ->> 'asset_id'
       ))
    ) is not true
  ) then
    raise exception 'snapshot_invalid' using errcode = 'NS400';
  end if;

  -- Preserve source-relative dialogue windows so the Editor can trim or move a shot
  -- without mistaking the Film's old timeline time for its new source range.
  with picture as (
    select c.* from jsonb_array_elements(tracks) t
    cross join lateral jsonb_to_recordset(t -> 'clips') c(id text, start_s numeric, in_s numeric, out_s numeric)
    where t ->> 'kind' = 'V'
  ), picture_shots as (
    select sc ->> 'scene_id' as scene_id, p.*
      from jsonb_array_elements(p_snapshot #> '{plan,scenes}') sc
      cross join lateral jsonb_array_elements(sc -> 'shots') shot
      join picture p on p.id = shot ->> 'timeline_clip_id'
  ), bounds as (
    select p.id as clip,
      p.in_s + greatest(p.start_s, r.start_s) - p.start_s as in_s,
      p.in_s + least(p.start_s + p.out_s - p.in_s, r.end_s) - p.start_s as out_s
      from picture_shots p join jsonb_to_recordset(p_snapshot -> 'dialogue_regions') r(scene_id text, start_s numeric, end_s numeric)
        on r.scene_id = p.scene_id
  )
  select coalesce(jsonb_agg(to_jsonb(b) order by b.clip, b.in_s), '[]'::jsonb) into dialogue from bounds b where b.out_s > b.in_s;

  if caption_mode = 'sidecar' then
    editor_doc := editor_doc || jsonb_build_object('captions', jsonb_build_object('cues', cues));
  end if;
  editor_doc := editor_doc || jsonb_build_object('film_mix', jsonb_build_object(
      'format', 2, 'sound', sound, 'caption_mode', caption_mode, 'dialogue', dialogue));

  cut.org_id := s.org_id;
  cut.film_id := s.film_id;
  cut.segment_id := s.id;
  cut.film_version := s.film_version;
  cut.master_asset_id := p_master;
  cut.vtt_asset_id := vtt;
  cut.asset_ids := ids;
  cut.snapshot := p_snapshot;
  cut.editor_doc := editor_doc;
  perform 1 from public.media_assets a
   where a.id = any(ids || array[p_master, vtt]) and a.org_id = s.org_id order by a.id for share;
  if public.editor_doc_problem(s.org_id, editor_doc) is not null or not public.film_editor_media_ready(cut) then
    raise exception 'snapshot_invalid' using errcode = 'NS400';
  end if;

  completed := public.film_record_assembly(p_segment, p_worker, true, p_master);
  insert into public.film_editor_cuts (org_id, film_id, segment_id, film_version, master_asset_id, vtt_asset_id, asset_ids, snapshot, editor_doc)
  values (cut.org_id, cut.film_id, cut.segment_id, cut.film_version, cut.master_asset_id, cut.vtt_asset_id, cut.asset_ids, cut.snapshot, cut.editor_doc);
  return completed;
end
$$;

-- The application pins p_org to the server's current workspace and scoped Film route.
-- SQL also verifies actual membership and the Film workspace switch for direct RPC calls.
create or replace function public.film_editor_cut_for(p_org uuid, p_film uuid, p_master uuid)
  returns public.film_editor_cuts language plpgsql stable set search_path = pg_catalog, pg_temp as $$
declare
  source_id uuid;
  cut public.film_editor_cuts;
begin
  if auth.uid() is null or not public.is_org_member(p_org, 'editor') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.films f join public.org_film_settings o on o.org_id = f.org_id
                  where f.id = p_film and f.org_id = p_org and o.film_studio_enabled) then
    raise exception 'film_not_found' using errcode = 'P0002';
  end if;
  select s.id into source_id from public.films f join public.film_segments s on s.film_id = f.id and s.org_id = f.org_id
   where f.id = p_film and f.org_id = p_org and f.status = 'ready' and s.film_version = f.version
     and s.assembly_status = 'completed' and s.assembly_asset_id = p_master
     and s.status in ('settled', 'released') and s.settle_reason = 'completed'
     and not exists (select 1 from public.film_segments newer where newer.film_id = f.id and newer.n > s.n);
  select * into cut from public.film_editor_cuts c
   where c.segment_id = source_id and c.film_id = p_film and c.org_id = p_org and c.master_asset_id = p_master;
  if not found then
    raise exception 'editor_snapshot_missing' using errcode = 'NS409';
  end if;
  return cut;
end
$$;

create or replace function public.get_film_editor_cut(p_org uuid, p_film uuid, p_master uuid)
  returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  cut public.film_editor_cuts := public.film_editor_cut_for(p_org, p_film, p_master);
begin
  if cut.project_id is not null then
    if not exists (select 1 from public.editor_projects p where p.id = cut.project_id and p.org_id = p_org and p.deleted_at is null) then
      raise exception 'editor_project_deleted' using errcode = 'NS409';
    end if;
  elsif not public.film_editor_media_ready(cut) then
    raise exception 'editor_source_unavailable' using errcode = 'NS409';
  end if;
  return jsonb_build_object('snapshot_id', cut.id, 'project_id', cut.project_id, 'doc', cut.editor_doc);
end
$$;

create or replace function public.import_film_editor_cut(p_org uuid, p_film uuid, p_master uuid, p_request uuid)
  returns jsonb language plpgsql volatile security definer set search_path = pg_catalog, pg_temp as $$
declare
  cut public.film_editor_cuts;
  project_id_ uuid;
  request_cut uuid;
  created boolean := false;
begin
  if p_request is null then
    raise exception 'invalid_params' using errcode = 'NS400';
  end if;
  if auth.uid() is null or not public.is_org_member(p_org, 'editor') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Lock the source Film before the snapshot, matching the recording RPC's order.
  perform 1 from public.films where id = p_film and org_id = p_org for share;
  cut := public.film_editor_cut_for(p_org, p_film, p_master);
  select * into cut from public.film_editor_cuts where id = cut.id for update;

  insert into public.film_editor_import_requests (org_id, request_id, snapshot_id)
  values (p_org, p_request, cut.id) on conflict (org_id, request_id) do nothing;
  select r.snapshot_id into request_cut from public.film_editor_import_requests r
   where r.org_id = p_org and r.request_id = p_request;
  if request_cut is distinct from cut.id then
    raise exception 'idempotency_conflict' using errcode = 'NS409';
  end if;

  project_id_ := cut.project_id;
  if project_id_ is not null then
    perform 1 from public.editor_projects p where p.id = project_id_ and p.org_id = p_org and p.deleted_at is null for share;
    if not found then
      raise exception 'editor_project_deleted' using errcode = 'NS409';
    end if;
  else
    -- Serialize against a concurrent soft delete or purge of any original, caption or master.
    perform 1 from public.media_assets a
     where a.id = any(cut.asset_ids || array[cut.master_asset_id, cut.vtt_asset_id]) and a.org_id = p_org
    order by a.id for share;
    if not public.film_editor_media_ready(cut) then
      raise exception 'editor_source_unavailable' using errcode = 'NS409';
    end if;
    select public.create_editor_project(p_org, f.title, cut.editor_doc) into project_id_
      from public.films f where f.id = p_film and f.org_id = p_org;
    update public.film_editor_cuts set project_id = project_id_ where id = cut.id;
    created := true;
  end if;
  return jsonb_build_object('project_id', project_id_, 'created', created);
end
$$;

-- The source and its approved master stay available to an independent Editor
-- project after it is changed and after the Film workspace switch is turned off.
create or replace function public.get_editor_film_source(p_org uuid, p_project uuid)
  returns jsonb language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('snapshot_id', c.id, 'film_id', c.film_id, 'film_version', c.film_version,
                           'master_asset_id', a.id, 'project_rev', p.rev, 'matches_import', p.doc = c.editor_doc)
    from public.editor_projects p join public.film_editor_cuts c on c.project_id = p.id and c.org_id = p.org_id
    left join public.media_assets a on a.id = c.master_asset_id and a.org_id = p.org_id and a.kind = 'video'
         and a.source = 'generated' and a.deleted_at is null and a.purged_at is null
         and a.provenance @> jsonb_build_object('film_segment_id', c.segment_id, 'cut_sha256', c.snapshot -> 'cut_sha256')
   where auth.uid() is not null and public.is_org_member(p_org, 'viewer')
     and p.id = p_project and p.org_id = p_org and p.deleted_at is null
$$;

revoke all on function public.film_editor_media_ready(public.film_editor_cuts) from public, anon, authenticated, service_role;
revoke all on function public.film_editor_cut_for(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.film_record_editor_assembly(uuid, text, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.get_film_editor_cut(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.import_film_editor_cut(uuid, uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.get_editor_film_source(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.film_record_editor_assembly(uuid, text, uuid, jsonb) to service_role;
grant execute on function public.get_film_editor_cut(uuid, uuid, uuid) to authenticated;
grant execute on function public.import_film_editor_cut(uuid, uuid, uuid, uuid) to authenticated;
grant execute on function public.get_editor_film_source(uuid, uuid) to authenticated;
