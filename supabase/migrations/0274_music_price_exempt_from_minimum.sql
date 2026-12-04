-- 0274_music_price_exempt_from_minimum.sql — music is sold at its own price (the owner's option B: exempt from job_minimum), held
-- at that price raised to job_minimum, and Lyria 3.5 is priced at 24 credits a track and open to every plan (no entitlement).
-- Stream S6; number assigned by Atlas. Stacked on 0267 (music in the job-path lists), which must be live first.
--
-- *** LIVE ON APPLY. *** It changes NO quote, hold or charge of any capability but music. It replaces two functions with marked 0274
--   hunks, writes one credit_prices row and one model_registry value; no grant changes.
--
-- EVIDENCE (read on this branch: main through 0261 plus 0267, no later file in supabase/migrations; measured in a PG16 lab with every
--   migration applied, 2026-12-04).
--   * Quote. creative_price (0228's body, the latest replacer; 0230's fingerprint 1a684c0853ea1851223265336c09cc85) raises every
--     positive price to credits_round_up(job_minimum): `price := greatest(price, minimum)`. A music track priced below the minimum
--     would be quoted, held and charged at the minimum.
--   * Create. create_creative_job (0231's body, 0230's fingerprint bb7c09fade56559b257d0ddb606d043d; 88c83aa87050731c96ce8a0a5bb28b0a
--     is the white-space-folded md5 that 0231 pins, comments kept) holds exactly the quote through creative_platform_reserve (0192)
--     -> reserve_credits (0226), which refuses any hold below credits_round_up(job_minimum) (22023), and writes the quote as
--     quoted_credits.
--   * Capture. finish_creative_job (0126) captures credits_round_up(coalesce(p_charge, quoted_credits)), refuses a charge above
--     quoted_credits, and capture_credits (0020) releases the rest of the hold in the same transaction. creative_end_locked (0036)
--     releases the whole hold on a failure, a cancel or an expiry. Neither reads the hold's size, so a hold above quoted_credits is
--     captured down to it.
--   * Precedent. The brand scan (0226's request_brand_scan) holds greatest(price, job_minimum) and captures the price: the same
--     shape, for one capability.
-- CHANGE.
--   1. creative_price: 0228's body, three marked hunks (a variable, the minimum, the answer). For cap = 'music' the price is NOT
--      raised to job_minimum; the quote names the minimum it applied as 0 and carries `hold` = greatest(price,
--      credits_round_up(job_minimum)). Every other capability is raised exactly as before and its quote carries no `hold` key.
--   2. create_creative_job: 0231's body, two marked hunks (a variable, the hold). The hold is greatest(price, q.hold): the price
--      for every quote without a hold, and for music the price raised to job_minimum. quoted_credits stays the price (writing the hold there would charge
--      it). routed_credits, the max_credits check and the job log keep reading the price.
--   3. credit_prices: model_google_lyria_3_5_request = 8 credits per unit with margin 2.0, sold at 8 x (1 + 2.0) = 24 credits a track
--      (creative_price's own arithmetic). Inserted, or updated where a row exists (a NOTICE names what it was, in credits).
--   4. model_registry: google-lyria-3.5 needs no plan entitlement (it was models_audio:premium). Written as NULL, which every reader
--      takes as 'any' (creative_price, 0162/0191/0192/0219's lists: coalesce(entitlement, 'any'); the app: null or "any"), because
--      NULL is what schemas/model_registry.json says (its schema allows null or models_<output>:<tier>, never the word any) and the
--      sync copies that column: written as 'any', the next sync would turn it into NULL anyway. A database where the row is not
--      synced yet gets it from the sync (a NOTICE says so).
--   With job_minimum at 30 a track is quoted 24, held 30, charged 24, and 6 go back; a failed track gives all 30 back. With a
--   job_minimum at or below 24 the hold is the price. The arithmetic is creative_price's; nothing here hard-codes a hold.
--   Not changed: every other refusal, the gates (0142, 0192/0196, 0208, 0230), the dated price (0224: a dated row in force for this
--   unit would win; the end state refuses that), finish_creative_job, reserve_credits, the router, the film's price.
-- REPLACES (drift guard: 0230's fingerprint, every `--` comment cut to the end of its line, chr(10) or chr(13), then white space
--   folded; the pattern is written [-][-] so that no literal in this file holds two dashes in a row):
--   creative_price(uuid, text, text, jsonb)   0228's 1a684c0853ea1851223265336c09cc85 -> 0274's 585c4a6ad777b9103bf80ea53997b5f8
--     (folded only: 33bb0ea77aedd1ffc3df339034adc6d3 -> 836bb0c310a702aa67ee1d5b5ec6c676). No file after 0228 replaces it.
--   create_creative_job(uuid, text, text, jsonb, text, text, numeric)   0231's bb7c09fade56559b257d0ddb606d043d -> 0274's
--     a965207a7bf3b1c7402cfbfe208d346c (folded only: 88c83aa87050731c96ce8a0a5bb28b0a -> 82e7be2c705d4e42ee411474a71080c9). No file
--     after 0231 replaces it.
--   A replay of 0274 is a no-op. A replay of 0228 or 0231 refuses while 0274 is on (their guards); a replay of an older file that
--   replaces either without a guard puts an older body back: apply the chain after it again, ending with 0228, 0231 and 0274.
-- ORDER. Apply after 0267 (and so after 0228, 0230, 0231, 0238 and every file through 0261). The guard refuses where sellable_models
--   does not know music yet (0267 not applied): a priced music model would be sold by exact jobs while the model list and the
--   router raise 22023 for it.
-- No backslash anywhere in this file (0219's header): creative_price's body carries 0218's prompt regexes, written as
--   @@0274_BACKSLASH@@ and put back with chr(92) (0224's and 0228's technique); the end state checks the md5 of what results.
-- Rollback: docs/sql/rollback_0274_music_price_exempt_from_minimum.sql (owner-applied; refuses while a music job holds credits, else
--   puts 0228's and 0231's bodies back, removes this file's price row and puts the premium entitlement back).

-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

do $$
declare
  h text;
  n bigint;
begin
  if to_regprocedure('public.creative_price(uuid, text, text, jsonb)') is null
     or to_regprocedure('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)') is null
     or to_regprocedure('public.credits_per_unit_now(text)') is null then
    raise exception '0274 needs 0228 (creative_price), 0231 (create_creative_job) and 0224 (credits_per_unit_now): apply them first';
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h is null or h <> all (array['1a684c0853ea1851223265336c09cc85', '585c4a6ad777b9103bf80ea53997b5f8']) then
    raise exception '0274 found a creative_price() that is neither 0228''s body nor 0274''s (md5 %): a migration after 0228 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)'::regprocedure;
  if h is null or h <> all (array['bb7c09fade56559b257d0ddb606d043d', 'a965207a7bf3b1c7402cfbfe208d346c']) then
    raise exception '0274 found a create_creative_job() that is neither 0231''s body nor 0274''s (md5 %): a migration after 0231 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  -- 0267 first: without it sellable_models raises 22023 for music, and a priced music model could be bought but not listed.
  begin
    select count(*) into n from public.sellable_models('music', 'web');
  exception when sqlstate '22023' then
    raise exception '0274 needs 0267 (sellable_models knows music): apply 0267_music_in_job_path_lists.sql first';
  end;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. creative_price: 0228's body, three marked hunks (0274)
-- ───────────────────────────────────────────────────────────────────────────

do $cp$
begin
  execute replace($cp0274$create or replace function public.creative_price(
  p_org uuid, p_capability text, p_model text, p_params jsonb
) returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cap     text := lower(btrim(coalesce(p_capability, '')));
  mdl     text := lower(btrim(coalesce(p_model, '')));
  problem text;
  m_unit  text;
  m_ent   text;
  m_spec  jsonb;
  m_found boolean := false;
  rate    public.credit_prices;
  floor_c numeric;
  qty     numeric;
  price   numeric;
  minimum numeric := 0;
  longest numeric;
  tier    text;
  vby     text;
  vres    text;
  vaud    text;
  variant jsonb := '{}'::jsonb;
  -- 0139: whether this quote is an operator preview (see creative_operator_preview).
  m_avail text;
  preview boolean := false;
  -- 0149: the vendor's figure for exactly the setting a preview is quoted at, and that figure as a number.
  vusd    jsonb;
  vcost   numeric;
  -- 0208: the picture size this quote is for (spec.pricing.variants.by = image_size).
  vsize   text;
  -- 0218: a limit from the model's spec, and the prompt's length in the worker's units.
  lim     numeric;
  units   integer;
  -- 0274: what a music job holds while it runs (job_minimum is a floor under the hold, never under a music price).
  hold    numeric;
begin
  if cap !~ '^[a-z][a-z0-9_]{0,31}$' then
    perform public.creative_refuse('invalid_params', 'capability is required');
  end if;
  if not public.creative_capability_supported(cap) then
    perform public.creative_refuse('capability_not_supported',
      format('%s cannot be generated yet on this deployment', cap));
  end if;
  if mdl !~ '^[a-z0-9][a-z0-9._-]{0,63}$' then
    perform public.creative_refuse('invalid_params', 'model is required');
  end if;
  problem := public.creative_params_problem(cap, p_params);
  if problem is not null then
    perform public.creative_refuse('invalid_params', problem);
  end if;
  -- The input picture, recording or video (and an end frame) must be this
  -- organization's, live, and usable.
  problem := public.creative_source_problem(p_org, cap, p_params);
  if problem is not null then
    perform public.creative_refuse('source_unavailable', problem);
  end if;
  -- The style kit must be this organization's.
  problem := public.creative_style_problem(p_org, cap, p_params);
  if problem is not null then
    perform public.creative_refuse('style_unavailable', problem);
  end if;

  -- Never "allow every model" when the registry is not there (see 0036).
  if to_regclass('public.model_registry') is null then
    perform public.creative_refuse('registry_missing',
      'the model registry (migration 0035) is not applied on this deployment');
  end if;
  select true, r.credit_unit, r.entitlement, r.spec, r.availability
    into m_found, m_unit, m_ent, m_spec, m_avail
    from public.model_registry r
   where r.id = mdl
     -- 0139: or a hidden model the registry marks operator_preview, for a platform admin in the operator's own credits-exempt
     -- organization only (creative_operator_preview). Everyone else is answered exactly as before: model_not_sellable.
     and (r.availability in ('beta', 'ga') or public.creative_operator_preview(p_org, r.availability, r.spec))
     and r.verified_at is not null
     -- 0125: the same date, so a model named directly is not quoted either.
     and not public.model_past_shutdown(r.spec)
     and cap = any (r.capabilities);
  if not coalesce(m_found, false) then
    perform public.creative_refuse('model_not_sellable',
      format('%s is not available for %s', mdl, cap));
  end if;
  -- 0139: a model that is not beta or ga got here only through creative_operator_preview.
  preview := m_avail not in ('beta', 'ga');
  -- 0124: the owner temporarily switched this model (or its provider) off. Refused before anything is priced, held or charged,
  -- and never answered with another model: the person chooses. model_is_available is TRUE for every model until the switches
  -- are put in force.
  if not public.model_is_available(mdl) then
    perform public.creative_refuse('model_temporarily_off',
      format('%s is temporarily unavailable', mdl));
  end if;
  -- 0139: a plan entitlement is what a customer's plan buys; the operator's own organization has no plan, and its preview is not a sale.
  if not preview and coalesce(m_ent, 'any') not in ('any', 'paid') then
    perform public.creative_refuse('entitlement_required',
      format('%s needs the %s entitlement', mdl, m_ent));
  end if;
  if m_ent = 'paid' and not public.credits_exempt(p_org)
     and not exists (select 1 from public.credit_transactions t
                      where t.org_id = p_org and t.kind = 'purchase') then
    perform public.creative_refuse('entitlement_required',
      format('%s is available after the organization''s first credit purchase', mdl));
  end if;
  -- A factor the model was not proven (and priced) for is not sold.
  if cap = 'upscale'
     and not coalesce(jsonb_typeof(m_spec -> 'upscale_factors') = 'array'
                      and (m_spec -> 'upscale_factors') @> (p_params -> 'factor'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer a %sx upscale', mdl, p_params ->> 'factor'));
  end if;
  -- Nor a language the model was not proven (and listed) for.
  if cap = 'dub'
     and not coalesce(jsonb_typeof(m_spec -> 'languages') = 'array'
                      and (m_spec -> 'languages') @> jsonb_build_array(p_params ->> 'target_language'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not dub into %s', mdl, p_params ->> 'target_language'));
  end if;
  -- Nor a spoken language the model was not proven (and listed) for. No
  -- language at all is allowed: the provider detects it.
  if cap = 'captions' and p_params ? 'language'
     and not coalesce(jsonb_typeof(m_spec -> 'languages') = 'array'
                      and (m_spec -> 'languages') @> jsonb_build_array(p_params ->> 'language'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not transcribe %s', mdl, p_params ->> 'language'));
  end if;
  -- Nor a video target the model was not proven (and listed) for.
  if cap = 'video_upscale'
     and not coalesce(jsonb_typeof(m_spec -> 'upscale_targets') = 'array'
                      and (m_spec -> 'upscale_targets') @> jsonb_build_array(p_params ->> 'target_resolution'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not upscale a video to %s', mdl, p_params ->> 'target_resolution'));
  end if;
  -- 0099: nor a shape to extend a picture to, or a light, that the model was
  -- not proven (and listed) for. A free prompt for a relight needs no list.
  if cap = 'expand'
     and not coalesce(jsonb_typeof(m_spec -> 'aspect_ratios_by_capability' -> 'expand') = 'array'
                      and (m_spec -> 'aspect_ratios_by_capability' -> 'expand') @> jsonb_build_array(p_params ->> 'aspect_ratio'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not extend a picture to %s', mdl, p_params ->> 'aspect_ratio'));
  end if;
  if cap = 'relight' and p_params ? 'look'
     and not coalesce(jsonb_typeof(m_spec -> 'relight_looks') = 'array'
                      and (m_spec -> 'relight_looks') @> jsonb_build_array(p_params ->> 'look'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer the %s light', mdl, p_params ->> 'look'));
  end if;
  -- 0100: nor a shape to reframe a video to that the model was not proven (and
  -- listed) for.
  if cap = 'video_reframe'
     and not coalesce(jsonb_typeof(m_spec -> 'aspect_ratios_by_capability' -> 'video_reframe') = 'array'
                      and (m_spec -> 'aspect_ratios_by_capability' -> 'video_reframe') @> jsonb_build_array(p_params ->> 'aspect_ratio'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not reframe a video to %s', mdl, p_params ->> 'aspect_ratio'));
  end if;
  -- 0155: nor any shape the model does not list for this capability: spec.aspect_ratios_by_capability[cap] when it names
  -- some, else spec.aspect_ratios, the same list the worker checks before it calls the vendor (ModelEntry.aspects_for). An
  -- empty list is a model that makes its own shape, so any shape is refused. Refused here, before anything is held, rather
  -- than by the worker after the job was queued. Each branch casts nothing: the CASE decides the order, not an `and`.
  if p_params ? 'aspect_ratio'
     and not coalesce(case
                        when jsonb_typeof(m_spec -> 'aspect_ratios_by_capability' -> cap) = 'array'
                             and m_spec -> 'aspect_ratios_by_capability' -> cap <> '[]'::jsonb
                          then (m_spec -> 'aspect_ratios_by_capability' -> cap) @> jsonb_build_array(p_params ->> 'aspect_ratio')
                        when jsonb_typeof(m_spec -> 'aspect_ratios') = 'array'
                          then (m_spec -> 'aspect_ratios') @> jsonb_build_array(p_params ->> 'aspect_ratio')
                      end, false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer the %s shape for %s', mdl, p_params ->> 'aspect_ratio', cap));
  end if;
  -- 0159: nor a clip length the model does not list (spec.durations_s), the list the worker checks before it calls the vendor
  -- (ModelEntry.problems: "duration <n>s is not offered by <model>"). A spec with no list, or an empty one, refuses every length (never
  -- "any length is fine"). Only when the request names one: creative_params_problem requires it for t2v, i2v, sfx and music and refuses
  -- it on every other tool. Refused here, before anything is held, rather than by the worker after the job was queued.
  if p_params ? 'duration_s'
     and not coalesce(jsonb_typeof(m_spec -> 'durations_s') = 'array'
                      and (m_spec -> 'durations_s') @> jsonb_build_array(p_params -> 'duration_s'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer a %s-second clip for %s', mdl, p_params ->> 'duration_s', cap));
  end if;
  -- Nor an ending on a model that would drop it.
  if p_params ? 'end_asset_id' and coalesce(m_spec -> 'end_frame', 'false'::jsonb) <> 'true'::jsonb then
    perform public.creative_refuse('invalid_params',
      format('%s cannot end a clip on a chosen picture', mdl));
  end if;
  -- 0218: nor a setting the model's adapter would drop, nor a prompt longer than the model takes. Before 0218 each was quoted, held and
  -- queued, and then either refused by the worker after the hold (the length) or sent without the setting while the person paid for
  -- it (CLAUDE.md #4). Refused here, before anything is held, on every path that prices through this function (the Studio, the API,
  -- MCP, the router, Film).
  -- A seed never gets here: creative_params_problem refuses it, seed_not_supported, before any model is read (and before routing).
  -- A negative prompt only for a model whose adapter puts it in the vendor's request: the registry's takes_negative_prompt, which the
  -- sync copies into spec and modules/model_registry.py checks against the adapter. No statement = does not take one. Blank text is no
  -- negative prompt: only white space, every character Python's str.strip() removes (the worker's test), counts as blank.
  if coalesce(p_params ->> 'negative_prompt', '') ~ '[^@@0274_BACKSLASH@@t@@0274_BACKSLASH@@n@@0274_BACKSLASH@@u000b@@0274_BACKSLASH@@f@@0274_BACKSLASH@@r@@0274_BACKSLASH@@u001c-@@0274_BACKSLASH@@u001f @@0274_BACKSLASH@@u0085@@0274_BACKSLASH@@u00a0@@0274_BACKSLASH@@u1680@@0274_BACKSLASH@@u2000-@@0274_BACKSLASH@@u200a@@0274_BACKSLASH@@u2028@@0274_BACKSLASH@@u2029@@0274_BACKSLASH@@u202f@@0274_BACKSLASH@@u205f@@0274_BACKSLASH@@u3000]'
     and coalesce(m_spec -> 'takes_negative_prompt', 'false'::jsonb) <> 'true'::jsonb then
    perform public.creative_refuse('negative_prompt_not_supported',
      format('%s does not take a negative prompt; remove it or choose a model that does', mdl), 'NS400');
  end if;
  -- The prompt against the model's own limits.max_prompt_chars, in UTF-16 code units, the worker's unit (model_registry.prompt_units):
  -- one per character, two for a character outside the Basic Multilingual Plane (an emoji). A spec that states no positive number is
  -- held to creative_params_problem's 4000 only (every registry entry states one; the Verify block lists any row that does not).
  lim := case when jsonb_typeof(m_spec -> 'limits' -> 'max_prompt_chars') = 'number'
              then (m_spec -> 'limits' ->> 'max_prompt_chars')::numeric end;
  if lim > 0 and jsonb_typeof(p_params -> 'prompt') = 'string' then
    units := 2 * char_length(p_params ->> 'prompt')
             - char_length(regexp_replace(p_params ->> 'prompt', '[@@0274_BACKSLASH@@U00010000-@@0274_BACKSLASH@@U0010FFFF]', '', 'g'));
    if units > lim then
      perform public.creative_refuse('prompt_too_long',
        format('%s character%s over this model''s limit of %s; shorten the prompt', units - lim,
               case when units - lim = 1 then '' else 's' end, lim), 'NS400');
    end if;
  end if;
  -- The negative prompt against limits.max_negative_prompt_chars where the adapter has one of its own (Krea: 1024), in characters
  -- (code points), the way that adapter counts it.
  lim := case when jsonb_typeof(m_spec -> 'limits' -> 'max_negative_prompt_chars') = 'number'
              then (m_spec -> 'limits' ->> 'max_negative_prompt_chars')::numeric end;
  if lim > 0 and char_length(p_params ->> 'negative_prompt') > lim then
    perform public.creative_refuse('prompt_too_long',
      format('%s character%s over this model''s limit of %s for a negative prompt; shorten it',
             char_length(p_params ->> 'negative_prompt') - lim,
             case when char_length(p_params ->> 'negative_prompt') - lim = 1 then '' else 's' end, lim), 'NS400');
  end if;

  -- A quality the model does not offer is refused, never ignored: the
  -- provider would bill its own default under the quoted price (0060).
  if p_params ? 'quality'
     and not coalesce(jsonb_typeof(m_spec -> 'qualities') = 'array'
                      and (m_spec -> 'qualities') @> jsonb_build_array(p_params ->> 'quality'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer the %s quality', mdl, p_params ->> 'quality'));
  end if;

  -- One price per target when the registry prices the targets apart
  -- (model_registry.credit_unit_for): a target without its own row is
  -- unpriced, never sold at another target's rate.
  if cap = 'video_upscale' and m_unit is not null
     and m_spec -> 'pricing' -> 'variants' ->> 'by' = 'upscale_target' then
    m_unit := m_unit || '_' || regexp_replace(lower(p_params ->> 'target_resolution'), '[^a-z0-9]', '_', 'g');
  end if;
  -- One price per quality tier when the registry prices the tiers apart
  -- (model_registry.credit_unit_for: model_<id>_<unit>_<tier>). No tier named
  -- = medium, the same tier the worker sends; a tier without its own row is
  -- unpriced, never sold at another tier's rate and never at 0.
  if cap in ('t2i', 'edit') and m_unit is not null
     and m_spec -> 'pricing' -> 'variants' ->> 'by' = 'quality' then
    tier := coalesce(p_params ->> 'quality', 'medium');
    if not coalesce(jsonb_typeof(m_spec -> 'qualities') = 'array'
                    and (m_spec -> 'qualities') @> jsonb_build_array(tier), false) then
      perform public.creative_refuse('invalid_params',
        format('%s does not offer the %s quality', mdl, tier));
    end if;
    m_unit := m_unit || '_' || regexp_replace(lower(tier), '[^a-z0-9]', '_', 'g');
  end if;
  -- 0208: a picture size only on a model whose price follows it (spec.pricing.variants.by = image_size) and that lists the size
  -- (spec.image_sizes, the list the worker checks: ModelEntry.problems "image size <s> is not offered by <model>"). On any other
  -- model the size would reach a vendor that bills its own way under a price that was not read for it: refused, never ignored.
  if p_params ? 'image_size'
     and (coalesce(m_spec -> 'pricing' -> 'variants' ->> 'by', '') <> 'image_size'
          or not coalesce(jsonb_typeof(m_spec -> 'image_sizes') = 'array'
                          and (m_spec -> 'image_sizes') @> jsonb_build_array(p_params ->> 'image_size'), false)) then
    perform public.creative_refuse('invalid_params',
      format('%s does not offer the %s size', mdl, p_params ->> 'image_size'));
  end if;
  -- 0208: one price per size when the registry prices the sizes apart (model_registry.credit_unit_for: model_<id>_<unit>_<size>).
  -- The size must be named: the worker sends it as the vendor's imageSize, and with none the vendor makes (and bills) its own
  -- default under a price read for no size. A size without its own row is unpriced: never another size's rate, never the base row.
  if cap in ('t2i', 'edit') and m_unit is not null
     and m_spec -> 'pricing' -> 'variants' ->> 'by' = 'image_size' then
    vsize := p_params ->> 'image_size';
    if vsize is null then
      perform public.creative_refuse('invalid_params',
        format('%s is sold by picture size: name image_size', mdl));
    end if;
    m_unit := m_unit || '_' || regexp_replace(lower(vsize), '[^a-z0-9]', '_', 'g');
  end if;
  -- The video settings (0070).
  if cap in ('t2v', 'i2v') then
    vby := m_spec -> 'pricing' -> 'variants' ->> 'by';
    -- A resolution the model does not list is refused, never ignored: the
    -- vendor would render (and bill) something else under the quoted price.
    if p_params ? 'resolution'
       and not coalesce(jsonb_typeof(m_spec -> 'resolutions') = 'array'
                        and (m_spec -> 'resolutions') @> jsonb_build_array(p_params ->> 'resolution'), false) then
      perform public.creative_refuse('invalid_params',
        format('%s does not offer %s', mdl, p_params ->> 'resolution'));
    end if;
    -- A soundtrack choice only on a model that prices it apart (the worker
    -- sends the flag for no other), and only if it makes sound at all.
    if p_params ? 'audio'
       and (coalesce(vby, '') not in ('audio', 'resolution_audio')
            or coalesce(m_spec -> 'audio_out', 'false'::jsonb) <> 'true'::jsonb) then
      perform public.creative_refuse('invalid_params',
        format('%s does not offer a choice of sound', mdl));
    end if;
    -- One price per setting when the registry prices the settings apart
    -- (model_registry.credit_unit_for: model_<id>_<unit>_<resolution>_<silent|audio>).
    -- No resolution named = the model's pinned one and no audio = silent, the
    -- same the worker sends. A resolution variant counts only for a model that
    -- pins one (Veo and Wan 3.0 are still sold by their base row). A setting
    -- without its own row is unpriced, never another setting's rate, never 0.
    if m_unit is not null
       and (coalesce(vby, '') in ('audio', 'resolution_audio')
            or (coalesce(vby, '') = 'resolution' and nullif(m_spec ->> 'default_resolution', '') is not null)) then
      if vby in ('resolution', 'resolution_audio') then
        vres := coalesce(p_params ->> 'resolution', nullif(m_spec ->> 'default_resolution', ''));
        if vres is null then
          perform public.creative_refuse('unpriced',
            format('%s has no credit price yet; a platform admin sets it on the Credits page', mdl));
        end if;
      end if;
      if vby in ('audio', 'resolution_audio') then
        vaud := case when coalesce((p_params ->> 'audio')::boolean, false) then 'audio' else 'silent' end;
      end if;
      m_unit := m_unit || '_' || regexp_replace(lower(concat_ws('_', vres, vaud)), '[^a-z0-9]', '_', 'g');
      variant := jsonb_strip_nulls(jsonb_build_object(
        'resolution', vres, 'audio', case when vaud is null then null else vaud = 'audio' end));
    end if;
  end if;
  -- 0156: creative_params_problem now takes every resolution name the registry can list, and the video settings above refused one the
  -- model does not list. A name it refused before 0156 (anything but 480p 540p 720p 1080p 1440p 2160p) is sold ONLY at its own
  -- variant's price, the unit model_<id>_<unit>_<resolution> the settings above chose: never by a base row whose figure was read for
  -- another resolution (Veo 3.1 pins no resolution, so 0070 sells it by its base row, and its 4k costs the vendor more), never at one
  -- flat price, never on a capability that has no resolution variants. Refused before any rate is read, the preview's included.
  if p_params ? 'resolution' and (p_params ->> 'resolution') !~ '^(480|540|720|1080|1440|2160)p$'
     and not (variant ? 'resolution') then
    if cap not in ('t2v', 'i2v') then
      perform public.creative_refuse('invalid_params', format('%s does not offer %s', mdl, p_params ->> 'resolution'));
    end if;
    perform public.creative_refuse('unpriced',
      format('%s is not sold at %s yet: that resolution has no price of its own', mdl, p_params ->> 'resolution'));
  end if;
  if m_unit is not null then
    select * into rate from public.credit_prices where unit = m_unit;
    rate.credits_per_unit := public.credits_per_unit_now(rate.unit);  -- 0224: a dated price (credit_price_schedule) once it is in force
  end if;
  -- 0139: a preview with no credit price is priced at the vendor's own cost (1 credit = 1 US cent, the convention of
  -- docs/sql/prices_2026_10_01.sql, no margin) from the reviewed registry figure, for the job's record only: the exempt
  -- organization holds and pays nothing (reserve_credits answers exempt). No credit_prices row is written, so nothing goes on
  -- sale. A figure the registry does not state stays unpriced.
  -- 0149: the figure is the one for exactly what is quoted. A model without variants states one (provider_usd_per_unit). A
  -- model priced by resolution states one per resolution (pricing.variants.prices), and the figure is vres's: the resolution the
  -- video settings above settled on (the request's, else the model's pinned default_resolution), which the job then carries and
  -- the worker sends. A resolution without its own figure is unpriced: never another resolution's figure, never
  -- provider_usd_per_unit. Any other variants.by (audio, resolution_audio, upscale_target ...) stays unpriced.
  -- 0153: a model priced by quality states one figure per tier (pricing.variants.prices), and the figure is tier's: the tier the
  -- quality settings above settled on (the request's, else medium when it names none), the one the quote names, the job carries and
  -- the worker sends. A tier without its own figure is unpriced: never another tier's figure, never provider_usd_per_unit.
  if preview and m_unit is not null and rate.unit is null
     and jsonb_typeof(m_spec -> 'pricing') = 'object' then
    vusd := case
              when not (m_spec -> 'pricing' ? 'variants') then m_spec -> 'pricing' -> 'provider_usd_per_unit'
              when m_spec -> 'pricing' -> 'variants' ->> 'by' = 'resolution' and vres is not null
                then m_spec -> 'pricing' -> 'variants' -> 'prices' -> vres
              when m_spec -> 'pricing' -> 'variants' ->> 'by' = 'quality' and tier is not null
                then m_spec -> 'pricing' -> 'variants' -> 'prices' -> tier
            end;
    -- A figure that is not a JSON number is never cast: the CASE decides the order, not an `and`.
    vcost := case when jsonb_typeof(vusd) = 'number' then (vusd #>> '{}')::numeric end;
    if vcost > 0 and vcost <= 100 then
      rate.unit := m_unit;
      rate.credits_per_unit := vcost * 100;
      rate.margin := 0;
    end if;
  end if;
  if m_unit is null or rate.unit is null then
    perform public.creative_refuse('unpriced',
      format('%s has no credit price yet; a platform admin sets it on the Credits page', mdl));
  end if;

  if cap in ('voice_change', 'dub', 'video_upscale', 'captions', 'video_edit', 'video_reframe', 'video_remove_bg') then
    -- The file's measured length, from the database — never the client's.
    qty := public.creative_source_seconds(p_org, p_params);
  else
    qty := public.creative_quantity(cap, p_params);
  end if;
  -- 0228: a MUSIC model the registry prices per request (spec.pricing.unit = request) is quoted for one request: Lyria 3.5 is
  -- billed "per song" and has no duration. Music only (BR-0228-01/02): any other capability keeps its own quantity and every check
  -- after this one, so a region edit is still one request per region and a video op still meets its longest input. A music model
  -- priced any other way still needs its duration, named as the fix (hunk 3).
  if cap = 'music' and m_spec -> 'pricing' ->> 'unit' = 'request' then
    qty := 1;
  elsif cap = 'music' and not p_params ? 'duration_s' then
    perform public.creative_refuse('invalid_params',
      format('%s is sold by the second: duration_s (a whole number of seconds from 1 to 60) is required', mdl));
  end if;
  if qty is null or qty <= 0 then
    -- Unknown is never priced as 0 (CLAUDE.md #5).
    perform public.creative_refuse('source_unavailable', 'the length of the source is not known, so it cannot be priced');
  end if;
  if cap = 'video_upscale' then
    -- The vendor's longest input, as the registry states it: a model that
    -- states none is not sold a length it may refuse after the hold.
    longest := case when jsonb_typeof(m_spec -> 'limits' -> 'max_source_seconds') = 'number'
                    then (m_spec -> 'limits' ->> 'max_source_seconds')::numeric end;
    if longest is null or longest <= 0 then
      perform public.creative_refuse('model_not_sellable',
        format('%s does not state the longest video it takes', mdl));
    end if;
    if qty > longest then
      perform public.creative_refuse('source_unavailable',
        format('this model upscales videos of up to %s seconds; trim this one first', longest));
    end if;
  end if;
  if cap in ('video_edit', 'video_reframe', 'video_remove_bg') then
    -- 0100: the same rule as the upscale's, in the video ops' own words: a model
    -- that states no longest input is not sold a length it may refuse after the hold.
    longest := case when jsonb_typeof(m_spec -> 'limits' -> 'max_source_seconds') = 'number'
                    then (m_spec -> 'limits' ->> 'max_source_seconds')::numeric end;
    if longest is null or longest <= 0 then
      perform public.creative_refuse('model_not_sellable',
        format('%s does not state the longest video it takes', mdl));
    end if;
    if qty > longest then
      perform public.creative_refuse('source_unavailable',
        format('this model takes videos of up to %s seconds; trim this one first', longest));
    end if;
  end if;
  -- Rounded to 6 places before the upward cent, so numeric division noise
  -- never adds a cent (0030 does the same).
  price := public.credits_round_up(round(qty * rate.credits_per_unit * (1 + rate.margin), 6));
  select credits_per_unit into floor_c from public.credit_prices where unit = 'job_minimum';
  if floor_c is not null then
    minimum := public.credits_round_up(floor_c);
  end if;
  -- 0274 (the owner's option B): music is exempt from job_minimum. The quote is the price; the hold is the price raised to
  -- job_minimum, because reserve_credits refuses any hold below it. create_creative_job holds `hold` and writes `credits` as
  -- quoted_credits, so finish_creative_job captures the price and releases the rest; a failure releases all of it. Any other
  -- capability is raised to job_minimum exactly as before, and its quote carries no `hold`.
  if cap = 'music' then
    if price > 0 then
      hold := greatest(price, minimum);
    end if;
    minimum := 0;
  elsif price > 0 then
    price := greatest(price, minimum);
  end if;

  return jsonb_build_object(
    'credits', price, 'exempt', public.credits_exempt(p_org),
    'model', mdl, 'capability', cap, 'unit', rate.unit, 'quantity', qty,
    -- 0084: the rate as charged, never the platform's base rate and margin
    -- apart (every quote, the API's and the routed ones included).
    'credits_per_unit', rate.credits_per_unit * (1 + rate.margin), 'minimum', minimum)
    -- The tier this price is for, so what the person confirms names it.
    || case when tier is null then '{}'::jsonb else jsonb_build_object('quality', tier) end
    -- 0208: the picture size this price is for.
    || case when vsize is null then '{}'::jsonb else jsonb_build_object('image_size', vsize) end
    -- The resolution and soundtrack this price is for (0070).
    || variant
    -- 0139: a preview says so, and the Studio shows it as the operator's record, never as a price on sale.
    || case when preview then jsonb_build_object('preview', true) else '{}'::jsonb end
    -- 0274: a music quote names what is held while it runs (more than the price only when job_minimum is higher).
    || case when hold is null then '{}'::jsonb else jsonb_build_object('hold', hold) end;
end
$$$cp0274$, '@@0274_BACKSLASH@@', chr(92));
end
$cp$;

revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. create_creative_job: 0231's body, two marked hunks (0274)
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.create_creative_job(
  p_org uuid,
  p_capability text,
  p_model text,
  p_params jsonb default '{}'::jsonb,
  p_mode text default 'exact',
  p_idempotency_key text default null,
  p_max_credits numeric default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  uid   uuid := auth.uid();
  md    text := lower(btrim(coalesce(p_mode, 'exact')));
  idem  text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  hash_ text;
  prior public.creative_jobs;
  q     jsonb;
  price numeric;
  jid   uuid := gen_random_uuid();
  ref   text;
  res   jsonb;
  j     public.creative_jobs;
  jparams jsonb;
  -- 0075: the router's pick and the surface it was made for.
  surf  text;
  rt    jsonb;
  -- 0174: the first input this person has not acknowledged, for a model that requires an acknowledgement.
  ack   jsonb;
  -- 0274: what is held, which for music can be more than the price (creative_price's `hold`).
  hold  numeric;
begin
  if uid is null or not public.is_org_member(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The exempt organization's generations are paid by the platform itself,
  -- and every account that existed before 0018 is a member of it: only a
  -- platform owner/admin may spend there (reserve_credits asks for its admins
  -- too, before answering exempt).
  if public.credits_exempt(p_org) and not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501',
      detail = 'generations in the operator''s organization are started by a platform admin';
  end if;
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. Asked of the session's person, an API key's or a connected app's (api_act_as) and a workflow's confirmer
  -- (workflow_advance_locked acts as them), before the account is locked, a replay answered or anything priced or held.
  if not public.is_org_spender(p_org, 'viewer') then
    perform public.creative_refuse('not_a_member', 'you are not a member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if md not in ('exact', 'auto', 'cheap', 'fast', 'quality') then
    perform public.creative_refuse('invalid_params', 'mode must be exact, auto, cheap, fast or quality');
  end if;
  -- Router modes need route_model() and failover, which are not built yet: a
  -- job only ever runs the model the person picked.
  -- 0075: they are built (route_model): this refusal now stands only for a
  -- database without the router.
  if md <> 'exact' and to_regprocedure('public.route_model(text, jsonb, text, uuid, text)') is null then
    perform public.creative_refuse('mode_not_supported',
      'only exact mode (the model you picked) is available on this deployment');
  end if;
  if idem is not null and idem !~ '^[A-Za-z0-9_:.-]{1,255}$' then
    perform public.creative_refuse('invalid_idempotency_key',
      'idempotency key: 1-255 characters of A-Z a-z 0-9 _ : . -');
  end if;
  -- 0231 (Breach 0231-R4-1): keys beginning wf: are a workflow run's own steps ('wf:<run>:<step>', made by workflow_advance_locked).
  -- A key is unique per organization, and run ids are readable by every member, so a member who took a later step's key first made
  -- that step fail (idempotency_conflict) and stopped the run around cancel_workflow_run's rule. Only the exact key the advance is
  -- making now, which it names in a transaction-local setting right before this call, may begin with wf:. No exposed function sets a
  -- setting a caller names, and the API and connected apps make their own keys (api-..., oa-...). Before anything is locked.
  if idem like 'wf:%' and idem is distinct from nullif(current_setting('nightshift.workflow_step_key', true), '') then
    perform public.creative_refuse('invalid_idempotency_key',
      'keys beginning wf: belong to a workflow run''s own steps: choose a key that does not begin with wf:');
  end if;

  -- The org's credit account, locked for the rest of this transaction: every
  -- create (and reserve_credits itself) for this org queues behind it, so two
  -- concurrent creates cannot both spend the same available credits, and a
  -- replay of the same idempotency key finds the first one's committed row.
  perform public.credit_account_lock(p_org);

  hash_ := md5(jsonb_build_object('capability', lower(btrim(coalesce(p_capability, ''))),
                                  'model', lower(btrim(coalesce(p_model, ''))),
                                  'mode', md, 'params', coalesce(p_params, 'null'::jsonb))::text);
  if idem is not null then
    select * into prior from public.creative_jobs
     where org_id = p_org and idempotency_key = idem;
    if found then
      if prior.request_hash is distinct from hash_ then
        perform public.creative_refuse('idempotency_conflict',
          'this idempotency key was used for a different request', 'NS409');
      end if;
      return jsonb_build_object('job', public.creative_job_json(prior), 'replay', true);
    end if;
  end if;

  -- Holds of this org's jobs that nobody will run give their credits back
  -- before this one is checked against the balance.
  perform public.creative_expire_locked(p_org);

  -- 0075: a routed job (auto / cheap / fast / quality) runs the model its quote
  -- named, at the price it showed, and nothing else. Both come back with the
  -- press; the router is asked again here, under the account lock, and a
  -- different pick (a price, a probe or a plan changed since the quote) is
  -- refused for a new quote, never run in its place. The surface is the web
  -- unless api_creative_create said otherwise for this transaction (it can
  -- only narrow the list: the API sells a subset of the web's models).
  if md <> 'exact' then
    if nullif(btrim(coalesce(p_model, '')), '') is null or p_max_credits is null then
      perform public.creative_refuse('invalid_params',
        'a routed job names the model and the price its quote showed: quote first, then confirm both');
    end if;
    surf := coalesce(nullif(current_setting('nightshift.creative_surface', true), ''), 'web');
    if surf not in ('web', 'api', 'mcp') then
      surf := 'web';
    end if;
    rt := public.route_model(p_capability, p_params, md, p_org, surf);
    if (rt ->> 'model') is distinct from lower(btrim(p_model)) then
      perform public.creative_refuse('route_changed',
        'the automatic choice changed since the quote; quote again and confirm the new choice', 'NS409');
    end if;
  end if;

  q := public.creative_price(p_org, p_capability, p_model, p_params);
  price := (q ->> 'credits')::numeric;
  -- 0192: after the price and before 0174's acknowledgement, the ceiling, the hold and the job row: a person who said they are
  -- under 18 is refused every model (adult_only_service), and a requires_adult model is refused to a person without an adult
  -- attestation (adult_attestation_required). The person is auth.uid(): the session, or the key's / grant's person for the API
  -- and MCP (api_act_as). A replay of a job already created was answered above; a routed pick was made without such a model.
  perform public.adult_attestation_gate(uid, q ->> 'model');
  -- 0174: a model whose provider (or the law) makes the person confirm their rights to an input refuses here: after the
  -- price (a model refused anyway never asks) and before the ceiling, the hold and the job row, unless THIS person
  -- acknowledged THIS input in THIS organization at the CURRENT text version (rights_acknowledgement_missing). A replay of
  -- a job already created was answered above.
  ack := public.rights_acknowledgement_missing(p_org, uid, q ->> 'model', p_params);
  if ack is not null then
    perform public.creative_refuse('acknowledgement_required',
      format('kind=%s version=%s subject=%s', ack ->> 'kind', coalesce(ack ->> 'text_version', 'none'), ack ->> 'subject'));
  end if;
  if p_max_credits is not null and price > p_max_credits then
    perform public.creative_refuse('price_changed',
      format('price=%s confirmed=%s', price, p_max_credits), 'NS409');
  end if;

  -- The tier the quote priced is the tier the job carries (0060): stored in
  -- the job's params so the worker sends EXACTLY it and never a default of its
  -- own. Absent from the request = the quote's default, written down here.
  jparams := p_params;
  if q ? 'quality' then
    jparams := coalesce(p_params, '{}'::jsonb) || jsonb_build_object('quality', q ->> 'quality');
  end if;
  -- Likewise the resolution and soundtrack of a video (0070): written down as
  -- priced, so the worker sends exactly them and never a default of its own.
  if q ? 'resolution' then
    jparams := coalesce(jparams, '{}'::jsonb) || jsonb_build_object('resolution', q ->> 'resolution');
  end if;
  if q ? 'audio' then
    jparams := coalesce(jparams, '{}'::jsonb) || jsonb_build_object('audio', (q ->> 'audio')::boolean);
  end if;

  ref := 'cj:' || jid::text;
  if price > 0 then
    -- 0274: a music quote names a hold above its price when job_minimum is higher (music is exempt from the minimum, the hold is
    -- not: reserve_credits refuses one below it). quoted_credits below stays the price, so finish_creative_job captures the price
    -- and releases the rest. Never less than the price; every other quote names no hold and is held at its price, as before.
    hold := greatest(price, coalesce((q ->> 'hold')::numeric, price));
    -- NS402 'insufficient credits' (available=… needed=…) comes from here.
    res := public.creative_platform_reserve(p_org, ref, hold);
    if coalesce((res ->> 'exempt')::boolean, false) then
      ref := null;
    end if;
  else
    ref := null;
  end if;

  insert into public.creative_jobs
    (id, org_id, kind, capability, mode, requested_model, routed_model, params, status,
     payer, credit_ref, credit_unit, quantity, quoted_credits, idempotency_key, request_hash,
     requested_by, expires_at)
  values
    (jid, p_org, 'generate', q ->> 'capability', md, q ->> 'model', q ->> 'model',
     jparams, 'queued', 'credits', ref, q ->> 'unit', (q ->> 'quantity')::numeric, price,
     idem, hash_, uid, now() + interval '2 hours')
  returning * into j;
  -- 0075: what the router decided, written by this function only. The
  -- hold is the pick's price, like exact (BR-L-020): max_credits only
  -- refused a higher one. Members read the reason; the candidates are
  -- the platform's (creative_job_routes, BR-L-022).
  if md <> 'exact' then
    update public.creative_jobs
       set routed_credits = price,
           routing = jsonb_build_object('reason', rt ->> 'reason', 'surface', surf)
     where id = jid
    returning * into j;
    insert into public.creative_job_routes (job_id, quality_tier, candidates, tried)
    values (jid, coalesce((rt ->> 'quality_tier')::numeric, 0), coalesce(rt -> 'candidates', '[]'::jsonb),
            jsonb_build_array(rt ->> 'model'));
    perform public.creative_job_log(jid, p_org, 'routed', 'queued',
      jsonb_build_object('mode', md, 'model', rt ->> 'model', 'reason', rt ->> 'reason',
                         'credits', price));
  end if;
  perform public.creative_job_log(jid, p_org, 'created', 'queued',
    jsonb_build_object('quoted_credits', price, 'held', ref is not null));

  return jsonb_build_object('job', public.creative_job_json(j), 'replay', false);
end
$$;

revoke all on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) from public, anon, authenticated, service_role;
grant execute on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. The owner's price for one track, and the entitlement every plan has
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  was public.credit_prices;
  floor_c numeric;
begin
  select * into was from public.credit_prices where unit = 'model_google_lyria_3_5_request';
  if found and (was.credits_per_unit, was.margin) is distinct from (8::numeric, 2::numeric) then
    raise notice '0274: model_google_lyria_3_5_request was % credits per unit with margin % (sold at % credits); it is now 8 with margin 2.0 (sold at 24)',
      was.credits_per_unit, was.margin, public.credits_round_up(was.credits_per_unit * (1 + was.margin));
  end if;
  insert into public.credit_prices (unit, credits_per_unit, margin, note)
  values ('model_google_lyria_3_5_request', 8, 2.0,
          'Lyria 3.5, one track (0274, the owner''s price): sold at 24 credits. Music is exempt from job_minimum; the hold is the price raised to it, the rest goes back.')
  on conflict (unit) do update
    set credits_per_unit = excluded.credits_per_unit, margin = excluded.margin, note = excluded.note;

  -- NULL, as the registry file and its sync say: no plan entitlement, read as 'any' everywhere.
  update public.model_registry set entitlement = null
   where id = 'google-lyria-3.5' and entitlement is not null;
  if not exists (select 1 from public.model_registry where id = 'google-lyria-3.5') then
    raise notice '0274: google-lyria-3.5 is not in model_registry yet; the next sync writes it with no entitlement (schemas/model_registry.json)';
  end if;

  select credits_per_unit into floor_c from public.credit_prices where unit = 'job_minimum';
  raise notice '0274: a Lyria 3.5 track is quoted 24 credits and held % while it runs (job_minimum %)',
    greatest(24, coalesce(public.credits_round_up(floor_c), 0)), coalesce(floor_c::text, 'not set');
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- End state (refuses the whole transaction if any of it is not so)
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r record;
begin
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure) is distinct from '585c4a6ad777b9103bf80ea53997b5f8' then
    raise exception '0274 end state: creative_price() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)'::regprocedure) is distinct from 'a965207a7bf3b1c7402cfbfe208d346c' then
    raise exception '0274 end state: create_creative_job() is not 0274''s body';
  end if;
  if exists (select 1 from pg_proc
              where oid in ('public.creative_price(uuid, text, text, jsonb)'::regprocedure,
                            'public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)'::regprocedure)
                and not (prosecdef and proconfig = array['search_path=public, pg_temp'])) then
    raise exception '0274 end state: creative_price() or create_creative_job() is not SECURITY DEFINER with a pinned search_path';
  end if;
  for r in select * from unnest(array['anon', 'authenticated', 'service_role']) role_ loop
    if has_function_privilege(r.role_, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE') then
      raise exception '0274 end state: % can call creative_price', r.role_;
    end if;
    if has_function_privilege(r.role_, 'public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)', 'EXECUTE')
       is distinct from (r.role_ = 'authenticated') then
      raise exception '0274 end state: create_creative_job grants are not 0231''s (authenticated only), % differs', r.role_;
    end if;
  end loop;
  -- The rate in force is the row above: a dated row in force (0224) would quote another price than the owner's.
  if public.credits_per_unit_now('model_google_lyria_3_5_request') is distinct from 8
     or (select margin from public.credit_prices where unit = 'model_google_lyria_3_5_request') is distinct from 2 then
    raise exception '0274 end state: model_google_lyria_3_5_request is not 8 credits per unit with margin 2.0 in force (a dated price in credit_price_schedule wins over the list: read it first)';
  end if;
  if exists (select 1 from public.credit_price_schedule where unit = 'model_google_lyria_3_5_request' and effective_at > now()) then
    raise notice '0274: credit_price_schedule holds a later dated price for model_google_lyria_3_5_request; it replaces 24 credits when it comes into force';
  end if;
  if exists (select 1 from public.model_registry where id = 'google-lyria-3.5' and coalesce(entitlement, 'any') <> 'any') then
    raise exception '0274 end state: google-lyria-3.5 still needs a plan entitlement';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) = '585c4a6ad777b9103bf80ea53997b5f8' as price_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.create_creative_job(uuid,text,text,jsonb,text,text,numeric)'::regprocedure) = 'a965207a7bf3b1c7402cfbfe208d346c' as create_is_0274s,
--     public.credits_per_unit_now('model_google_lyria_3_5_request') = 8 as lyria_rate_in_force,
--     (select public.credits_round_up(credits_per_unit * (1 + margin)) from public.credit_prices where unit = 'model_google_lyria_3_5_request') = 24 as lyria_sold_at_24,
--     (select coalesce(entitlement, 'any') from public.model_registry where id = 'google-lyria-3.5') = 'any' as lyria_open_to_every_plan,
--     (select credits_per_unit from public.credit_prices where unit = 'job_minimum') as job_minimum_is_the_hold_floor,
--     not has_function_privilege('authenticated', 'public.creative_price(uuid,text,text,jsonb)', 'EXECUTE') as members_cannot_quote_directly,
--     has_function_privilege('authenticated', 'public.create_creative_job(uuid,text,text,jsonb,text,text,numeric)', 'EXECUTE') as members_can_create;
-- (job_minimum_is_the_hold_floor is a number, not true: with 30 a track is held 30 and charged 24.)
