-- rollback_0272_param_parity.sql — takes 0272's hunk out of creative_price, on whichever base it was applied to.
--
-- OWNER-APPLIED, ONE TRANSACTION (the Supabase SQL editor, or psql --single-transaction -v ON_ERROR_STOP=1). Backslash-free.
--
-- What it does. When the live creative_price is 0272's body (folded md5, 0248's fold: on 0228, 8d91114006869da1186185dff517dd4f; on
-- 0228 + 0265, 0bdb994f7c7e46780dc5fb145a306324), it removes exactly the text 0272 inserted and checks that what remains is the base
-- 0272 was applied to (1a684c0853ea1851223265336c09cc85 or 41f905d22c0af2b950ad856f8d8d4a7e). Any other body is left as it is, with a
-- notice: this file never guesses at a body it did not write.
--
-- What a person sees after it. The quote is 0228's (or 0265's) again: a shape on a model that keeps the picture's shape, a length
-- its adapter refuses for the capability or the resolution, an i2v with no last picture on Pikaframes, a speech job with no voice of
-- the account and an animation with no words on a model that needs them are quoted, held and queued, and the worker refuses them
-- before the vendor call (bad_request, nothing charged: the hold is released). The registry fields stay; nothing in the database
-- reads them without 0272. The Studio form still reads them, so it keeps not offering those options.

set local lock_timeout = '5s';

do $rb$
declare
  body text := pg_get_functiondef('public.creative_price(uuid, text, text, jsonb)'::regprocedure);
  h    text;
  hunk constant text := $hunk$  -- 0272 (parameter parity, docs/studio/S9_PARAM_PARITY.md): the rules an adapter applies before the vendor call, stated in
  -- the registry, refused HERE, before anything is held, with the fix named. Before 0272 each was quoted, held and queued, and then
  -- refused by the worker (ModelEntry.problems reads the same fields). A spec without these fields is quoted as before.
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
  if cap = 'i2v' and coalesce(m_spec -> 'inputs' -> 'end_frame_required', 'false'::jsonb) = 'true'::jsonb
     and not p_params ? 'end_asset_id' then
    perform public.creative_refuse('invalid_params',
      format('%s needs a last picture as well as the first; add an end frame (end_asset_id)', mdl));
  end if;
  -- A voice of the account (20 letters and digits, CLAUDE.md "Known ceilings"), where the adapter refuses any other.
  if jsonb_typeof(m_spec -> 'inputs' -> 'voice_required') = 'array' and (m_spec -> 'inputs' -> 'voice_required') ? cap
     and coalesce(p_params ->> 'voice_id', '') !~ '^[A-Za-z0-9]{20}$' then
    perform public.creative_refuse('invalid_params',
      format('%s speaks in a voice of the account: name voice_id (20 letters and digits, from the voice list)', mdl));
  end if;
  -- Words, where the adapter refuses a job without them. Blank is the adapters' own test: white space (every character Python's
  -- str.strip() removes, 0218's list) and zero-width characters (U+200B-U+200D, U+2060, U+FEFF) only.
  if jsonb_typeof(m_spec -> 'inputs' -> 'prompt_required') = 'array' and (m_spec -> 'inputs' -> 'prompt_required') ? cap
     and regexp_replace(coalesce(p_params ->> 'prompt', ''),
           '[' || chr(9) || '-' || chr(13) || chr(28) || '-' || chr(31) || ' ' || chr(133) || chr(160) || chr(5760)
               || chr(8192) || '-' || chr(8205) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(8288)
               || chr(12288) || chr(65279) || ']', '', 'g') = '' then
    perform public.creative_refuse('prompt_required',
      format('%s needs words for %s; describe the motion or the shot', mdl, cap), 'NS400');
  end if;
$hunk$;
begin
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
    into h from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h <> all (array['8d91114006869da1186185dff517dd4f', '0bdb994f7c7e46780dc5fb145a306324']) then
    raise notice 'rollback 0272: creative_price is not 0272''s body (md5 %); nothing changed', h;
    return;
  end if;
  if strpos(body, hunk) = 0 then
    raise exception 'rollback 0272: the md5 is 0272''s but the hunk text is not found; read the live body first';
  end if;
  execute replace(body, hunk, '');
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
    into h from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h <> all (array['1a684c0853ea1851223265336c09cc85', '41f905d22c0af2b950ad856f8d8d4a7e']) then
    raise exception 'rollback 0272: what remains is neither 0228''s nor 0265''s creative_price (md5 %)', h;
  end if;
end
$rb$;

revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- Verify: the first column is true on 0228's base, the second on 0265's; exactly one should read true.
--   select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) = '1a684c0853ea1851223265336c09cc85' as is_0228s,
--          md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) = '41f905d22c0af2b950ad856f8d8d4a7e' as is_0265s
--     from pg_proc where oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
