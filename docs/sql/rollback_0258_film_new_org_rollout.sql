-- Stop automatic Film provisioning. Keep all existing workspace decisions and audit events.
begin;
set local lock_timeout = '5s';
drop trigger if exists organizations_provision_film_studio on public.organizations;
drop function if exists public.provision_org_film_studio();
drop function if exists public.set_film_studio_new_orgs_enabled(boolean);
alter table public.film_studio_settings drop column if exists new_orgs_enabled;
commit;
