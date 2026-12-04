-- 0269_film_output_preflight.sql — a film the assembly cannot render is refused at the quote, by name, before anything is held.
--
-- DEPENDS ON 0239 (0239_film_keyframe_refs_quote.sql): film_price is patched on 0239's body, and the drift guard below refuses any
-- other. No migration after 0239 replaces film_price.
--
-- EVIDENCE. 0166 lets a film save scenes adding up to max_film_seconds (1200 s) and a master resolution of 480p, 720p, 768p, 1080p,
--   2k or 4k (films_format_check, film_apply_settings). The renderer (modules/film_timeline.py) makes only FRAMES (16:9, 9:16 or 1:1
--   at 720p, 768p or 1080p) and at most MAX_FILM_S (600 s; docs/FILM_ASSEMBLY_MEASUREMENT.md, the longest assembly measured).
--   0239's film_price asked neither question, so such a film was quoted, start_film reserved its total, the worker sent every take to
--   the providers, and only build_cut refused it (invalid_film or film_too_long) after the takes were made and captured.
-- DIAGNOSIS. The quote and the renderer disagreed about what can be made. The check belongs where the money is decided: film_price,
--   which quote_film, start_film, film_resume_price and the resume start all call, and which both starts call again under the film
--   lock BEFORE reserve_credits (0215), so a quote stored before this file cannot be started either.
-- CHANGE. One marked hunk in front of 0239's assembly line: an unsupported master format is refused `film_output_format`, and more
--   than 600 s of scenes `film_too_long`, each with its remedy. Refused, the line is unpriced, so the quote has no total and no
--   quote_id (never 0). The figures match modules/film_timeline.py (FRAMES, DEFAULT_RESOLUTION, MAX_FILM_S), which
--   tests/test_film_output_preflight_migration.py pins. Per-clip resolution (clip_params.resolution) is a provider take's own size
--   and is not asked here: the assembly scales a take into the master frame.
--   The worker (modules/film_orchestrator.py) asks the same two questions for a segment queued before this file: it submits no new
--   take and settles the segment with the reason, so what was held for takes never sent is released.
-- NO BACKSLASH anywhere in this file (0219's header): film_price's own backslash is carried through pg_get_functiondef unchanged.
--
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only; the SQL editor on the live project). Expected: true.
--   select (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.film_price(public.films)'::regprocedure)
--            in ('02016cc4a695a54c5693a5066247269b', 'ef076470b863a7c2494e413e60f15aa8') as film_price_is_0239s_or_0269s;
--
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1): `set local lock_timeout`
-- assumes it, and the last block asserts the end state. Idempotent: a replay finds this file's body and changes nothing.
-- Deploy the worker (modules/film_orchestrator.py, modules/film_timeline.py) with it.
-- Rollback: docs/sql/rollback_0269_film_output_preflight.sql (owner-applied; puts 0239's body back byte for byte).
-- Docs: docs/MIGRATIONS.md, "Film Studio: a film the assembly cannot render is refused at the quote (0269)".

set local lock_timeout = '5s';

-- The body this file patches must be 0239's, or this file's own (a replay). Anything else was changed since, and patching it would
-- silently undo or misplace that change (the 0064/0103 lesson).
do $$
declare
  h text;
begin
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc x where x.oid = to_regprocedure('public.film_price(public.films)');
  if h is null or h <> all (array['02016cc4a695a54c5693a5066247269b', 'ef076470b863a7c2494e413e60f15aa8']) then
    raise exception '0269 found a film_price() that is neither 0239''s body nor 0269''s (md5 %): read the live body first', h;
  end if;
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
    raise exception '0269: film_price''s assembly line is not the one 0239 wrote; read the live body first';
  end if;
  execute replace(body, before_patch, after_patch);
end
$film_output_preflight$;

-- Verify: this file's body, still SECURITY DEFINER with its pinned search_path, and executable by no API role (0171's grants;
-- create or replace keeps them, asserted here so a hand-applied copy that lost them is caught).
do $$
declare
  fp oid := 'public.film_price(public.films)'::regprocedure;
  r  text;
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = fp) <> 'ef076470b863a7c2494e413e60f15aa8' then
    raise exception '0269 verify: film_price is not 0269''s body';
  end if;
  if not (select prosecdef from pg_proc where oid = fp)
     or not coalesce((select 'search_path=public, pg_temp' = any (proconfig) from pg_proc where oid = fp), false) then
    raise exception '0269 verify: film_price lost SECURITY DEFINER or its pinned search_path';
  end if;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_function_privilege(r, fp, 'execute') then
      raise exception '0269 verify: % may execute film_price', r;
    end if;
  end loop;
end $$;
