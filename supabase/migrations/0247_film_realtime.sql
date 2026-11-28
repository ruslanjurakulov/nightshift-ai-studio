-- Private change hints for Film Studio. The authenticated /live route still reads the project.
-- Apply in one transaction. In a database without Realtime, reapply once its schema is installed.

set local lock_timeout = '5s';

create or replace function public.film_realtime_topic(p_film uuid) returns text
  language sql stable security definer set search_path = public, pg_temp as $$
  select 'film:' || f.id
    from public.films f
    join public.org_film_settings s on s.org_id = f.org_id
   where f.id = p_film and auth.uid() is not null and s.film_studio_enabled
     and public.is_org_member(f.org_id, 'viewer')
     and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null
     and exists (select 1 from pg_catalog.pg_trigger
                  where tgrelid = 'public.films'::regclass and tgname = 'film_realtime_change' and tgenabled = 'O')
$$;

revoke all on function public.film_realtime_topic(uuid) from public, anon, authenticated, service_role;
grant execute on function public.film_realtime_topic(uuid) to authenticated;

create or replace function public.film_realtime_hint() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  film_id_ uuid;
begin
  if tg_relid = 'public.films'::regclass then
    film_id_ := new.id;
  else
    film_id_ := new.film_id;
  end if;
  if exists (select 1 from public.org_film_settings where org_id = new.org_id and film_studio_enabled) then
    perform realtime.send('{}'::jsonb, 'film_changed', 'film:' || film_id_, true);
  end if;
  return null;
exception when others then
  -- Realtime is an optional wakeup. Its failure cannot roll back a worker's saved progress.
  raise warning 'film realtime hint failed (%)', sqlstate;
  return null;
end
$$;

revoke all on function public.film_realtime_hint() from public, anon, authenticated, service_role;

do $$
begin
  if to_regclass('realtime.messages') is null or to_regprocedure('realtime.topic()') is null
     or to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice '0247: Realtime is unavailable; Film Studio continues polling';
    return;
  end if;
  if not (select relrowsecurity from pg_catalog.pg_class where oid = 'realtime.messages'::regclass) then
    raise exception '0247: Realtime messages must have row level security enabled';
  end if;

  -- The Realtime service selects a rolled-back probe row as the joining role with its topic set.
  -- A namespace-scoped restrictive policy also protects against broader policies for other features.
  drop policy if exists film_realtime_read on realtime.messages;
  create policy film_realtime_read on realtime.messages for select to authenticated
    using (realtime.topic() like 'film:%');

  drop policy if exists film_realtime_read_scope on realtime.messages;
  create policy film_realtime_read_scope on realtime.messages as restrictive for select to authenticated
    using (case when topic like 'film:%' or realtime.topic() like 'film:%' then
      topic = realtime.topic() and extension = 'broadcast'
      and case when topic ~ '^film:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.film_realtime_topic(substr(topic, 6)::uuid) = topic else false end
      else true end);

  drop policy if exists film_realtime_anon_read on realtime.messages;
  create policy film_realtime_anon_read on realtime.messages as restrictive for select to anon
    using (not (coalesce(topic like 'film:%', false) or coalesce(realtime.topic() like 'film:%', false)));

  drop policy if exists film_realtime_client_send on realtime.messages;
  create policy film_realtime_client_send on realtime.messages as restrictive for insert to anon, authenticated
    with check (not (coalesce(topic like 'film:%', false) or coalesce(realtime.topic() like 'film:%', false)));

  drop trigger if exists film_realtime_change on public.films;
  create trigger film_realtime_change after update of status, version on public.films for each row
    when ((old.status, old.version) is distinct from (new.status, new.version))
    execute function public.film_realtime_hint();

  drop trigger if exists film_realtime_take_change on public.film_takes;
  create trigger film_realtime_take_change after update of status, result_asset_id, duration_s, error_code, charged_credits
    on public.film_takes for each row
    when ((old.status, old.result_asset_id, old.duration_s, old.error_code, old.charged_credits)
       is distinct from (new.status, new.result_asset_id, new.duration_s, new.error_code, new.charged_credits))
    execute function public.film_realtime_hint();

  drop trigger if exists film_realtime_segment_change on public.film_segments;
  create trigger film_realtime_segment_change after update of status, assembly_status, assembly_asset_id, captured_credits, assembly_charged_credits
    on public.film_segments for each row
    when ((old.status, old.assembly_status, old.assembly_asset_id, old.captured_credits, old.assembly_charged_credits)
       is distinct from (new.status, new.assembly_status, new.assembly_asset_id, new.captured_credits, new.assembly_charged_credits))
    execute function public.film_realtime_hint();
end
$$;
