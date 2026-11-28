-- Owner-applied: remove the assembly output price gate from film_price.
-- The edits elsewhere in the function, and all quotes and segments, stay intact.
do $film_output_rollback$
declare
  body text := pg_get_functiondef('public.film_price(public.films)'::regprocedure);
  before_patch constant text := $before$  if rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$before$;
  after_patch constant text := $after$  -- 0254: match modules/film_timeline.py (FRAMES, DEFAULT_RESOLUTION, MAX_FILM_S).
  if f.aspect not in ('16:9', '9:16', '1:1') or coalesce(nullif(f.resolution, ''), '1080p') not in ('720p', '768p', '1080p') then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'film_output_format',
      'detail', 'film assembly supports 16:9, 9:16 or 1:1 at 720p, 768p or 1080p; choose a supported output');
  elsif seconds > 600 then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'film_too_long',
      'detail', format('the film lasts %s seconds; shorten the scenes to at most 600 seconds in total', seconds));
  elsif rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');$after$;
  anchor integer := strpos(body, after_patch);
begin
  if anchor = 0 and strpos(body, before_patch) > 0 then return; end if;
  if anchor = 0 or strpos(substr(body, anchor + length(after_patch)), after_patch) > 0 then
    raise exception 'rollback 0254: film_price assembly pricing has changed; review the output preflight before reverting';
  end if;
  execute replace(body, after_patch, before_patch);
end
$film_output_rollback$;
