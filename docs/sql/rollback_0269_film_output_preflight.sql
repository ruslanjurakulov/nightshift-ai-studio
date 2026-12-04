-- rollback_0269_film_output_preflight.sql — owner-applied, as one transaction. Puts 0239's film_price and 0166's save_film back
-- byte for byte: the assembly line prices again without asking whether the renderer can make the film's master format and length,
-- and a paused film is again not editable at all. Quotes, holds, segments and saved resolutions are not touched. Run it before
-- rolling back or replaying 0239 or 0166 (whose own guards refuse 0269's bodies).
-- Idempotent: a body already back at 0239's / 0166's is left alone; a body that is neither that nor 0269's is refused, naming the md5.
set local lock_timeout = '5s';

do $film_output_rollback$
declare
  r record;
  h text;
  body text;
begin
  for r in
    select * from (values
      ('public.film_price(public.films)', '02016cc4a695a54c5693a5066247269b', 'a7c7cf5335bd350b872b6dfec3868a1e',
       $before$  if rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$before$,
       $after$  -- 0269: match modules/film_timeline.py (FRAMES, DEFAULT_RESOLUTION, MAX_FILM_S).
  if f.aspect not in ('16:9', '9:16', '1:1') or coalesce(nullif(f.resolution, ''), '1080p') not in ('720p', '768p', '1080p') then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'film_output_format',
      'detail', 'film assembly supports 16:9, 9:16 or 1:1 at 720p, 768p or 1080p; choose a supported output resolution');
  elsif seconds > 600 and f.status = 'paused' then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'film_too_long_to_finish',
      'detail', format('the scenes add up to %s seconds, more than the 600 a film can be made at, and a paused film''s scenes cannot change; archive it (the takes already made stay in the library)', seconds));
  elsif seconds > 600 then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'film_too_long',
      'detail', format('the scenes add up to %s seconds; shorten them to at most 600 seconds in total', seconds));
  elsif rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$after$),
      ('public.save_film(uuid, integer, jsonb)', 'f13523910eb7c9084052ba5fdcc899a6', 'ca498dd76517514097b05c6dca758a35',
       $before$  if not public.film_is_editable(f.status) then
    perform public.creative_refuse('film_not_editable', format('a %s film cannot be edited', f.status), 'NS409');$before$,
       $after$  -- 0269: a paused film may change its output resolution and nothing else (the cut's frame; no made take changes).
  if not public.film_is_editable(f.status)
     and not (f.status = 'paused' and jsonb_typeof(p_patch) = 'object'
              and (select array_agg(k) from jsonb_object_keys(p_patch) k) = array['resolution']) then
    perform public.creative_refuse('film_not_editable', format('a %s film cannot be edited', f.status), 'NS409');$after$)
    ) v(sig, was, now_, before_patch, after_patch)
  loop
    select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = to_regprocedure(r.sig);
    continue when h = r.was;
    if h is distinct from r.now_ then
      raise exception 'rollback 0269 found a % that is neither 0269''s body nor the one before it (md5 %): read the live body first',
        r.sig, h;
    end if;
    body := pg_get_functiondef(r.sig::regprocedure);
    execute replace(body, r.after_patch, r.before_patch);
  end loop;
end
$film_output_rollback$;

-- Verify: both bodies are the ones before 0269, still SECURITY DEFINER with their pinned search_path, and their grants unchanged.
do $film_output_rollback_verify$
declare
  fp oid := 'public.film_price(public.films)'::regprocedure;
  sf oid := 'public.save_film(uuid, integer, jsonb)'::regprocedure;
  r  text;
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = fp) <> '02016cc4a695a54c5693a5066247269b'
     or (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = sf) <> 'f13523910eb7c9084052ba5fdcc899a6' then
    raise exception 'rollback 0269 verify: film_price or save_film is not back at 0239''s / 0166''s body';
  end if;
  if exists (select 1 from pg_proc where oid in (fp, sf)
              and not (prosecdef and 'search_path=public, pg_temp' = any (coalesce(proconfig, '{}')))) then
    raise exception 'rollback 0269 verify: film_price or save_film lost SECURITY DEFINER or its pinned search_path';
  end if;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(r, fp, 'execute') or has_function_privilege(r, sf, 'execute') <> (r = 'authenticated') then
      raise exception 'rollback 0269 verify: the execute grants for % changed', r;
    end if;
  end loop;
end
$film_output_rollback_verify$;
