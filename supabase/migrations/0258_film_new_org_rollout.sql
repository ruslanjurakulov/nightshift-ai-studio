-- Apply after 0198 in one transaction. The SQL Editor can opt future workspaces in.
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.film_studio_on_for(uuid)') is null then
    raise exception '0258 requires 0198 Film Studio workspace settings';
  end if;
end
$$;

alter table public.film_studio_settings add column if not exists new_orgs_enabled boolean not null default false;
comment on column public.film_studio_settings.new_orgs_enabled is
  'Default for newly created workspaces. Existing workspace settings and the global Film generation switch are independent.';

-- Provision in the organization's own transaction, including trusted inserts
-- outside the signup RPC. A more specific settings row always takes precedence.
create or replace function public.provision_org_film_studio() returns trigger
  language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  insert into public.org_film_settings (org_id, film_studio_enabled)
    select new.id, true from public.film_studio_settings s where s.id and s.new_orgs_enabled
    on conflict (org_id) do nothing;
  return new;
end
$$;

revoke all on function public.provision_org_film_studio() from public, anon, authenticated, service_role;
drop trigger if exists organizations_provision_film_studio on public.organizations;
create trigger organizations_provision_film_studio after insert on public.organizations
  for each row execute function public.provision_org_film_studio();

-- SQL Editor only. Record a change separately from the global execution switch.
create or replace function public.set_film_studio_new_orgs_enabled(p_enabled boolean) returns jsonb
  language plpgsql volatile security invoker set search_path = pg_catalog, pg_temp as $$
declare
  was boolean;
begin
  if p_enabled is null then
    raise exception 'set_film_studio_new_orgs_enabled takes true or false' using errcode = '22023';
  end if;
  insert into public.film_studio_settings (id) values (true) on conflict (id) do nothing;
  select s.new_orgs_enabled into was from public.film_studio_settings s where s.id for update;
  if was is distinct from p_enabled then
    update public.film_studio_settings set new_orgs_enabled = p_enabled where id;
    perform public.security_event_log('film_studio.new_orgs_enabled', 'notice', 'new_organizations',
      jsonb_build_object('from', was, 'to', p_enabled, 'via', 'sql_editor'));
  end if;
  return jsonb_build_object('ok', true, 'enabled', p_enabled, 'changed', was is distinct from p_enabled);
end
$$;

revoke all on function public.set_film_studio_new_orgs_enabled(boolean) from public, anon, authenticated, service_role;
