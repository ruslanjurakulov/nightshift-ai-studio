-- 0272_param_parity.sql — the quote refuses, before anything is held, the requests the worker would refuse before the vendor call.
--
-- *** LIVE ON APPLY. *** It changes TWO functions that exist there, by text, at named anchors: creative_price (one marked hunk) and
-- film_price (three marked hunks). It adds nothing else, writes no row and grants nothing. It refuses MORE requests, and picks a Film
-- clip length the clip model really makes; it never prices a request differently.
--
-- EVIDENCE (docs/studio/S9_PARAM_PARITY.md, measured in the security lab on real registry rows, 2026-11-28). 109 cases were accepted
--   by the quote and created as jobs, then refused by the worker (RegistryAdapter.submit, bad_request) before any vendor call: a job
--   that failed after the person pressed Create. Two of them failed live on minimax-h3 (job 68b4954e: i2v with no words; 26c86c62: i2v
--   with a shape). tests/security/test_sec_param_parity.py now runs the same measurement over every registry model and every
--   capability the quote sells (3892 cases on 2026-12-04, the worker measured up to its HTTP transport), and found two more
--   rules of the same kind: a speech job with no voice of the account (G8), and a prompt of white space other than U+0020 (BR-0272-01).
-- DIAGNOSIS. Each refusal was a rule an adapter applies in code that the registry did not state, so creative_price could not read it:
--   G2  minimax-h3 x4, happyhorse-1.1, vidu-q3-pro/turbo, grok-imagine-video-1.5 (+lite): an i2v clip keeps the picture's own shape,
--       and the adapter refuses any aspect_ratio. The registry could not say "no shape": 0155's CASE read an empty per-capability
--       list as "use aspect_ratios".
--   G3  minimax-h3 x4, ltx-2.x x4: words are required on i2v too.
--   G4  luma-ray-3.2: an i2v clip is 5 s only.
--   G5  pika-pikaframes: an i2v needs a last picture.
--   G7  ltx-2.5-fast, ltx-2.3-fast: 12 to 20 s only at 720p and 1080p.
--   G8  elevenlabs speech x4: a voice of the account (20 letters and digits) is required; creative_params_problem lets a tts job
--       through with none, or with any 1-64 character name.
--   BR-0272-01  creative_params_problem tests a blank prompt with btrim(), which removes U+0020 only; the worker strips all white
--       space (str.strip()). A prompt of tabs, ideographic spaces or zero-width characters was held, then refused. Region words alike
--       (creative_regions_problem's btrim; modules/region_edit.py cleans them and then has none).
--   Film: film_price chose a clip length from the flat durations_s, so a Luma scene got 10 s and creative_price then refused the
--       line as invalid_params; a narration with no voice of the account got invalid_params where voice_not_set names the fix.
--   G6 (wan-2.7 i2v) is no quote rule: the registry stops listing i2v. G1 (image_size never reaches the adapter) is PR #999's.
-- CHANGE. The registry states each rule as data (schemas/model_registry.schema.json; modules/model_registry.py ModelEntry.problems
--   and the Studio form read the same fields):
--     spec.aspect_ratios_by_capability.<cap> = []      no shape at all (i2v only)
--     spec.inputs.prompt_required  (array)              words required for these capabilities
--     spec.inputs.voice_required   (array)              a voice of the account required for these capabilities
--     spec.inputs.end_frame_required (boolean)          an i2v needs end_asset_id
--     spec.limits.durations_s_by_capability {cap: [..]} the lengths for one capability
--     spec.limits.durations_s_by_resolution {res: [..]} the lengths at one resolution (none named = default_resolution's)
--   (sellable_models and operator_preview_models project inputs and limits whole, so the Studio reads them with no projection change.)
--   creative_price, ONE hunk before 0155's shape check:
--     - a rule field present with the wrong JSON type refuses (model_not_sellable, "registry row is malformed"): never "no rule";
--     - each rule refuses with a sentence naming the fix: invalid_params for a shape, a length, an end frame and a voice;
--     - blank words (white space and zero-width characters only, the worker's own test): prompt_required where the model lists the
--       capability in inputs.prompt_required, else invalid_params "prompt is required ..." whenever a prompt is sent; and
--       "region N: words are required" for each region of a region edit.
--   film_price, THREE hunks: the clip length is picked from what the clip model makes for i2v at the clip's resolution, so a scene
--   that cannot fit is scene_too_long_for_model (its fix: more shots); a spoken scene (0264's dialogue, always ONE shot) that cannot
--   fit is dialogue_too_long_for_model instead, whose fix is one that works (fewer seconds, or a clip model that makes longer clips
--   at this resolution: "more shots" is refused for it); and a narration without a voice of the account is voice_not_set.
--   A spec without these fields (every model before the registry --sync) is quoted exactly as before. creative_params_problem is
--   untouched.
--
-- REPLACES (md5 drift guard, folded as 0248 does: comments stripped, then white space folded; this file accepts ONLY these bodies, or
-- its own result on a replay). Both functions must be owned by postgres (BR-0243-02: a body re-created by another role is drift).
--   creative_price, base A (0228)          before 1a684c0853ea1851223265336c09cc85, after 14dc7b4af8b57e8f7966c41bab81bcab
--   creative_price, base B (0228 + 0265)   before 41f905d22c0af2b950ad856f8d8d4a7e, after 8ee9d2a9e5bbaf3a38f80a887fbb5a87
--   film_price (0269, on 0264)             before a790409533c05c7f2f33141d9e94982c, after 19ced4701e60e13d3bd0b259d1958e3a
--   The live order is 0265 ("operator preview priced by picture size", on 0228's creative_price), then this file: base B. Base A (0228
--   alone) is accepted too, for a database without 0265; 0265's own guard reads 0228's exact body, so it never goes on after 0272.
--   film_price's base is 0269's (Film output preflight, live: 0264's body plus one marked hunk at the assembly line, which none of
--   this file's anchors touches); 0264's body alone is no longer a live base and is refused. 0264's hunks and these compose: a
--   dialogue scene's clip is priced through the same length choice, and only its prompt differs. 0277 replaces film_check_model only.
-- NUMBER. 0272 (assigned by Atlas for stream S9). Needs 0228's creative_price (on 0224), 0265's on it where live, and 0269's film_price (on 0264's).
-- Backslash-free: this file contains no backslash. Each hunk is text put into the body pg_get_functiondef returns (0259's and 0260's
--   technique), so the regexes already in those bodies are never retyped; the blank class is built with chr().
-- Rollback: docs/sql/rollback_0272_param_parity.sql (owner-applied; takes the hunks out and checks each base md5).
-- APPLY. No manual apply: the Supabase GitHub integration applies this file when it is merged, as ONE implicit transaction together
--   with its schema_migrations row (supabase/cli#6224). So the file opens no transaction of its own (an explicit BEGIN/COMMIT would
--   let the change commit without its version row, or the reverse). The guard DO block runs first; every hunk after it skips itself
--   when its marker is already in the body, so a replay, or a rerun after a stop, completes. A failed end-state check raises, and the
--   implicit transaction undoes every hunk with it.

set local lock_timeout = '5s';

do $$
declare
  h text;
  who text;
begin
  if to_regprocedure('public.creative_price(uuid, text, text, jsonb)') is null
     or to_regprocedure('public.credits_per_unit_now(text)') is null
     or to_regprocedure('public.film_price(public.films)') is null then
    raise exception '0272 needs 0228''s creative_price (on 0224) and 0269''s film_price: apply them first';
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')),
         pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if who is distinct from 'postgres' then
    raise exception '0272 found a creative_price() owned by % (not postgres): it was re-created outside the migrations; read the live body first', who;
  end if;
  if h <> all (array['1a684c0853ea1851223265336c09cc85', '41f905d22c0af2b950ad856f8d8d4a7e', '14dc7b4af8b57e8f7966c41bab81bcab', '8ee9d2a9e5bbaf3a38f80a887fbb5a87']) then
    raise exception '0272 found a creative_price() that is neither 0228''s body, nor 0228''s with 0265''s, nor 0272''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')),
         pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.film_price(public.films)'::regprocedure;
  if who is distinct from 'postgres' then
    raise exception '0272 found a film_price() owned by % (not postgres): it was re-created outside the migrations; read the live body first', who;
  end if;
  if h <> all (array['a790409533c05c7f2f33141d9e94982c', '19ced4701e60e13d3bd0b259d1958e3a']) then
    raise exception '0272 found a film_price() that is neither 0269''s body nor 0272''s (md5 %): read the live body first', h;
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- creative_price: one marked hunk (0272), before 0155's shape check
-- ───────────────────────────────────────────────────────────────────────────

do $patch$
declare
  body   text := pg_get_functiondef('public.creative_price(uuid, text, text, jsonb)'::regprocedure);
  anchor constant text := '  -- 0155: nor any shape the model does not list for this capability:';
  hunk   constant text := $hunk$  -- 0272 (parameter parity, docs/studio/S9_PARAM_PARITY.md): the rules an adapter applies before the vendor call, stated in
  -- the registry, refused HERE, before anything is held, with the fix named. Before 0272 each was quoted, held and queued, and then
  -- refused by the worker (ModelEntry.problems reads the same fields). A spec without these fields is quoted as before.
  -- A rule field present with the wrong JSON type is a malformed row: refused. Read as "no rule", it would sell what the worker refuses.
  if coalesce(jsonb_typeof(m_spec -> 'aspect_ratios_by_capability'), 'object') <> 'object'
     or coalesce(jsonb_typeof(m_spec -> 'aspect_ratios_by_capability' -> cap), 'array') <> 'array'
     or coalesce(jsonb_typeof(m_spec -> 'limits'), 'object') <> 'object'
     or coalesce(jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_capability'), 'object') <> 'object'
     or coalesce(jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_capability' -> cap), 'array') <> 'array'
     or coalesce(jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_resolution'), 'object') <> 'object'
     or coalesce(jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_resolution'
                              -> coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', ''))), 'array') <> 'array'
     or coalesce(jsonb_typeof(m_spec -> 'inputs'), 'object') <> 'object'
     or coalesce(jsonb_typeof(m_spec -> 'inputs' -> 'end_frame_required'), 'boolean') <> 'boolean'
     or coalesce(jsonb_typeof(m_spec -> 'inputs' -> 'voice_required'), 'array') <> 'array'
     or coalesce(jsonb_typeof(m_spec -> 'inputs' -> 'prompt_required'), 'array') <> 'array' then
    perform public.creative_refuse('model_not_sellable',
      format('%s: its registry row is malformed (a parameter rule has the wrong type); a platform admin syncs the registry again', mdl));
  end if;
  -- An explicit empty shape list for this capability: the clip keeps the picture's own shape (0155's CASE would read it as
  -- "use aspect_ratios").
  if p_params ? 'aspect_ratio' and m_spec -> 'aspect_ratios_by_capability' -> cap = '[]'::jsonb then
    perform public.creative_refuse('invalid_params',
      format('%s keeps the picture''s own shape for %s; remove the shape', mdl, cap));
  end if;
  -- The lengths for this capability (Luma: an animated picture is 5 s only), narrowing 0159's durations_s.
  if p_params ? 'duration_s'
     and jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_capability' -> cap) = 'array'
     and not (m_spec -> 'limits' -> 'durations_s_by_capability' -> cap) @> jsonb_build_array(p_params -> 'duration_s') then
    perform public.creative_refuse('invalid_params',
      format('%s makes %s clips of %s seconds only; choose one of those lengths', mdl, cap,
             (select string_agg(d, ', ') from jsonb_array_elements_text(m_spec -> 'limits' -> 'durations_s_by_capability' -> cap) x(d))));
  end if;
  -- The lengths at this resolution (LTX Fast: 12-20 s only at 720p and 1080p). None named = default_resolution, the one the job is
  -- stored with and runs at.
  if p_params ? 'duration_s'
     and jsonb_typeof(m_spec -> 'limits' -> 'durations_s_by_resolution'
                      -> coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', ''))) = 'array'
     and not (m_spec -> 'limits' -> 'durations_s_by_resolution'
              -> coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', '')))
             @> jsonb_build_array(p_params -> 'duration_s') then
    perform public.creative_refuse('invalid_params',
      format('%s makes clips of %s seconds only at %s; choose one of those lengths, or another resolution', mdl,
             (select string_agg(d, ', ') from jsonb_array_elements_text(m_spec -> 'limits' -> 'durations_s_by_resolution'
                -> coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', ''))) x(d)),
             coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', ''))));
  end if;
  -- A model that makes a clip between two pictures (Pikaframes) needs the last one too.
  if cap = 'i2v' and m_spec -> 'inputs' -> 'end_frame_required' = 'true'::jsonb and not p_params ? 'end_asset_id' then
    perform public.creative_refuse('invalid_params',
      format('%s needs a last picture as well as the first; add an end frame (end_asset_id)', mdl));
  end if;
  -- A voice of the account (20 letters and digits, CLAUDE.md "Known ceilings"), where the adapter refuses any other.
  if (m_spec -> 'inputs' -> 'voice_required') ? cap and coalesce(p_params ->> 'voice_id', '') !~ '^[A-Za-z0-9]{20}$' then
    perform public.creative_refuse('invalid_params',
      format('%s speaks in a voice of the account: name voice_id (20 letters and digits, from the voice list)', mdl));
  end if;
  -- Words. Blank is the worker's own test (modules/model_registry.is_blank): white space, every character Python's str.strip()
  -- removes (0218's list), and the zero-width characters U+200B-U+200D, U+2060 and U+FEFF. creative_params_problem's btrim() removes
  -- U+0020 only. One test, written once, for the request's own words (n = 0) and for each region's (n = 1, 2 ...): the inner
  -- block's p_params is the object whose words are tested.
  for n in 0 .. coalesce(jsonb_array_length(case when jsonb_typeof(p_params -> 'regions') = 'array' then p_params -> 'regions' end), 0) loop
    declare
      p_params jsonb := case when n = 0 then creative_price.p_params else creative_price.p_params -> 'regions' -> (n - 1) end;
    begin
      if regexp_replace(coalesce(p_params ->> 'prompt', ''),
           '[' || chr(9) || '-' || chr(13) || chr(28) || '-' || chr(31) || ' ' || chr(133) || chr(160) || chr(5760)
               || chr(8192) || '-' || chr(8205) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(8288)
               || chr(12288) || chr(65279) || ']', '', 'g') = '' then
        if n > 0 then
          perform public.creative_refuse('invalid_params', format('region %s: words are required; say what to change in it', n));
        elsif (m_spec -> 'inputs' -> 'prompt_required') ? cap then
          perform public.creative_refuse('prompt_required',
            format('%s needs words for %s; describe the motion or the shot', mdl, cap), 'NS400');
        elsif p_params ? 'prompt' then
          perform public.creative_refuse('invalid_params',
            'prompt is required: white space and invisible characters are not words; write them, or leave prompt out where it is optional');
        end if;
      end if;
    end;
  end loop;
$hunk$;
begin
  if strpos(body, '-- 0272 (parameter parity') > 0 then
    return;  -- a replay: the hunk is in
  end if;
  if (length(body) - length(replace(body, anchor, ''))) / length(anchor) <> 1 then
    raise exception '0272: creative_price has no single 0155 shape check to insert before (read the live body first)';
  end if;
  execute replace(body, anchor, hunk || anchor);
end
$patch$;

revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- film_price: three marked hunks (0272), the clip length, a spoken scene's own refusal, and the narration's voice
-- ───────────────────────────────────────────────────────────────────────────

do $film$
declare
  body    text := pg_get_functiondef('public.film_price(public.films)'::regprocedure);
  old1    constant text := $old1$    target := ceil(sc.planned_seconds::numeric / sc.shot_count);
    select min(x::numeric) filter (where x::numeric >= target), max(x::numeric) into dur, longest
      from jsonb_array_elements_text(case when jsonb_typeof(spec -> 'durations_s') = 'array' then spec -> 'durations_s'
                                          else '[]'::jsonb end) x
$old1$;
  new1    constant text := $new1$    -- 0272 (parameter parity, film): the clip length is one the clip model makes for an animated picture (every shot, the
    -- extends included, is an i2v job) at the clip's resolution: limits.durations_s_by_capability.i2v, else durations_s, narrowed by
    -- limits.durations_s_by_resolution at the clip's resolution, else the film's, else the model's default. The lengths
    -- creative_price sells. Picked from the flat list, a Luma scene got 10 s and its line was refused as invalid_params; a scene
    -- that cannot fit is now scene_too_long_for_model, which names its fix (more shots).
    res := coalesce(sc.clip_params ->> 'resolution', f.resolution, nullif(spec ->> 'default_resolution', ''));
    target := ceil(sc.planned_seconds::numeric / sc.shot_count);
    select min(x::numeric) filter (where x::numeric >= target), max(x::numeric) into dur, longest
      from jsonb_array_elements_text((select coalesce(jsonb_agg(d), '[]'::jsonb)
                                        from jsonb_array_elements(
                                               case when jsonb_typeof(spec -> 'limits' -> 'durations_s_by_capability' -> 'i2v') = 'array'
                                                    then spec -> 'limits' -> 'durations_s_by_capability' -> 'i2v'
                                                    when jsonb_typeof(spec -> 'durations_s') = 'array' then spec -> 'durations_s'
                                                    else '[]'::jsonb end) d
                                       where jsonb_typeof(spec -> 'limits' -> 'durations_s_by_resolution' -> res) is distinct from 'array'
                                          or (spec -> 'limits' -> 'durations_s_by_resolution' -> res) @> jsonb_build_array(d))) x
$new1$;
  anchor2 constant text := $anchor2$    else
      -- 0235: the film's organization, so a platform admin's operator preview in the exempt organization passes (and nobody else's).
      q := coalesce(public.film_model_problem(f.voice ->> 'model', array['tts']$anchor2$;
  hunk2   constant text := $hunk2$    -- 0272 (parameter parity, film): a voice model that speaks only in a voice of the account (inputs.voice_required) is not
    -- priced for a narration without one. voice_not_set names the fix, where creative_price would answer a bare invalid_params.
    elsif exists (select 1 from public.model_registry m where m.id = f.voice ->> 'model'
                    and (m.spec -> 'inputs' -> 'voice_required') ? 'tts')
          and coalesce(f.voice ->> 'voice_id', '') !~ '^[A-Za-z0-9]{20}$' then
      q := jsonb_build_object('priced', false, 'reason', 'voice_not_set',
                              'detail', 'the narration needs a voice of the account; choose one from the voice list');
$hunk2$;
  anchor3 constant text := $anchor3$      elsif dur is null then
        q := jsonb_build_object('priced', false, 'reason', 'scene_too_long_for_model',$anchor3$;
  hunk3   constant text := $hunk3$      -- 0272 (parameter parity, film): a spoken scene is one shot (0264), so "more shots" is no fix for it; its own word
      -- names the two that work. 0272's narrower lengths (Luma i2v 5 s, LTX Fast at 4k) made this reachable.
      elsif dur is null and longest is not null and sc.sound_role is not distinct from 'dialogue' then
        q := jsonb_build_object('priced', false, 'reason', 'dialogue_too_long_for_model',
                                'detail', format('%s: a spoken scene is one shot, and %s makes at most %s s a shot at this resolution; %s s does not fit. Give the scene fewer seconds, or choose a clip model that makes longer clips at this resolution',
                                                 label, cmodel, longest, sc.planned_seconds));
$hunk3$;
begin
  if strpos(body, '-- 0272 (parameter parity, film)') > 0 then
    return;  -- a replay: the hunks are in
  end if;
  if (length(body) - length(replace(body, old1, ''))) / length(old1) <> 1
     or (length(body) - length(replace(body, anchor2, ''))) / length(anchor2) <> 1
     or (length(body) - length(replace(body, anchor3, ''))) / length(anchor3) <> 1 then
    raise exception '0272: film_price has no single clip-length choice, narration branch or too-long refusal to change (read the live body first)';
  end if;
  execute replace(replace(replace(body, old1, new1), anchor2, hunk2 || anchor2), anchor3, hunk3 || anchor3);
end
$film$;

revoke all on function public.film_price(public.films) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- End state (a failure here undoes the whole file: one transaction)
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  h   text;
  who text;
  r   record;
begin
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')),
         pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h <> all (array['14dc7b4af8b57e8f7966c41bab81bcab', '8ee9d2a9e5bbaf3a38f80a887fbb5a87']) or who is distinct from 'postgres' then
    raise exception '0272 end state: creative_price is not 0272''s body on either base, owned by postgres (md5 %, owner %)', h, who;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')),
         pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.film_price(public.films)'::regprocedure;
  if h is distinct from '19ced4701e60e13d3bd0b259d1958e3a' or who is distinct from 'postgres' then
    raise exception '0272 end state: film_price is not 0272''s body, owned by postgres (md5 %, owner %)', h, who;
  end if;
  for r in select * from unnest(array['anon', 'authenticated', 'service_role']) role_ loop
    if has_function_privilege(r.role_, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.film_price(public.films)', 'EXECUTE') then
      raise exception '0272 end state: % can call creative_price or film_price', r.role_;
    end if;
  end loop;
  if exists (select 1 from pg_proc p
              where p.oid in ('public.creative_price(uuid, text, text, jsonb)'::regprocedure, 'public.film_price(public.films)'::regprocedure)
                and not (p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=public, pg_temp%')) then
    raise exception '0272 end state: creative_price or film_price lost its security definer or pinned search_path';
  end if;
end $$;


-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) in ('14dc7b4af8b57e8f7966c41bab81bcab', '8ee9d2a9e5bbaf3a38f80a887fbb5a87') as price_is_0272s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.film_price(public.films)'::regprocedure) = '19ced4701e60e13d3bd0b259d1958e3a' as film_price_is_0272s,
--     (select position('-- 0272 (parameter parity' in prosrc) > 0 from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) as hunk_is_in,
--     (select pg_get_userbyid(proowner) = 'postgres' from pg_proc where oid = 'public.film_price(public.films)'::regprocedure) as owned,
--     not has_function_privilege('authenticated', 'public.creative_price(uuid,text,text,jsonb)', 'EXECUTE') as members_cannot_quote_directly;
