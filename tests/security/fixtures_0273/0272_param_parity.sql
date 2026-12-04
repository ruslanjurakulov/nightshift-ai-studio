-- 0272_param_parity.sql — the quote refuses, before anything is held, the requests the worker would refuse before the vendor call.
--
-- *** LIVE ON APPLY. *** It changes ONE function that exists there (creative_price), by inserting one marked hunk at one anchor, and
-- adds nothing else. It writes no row and grants nothing. It refuses MORE requests; it never prices one differently.
--
-- EVIDENCE (docs/studio/S9_PARAM_PARITY.md, measured in the security lab on real registry rows, 2026-11-28). 109 cases were accepted
--   by the quote and created as jobs, then refused by the worker (RegistryAdapter.submit, bad_request) before any vendor call: a job
--   that failed after the person pressed Create. Two of them failed live on minimax-h3 (job 68b4954e: i2v with no words; 26c86c62: i2v
--   with a shape). tests/security/test_sec_param_parity.py now runs the same measurement over every registry model and every
--   capability the quote sells (3800+ cases), and it found one more rule of the same kind: a speech job with no voice of the account.
-- DIAGNOSIS. Each refusal was a rule an adapter applies in code that the registry did not state, so creative_price could not read it:
--   G2  minimax-h3 x4, happyhorse-1.1, vidu-q3-pro/turbo, grok-imagine-video-1.5 (+lite): an i2v clip keeps the picture's own shape,
--       and the adapter refuses any aspect_ratio. The registry could not say "no shape": 0155's CASE read an empty per-capability
--       list as "use aspect_ratios".
--   G3  minimax-h3 x4, ltx-2.x x4: words are required on i2v too (blank = white space and zero-width characters only).
--   G4  luma-ray-3.2: an i2v clip is 5 s only.
--   G5  pika-pikaframes: an i2v needs a last picture.
--   G7  ltx-2.5-fast, ltx-2.3-fast: 12 to 20 s only at 720p and 1080p.
--   G8  elevenlabs speech x4: a voice of the account (20 letters and digits) is required; 0228's creative_params_problem lets a tts
--       job through with none, or with any 1-64 character name.
--   G6 (wan-2.7 i2v, the adapter needs an https URL and the worker hands over a local file) is no quote rule: the registry stops
--   listing i2v for it. G1 (image_size never reaches the adapter) is the worker's bug, fixed by PR #999, not here.
-- CHANGE. The registry now states each rule as data (schemas/model_registry.schema.json, modules/model_registry.py ModelEntry.problems
--   reads the same fields, and the Studio form does too, so it does not offer the option):
--     spec.aspect_ratios_by_capability.<cap> = []      no shape at all (i2v only)
--     spec.inputs.prompt_required  (array)              words required for these capabilities
--     spec.inputs.voice_required   (array)              a voice of the account required for these capabilities
--     spec.inputs.end_frame_required (true)             an i2v needs end_asset_id
--     spec.limits.durations_s_by_capability {cap: [..]} the lengths for one capability
--     spec.limits.durations_s_by_resolution {res: [..]} the lengths at one resolution (none named = default_resolution's)
--   (inputs and limits are where sellable_models and operator_preview_models already project the whole object, so the Studio reads
--   the new fields with no projection change.) creative_price gets ONE hunk, before 0155's shape check, that refuses each of these
--   with a sentence naming the fix: invalid_params for a shape, a length, an end frame and a voice, and prompt_required (the word the
--   web route already answers for minimax-h3) for words. Nothing else in the function changes; creative_params_problem is untouched.
--   A spec without these fields (every model before the registry --sync) is quoted exactly as before.
--
-- REPLACES (md5 drift guard, folded as 0248 does: comments stripped, then white space folded; this file accepts ONLY these bodies, or
-- its own result on a replay):
--   creative_price, base A (0228)          before 1a684c0853ea1851223265336c09cc85, after 8d91114006869da1186185dff517dd4f
--   creative_price, base B (0228 + 0265)   before 41f905d22c0af2b950ad856f8d8d4a7e, after 0bdb994f7c7e46780dc5fb145a306324
--   0265 (#988, "operator preview priced by picture size") may be applied before or after this file: its hunks are in the preview
--   rate, far from this one, and both bases carry this file's anchor. (0265's own guard reads the unfolded md5 of 0228's body, so
--   0265 applied AFTER this file refuses; apply 0265 first when both are pending. docs/MIGRATIONS.md, 0272.)
-- NUMBER. 0272 (assigned by Atlas for stream S9). Needs 0228's creative_price (with 0155, 0159, 0218 and 0224 under it).
-- Backslash-free: this file contains no backslash. The hunk is text inserted by replace() into the body pg_get_functiondef returns
--   (0259's and 0260's technique), so 0218's regexes in the body are never retyped; the blank-prompt class is built with chr().
-- Rollback: docs/sql/rollback_0272_param_parity.sql (owner-applied; takes the hunk out and checks the base's md5).

-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  if to_regprocedure('public.creative_price(uuid, text, text, jsonb)') is null
     or to_regprocedure('public.credits_per_unit_now(text)') is null then
    raise exception '0272 needs 0228''s creative_price (on 0224): apply them first';
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
    into h from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h <> all (array['1a684c0853ea1851223265336c09cc85', '41f905d22c0af2b950ad856f8d8d4a7e', '8d91114006869da1186185dff517dd4f', '0bdb994f7c7e46780dc5fb145a306324']) then
    raise exception '0272 found a creative_price() that is neither 0228''s body, nor 0228''s with 0265''s, nor 0272''s (md5 %): read the live body first', h;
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
-- End state
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  h text;
  r record;
begin
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
    into h from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h <> all (array['8d91114006869da1186185dff517dd4f', '0bdb994f7c7e46780dc5fb145a306324']) then
    raise exception '0272 end state: creative_price is not 0272''s body on either base (md5 %)', h;
  end if;
  for r in select * from unnest(array['anon', 'authenticated', 'service_role']) role_ loop
    if has_function_privilege(r.role_, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE') then
      raise exception '0272 end state: % can call creative_price', r.role_;
    end if;
  end loop;
  if not (select p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=public, pg_temp%'
            from pg_proc p where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure) then
    raise exception '0272 end state: creative_price lost its security definer or pinned search_path';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) in ('8d91114006869da1186185dff517dd4f', '0bdb994f7c7e46780dc5fb145a306324') as price_is_0272s,
--     (select position('-- 0272 (parameter parity' in prosrc) > 0 from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) as hunk_is_in,
--     not has_function_privilege('authenticated', 'public.creative_price(uuid,text,text,jsonb)', 'EXECUTE') as members_cannot_quote_directly;
