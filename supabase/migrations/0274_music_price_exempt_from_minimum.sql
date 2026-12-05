-- 0274_music_price_exempt_from_minimum.sql — music is sold at its own price (the owner's option B: exempt from job_minimum), held
-- at that price raised to job_minimum, and Lyria 3.5 is priced at 24 credits a track and open to every plan (no entitlement).
-- Stream S6; number assigned by Atlas.
--
-- *** MERGE ORDER (merging applies this file to the live database): do NOT merge until (1) #1000, the vocal-activity check on every
--   Lyria track, is merged and deployed, (2) the music-check service it calls is live for the worker, and (3) the paid Lyria probe
--   (tools/lyria_vocal_probe.py, docs/MEASUREMENT.md "Lyria vocal activity (S6)") has run and passed. Writing a credit price puts
--   Lyria on sale the moment its row is lit; those three are what make a sold track safe to deliver, and none of them is visible
--   to SQL: the paid probe writes only to its Actions log, the vocal check is a worker-side service (#1000 adds no migration), and
--   a successful model_probe_runs row for Lyria could predate #1000, so it would not prove the check was in the path. The guard
--   below therefore checks what SQL can (0267 and 0265 are live, every body is the one this file was written on); this rule is
--   the precondition, and the PR body repeats it. Also after 0267 (#984), which must be live first.
--
-- *** LIVE ON APPLY. *** It changes NO quote, hold or charge of any capability but music. It replaces six functions with marked
--   0274 hunks, writes one credit_prices row and one model_registry value; no grant changes.
--
-- EVIDENCE (read on this branch: main through 0277 plus 0267; measured in a PG16 lab with every migration applied, 2026-12-04).
--   * Quote. creative_price (0265's body, the latest replacer, on 0228's; 0230's fingerprint 41f905d22c0af2b950ad856f8d8d4a7e)
--     raises every positive price to credits_round_up(job_minimum): `price := greatest(price, minimum)`. A music track priced
--     below the minimum would be quoted, held and charged at the minimum.
--   * Create. create_creative_job (0231's body, 0230's fingerprint bb7c09fade56559b257d0ddb606d043d; 88c83aa87050731c96ce8a0a5bb28b0a
--     is the white-space-folded md5 that 0231 pins, comments kept) holds exactly the quote through creative_platform_reserve (0192)
--     -> reserve_credits (0226), which refuses any hold below credits_round_up(job_minimum) (22023), and writes the quote as
--     quoted_credits.
--   * Capture. finish_creative_job (0126) captures credits_round_up(coalesce(p_charge, quoted_credits)), refuses a charge above
--     quoted_credits, and capture_credits (0020) releases the rest of the hold in the same transaction. creative_end_locked (0036)
--     releases the whole hold on a failure, a cancel or an expiry. Neither reads the hold's size, so a hold above quoted_credits is
--     captured down to it.
--   * Readers of "what went back" (Lens M1, Breach BR-S6P-01..03). notify_creative_job_ended (0064) told a failed job's requester
--     `credits_returned` = quoted_credits; operator_margin_report (0063) summed quoted_credits as credits_released; and
--     start_workflow_run (0226) refused a run only when available < the sum of its steps' prices (workflow_quote_steps, 0187). With a
--     hold above the price each of those is wrong for music: a failed track says 24 came back when 30 did, and a run with two tracks
--     and 50 available starts, charges 24 for step 1, and its step 2 can never hold 30.
--   * Precedent. The brand scan (0226's request_brand_scan) holds greatest(price, job_minimum) and captures the price: the same
--     shape, for one capability.
-- CHANGE.
--   1. creative_price: 0265's body, three marked hunks (a variable, the minimum, the answer). For cap = 'music' the price is NOT
--      raised to job_minimum; the quote names the minimum it applied as 0 and carries `hold` = greatest(price,
--      credits_round_up(job_minimum)). Every other capability is raised exactly as before and its quote carries no `hold`.
--   2. create_creative_job: 0231's body, two marked hunks (a variable, the hold). The hold is greatest(price, q.hold): the price
--      for every quote without a hold, and for music the price raised to job_minimum. quoted_credits stays the price (writing the
--      hold there would charge it). routed_credits, the max_credits check and the job log keep reading the price.
--   3. credit_prices: model_google_lyria_3_5_request = 8 credits per unit with margin 2.0, sold at 8 x (1 + 2.0) = 24 credits a track
--      (creative_price's own arithmetic). Inserted, or updated where a row exists (a NOTICE names what it was, in credits).
--   4. model_registry: google-lyria-3.5 needs no plan entitlement (it was models_audio:premium). Written as NULL, which every reader
--      takes as 'any' (creative_price, 0162/0191/0192/0219's lists: coalesce(entitlement, 'any'); the app: null or "any"), because
--      NULL is what schemas/model_registry.json says (its schema allows null or models_<output>:<tier>, never the word any) and the
--      sync copies that column: written as 'any', the next sync would turn it into NULL anyway. A database where the row is not
--      synced yet gets it from the sync (a NOTICE says so).
--   5. notify_creative_job_ended: 0064's body, one marked hunk. credits_returned is the reservation's amount (what creative_end_locked
--      releases right after the status update that fires this trigger), not quoted_credits; no reservation on record names none.
--      A failed credits job with no credit_ref (the exempt organization, a price of 0: nothing was held) reported no
--      credits_returned before (0064 asks credit_ref is not null) and still reports none. What is new: a credit_ref with no
--      reservation behind it (create_creative_job never writes one, it sets ref only with a hold) reports none instead of its
--      quoted_credits.
--   6. operator_margin_report: 0063's body, three marked hunks (a CTE, a column, its sum). credits_released sums a released job's
--      release rows in credit_transactions, not its quoted_credits.
--   7. workflow_quote_steps: 0187's body, three marked hunks. A step whose quote names a hold carries it, and the answer carries
--      `needs` (the largest "earlier steps' prices + this step's hold") only where it is above `total`; every other answer is
--      unchanged.
--   8. start_workflow_run: 0226's body, one marked hunk. available is compared with coalesce(needs, total), and the NS402 detail
--      names that figure (available=... needed=..., the shape lib/credits.ts reads).
--   With job_minimum at 30 a track is quoted 24, held 30, charged 24, and 6 go back; a failed track gives all 30 back and says so.
--   With a job_minimum at or below 24 the hold is the price. The arithmetic is creative_price's; nothing here hard-codes a hold.
--   NOT CHANGED, on purpose: the API and the connected assistants never quote music (0267: api_creative_model_ok asks
--   sellable_models for 'api', which never lists music; oauth_creative_org_model_state answers not_offered for a capability outside
--   oauth_creative_capabilities, which has no music), so oauth_creative_quote_json, the MCP quote text, the OpenAPI quote schema and
--   0219's NS402 detail can never meet a quote with a hold; they are left alone. Every other refusal, the gates (0142, 0192/0196,
--   0208, 0230), the dated price (0224: a dated row in force for this unit would win; the end state refuses that),
--   finish_creative_job, reserve_credits, the router, the film's price.
-- REPLACES (drift guard: 0230's fingerprint, every `--` comment cut to the end of its line, chr(10) or chr(13), then white space
--   folded; the pattern is written [-][-] so that no literal in this file holds two dashes in a row). Each accepts only the body
--   named first, or 0274's own:
--   creative_price(uuid, text, text, jsonb)   0265's 41f905d22c0af2b950ad856f8d8d4a7e -> 0274's 31b728b0f6714044bc5f5808bcdbb929
--     (folded only: 8d0957652bcf8df30fdbb2b7cb81b271 -> bd0fe49f1fadb4c0bf6736495568a5fe). No file after 0265 replaces it.
--   create_creative_job(uuid, text, text, jsonb, text, text, numeric)   0231's bb7c09fade56559b257d0ddb606d043d -> 0274's
--     a965207a7bf3b1c7402cfbfe208d346c (folded only: 88c83aa87050731c96ce8a0a5bb28b0a -> 82e7be2c705d4e42ee411474a71080c9).
--   notify_creative_job_ended()   0064's b9a8aabe9371f4653ce50ddcd6feb9bf -> 0274's f525a46443a469e3c9a1449f500296c9.
--   operator_margin_report(date, date)   0063's 9d8f1d6c20f5144d9cbbaa2089100a8b -> 0274's 0ca53ced104d96cc1f791e1e8d6b6371.
--   workflow_quote_steps(workflows, jsonb)   0187's 5e9f15bb2e1019568f9cc0e24433e178 -> 0274's b5e27fd54f9f06c3a089437489deb704.
--   start_workflow_run(uuid, uuid, integer, jsonb, numeric)   0226's b0a9e7fbe96d4ce89ad98698e75ff001 -> 0274's
--     cf5e20876893a9631e7963e1a6e4a465.
--   No file on main after those (through 0277) replaces any of the six.
--   A replay of 0274 is a no-op. A replay of 0265, 0231, 0187 or 0226 refuses while 0274 is on (their guards); a replay of an older
--   file that replaces one without a guard puts an older body back: apply the chain after it again, ending with 0274.
-- ORDER. Apply after 0267 (and so after 0228, 0230, 0231, 0238, 0265 and every file through 0277), and only under the merge-order
--   rule above. The guard refuses where sellable_models does not know music yet (0267 not applied): a priced music model would be
--   sold by exact jobs while the model list and the router raise 22023 for it.
-- No backslash anywhere in this file (0219's header): creative_price's body carries 0218's prompt regexes, written as
--   @@0274_BACKSLASH@@ and put back with chr(92) (0224's and 0228's technique); the end state checks the md5 of what results.
-- Rollback: docs/sql/rollback_0274_music_price_exempt_from_minimum.sql (owner-applied; refuses while a music job holds credits, else
--   puts the six earlier bodies back, removes this file's price row and puts the premium entitlement back).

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
    raise exception '0274 needs 0265 (creative_price), 0231 (create_creative_job) and 0224 (credits_per_unit_now): apply them first';
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.creative_price(uuid, text, text, jsonb)');
  if h is null or h <> all (array['41f905d22c0af2b950ad856f8d8d4a7e', '31b728b0f6714044bc5f5808bcdbb929']) then
    raise exception '0274 found a creative_price() that is neither 0265''s body nor 0274''s (md5 %): a migration after 0265 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)');
  if h is null or h <> all (array['bb7c09fade56559b257d0ddb606d043d', 'a965207a7bf3b1c7402cfbfe208d346c']) then
    raise exception '0274 found a create_creative_job() that is neither 0231''s body nor 0274''s (md5 %): a migration after 0231 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.notify_creative_job_ended()');
  if h is null or h <> all (array['b9a8aabe9371f4653ce50ddcd6feb9bf', 'f525a46443a469e3c9a1449f500296c9']) then
    raise exception '0274 found a notify_creative_job_ended() that is neither 0064''s body nor 0274''s (md5 %): a migration after 0064 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.operator_margin_report(date, date)');
  if h is null or h <> all (array['9d8f1d6c20f5144d9cbbaa2089100a8b', '0ca53ced104d96cc1f791e1e8d6b6371']) then
    raise exception '0274 found a operator_margin_report() that is neither 0063''s body nor 0274''s (md5 %): a migration after 0063 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.workflow_quote_steps(public.workflows, jsonb)');
  if h is null or h <> all (array['5e9f15bb2e1019568f9cc0e24433e178', 'b5e27fd54f9f06c3a089437489deb704']) then
    raise exception '0274 found a workflow_quote_steps() that is neither 0187''s body nor 0274''s (md5 %): a migration after 0187 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)');
  if h is null or h <> all (array['b0a9e7fbe96d4ce89ad98698e75ff001', 'cf5e20876893a9631e7963e1a6e4a465']) then
    raise exception '0274 found a start_workflow_run() that is neither 0226''s body nor 0274''s (md5 %): a migration after 0226 changed it, or an older one was replayed over it; read the live body first', h;
  end if;
  -- 0267 first: without it sellable_models raises 22023 for music, and a priced music model could be bought but not listed.
  begin
    select count(*) into n from public.sellable_models('music', 'web');
  exception when sqlstate '22023' then
    raise exception '0274 needs 0267 (sellable_models knows music): apply 0267_music_in_job_path_lists.sql first';
  end;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. creative_price: 0265's body, three marked hunks (0274)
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
  -- 0265: a model priced by picture size states one figure per size (pricing.variants.prices, keyed by spec.image_sizes), and the
  -- figure is vsize's: the size the request named (0208 above refuses a quote of such a model that names none, or one it does not
  -- list), the one the quote names, the job carries and the worker sends as imageSize. A size without its own figure is unpriced:
  -- never another size's figure, never the largest size's, never provider_usd_per_unit.
  if preview and m_unit is not null and rate.unit is null
     and jsonb_typeof(m_spec -> 'pricing') = 'object' then
    vusd := case
              when not (m_spec -> 'pricing' ? 'variants') then m_spec -> 'pricing' -> 'provider_usd_per_unit'
              when m_spec -> 'pricing' -> 'variants' ->> 'by' = 'resolution' and vres is not null
                then m_spec -> 'pricing' -> 'variants' -> 'prices' -> vres
              when m_spec -> 'pricing' -> 'variants' ->> 'by' = 'quality' and tier is not null
                then m_spec -> 'pricing' -> 'variants' -> 'prices' -> tier
              when m_spec -> 'pricing' -> 'variants' ->> 'by' = 'image_size' and vsize is not null
                then m_spec -> 'pricing' -> 'variants' -> 'prices' -> vsize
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
-- 4. notify_creative_job_ended: 0064's body, one marked hunk (0274): what goes back is the hold
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.notify_creative_job_ended() returns trigger
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  begin
    if new.kind = 'ingest' or new.requested_by is null then
      return new;
    end if;
    if new.status = 'completed' then
      perform public.notification_emit(new.org_id, new.requested_by, 'creative_job_completed', new.id::text,
        jsonb_strip_nulls(jsonb_build_object(
          'job_id', new.id,
          'capability', new.capability,
          'credits_charged', case when new.payer = 'credits' then new.charged_credits end)));
    elsif new.status in ('failed', 'expired') then
      perform public.notification_emit(new.org_id, new.requested_by, 'creative_job_failed', new.id::text,
        jsonb_strip_nulls(jsonb_build_object(
          'job_id', new.id,
          'capability', new.capability,
          'code', new.error_code,
          -- 0274: what goes back is the hold, not the quote (a music track is quoted 24 and held 30, and a failure gives all 30
          -- back). This trigger runs inside creative_end_locked's update, before it releases the hold, so the reservation is read
          -- here; a job with no reservation on record names no figure (CLAUDE.md #5), never its quote.
          'credits_returned', case when new.payer = 'credits' and new.credit_ref is not null
                                   then (select r.amount - coalesce(r.captured, 0) from public.credit_reservations r
                                          where r.job_id = new.credit_ref and r.org_id = new.org_id
                                            and r.status in ('open', 'released')) end)));
    end if;
  exception when others then
    raise warning 'notify_creative_job_ended: % (%)', sqlerrm, sqlstate;
  end;
  return new;
end
$$;

revoke all on function public.notify_creative_job_ended() from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. operator_margin_report: 0063's body, three marked hunks (0274): released is what the ledger released
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.operator_margin_report(p_from date default null, p_to date default null)
  returns table (
    day                    date,
    model                  text,
    capability             text,
    jobs_completed         bigint,
    jobs_released          bigint,
    jobs_internal          bigint,
    credits_sold           numeric,
    credits_released       numeric,
    credits_paid           numeric,
    credits_free           numeric,
    credits_unvalued       numeric,
    revenue_usd            numeric,
    provider_usd           numeric,
    provider_usd_released  numeric,
    jobs_uncosted          bigint,
    jobs_released_uncosted bigint,
    margin_usd             numeric,
    margin_pct             numeric,
    flags                  text[]
  )
  language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  d_to   date := coalesce(p_to, (now() at time zone 'utc')::date);
  d_from date := coalesce(p_from, coalesce(p_to, (now() at time zone 'utc')::date) - 29);
begin
  -- First, before any read: this function sees every organization's money.
  if not public.is_platform_admin() then
    raise exception 'platform admin only' using errcode = '42501';
  end if;
  if d_from > d_to or d_to - d_from > 365 then
    raise exception 'the report covers at most 366 days, from before to' using errcode = '22023';
  end if;

  return query
  with jobs as (
    select j.id, j.org_id, j.capability as cap,
           coalesce(j.routed_model, j.requested_model) as mdl,
           (coalesce(j.finished_at, j.created_at) at time zone 'utc')::date as dy,
           j.status, j.payer, j.credit_ref, j.quoted_credits,
           coalesce(j.charged_credits, 0) as charged,
           j.submit_started_at,
           (j.org_id = public.default_org_id()) as internal
      from public.creative_jobs j
     where j.status in ('completed', 'failed', 'cancelled', 'expired')
       and (coalesce(j.finished_at, j.created_at) at time zone 'utc')::date between d_from and d_to
  ),
  cost as (
    select c.job_id,
           count(*) as n,
           count(*) filter (where c.usd_estimate is null) as unpriced,
           sum(c.usd_estimate) as usd
      from public.creative_job_costs c
      join jobs on jobs.id = c.job_id
     group by c.job_id
  ),
  -- One USD payment per Paddle transaction: the processed event when a retry
  -- left a duplicate beside it.
  paid as (
    select distinct on (e.transaction_id) e.transaction_id, e.credits, e.amount_minor
      from public.payment_events e
     where e.provider = 'paddle' and e.event_type = 'transaction.completed'
       and e.status in ('processed', 'duplicate')
       and e.transaction_id is not null
       and e.credits > 0 and e.amount_minor > 0 and e.currency = 'USD'
     order by e.transaction_id, (e.status = 'processed') desc, e.received_at
  ),
  -- What one credit of a lot was bought for. NULL = not knowable.
  lot_value as (
    select l.id as lot_id, l.source,
           case when l.source in ('pack', 'subscription')
                     and p.transaction_id is not null
                     and abs(l.amount - p.credits) < 0.005
                     and not exists (select 1 from public.credit_refunds r
                                      where r.purchase_external_id = l.external_id)
                then p.amount_minor / 100.0 / p.credits end as usd_per_credit
      from public.credit_lots l
      left join paid p on p.transaction_id = l.external_id
  ),
  spend as (
    select m.job_id as credit_ref,
           sum(-m.remaining_delta) as spent,
           sum(-m.remaining_delta) filter (where v.usd_per_credit is not null) as paid_credits,
           sum(-m.remaining_delta * v.usd_per_credit) as paid_usd,
           sum(-m.remaining_delta) filter (where v.source = 'grant') as free_credits
      from public.credit_lot_moves m
      join lot_value v on v.lot_id = m.lot_id
     where m.kind = 'spend'
       and m.job_id in (select jobs.credit_ref from jobs where jobs.credit_ref is not null)
     group by m.job_id
  ),
  -- 0274: what a released job gave back is its release rows in the ledger (a music track is quoted 24 and held 30, and a failure
  -- releases all 30), not its quote.
  released as (
    select t.job_id as credit_ref, sum(t.amount) as amt
      from public.credit_transactions t
     where t.kind = 'release'
       and t.job_id in (select jobs.credit_ref from jobs where jobs.credit_ref is not null and jobs.status <> 'completed')
     group by t.job_id
  ),
  per_job as (
    select jobs.*,
           (jobs.status = 'completed' and not jobs.internal) as is_sold,
           (jobs.status <> 'completed' and not jobs.internal) as is_released,
           (jobs.status = 'completed' and not jobs.internal and jobs.payer = 'api_balance') as is_api,
           (coalesce(cost.unpriced, 0) = 0
            and (coalesce(cost.n, 0) > 0 or jobs.submit_started_at is null)) as costed,
           coalesce(cost.usd, 0) as cost_usd,
           case when jobs.status = 'completed' and not jobs.internal and jobs.payer = 'credits'
                then jobs.charged else 0 end as sold,
           coalesce(spend.paid_credits, 0) as paid_credits,
           coalesce(spend.paid_usd, 0) as paid_usd,
           coalesce(spend.free_credits, 0) as free_credits,
           greatest(case when jobs.status = 'completed' and not jobs.internal and jobs.payer = 'credits'
                         then jobs.charged else 0 end
                    - coalesce(spend.paid_credits, 0) - coalesce(spend.free_credits, 0), 0) as unvalued,
           -- 0274: the released amount (above).
           coalesce(released.amt, 0) as released_amt
      from jobs
      left join cost on cost.job_id = jobs.id
      left join spend on spend.credit_ref = jobs.credit_ref
      left join released on released.credit_ref = jobs.credit_ref
  ),
  agg as (
    select pj.dy, pj.mdl, pj.cap,
           count(*) filter (where pj.is_sold) as jobs_completed,
           count(*) filter (where pj.is_released) as jobs_released,
           count(*) filter (where pj.internal) as jobs_internal,
           count(*) filter (where pj.is_api) as jobs_api,
           coalesce(sum(pj.sold), 0) as credits_sold,
           coalesce(sum(pj.released_amt) filter (where pj.is_released and pj.payer = 'credits'), 0) as credits_released,
           coalesce(sum(pj.paid_credits) filter (where pj.is_sold), 0) as credits_paid,
           coalesce(sum(pj.free_credits) filter (where pj.is_sold), 0) as credits_free,
           coalesce(sum(pj.unvalued) filter (where pj.is_sold), 0) as credits_unvalued,
           coalesce(sum(pj.paid_usd) filter (where pj.is_sold), 0) as paid_usd,
           coalesce(sum(pj.cost_usd) filter (where pj.is_sold), 0) as cost_sold,
           coalesce(sum(pj.cost_usd) filter (where pj.is_released), 0) as cost_released,
           count(*) filter (where pj.is_sold and not pj.costed) as uncosted,
           count(*) filter (where pj.is_released and not pj.costed) as released_uncosted
      from per_job pj
     group by pj.dy, pj.mdl, pj.cap
  ),
  calc as (
    select a.*,
           case when a.jobs_api > 0 or a.credits_unvalued > 0.005 then null else a.paid_usd end as rev,
           case when a.uncosted > 0 then null else a.cost_sold end as prov,
           case when a.released_uncosted > 0 then null else a.cost_released end as prov_rel
      from agg a
  )
  select c.dy, c.mdl, c.cap,
         c.jobs_completed, c.jobs_released, c.jobs_internal,
         c.credits_sold, c.credits_released, c.credits_paid, c.credits_free, c.credits_unvalued,
         c.rev, c.prov, c.prov_rel,
         c.uncosted, c.released_uncosted,
         case when c.rev is null or c.prov is null then null else c.rev - c.prov end,
         case when c.rev is null or c.prov is null or c.rev <= 0 then null
              else round((c.rev - c.prov) / c.rev * 100, 2) end,
         array_remove(array[
           case when c.jobs_released > 0 then 'released_jobs' end,
           case when c.uncosted > 0 or c.released_uncosted > 0 then 'unpriced_cost' end,
           case when c.credits_unvalued > 0.005 then 'unvalued_credits' end,
           case when c.jobs_api > 0 then 'api_balance_jobs' end,
           case when c.credits_free > 0 then 'free_credits' end,
           case when c.jobs_internal > 0 then 'internal_jobs' end
         ], null)
    from calc c
   order by c.dy desc, c.mdl, c.cap;
end
$$;

revoke all on function public.operator_margin_report(date, date) from public, anon, authenticated, service_role;
grant execute on function public.operator_margin_report(date, date) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. workflow_quote_steps: 0187's body, three marked hunks (0274): a step's hold, and what the run needs at its peak
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.workflow_quote_steps(p_wf public.workflows, p_values jsonb)
  returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  st      record;
  params  jsonb;
  stand   text;
  q       jsonb;
  steps_  jsonb := '[]'::jsonb;
  total   numeric := 0;
  bad     integer[] := '{}';
  chained boolean;
  acc     public.credit_accounts;
  -- 0274: a step's hold (a music quote names one above its price) and what the run needs available at its peak.
  hold    numeric;
  needs   numeric := 0;
begin
  for st in select v, ord from jsonb_array_elements(p_wf.steps) with ordinality as t(v, ord) loop
    chained := exists (select 1 from jsonb_each(st.v -> 'params') e
                        where jsonb_typeof(e.value) = 'object' and e.value ? '$step');
    stand := null;
    if chained then
      select a.id::text into stand
        from public.media_assets a
       where a.org_id = p_wf.org_id and a.kind = 'image'
         and a.deleted_at is null and a.purged_at is null
         and public.creative_picture_problem(p_wf.org_id, a.id, 'source_asset_id') is null
       order by a.created_at desc, a.id
       limit 1;
    end if;
    params := public.workflow_fill_params(st.v -> 'params', p_values, stand);
    begin
      if chained and stand is null then
        raise exception 'source_unavailable' using errcode = 'NS400';
      end if;
      -- 0174: a step whose model makes the person confirm their rights to its input cannot run in a workflow: an input an
      -- earlier step makes does not exist yet, and a later step may run in another member's session. Refused before any
      -- hold, at the quote and at the start (start_workflow_run); such a model is used from the Studio.
      if cardinality(public.rights_acknowledgement_required(st.v ->> 'model')) > 0
         and jsonb_typeof(st.v -> 'params') = 'object'
         and (st.v -> 'params') ?| array['source_asset_id', 'end_asset_id'] then
        raise exception 'acknowledgement_required' using errcode = 'NS400';
      end if;
      -- 0187: the same for a step whose params name no file but still send the person's pictures (a style kit, an @character in
      -- its prompt): refused here, before any hold, and not at that step's own create_creative_job after earlier steps were paid
      -- for, in whichever member's session advances the run.
      if cardinality(public.rights_acknowledgement_required(st.v ->> 'model')) > 0
         and cardinality(public.rights_acknowledgement_subjects(p_wf.org_id, params)) > 0 then
        raise exception 'acknowledgement_required' using errcode = 'NS400';
      end if;
      q := public.creative_price(p_wf.org_id, st.v ->> 'capability', st.v ->> 'model', params);
      steps_ := steps_ || jsonb_build_array(jsonb_build_object(
        'step_index', st.ord - 1, 'capability', st.v ->> 'capability', 'model', st.v ->> 'model',
        'priced', true, 'credits', (q ->> 'credits')::numeric, 'unit', q ->> 'unit',
        'quantity', (q ->> 'quantity')::numeric, 'chained', chained)
        -- 0274: the hold, named only where the quote names one.
        || case when q ? 'hold' then jsonb_build_object('hold', (q ->> 'hold')::numeric) else '{}'::jsonb end);
      -- 0274: steps are held one at a time, each after the earlier ones were charged, so the run needs the earlier steps' prices
      -- plus this step's hold available at once.
      hold := greatest((q ->> 'credits')::numeric, coalesce((q ->> 'hold')::numeric, 0));
      needs := greatest(needs, total + hold);
      total := total + (q ->> 'credits')::numeric;
    exception when others then
      -- Never a zero: the step is unpriced and carries the database's own
      -- machine word (unpriced, model_not_sellable, source_unavailable, …).
      steps_ := steps_ || jsonb_build_array(jsonb_build_object(
        'step_index', st.ord - 1, 'capability', st.v ->> 'capability', 'model', st.v ->> 'model',
        'priced', false, 'credits', null,
        'reason', case when sqlerrm ~ '^[a-z0-9_]{1,64}$' then sqlerrm else 'unpriced' end,
        'chained', chained));
      bad := bad || (st.ord - 1)::integer;
    end;
  end loop;
  select * into acc from public.credit_accounts where org_id = p_wf.org_id;
  return jsonb_build_object(
    'workflow_id', p_wf.id, 'version', p_wf.version, 'steps', steps_,
    'priced', cardinality(bad) = 0,
    'total', case when cardinality(bad) = 0 then total end,
    'unpriced_steps', to_jsonb(bad),
    'exempt', public.credits_exempt(p_wf.org_id),
    'available', case when public.credits_exempt(p_wf.org_id) then null
                      else coalesce(acc.balance - acc.reserved, 0) end)
    -- 0274: named only where a step holds more than its price.
    || case when cardinality(bad) = 0 and needs > total then jsonb_build_object('needs', needs) else '{}'::jsonb end;
end
$$;

revoke all on function public.workflow_quote_steps(public.workflows, jsonb) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 7. start_workflow_run: 0226's body, one marked hunk (0274): refused up front when the run's peak hold cannot be taken
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.start_workflow_run(
  p_run uuid,
  p_workflow uuid,
  p_version integer,
  p_inputs jsonb default '{}'::jsonb,
  p_max_credits numeric default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  uid     uuid := auth.uid();
  w       public.workflows;
  prior   public.workflow_runs;
  vals    jsonb;
  hash_   text;
  q       jsonb;
  total   numeric;
  acc     public.credit_accounts;
  st      record;
begin
  if uid is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_run is null then
    perform public.creative_refuse('invalid_params', 'a run id is required');
  end if;
  select * into w from public.workflows where id = p_workflow;
  if not found or w.archived_at is not null or not public.is_org_member(w.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not public.is_org_member(w.org_id, 'editor') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The operator's organization is paid by the platform: only a platform admin
  -- spends there (create_creative_job asks the same of every step).
  if public.credits_exempt(w.org_id) and not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501',
      detail = 'runs in the operator''s organization are started by a platform admin';
  end if;
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. Before the account is locked, a replay answered or a run written.
  if not public.is_org_spender(w.org_id, 'editor') then
    perform public.creative_refuse('not_a_member', 'you are not an owner, admin or editor member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if p_max_credits is null or p_max_credits < 0 then
    perform public.creative_refuse('confirm_price', 'the confirmed total is required');
  end if;

  -- The account first: every create (and reserve) for this organization queues
  -- behind it, so a replay of the same run finds the first one's committed rows.
  perform public.credit_account_lock(w.org_id);

  hash_ := md5(jsonb_build_object('workflow', p_workflow, 'inputs', coalesce(p_inputs, '{}'::jsonb),
                                  'max', round(p_max_credits, 2)::text)::text);
  select * into prior from public.workflow_runs where id = p_run;
  if found then
    -- The same id under another organization, another workflow, other inputs or
    -- another confirmed total is a different request: refused without saying
    -- anything about what it collided with.
    if prior.org_id <> w.org_id or prior.request_hash is distinct from hash_ then
      perform public.creative_refuse('idempotency_conflict',
        'this run id was used for a different request', 'NS409');
    end if;
    perform public.workflow_advance_locked(prior.id);
    return public.workflow_run_json(prior.id) || jsonb_build_object('replay', true);
  end if;

  if p_version is distinct from w.version then
    perform public.creative_refuse('workflow_changed',
      format('the workflow is now version %s, not %s', w.version, p_version), 'NS409');
  end if;

  vals := public.workflow_bind_inputs(w, p_inputs);
  q := public.workflow_quote_steps(w, vals);
  -- 0192: every step's adult problem before step 1 is held (rule 6, as film_adult_refusals for a film): a person who said they are
  -- under 18 starts nothing (adult_only_service); a step whose model's vendor terms are 18+ needs an adult answer
  -- (adult_attestation_required, the model named). The later steps ask again when they are made, as the confirmer.
  for st in select v, ord from jsonb_array_elements(w.steps) with ordinality as t(v, ord) loop
    perform public.adult_attestation_gate(uid, st.v ->> 'model');
  end loop;
  -- 0174: named, before the generic 'unpriced': which steps need the Studio's acknowledgement (workflow_quote_steps).
  if exists (select 1 from jsonb_array_elements(q -> 'steps') e where e.value ->> 'reason' = 'acknowledgement_required') then
    perform public.creative_refuse('acknowledgement_required',
      format('step(s) %s use a model that asks you to confirm your rights to its input; make them in the Studio',
             (select string_agg(((e.value ->> 'step_index')::integer + 1)::text, ', ') from jsonb_array_elements(q -> 'steps') e
               where e.value ->> 'reason' = 'acknowledgement_required')));
  end if;
  if not (q ->> 'priced')::boolean then
    perform public.creative_refuse('unpriced',
      format('step(s) %s cannot be priced, so the workflow has no price',
             (select string_agg((u.x::integer + 1)::text, ', ') from jsonb_array_elements_text(q -> 'unpriced_steps') u(x))));
  end if;
  total := (q ->> 'total')::numeric;
  if round(p_max_credits, 2) <> round(total, 2) then
    perform public.creative_refuse('price_changed',
      format('price=%s confirmed=%s', total, round(p_max_credits, 2)), 'NS409');
  end if;
  if not public.credits_exempt(w.org_id) then
    select * into acc from public.credit_accounts where org_id = w.org_id;
    -- 0274: against what the run needs at its peak (workflow_quote_steps' needs: a music step holds more than its price), not
    -- only its total, so a run that could never hold a later step is refused before step 1 is held.
    if coalesce(acc.balance - acc.reserved, 0) < coalesce((q ->> 'needs')::numeric, total) then
      perform public.creative_refuse('insufficient_credits',
        format('available=%s needed=%s', coalesce(acc.balance - acc.reserved, 0), coalesce((q ->> 'needs')::numeric, total)), 'NS402');
    end if;
  end if;

  insert into public.workflow_runs
    (id, org_id, workflow_id, workflow_name, workflow_version, inputs, max_credits, request_hash, started_by)
  values
    (p_run, w.org_id, w.id, w.name, w.version, vals, round(total, 2), hash_, uid);
  for st in select v, ord from jsonb_array_elements(w.steps) with ordinality as t(v, ord) loop
    insert into public.workflow_run_steps (run_id, step_index, org_id, capability, model, params, quoted_credits)
    values (p_run, st.ord - 1, w.org_id, st.v ->> 'capability', st.v ->> 'model',
            public.workflow_fill_params(st.v -> 'params', vals),
            (q -> 'steps' -> (st.ord - 1)::integer ->> 'credits')::numeric);
  end loop;

  perform public.workflow_advance_locked(p_run, true);
  return public.workflow_run_json(p_run) || jsonb_build_object('replay', false);
end
$$;

revoke all on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) from public, anon, authenticated, service_role;
grant execute on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) to authenticated;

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
       where p.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure) is distinct from '31b728b0f6714044bc5f5808bcdbb929' then
    raise exception '0274 end state: creative_price() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)'::regprocedure) is distinct from 'a965207a7bf3b1c7402cfbfe208d346c' then
    raise exception '0274 end state: create_creative_job() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.notify_creative_job_ended()'::regprocedure) is distinct from 'f525a46443a469e3c9a1449f500296c9' then
    raise exception '0274 end state: notify_creative_job_ended() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.operator_margin_report(date, date)'::regprocedure) is distinct from '0ca53ced104d96cc1f791e1e8d6b6371' then
    raise exception '0274 end state: operator_margin_report() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.workflow_quote_steps(public.workflows, jsonb)'::regprocedure) is distinct from 'b5e27fd54f9f06c3a089437489deb704' then
    raise exception '0274 end state: workflow_quote_steps() is not 0274''s body';
  end if;
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
       where p.oid = 'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)'::regprocedure) is distinct from 'cf5e20876893a9631e7963e1a6e4a465' then
    raise exception '0274 end state: start_workflow_run() is not 0274''s body';
  end if;
  if exists (select 1 from pg_proc
              where oid in ('public.notify_creative_job_ended()'::regprocedure, 'public.operator_margin_report(date, date)'::regprocedure,
                            'public.workflow_quote_steps(public.workflows, jsonb)'::regprocedure,
                            'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)'::regprocedure)
                and not (prosecdef and proconfig = array['search_path=public, pg_temp'])) then
    raise exception '0274 end state: a replaced function is not SECURITY DEFINER with a pinned search_path';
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
    if has_function_privilege(r.role_, 'public.notify_creative_job_ended()', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.workflow_quote_steps(public.workflows, jsonb)', 'EXECUTE') then
      raise exception '0274 end state: % can call notify_creative_job_ended or workflow_quote_steps', r.role_;
    end if;
    if has_function_privilege(r.role_, 'public.operator_margin_report(date, date)', 'EXECUTE') is distinct from (r.role_ = 'authenticated')
       or has_function_privilege(r.role_, 'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)', 'EXECUTE')
          is distinct from (r.role_ = 'authenticated') then
      raise exception '0274 end state: operator_margin_report or start_workflow_run grants are not their files'' (authenticated only), % differs', r.role_;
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
--        from pg_proc where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) = '31b728b0f6714044bc5f5808bcdbb929' as price_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.create_creative_job(uuid,text,text,jsonb,text,text,numeric)'::regprocedure) = 'a965207a7bf3b1c7402cfbfe208d346c' as create_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.notify_creative_job_ended()'::regprocedure) = 'f525a46443a469e3c9a1449f500296c9' as notify_creative_job_ended_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.operator_margin_report(date,date)'::regprocedure) = '0ca53ced104d96cc1f791e1e8d6b6371' as operator_margin_report_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.workflow_quote_steps(public.workflows,jsonb)'::regprocedure) = 'b5e27fd54f9f06c3a089437489deb704' as workflow_quote_steps_is_0274s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.start_workflow_run(uuid,uuid,integer,jsonb,numeric)'::regprocedure) = 'cf5e20876893a9631e7963e1a6e4a465' as start_workflow_run_is_0274s,
--     public.credits_per_unit_now('model_google_lyria_3_5_request') = 8 as lyria_rate_in_force,
--     (select public.credits_round_up(credits_per_unit * (1 + margin)) from public.credit_prices where unit = 'model_google_lyria_3_5_request') = 24 as lyria_sold_at_24,
--     (select coalesce(entitlement, 'any') from public.model_registry where id = 'google-lyria-3.5') = 'any' as lyria_open_to_every_plan,
--     (select credits_per_unit from public.credit_prices where unit = 'job_minimum') as job_minimum_is_the_hold_floor,
--     not has_function_privilege('authenticated', 'public.creative_price(uuid,text,text,jsonb)', 'EXECUTE') as members_cannot_quote_directly,
--     has_function_privilege('authenticated', 'public.create_creative_job(uuid,text,text,jsonb,text,text,numeric)', 'EXECUTE') as members_can_create;
-- (job_minimum_is_the_hold_floor is a number, not true: with 30 a track is held 30 and charged 24.)
