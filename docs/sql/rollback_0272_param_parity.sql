-- rollback_0272_param_parity.sql — takes 0272's hunks out of creative_price and film_price, on whichever base 0272 was applied to.
--
-- OWNER-APPLIED, ONE TRANSACTION (begin / commit below; the Supabase SQL editor, or psql -v ON_ERROR_STOP=1). Backslash-free.
--
-- What it does. Each function is undone on its own, and only from 0272's body (0248's fold) owned by postgres:
--   creative_price  0272 on 0228 14dc7b4af8b57e8f7966c41bab81bcab -> 1a684c0853ea1851223265336c09cc85; 0272 on 0228 + 0265 8ee9d2a9e5bbaf3a38f80a887fbb5a87 -> 41f905d22c0af2b950ad856f8d8d4a7e
--   film_price      0272 19ced4701e60e13d3bd0b259d1958e3a -> 0269's a790409533c05c7f2f33141d9e94982c
-- It removes (or puts back) exactly the text 0272 changed, then checks that what remains is the base 0272 was applied to. A body
-- that is not 0272's is left as it is, with a notice: this file never guesses at a body it did not write. A function owned by any
-- role but postgres is refused (BR-0243-02): it was re-created outside the migrations, and its text cannot be trusted.
--
-- What a person sees after it. The quote is 0228's (or 0265's) again: a shape on a model that keeps the picture's shape, a length its
-- adapter refuses for the capability or the resolution, an i2v with no last picture on Pikaframes, a speech job with no voice of the
-- account, white-space words and an animation with no words on a model that needs them are quoted, held and queued, and the worker
-- refuses them before the vendor call (bad_request, nothing charged: the hold is released). A Film scene may again be quoted at a
-- length its clip model does not make, and that line is refused as invalid_params; a spoken scene that is too long is
-- scene_too_long_for_model again (its sentence asks for more shots, which a spoken scene cannot take). The registry fields stay; nothing in the
-- database reads them without 0272. The Studio form still reads them, so it keeps not offering those options.

begin;
set local lock_timeout = '5s';

do $rb$
declare
  body text := pg_get_functiondef('public.creative_price(uuid, text, text, jsonb)'::regprocedure);
  h    text;
  who  text;
  anchor constant text := '  -- 0155: nor any shape the model does not list for this capability:';
  hunk constant text := $hunk$  -- 0272 (parameter parity, docs/studio/S9_PARAM_PARITY.md): the rules an adapter applies before the vendor call, stated in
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
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')), pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if who is distinct from 'postgres' then
    raise exception 'rollback 0272: creative_price is owned by % (not postgres); read the live body first', who;
  end if;
  if h <> all (array['14dc7b4af8b57e8f7966c41bab81bcab', '8ee9d2a9e5bbaf3a38f80a887fbb5a87']) then
    raise notice 'rollback 0272: creative_price is not 0272''s body (md5 %); nothing changed', h;
  else
    if strpos(body, hunk || anchor) = 0 then
      raise exception 'rollback 0272: the md5 is 0272''s but its hunk text is not found in creative_price; read the live body first';
    end if;
    execute replace(body, hunk || anchor, anchor);
    select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
    if h <> all (array['1a684c0853ea1851223265336c09cc85', '41f905d22c0af2b950ad856f8d8d4a7e']) then
      raise exception 'rollback 0272: what remains is neither 0228''s nor 0265''s creative_price (md5 %)', h;
    end if;
  end if;
end
$rb$;

do $rbfilm$
declare
  body text := pg_get_functiondef('public.film_price(public.films)'::regprocedure);
  h    text;
  who  text;
  old1 constant text := $old1$    target := ceil(sc.planned_seconds::numeric / sc.shot_count);
    select min(x::numeric) filter (where x::numeric >= target), max(x::numeric) into dur, longest
      from jsonb_array_elements_text(case when jsonb_typeof(spec -> 'durations_s') = 'array' then spec -> 'durations_s'
                                          else '[]'::jsonb end) x
$old1$;
  new1 constant text := $new1$    -- 0272 (parameter parity, film): the clip length is one the clip model makes for an animated picture (every shot, the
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
  hunk2 constant text := $hunk2$    -- 0272 (parameter parity, film): a voice model that speaks only in a voice of the account (inputs.voice_required) is not
    -- priced for a narration without one. voice_not_set names the fix, where creative_price would answer a bare invalid_params.
    elsif exists (select 1 from public.model_registry m where m.id = f.voice ->> 'model'
                    and (m.spec -> 'inputs' -> 'voice_required') ? 'tts')
          and coalesce(f.voice ->> 'voice_id', '') !~ '^[A-Za-z0-9]{20}$' then
      q := jsonb_build_object('priced', false, 'reason', 'voice_not_set',
                              'detail', 'the narration needs a voice of the account; choose one from the voice list');
$hunk2$;
  anchor3 constant text := $anchor3$      elsif dur is null then
        q := jsonb_build_object('priced', false, 'reason', 'scene_too_long_for_model',$anchor3$;
  hunk3 constant text := $hunk3$      -- 0272 (parameter parity, film): a spoken scene is one shot (0264), so "more shots" is no fix for it; its own word
      -- names the two that work. 0272's narrower lengths (Luma i2v 5 s, LTX Fast at 4k) made this reachable.
      elsif dur is null and longest is not null and sc.sound_role is not distinct from 'dialogue' then
        q := jsonb_build_object('priced', false, 'reason', 'dialogue_too_long_for_model',
                                'detail', format('%s: a spoken scene is one shot, and %s makes at most %s s a shot at this resolution; %s s does not fit. Give the scene fewer seconds, or choose a clip model that makes longer clips at this resolution',
                                                 label, cmodel, longest, sc.planned_seconds));
$hunk3$;
begin
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')), pg_get_userbyid(p.proowner)
    into h, who from pg_proc p where p.oid = 'public.film_price(public.films)'::regprocedure;
  if who is distinct from 'postgres' then
    raise exception 'rollback 0272: film_price is owned by % (not postgres); read the live body first', who;
  end if;
  if h is distinct from '19ced4701e60e13d3bd0b259d1958e3a' then
    raise notice 'rollback 0272: film_price is not 0272''s body (md5 %); nothing changed', h;
  else
    if strpos(body, new1) = 0 or strpos(body, hunk2 || anchor2) = 0
       or strpos(body, hunk3 || anchor3) = 0 then
      raise exception 'rollback 0272: the md5 is 0272''s but its hunk text is not found in film_price; read the live body first';
    end if;
    execute replace(replace(replace(body, new1, old1), hunk2 || anchor2, anchor2), hunk3 || anchor3, anchor3);
    select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = 'public.film_price(public.films)'::regprocedure;
    if h is distinct from 'a790409533c05c7f2f33141d9e94982c' then
      raise exception 'rollback 0272: what remains is not 0269''s film_price (md5 %)', h;
    end if;
  end if;
end
$rbfilm$;

revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.film_price(public.films) from public, anon, authenticated, service_role;

commit;

-- Verify: exactly one of the first two columns reads true (the base 0272 was applied to), and the third reads true.
--   select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) = '1a684c0853ea1851223265336c09cc85' as is_0228s,
--          md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) = '41f905d22c0af2b950ad856f8d8d4a7e' as is_0265s
--     from pg_proc where oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
--   select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) = 'a790409533c05c7f2f33141d9e94982c' as film_price_is_0269s
--     from pg_proc where oid = 'public.film_price(public.films)'::regprocedure;
