-- Disable Film handoff while retaining existing Editor work and its source snapshots.
-- Reapplying 0257 restores the same links and request keys.
begin;
set local lock_timeout = '5s';
drop function if exists public.get_editor_film_source(uuid, uuid);
drop function if exists public.import_film_editor_cut(uuid, uuid, uuid, uuid);
drop function if exists public.get_film_editor_cut(uuid, uuid, uuid);
drop function if exists public.film_editor_cut_for(uuid, uuid, uuid);
drop function if exists public.film_record_editor_assembly(uuid, text, uuid, jsonb);
drop function if exists public.film_editor_media_ready(public.film_editor_cuts);
commit;
