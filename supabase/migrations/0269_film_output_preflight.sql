-- 0269_film_output_preflight.sql — a film the assembly cannot render is refused at the quote, by name, before anything is held;
-- and a paused film refused for its output resolution can have that one setting changed, so it is not left with no way on.
--
-- DEPENDS ON 0264 (0264_film_scene_dialogue.sql) and 0166 (0166_films_core.sql): film_price is patched on 0264's body (0239's
--   with 0264's dialogue and prompt hunks; 0264 kept 0239's assembly line, which is this file's anchor) and
-- save_film on 0166's, and the drift guard below refuses any other. No migration after them replaces either.
--
-- EVIDENCE. 0166 lets a film save scenes adding up to max_film_seconds (1200 s) and a master resolution of 480p, 720p, 768p, 1080p,
--   2k or 4k (films_format_check, film_apply_settings). The renderer (modules/film_timeline.py) makes only FRAMES (16:9, 9:16 or 1:1
--   at 720p, 768p or 1080p) and at most MAX_FILM_S (600 s; docs/FILM_ASSEMBLY_MEASUREMENT.md, the longest assembly measured).
--   0239's film_price asked neither question, so such a film was quoted, start_film reserved its total, the worker sent every take to
--   the providers, and only build_cut refused it (invalid_film or film_too_long) after the takes were made and captured.
--   A film whose segment stopped after paying for takes is `paused` (0215), and save_film refuses every paused film
--   (film_is_editable is draft or planned). With the quote check alone, a paused 2k film could neither resume nor be fixed.
-- DIAGNOSIS. The quote and the renderer disagreed about what can be made. The check belongs where the money is decided: film_price,
--   which quote_film, start_film, film_resume_price and the resume start all call, and which both starts call again under the film
--   lock BEFORE reserve_credits (0215), so a quote stored before this file cannot be started either.
-- CHANGE.
--   film_price (0264's body, one hunk marked `-- 0269` in front of the assembly line): an unsupported master format is refused
--     `film_output_format`, and more than 600 s of scenes `film_too_long` on a draft, or `film_too_long_to_finish` on a paused film
--     (its scenes cannot change once takes exist, so the remedy is to archive it; the takes made stay in the library). Refused, the
--     line is unpriced, so the quote has no total and no quote_id (never 0). The figures match modules/film_timeline.py (FRAMES,
--     DEFAULT_RESOLUTION, MAX_FILM_S) and command-center/lib/filmRenderLimit.ts, which tests/test_film_output_preflight_migration.py
--     pins. Per-clip resolution (clip_params.resolution) is a provider take's own size and is not asked here: the assembly scales a
--     take into the master frame.
--   save_film (0166's body, one hunk marked `-- 0269`): a paused film accepts a patch whose only key is `resolution`, and nothing
--     else. That setting is the master frame of the cut and the default size of a clip not yet made; a take already made is never
--     touched. The save bumps the version as any save does, so a resume quote taken before it is refused (price_changed) and the
--     next resume quote prices the new resolution. Everything else about a paused film stays refused.
--   The worker (modules/film_orchestrator.py) asks the same two questions for a segment queued before this file: it submits no new
--   take and settles the segment with the reason, so what was held for takes never sent is released.
-- NOT COVERED. A start refused here has already counted against the hourly start limit (film_take_rate runs before film_price in
--   start_film): moving the check into film_precheck would patch two more bodies; named for a later file.
-- NO BACKSLASH anywhere in this file (0219's header): film_price's own backslash is carried through pg_get_functiondef unchanged.
--
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only; the SQL editor on the live project). Expected: one row, both true.
--   select (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.film_price(public.films)'::regprocedure)
--            in ('0a290ff6a655cbd2a930257027926892', '85ff1a8832b36d0beee2672c4a7c2229') as film_price_is_0264s_or_0269s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.save_film(uuid, integer, jsonb)'::regprocedure)
--            in ('f13523910eb7c9084052ba5fdcc899a6', 'ca498dd76517514097b05c6dca758a35') as save_film_is_0166s_or_0269s;
--
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1): `set local lock_timeout`
-- assumes it, and the last block asserts the end state. Idempotent: a replay finds this file's bodies and changes nothing.
-- Deploy the worker (modules/film_orchestrator.py, modules/film_timeline.py) with it.
-- Rollback: docs/sql/rollback_0269_film_output_preflight.sql (owner-applied; puts 0264's and 0166's bodies back byte for byte).
-- Docs: docs/MIGRATIONS.md, "Film Studio: a film the assembly cannot render is refused at the quote (0269)".

set local lock_timeout = '5s';

-- Each body this file patches must be the one it was written on, or this file's own (a replay). Anything else was changed since,
-- and patching it would silently undo or misplace that change (the 0064/0103 lesson).
do $$
declare
  r record;
  h text;
begin
  for r in
    select * from (values
      ('public.film_price(public.films)', '0a290ff6a655cbd2a930257027926892', '85ff1a8832b36d0beee2672c4a7c2229', '0264'),
      ('public.save_film(uuid, integer, jsonb)', 'f13523910eb7c9084052ba5fdcc899a6', 'ca498dd76517514097b05c6dca758a35', '0166')
    ) v(sig, was, now_, src)
  loop
    select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = to_regprocedure(r.sig);
    if h is null or h <> all (array[r.was, r.now_]) then
      raise exception '0269 found a % that is neither %''s body nor 0269''s (md5 %): read the live body first', r.sig, r.src, h;
    end if;
  end loop;
end $$;

do $film_output_preflight$
declare
  body text := pg_get_functiondef('public.film_price(public.films)'::regprocedure);
  before_patch constant text := $before$  if rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$before$;
  after_patch constant text := $after$  -- 0269: match modules/film_timeline.py (FRAMES, DEFAULT_RESOLUTION, MAX_FILM_S).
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
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$after$;
  anchor integer := strpos(body, before_patch);
begin
  if strpos(body, after_patch) > 0 then
    return;
  end if;
  if anchor = 0 or strpos(substr(body, anchor + length(before_patch)), before_patch) > 0 then
    raise exception '0269: film_price''s assembly line is not the one 0239 wrote and 0264 kept; read the live body first';
  end if;
  execute replace(body, before_patch, after_patch);
end
$film_output_preflight$;

do $film_output_paused_resolution$
declare
  body text := pg_get_functiondef('public.save_film(uuid, integer, jsonb)'::regprocedure);
  before_patch constant text := $before$  if not public.film_is_editable(f.status) then
    perform public.creative_refuse('film_not_editable', format('a %s film cannot be edited', f.status), 'NS409');$before$;
  after_patch constant text := $after$  -- 0269: a paused film may change its output resolution and nothing else (the cut's frame; no made take changes).
  if not public.film_is_editable(f.status)
     and not (f.status = 'paused' and jsonb_typeof(p_patch) = 'object'
              and (select array_agg(k) from jsonb_object_keys(p_patch) k) = array['resolution']) then
    perform public.creative_refuse('film_not_editable', format('a %s film cannot be edited', f.status), 'NS409');$after$;
  anchor integer := strpos(body, before_patch);
begin
  if strpos(body, after_patch) > 0 then
    return;
  end if;
  if anchor = 0 or strpos(substr(body, anchor + length(before_patch)), before_patch) > 0 then
    raise exception '0269: save_film''s editable check is not the one 0166 wrote; read the live body first';
  end if;
  execute replace(body, before_patch, after_patch);
end
$film_output_paused_resolution$;

-- Verify: this file's bodies, still SECURITY DEFINER with their pinned search_path, film_price executable by no API role and
-- save_film by authenticated only (0166's and 0171's grants; create or replace keeps them, asserted here so a hand-applied copy
-- that lost them is caught).
do $$
declare
  fp oid := 'public.film_price(public.films)'::regprocedure;
  sf oid := 'public.save_film(uuid, integer, jsonb)'::regprocedure;
  r  text;
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = fp) <> '85ff1a8832b36d0beee2672c4a7c2229'
     or (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = sf) <> 'ca498dd76517514097b05c6dca758a35' then
    raise exception '0269 verify: film_price or save_film is not 0269''s body';
  end if;
  if exists (select 1 from pg_proc where oid in (fp, sf)
              and not (prosecdef and 'search_path=public, pg_temp' = any (coalesce(proconfig, '{}')))) then
    raise exception '0269 verify: film_price or save_film lost SECURITY DEFINER or its pinned search_path';
  end if;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(r, fp, 'execute') then
      raise exception '0269 verify: % may execute film_price', r;
    end if;
    if has_function_privilege(r, sf, 'execute') <> (r = 'authenticated') then
      raise exception '0269 verify: save_film''s execute right for % is not 0166''s', r;
    end if;
  end loop;
end $$;
