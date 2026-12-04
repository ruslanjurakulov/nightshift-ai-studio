-- rollback_0269_film_output_preflight.sql — owner-applied. Puts 0239's film_price back byte for byte: the assembly line prices
-- again without asking whether the renderer can make the film's master format and length. Quotes, holds and segments are not
-- touched. Run it before rolling back or replaying 0239 (whose own guard refuses 0269's body).
-- Idempotent: on 0239's body it does nothing; on any body that is neither 0239's nor 0269's it refuses, naming the md5.
do $film_output_rollback$
declare
  h text;
  body text;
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
begin
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc x where x.oid = to_regprocedure('public.film_price(public.films)');
  if h = '02016cc4a695a54c5693a5066247269b' then
    return;
  end if;
  if h is distinct from 'ef076470b863a7c2494e413e60f15aa8' then
    raise exception 'rollback 0269 found a film_price() that is neither 0269''s body nor 0239''s (md5 %): read the live body first', h;
  end if;
  body := pg_get_functiondef('public.film_price(public.films)'::regprocedure);
  execute replace(body, after_patch, before_patch);
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc x where x.oid = 'public.film_price(public.films)'::regprocedure;
  if h <> '02016cc4a695a54c5693a5066247269b' then
    raise exception 'rollback 0269 did not restore 0239''s film_price (md5 %)', h;
  end if;
end
$film_output_rollback$;
