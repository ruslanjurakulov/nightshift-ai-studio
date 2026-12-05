-- 0284_voice_video.sql — "voice to video" in the Studio: a person's own narration (one library recording) in, a 1080x1920
-- motion-graphics explainer out, drawn by OUR engine on the creative worker, with the words transcribed by ElevenLabs Scribe.
--
-- *** LIVE ON APPLY, AND NOTHING GOES ON SALE. *** Merging this file applies it to the live database. It widens two capability CHECKs
-- and replaces six functions on their LIVE bodies, each by the hunks listed below and nothing else. It adds no row: no model, no
-- price, no availability. The registry entry that ships with it (schemas/model_registry.json, nightshift-voice-explainer) syncs
-- hidden, with terms_gate terms_review_required and no credit_prices row. ElevenLabs stays off for customers until the owner has the
-- written answer from ElevenLabs on the OEM terms (docs/VOICE_EXPLAINER.md, "Not sold until"): the gate, the missing price and the
-- hidden availability each keep it out of sellable_models, quotes and jobs on their own (0035's CHECK refuses beta/ga while a
-- terms_gate is set). The developer API and the MCP Studio tools never see it: this file does NOT touch api_creative_models (0162),
-- whose closed capability list stays without voice_explainer, and the entry is api_exposure web_only.
--
-- THE CAPABILITY `voice_explainer` (modules/capabilities/voice_video.py, docs/VOICE_EXPLAINER.md):
--   params   source_asset_id  REQUIRED: an AUDIO file of the organization's library (the person's narration);
--            look             REQUIRED: one of dusk, midnight, golden, neon, paper, and one the model lists in spec.explainer_looks.
--            Everything else is refused (no prompt, shape, resolution, length, seed, voice, language, style, image_size, segment):
--            the recording is the whole input and the look the only choice. Both keys were already accepted (0046, 0099).
--   source   creative_source_problem: an audio file of THIS organization, live, MP3 / M4A / WAV / OGG / FLAC / AAC / WebM, of a
--            measured length of at most 600 s (one render holds the whole video), at most 200 MB. Another organization's file,
--            a deleted one and an id that never existed read EXACTLY alike.
--   price    creative_price: the recording's seconds as the DATABASE measured them (creative_source_seconds), never a client's
--            number, at the model's credit_unit rate (0224's dated price) with its margin, floored at job_minimum; a look the
--            model does not list is refused invalid_params; a model that states no limits.max_source_seconds is refused
--            model_not_sellable, a longer recording source_unavailable. All before anything is held. With no credit_prices row
--            (as shipped) every quote is refused unpriced.
--   output   one video in the library (0046's attach, unchanged). Money: 0036's hold / capture / release, unchanged.
--
-- THE HUNKS (tests/test_voice_video_migration.py undoes each one and compares the rest with the live body byte for byte). Each base
-- is the LIVE body on main after 0286 (0262-0265, 0277, 0286 read; only 0265 changes one of them), read from a database built from main and recomputed from the files by that test:
--   model_registry_guard          0100's + a change of spec.explainer_looks clears the model's proof (hidden until probed again)
--   sellable_models               0192's (on 0188's, on 0125's) + the capability in its closed list + explainer_looks in the public
--                                 half of spec
--   creative_capability_supported 0100's + the capability
--   creative_params_problem       0228's with 0259's and 0260's in-place segment hunks + the rules above (`narrated`), the look check
--                                 before relight's
--   creative_source_problem       0100's + the audio check above, before the voice tools' recording check
--   creative_price                0265's (0228's: 0218's with 0224's dated price and 0228's music hunk, plus 0265's operator preview
--                                 rate by picture size) + the look check, the seconds, the model's longest recording
-- and the CHECKs model_registry_capabilities_check (at most 20 per model) / model_probe_runs_capability_check: 0228's lists plus
-- voice_explainer. Every other line, every other capability's answer and every grant is the live one.
--
-- WHY NO PLANNER MODEL. The rules planner is deterministic and free; a model-planned video inside a paid job would be a second paid
-- provider whose failure the person's hold pays for. It is a later slice, with its own vendor_model, probe and price.
--
-- NUMBER AND ORDER. 0284 (assigned by Atlas; this branch first claimed 0176, which it no longer uses). Needs 0100, 0124, 0125, 0139,
-- 0192, 0218, 0224, 0228, 0259, 0260 and 0265. Its drift guards accept only the live bodies it was written on, or its own: if another
-- migration replaces one of these functions (or edits it in place) and is applied first, this file refuses to apply, and it must be
-- rebased on that body (the hunks are small) rather than accepting both. The earlier replays and rollbacks it sits on (0265's,
-- 0228's, 0192's, 0259's peel ...) refuse or would mangle 0284's bodies: run docs/sql/rollback_0284_voice_video.sql FIRST (the
-- security lab does: sec_db.take_off_0284, called by take_off_0265 (so take_off_0228), take_off_0192 and take_off_0259_params).
--
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only; the SQL editor on the live project). Expected: one row, all true. The fingerprint is
-- 0230's (comments cut, white space folded).
--   select
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.model_registry_guard()'::regprocedure) = '20d8de55418948038ca4873f686199a3' as guard_is_0100s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.sellable_models(text, text)'::regprocedure) = '85aaba9a2ec82dc7f276dd2135b4c7cf' as sellable_is_0192s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_capability_supported(text)'::regprocedure) = 'c727aa5796222618ff0654aa04dcbb7d' as supported_is_0100s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_params_problem(text, jsonb)'::regprocedure) = '8f99a10031b2fb302b14b60fa7ec5411' as params_is_0228_0259_0260,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_source_problem(uuid, text, jsonb)'::regprocedure) = '1fc78429317768f393293a0bdb3f66fa' as source_is_0100s,
--     (select md5(regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
--        from pg_proc where oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure) = '41f905d22c0af2b950ad856f8d8d4a7e' as price_is_0265s,
--     (select md5(pg_get_constraintdef(oid)) from pg_constraint where conname = 'model_registry_capabilities_check')
--       = '54d91a2689e3189a4c9f7abb0d7787b4' as registry_check_is_0228s,
--     (select md5(pg_get_constraintdef(oid)) from pg_constraint where conname = 'model_probe_runs_capability_check')
--       = 'ae30774b657273fc15fd16bd58431f33' as probe_check_is_0228s;
--
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1): `set local lock_timeout`
-- assumes it, and the last block asserts the end state. Additive and idempotent: drop-then-add constraints (the new lists hold the
-- old), create or replace, revoke-then-grant; a replay finds this file's bodies and changes nothing. creative_price is built as
-- text with its two backslashes written @@0284_BACKSLASH@@ and put back with chr(92) (0224's and 0228's technique).
-- Rollback: docs/sql/rollback_0284_voice_video.sql (owner-applied; refuses while a model row lists voice_explainer, and refuses a
-- body that is neither 0284's nor the one it was written on; puts every live body and both CHECKs back). Docs: docs/MIGRATIONS.md,
-- "Voice to video in the Studio (0284)", and docs/VOICE_EXPLAINER.md.

set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.creative_price(uuid, text, text, jsonb)') is null
     or to_regprocedure('public.creative_params_problem(text, jsonb)') is null
     or to_regprocedure('public.creative_source_seconds(uuid, jsonb)') is null
     or to_regprocedure('public.creative_operator_preview(uuid, text, jsonb)') is null
     or to_regprocedure('public.model_past_shutdown(jsonb)') is null
     or to_regprocedure('public.model_is_available(text)') is null
     or to_regprocedure('public.model_requires_adult(jsonb)') is null
     or to_regprocedure('public.credits_per_unit_now(text)') is null
     or to_regprocedure('public.video_edit_valid_range(jsonb)') is null then
    raise exception '0284 needs 0100, 0124, 0125, 0139, 0192, 0218, 0224, 0228, 0259, 0260 and 0265 (and 0050, 0156, 0159): apply them first';
  end if;
end $$;

-- The live bodies must be the ones this file was written on (main's, after 0286), or this file's own (a replay). Anything else
-- was changed since (by hand, or by a migration this file has not seen), and replacing it would silently undo that change
-- (the 0064/0103 lesson). The fingerprint is 0230's: md5 of prosrc with every `--` comment cut to the end of its line and then
-- every run of white space folded to one space (none of these bodies holds `--` inside a string literal). The constraints as
-- pg_get_constraintdef prints them. tests/test_voice_video_migration.py recomputes every hash from the files.
do $$
declare
  h text;
begin
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.model_registry_guard()'::regprocedure;
  if h is null or h <> all (array['20d8de55418948038ca4873f686199a3', '05872300dd6ab32d6fb768e51250342a']) then
    raise exception '0284 found a model_registry_guard() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.sellable_models(text, text)'::regprocedure;
  if h is null or h <> all (array['85aaba9a2ec82dc7f276dd2135b4c7cf', 'a225f6dd56a5009db6e41bd7f824fcbc']) then
    raise exception '0284 found a sellable_models() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_capability_supported(text)'::regprocedure;
  if h is null or h <> all (array['c727aa5796222618ff0654aa04dcbb7d', '5de759d4adb2bbba5a696fa1795be2ac']) then
    raise exception '0284 found a creative_capability_supported() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_params_problem(text, jsonb)'::regprocedure;
  if h is null or h <> all (array['8f99a10031b2fb302b14b60fa7ec5411', '5271f3afa633b83f29392718af06d266']) then
    raise exception '0284 found a creative_params_problem() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_source_problem(uuid, text, jsonb)'::regprocedure;
  if h is null or h <> all (array['1fc78429317768f393293a0bdb3f66fa', 'c8e010087d738d3a35244f6b44c6db44']) then
    raise exception '0284 found a creative_source_problem() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h is null or h <> all (array['41f905d22c0af2b950ad856f8d8d4a7e', '96b8aaede54dd45d6c7b4033ace7db2b']) then
    raise exception '0284 found a creative_price() that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live body first', h;
  end if;
  select md5(pg_get_constraintdef(k.oid)) into h from pg_constraint k
   where k.conrelid = 'public.model_registry'::regclass and k.conname = 'model_registry_capabilities_check';
  if h is null or h <> all (array['54d91a2689e3189a4c9f7abb0d7787b4', '75e27267b9c0c2b59d6cf2c4990ceb57']) then
    raise exception '0284 found a model_registry_capabilities_check that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live constraint first', h;
  end if;
  select md5(pg_get_constraintdef(k.oid)) into h from pg_constraint k
   where k.conrelid = 'public.model_probe_runs'::regclass and k.conname = 'model_probe_runs_capability_check';
  if h is null or h <> all (array['ae30774b657273fc15fd16bd58431f33', '3478a7f59422e6ca58b4e312d05ad0fd']) then
    raise exception '0284 found a model_probe_runs_capability_check that is neither the live body 0284 was written on nor 0284''s (md5 %): read the live constraint first', h;
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The registry knows the capability (0228's lists + voice_explainer)
-- ───────────────────────────────────────────────────────────────────────────

alter table public.model_registry drop constraint if exists model_registry_capabilities_check;
alter table public.model_registry add constraint model_registry_capabilities_check
  check (cardinality(capabilities) between 1 and 20
         and capabilities <@ array['t2i','edit','t2v','i2v','tts','sfx','upscale','remove_bg',
                                   'voice_change','dub','video_upscale','describe','captions',
                                   'expand','relight','erase',
                                   'video_edit','video_reframe','video_remove_bg',
                                   'music',
                                   'voice_explainer']::text[]);

alter table public.model_probe_runs drop constraint if exists model_probe_runs_capability_check;
alter table public.model_probe_runs add constraint model_probe_runs_capability_check
  check (capability in ('t2i', 'edit', 't2v', 'i2v', 'tts', 'sfx', 'upscale', 'remove_bg',
                        'voice_change', 'dub', 'video_upscale', 'describe', 'captions',
                        'expand', 'relight', 'erase',
                        'video_edit', 'video_reframe', 'video_remove_bg',
                        'music',
                        'voice_explainer'));

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The functions (each the live body plus the hunks in the header)
-- ───────────────────────────────────────────────────────────────────────────

-- 0100's guard (still the live body), plus the looks a model draws a voice video in: a change of them is a new claim, so the
-- old proof stops standing.
create or replace function public.model_registry_guard() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  p public.model_probe_runs;
begin
  new.updated_at := now();
  -- What is called changed → the old probe proves nothing about the new call.
  if tg_op = 'UPDATE' and (new.adapter is distinct from old.adapter
      or new.capabilities is distinct from old.capabilities
      or new.spec -> 'vendor_model' is distinct from old.spec -> 'vendor_model'
      or new.spec -> 'vendor_model_by_capability' is distinct from old.spec -> 'vendor_model_by_capability'
      or new.spec -> 'upscale_factors' is distinct from old.spec -> 'upscale_factors'
      or new.spec -> 'languages' is distinct from old.spec -> 'languages'
      or new.spec -> 'upscale_targets' is distinct from old.spec -> 'upscale_targets'
      or new.spec -> 'end_frame' is distinct from old.spec -> 'end_frame'
      -- 0060: the tiers a picture model is sent a quality for.
      or new.spec -> 'qualities' is distinct from old.spec -> 'qualities'
      -- 0070: the resolution a clip is always sent, and how it is priced by
      -- resolution / soundtrack (the worker then sends resolution / sound).
      or new.spec -> 'default_resolution' is distinct from old.spec -> 'default_resolution'
      or new.spec -> 'pricing' -> 'variants' -> 'by' is distinct from old.spec -> 'pricing' -> 'variants' -> 'by'
      -- 0099: the lights a model relights with and the shapes it extends a picture to.
      or new.spec -> 'relight_looks' is distinct from old.spec -> 'relight_looks'
      or new.spec -> 'aspect_ratios_by_capability' -> 'expand' is distinct from old.spec -> 'aspect_ratios_by_capability' -> 'expand'
      -- 0100: the shapes a model reframes a video to.
      or new.spec -> 'aspect_ratios_by_capability' -> 'video_reframe' is distinct from old.spec -> 'aspect_ratios_by_capability' -> 'video_reframe'
      -- 0284: the looks a model draws a voice video in.
      or new.spec -> 'explainer_looks' is distinct from old.spec -> 'explainer_looks') then
    if new.verified_probe_id is not distinct from old.verified_probe_id then
      new.verified_at := null;
      new.verified_by := null;
      new.verified_probe_id := null;
      if new.availability in ('beta', 'ga') then
        new.availability := 'hidden';
      end if;
    end if;
  end if;
  -- A (new) proof must be a successful probe of THIS model as it is now.
  if new.verified_probe_id is not null
     and (tg_op = 'INSERT' or new.verified_probe_id is distinct from old.verified_probe_id
          or new.verified_at is distinct from old.verified_at) then
    select * into p from public.model_probe_runs where id = new.verified_probe_id;
    if not found or not p.ok or p.model_id <> new.id or p.adapter <> new.adapter
       or not (p.vendor_model = new.spec ->> 'vendor_model'
               or p.vendor_model in (select jsonb_each_text.value
                                       from jsonb_each_text(coalesce(new.spec -> 'vendor_model_by_capability', '{}'::jsonb)))) then
      raise exception 'model %: verified_probe_id must be a successful probe of this model, adapter and vendor model', new.id
        using errcode = '23514';
    end if;
    new.verified_at := p.created_at;
  end if;
  if new.verified_probe_id is null and new.verified_at is not null then
    raise exception 'model %: verified_at is set only from a probe run', new.id using errcode = '23514';
  end if;
  return new;
end
$$;

-- 0192's sellable_models (on 0188's, on 0125's), accepting voice_explainer and handing the Studio the looks a model draws in.
-- Every other line is 0192's: the price row, the terms_gate, the probe and availability still decide what is listed.
create or replace function public.sellable_models(p_capability text default null, p_surface text default 'web')
  returns table (
    id text, display_name text, provider text, capabilities text[], availability text,
    verified_at timestamptz, credit_unit text, entitlement text,
    credits_per_unit numeric, margin numeric, spec jsonb)
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_surface is null or p_surface not in ('web', 'api', 'mcp') then
    raise exception 'unknown surface %', p_surface using errcode = '22023';
  end if;
  if p_capability is not null
     and p_capability not in ('t2i', 'edit', 't2v', 'i2v', 'tts', 'sfx', 'upscale', 'remove_bg',
                              'voice_change', 'dub', 'video_upscale', 'describe', 'captions',
                              'expand', 'relight', 'erase', 'video_edit', 'video_reframe', 'video_remove_bg',
                              'voice_explainer') then
    raise exception 'unknown capability %', p_capability using errcode = '22023';
  end if;
  -- Captions are a web tool (0072): the transcript lives in caption_tracks,
  -- which only a signed-in member's session can read. Sold through the API or
  -- MCP (api_creative_model_ok asks this function for 'api'), a key could pay
  -- for a job whose result it can never fetch. No other surface lists them,
  -- whatever the registry says.
  if p_capability = 'captions' and p_surface <> 'web' then
    return;
  end if;
  return query
    select m.id, m.display_name, m.provider, m.capabilities, m.availability, m.verified_at,
           -- 0084: the rate as charged (margin folded in) and never the margin
           -- itself. The column stays (NULL) so the return type, and every
           -- earlier migration's create-or-replace on a replay, is unchanged.
           m.credit_unit, m.entitlement, cp.credits_per_unit * (1 + cp.margin), null::numeric,
           -- The public half of spec: what a person choosing a model needs.
           -- Never provider costs, evidence, notes, the probe or the vendor id.
           jsonb_strip_nulls(jsonb_build_object(
             'output', m.spec -> 'output', 'inputs', m.spec -> 'inputs',
             'aspect_ratios', m.spec -> 'aspect_ratios',
             'aspect_ratios_by_capability', m.spec -> 'aspect_ratios_by_capability',
             'image_sizes', m.spec -> 'image_sizes', 'resolutions', m.spec -> 'resolutions',
             'durations_s', m.spec -> 'durations_s', 'audio_out', m.spec -> 'audio_out',
             'upscale_factors', m.spec -> 'upscale_factors', 'languages', m.spec -> 'languages',
             'upscale_targets', m.spec -> 'upscale_targets', 'end_frame', m.spec -> 'end_frame',
             'async', m.spec -> 'async', 'unit', m.spec -> 'pricing' -> 'unit',
             'qualities', m.spec -> 'qualities',
             'relight_looks', m.spec -> 'relight_looks',
             -- 0284: the looks a voice video is drawn in, so the Studio offers only those.
             'explainer_looks', m.spec -> 'explainer_looks',
             'default_resolution', m.spec -> 'default_resolution',
             'price_variants_by', m.spec -> 'pricing' -> 'variants' -> 'by',
             'attribution', m.spec -> 'attribution', 'api_exposure', m.spec -> 'api_exposure',
             -- 0192: the vendor's terms are 18+: still listed (never hidden), and the app marks it "for adults only".
             'requires_adult', case when public.model_requires_adult(m.spec) then true end,
             'limits', m.spec -> 'limits', 'quality_tier', m.spec -> 'quality_tier',
             'speed_tier', m.spec -> 'speed_tier'))
      from public.model_registry m
      join public.credit_prices cp on cp.unit = m.credit_unit
     where m.availability in ('beta', 'ga')
       and m.verified_at is not null
       and m.verified_probe_id is not null
       and coalesce(m.spec ->> 'terms_gate', '') = ''
       and cp.credits_per_unit > 0
       -- 0124: the owner's switch (model_is_available is TRUE for every model until it is put in force).
       and public.model_is_available(m.id)
       -- 0125: a shutdown date the vendor announced (spec.shutdown.on) that has come ends the sale.
       and not public.model_past_shutdown(m.spec)
       -- A model sold by quality is shown only when at least one of its tiers
       -- has a price: a tier without a row is unpriced, never free.
       and (m.spec -> 'pricing' -> 'variants' ->> 'by' is distinct from 'quality'
            or exists (select 1
                         from jsonb_array_elements_text(coalesce(m.spec -> 'qualities', '[]'::jsonb)) as tiers(tier)
                         join public.credit_prices qp on qp.unit = m.credit_unit || '_' || tiers.tier
                        where qp.credits_per_unit > 0))
       -- Likewise a model sold by soundtrack, or by a resolution it pins (0070):
       -- shown only while one of its variants has a price (never free).
       and (not (coalesce(m.spec -> 'pricing' -> 'variants' ->> 'by', '') in ('audio', 'resolution_audio')
                 or (coalesce(m.spec -> 'pricing' -> 'variants' ->> 'by', '') = 'resolution'
                     and nullif(m.spec ->> 'default_resolution', '') is not null))
            or exists (select 1
                         from jsonb_object_keys(coalesce(m.spec -> 'pricing' -> 'variants' -> 'prices', '{}'::jsonb)) as vk(variant)
                         join public.credit_prices vp
                           on vp.unit = m.credit_unit || '_' || regexp_replace(lower(vk.variant), '[^a-z0-9]', '_', 'g')
                        where vp.credits_per_unit > 0))
       and (p_capability is null or p_capability = any (m.capabilities))
       -- 0188: 'web_mcp' is sold on the web and to the 'mcp' surface (our own signed-in connector), never to 'api' (the public
       -- developer API: a vendor's written permission can stop short of it). Only 'any' opens 'api'; a value this file does not
       -- know opens nothing but the web (fail closed).
       and (p_surface = 'web' or coalesce(m.spec ->> 'api_exposure', 'any') = 'any'
            or (p_surface = 'mcp' and m.spec ->> 'api_exposure' = 'web_mcp'))
       and (p_surface = 'web' or not ('captions' = any (m.capabilities)))
     order by m.provider, m.id;
end
$$;

-- 0100's, with voice_explainer in the list.
create or replace function public.creative_capability_supported(p_capability text) returns boolean
  language sql immutable set search_path = public, pg_temp as $$
  select p_capability in ('t2i', 't2v', 'tts', 'sfx', 'music', 'edit', 'i2v', 'upscale', 'remove_bg',
                          'voice_change', 'dub', 'video_upscale', 'describe', 'captions',
                          'expand', 'relight', 'erase',
                          'video_edit', 'video_reframe', 'video_remove_bg',
                          'voice_explainer')
$$;

-- 0228's params check with 0259's and 0260's segment hunks (the live body), plus the voice video's rules (`narrated`, header).
-- Every other answer is the live body's.
create or replace function public.creative_params_problem(p_capability text, p_params jsonb)
  returns text
  language plpgsql immutable set search_path = public, pg_temp as $$
declare
  k        text;
  timed    boolean := p_capability in ('t2v', 'sfx', 'music', 'i2v');
  -- The voice tools and captions (0072): a recording is the whole input.
  voiced   boolean := p_capability in ('voice_change', 'dub', 'captions');
  -- The video tools (0052): a video is the whole input.
  filmed   boolean := p_capability = 'video_upscale';
  -- The video ops (0100): a library video is the input, a video the output.
  clipped  boolean := p_capability in ('video_edit', 'video_reframe', 'video_remove_bg');
  -- Their words: video_edit is asked by its prompt alone; the others take none.
  unworded boolean := p_capability in ('video_reframe', 'video_remove_bg');
  -- video_reframe: the SHAPE is the ask (expand's rule for a video).
  reframed boolean := p_capability = 'video_reframe';
  -- describe (0055): a picture is the whole input; the output is text.
  told     boolean := p_capability = 'describe';
  -- 0284: a voice video. The person's own narration is the whole input and the look the only choice.
  narrated boolean := p_capability = 'voice_explainer';
  sourced  boolean := p_capability in ('edit', 'i2v', 'upscale', 'remove_bg', 'voice_change', 'dub',
                                       'video_upscale', 'describe', 'captions',
                                       'expand', 'relight', 'erase',
                                       'video_edit', 'video_reframe', 'video_remove_bg',
                                       'voice_explainer');
  -- The output keeps the source's shape: framing settings would be ignored.
  reshaped boolean := p_capability in ('upscale', 'remove_bg', 'video_upscale', 'relight', 'erase',
                                       'video_edit', 'video_remove_bg');
  -- expand (0099): the picture is the whole input, but its SHAPE is the ask.
  grown    boolean := p_capability = 'expand';
  prompted boolean := p_capability not in ('i2v', 'upscale', 'remove_bg', 'voice_change', 'dub', 'video_upscale',
                                           'describe', 'captions', 'expand', 'relight',
                                           'video_reframe', 'video_remove_bg', 'voice_explainer');
  -- The capabilities a look can steer.
  styled   boolean := p_capability in ('t2i', 't2v', 'edit', 'i2v');
  uuid_re  constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  -- 0126: an edit that carries `regions` is a region edit (docs/REGION_EDITOR.md): its words are the regions' own.
  regioned boolean := coalesce(p_capability = 'edit' and p_params ? 'regions', false);
  problem  text;
  -- 0218: the keys this function knows, in one place, so that the unknown-key refusal can name them instead of the caller's.
  known    constant text[] := array['prompt', 'negative_prompt', 'aspect_ratio', 'resolution', 'duration_s',
                                    'voice_id', 'seed', 'source_asset_id', 'factor', 'style_kit_id', 'target_language',
                                    'target_resolution', 'end_asset_id', 'language', 'quality', 'audio', 'look',
                                    'regions', 'region_feather', 'image_size'];
begin
  if p_params is null or jsonb_typeof(p_params) <> 'object' then
    return 'params must be a JSON object';
  end if;
  if octet_length(p_params::text) > 16384 then
    return 'params are too large';
  end if;
  -- 0218: how many keys are unknown and which are known, never a key the caller sent. A key is up to 16 KB of anything (a newline,
  -- "SYSTEM: ..."), and this sentence reaches a connected assistant as the server's own words (api_creative_refusal's detail).

  if p_params ? 'editor_cut' then
    if not (p_params ? 'source_range_ms') or jsonb_typeof(p_params->'editor_cut') <> 'string'
       or (p_params->>'editor_cut') !~ '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}:[A-Za-z0-9_-]{1,64}$' then
      return 'editor_cut requires a saved project and clip for a segment edit';
    end if;
    p_params := p_params - 'editor_cut';
  end if;
  if p_params ? 'source_range_ms' then
    if p_capability <> 'video_edit' or not public.video_edit_valid_range(p_params->'source_range_ms') then
      return 'source_range_ms requires a video edit and increasing integer millisecond boundaries';
    end if;
    p_params := p_params - 'source_range_ms';
  end if;
  if exists (select 1 from jsonb_object_keys(p_params) j(x) where j.x <> all (known)) then
    return format('unknown parameter (%s); allowed: %s',
                  (select count(*) from jsonb_object_keys(p_params) j(x) where j.x <> all (known)),
                  -- seed is a key this function knows, and refuses below with its own word: never offered as allowed.
                  array_to_string(array_remove(known, 'seed'), ', '));
  end if;
  -- 0126: regions and region_feather belong to an edit and to nothing else. The closed rules (1 to 5 regions, each with an id, a
  -- name, a rectangle and words; every other parameter refused) are creative_regions_problem's.
  if p_params ? 'regions' and p_capability <> 'edit' then
    return format('regions does not apply to %s', p_capability);
  end if;
  if p_params ? 'region_feather' and p_capability <> 'edit' then
    return format('region_feather does not apply to %s', p_capability);
  end if;
  if regioned or p_params ? 'region_feather' then
    problem := public.creative_regions_problem(p_params);
    if problem is not null then
      return problem;
    end if;
  end if;
  if (p_capability = 'remove_bg' or voiced or filmed or told or unworded or narrated) and p_params ? 'prompt' then
    return format('prompt does not apply to %s', p_capability);
  end if;
  -- 0126: a region edit has no prompt of its own (creative_regions_problem refuses the key): each region carries its words.
  if (prompted and not regioned) or p_params ? 'prompt' then
    if jsonb_typeof(p_params -> 'prompt') is distinct from 'string'
       or char_length(btrim(p_params ->> 'prompt')) = 0 then
      return 'prompt is required';
    end if;
    if char_length(p_params ->> 'prompt') > 4000 then
      return 'prompt is longer than 4000 characters';
    end if;
  end if;
  if p_params ? 'negative_prompt' then
    if reshaped or grown or reframed or voiced or told or narrated then
      return format('negative_prompt does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'negative_prompt') <> 'string'
       or char_length(p_params ->> 'negative_prompt') > 2000 then
      return 'negative_prompt must be text of at most 2000 characters';
    end if;
  end if;
  if p_params ? 'aspect_ratio' then
    if reshaped then
      return format('aspect_ratio does not apply to %s: the result keeps the source''s shape', p_capability);
    end if;
    if voiced or told or narrated then
      return format('aspect_ratio does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'aspect_ratio') <> 'string'
       or (p_params ->> 'aspect_ratio') !~ '^[1-9][0-9]?:[1-9][0-9]?$' then
      return 'aspect_ratio must look like 16:9';
    end if;
  end if;
  if grown then
    -- expand (0099): required, and one shape of the closed list. The model must
    -- list it too (creative_price).
    if jsonb_typeof(p_params -> 'aspect_ratio') is distinct from 'string'
       or (p_params ->> 'aspect_ratio') not in ('16:9', '9:16', '1:1', '4:3', '3:4') then
      return 'aspect_ratio must be one of 16:9, 9:16, 1:1, 4:3, 3:4 for expand';
    end if;
  end if;
  if reframed then
    -- video_reframe (0100): required, one shape of the closed list (expand's). The
    -- model must list it too (creative_price).
    if jsonb_typeof(p_params -> 'aspect_ratio') is distinct from 'string'
       or (p_params ->> 'aspect_ratio') not in ('16:9', '9:16', '1:1', '4:3', '3:4') then
      return 'aspect_ratio must be one of 16:9, 9:16, 1:1, 4:3, 3:4 for video_reframe';
    end if;
  end if;
  if p_params ? 'resolution' then
    if filmed then
      return 'resolution does not apply to video_upscale: name the result''s size as target_resolution';
    end if;
    if reshaped or grown or reframed or voiced or told or narrated then
      return format('resolution does not apply to %s', p_capability);
    end if;
    -- 0156: the shape of a resolution name in the registry (the resolution pattern of schemas/model_registry.schema.json), so a model's own
    -- names (MiniMax H3's 768p and 2k, Vidu's 2k, LTX's 4k ...) reach creative_price. There a name the model does not list is refused
    -- (0070), and a name this list did not take before 0156 is sold only at its own variant's price (0156).
    if jsonb_typeof(p_params -> 'resolution') <> 'string'
       or (p_params ->> 'resolution') !~ '^([0-9]{3,4}p|[24]k)$' then
      return 'resolution must be a resolution the model lists (such as 720p, 768p, 1080p, 2k or 4k)';
    end if;
  end if;
  if timed then
    -- 0228: music may come without a duration. A model priced per request (Lyria 3.5: Google bills "per song", and a song has no
    -- duration field) is asked none; creative_price refuses a music quote with no duration on any other model, by name.
    if not (p_capability = 'music' and not p_params ? 'duration_s')
       and not public.creative_json_int(p_params -> 'duration_s', 1, 60) then
      return 'duration_s must be a whole number of seconds from 1 to 60';
    end if;
  elsif p_params ? 'duration_s' then
    -- The voice and video tools are priced by the file's own length (the database's).
    return format('duration_s does not apply to %s', p_capability);
  end if;
  if p_capability = 'voice_change' then
    -- Required, and a voice of the account (20 letters and digits), never a
    -- default: the person picks the voice they pay for.
    if jsonb_typeof(p_params -> 'voice_id') is distinct from 'string'
       or (p_params ->> 'voice_id') !~ '^[A-Za-z0-9]{20}$' then
      return 'voice_id (a voice of the account: 20 letters and digits) is required for voice_change';
    end if;
  elsif p_params ? 'voice_id' then
    if p_capability <> 'tts' then
      return format('voice_id does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'voice_id') <> 'string'
       or (p_params ->> 'voice_id') !~ '^[A-Za-z0-9_-]{1,64}$' then
      return 'voice_id must be 1-64 letters, digits, _ or -';
    end if;
  end if;
  if p_params ? 'seed' then
    if reshaped or grown or reframed or voiced or told or narrated then
      return format('seed does not apply to %s', p_capability);
    end if;
    if not public.creative_json_int(p_params -> 'seed', 0, 2147483647) then
      return 'seed must be a whole number from 0 to 2147483647';
    end if;
    -- 0218: no adapter receives a seed (modules/capabilities/base.py CapabilityRequest has none): refused for every model, with its own
    -- word, HERE, before any model is read, so that a routed quote (route_model runs this check before it tries any candidate) says
    -- so too instead of answering no_model_available. A raise, not a returned sentence: every caller raises a returned one as
    -- invalid_params, and this one names its own fix.
    perform public.creative_refuse('seed_not_supported', 'Seeds are not supported yet; remove seed', 'NS400');
  end if;
  if sourced then
    if jsonb_typeof(p_params -> 'source_asset_id') is distinct from 'string'
       or (p_params ->> 'source_asset_id') !~ uuid_re then
      if narrated then
        return 'source_asset_id (the id of an audio recording in the media library) is required for voice_explainer';
      end if;
      if voiced then
        return format('source_asset_id (the id of an audio or video file in the media library) is required for %s',
                      p_capability);
      end if;
      if filmed or clipped then
        return format('source_asset_id (the id of a video in the media library) is required for %s', p_capability);
      end if;
      return format('source_asset_id (the id of an image in the media library) is required for %s', p_capability);
    end if;
  elsif p_params ? 'source_asset_id' then
    return format('source_asset_id does not apply to %s', p_capability);
  end if;
  if p_capability = 'upscale' then
    -- Separate statements: the cast only ever sees a whole JSON number.
    if not public.creative_json_int(p_params -> 'factor', 2, 4) then
      return 'factor must be 2 or 4';
    end if;
    if (p_params ->> 'factor')::numeric = 3 then
      return 'factor must be 2 or 4';
    end if;
  elsif p_params ? 'factor' then
    return format('factor does not apply to %s', p_capability);
  end if;
  if filmed then
    -- The explicit allow-list (the vendor's targets); the model must list it too.
    if jsonb_typeof(p_params -> 'target_resolution') is distinct from 'string'
       or (p_params ->> 'target_resolution') not in ('720p', '1k', '2k', '4k') then
      return 'target_resolution must be one of 720p, 1k, 2k, 4k';
    end if;
  elsif p_params ? 'target_resolution' then
    return format('target_resolution does not apply to %s', p_capability);
  end if;
  if p_params ? 'end_asset_id' then
    if p_capability <> 'i2v' then
      return format('end_asset_id does not apply to %s', p_capability);
    end if;
    -- Absent means "no end frame"; a present key must name one (never null).
    if jsonb_typeof(p_params -> 'end_asset_id') is distinct from 'string'
       or (p_params ->> 'end_asset_id') !~ uuid_re then
      return 'end_asset_id must be the id of an image in the media library';
    end if;
  end if;
  if p_capability = 'dub' then
    -- The explicit allow-list: a language nobody offered is never "close enough".
    if jsonb_typeof(p_params -> 'target_language') is distinct from 'string'
       or (p_params ->> 'target_language') not in ('uz', 'ru', 'en') then
      return 'target_language must be one of uz, ru, en';
    end if;
  elsif p_params ? 'target_language' then
    return format('target_language does not apply to %s', p_capability);
  end if;
  if p_params ? 'language' then
    -- describe (0055: absent = English) and captions (0072: the language
    -- spoken in the recording; absent = the provider detects it). The
    -- explicit allow-list either way.
    if not (told or p_capability = 'captions') then
      return format('language does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'language') is distinct from 'string'
       or (p_params ->> 'language') not in ('en', 'ru', 'uz') then
      return 'language must be one of en, ru, uz';
    end if;
  end if;
  if p_params ? 'quality' then
    -- The render quality of a picture model that bills by it (0060): t2i and
    -- edit only, the explicit allow-list. Whether THIS model offers the tier
    -- (and has a price for it) is creative_price's question. Absent = medium.
    if p_capability not in ('t2i', 'edit') then
      return format('quality does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'quality') is distinct from 'string'
       or (p_params ->> 'quality') not in ('low', 'medium', 'high') then
      return 'quality must be one of low, medium, high';
    end if;
  end if;
  -- 0208: the size of a picture from a model that bills by it (the registry schema's closed list): t2i and edit only. Whether THIS
  -- model is sold by size and lists the size (and has a price for it) is creative_price's question. Absent = no size named.
  if p_params ? 'image_size' then
    if p_capability not in ('t2i', 'edit') then
      return format('image_size does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'image_size') is distinct from 'string'
       or (p_params ->> 'image_size') not in ('512', '1K', '2K', '4K') then
      return 'image_size must be one of 512, 1K, 2K, 4K';
    end if;
  end if;
  if p_params ? 'audio' then
    -- The soundtrack of a video (0070): t2v and i2v only, a JSON boolean.
    -- Whether THIS model offers the choice is creative_price's question.
    -- Absent = silent.
    if p_capability not in ('t2v', 'i2v') then
      return format('audio does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'audio') is distinct from 'boolean' then
      return 'audio must be true or false';
    end if;
  end if;
  if narrated then
    -- 0284: a voice video is drawn in one look of the closed list: required, and never filled in here. The Studio
    -- sends the chip the person sees pressed. The model must list it too (creative_price).
    if jsonb_typeof(p_params -> 'look') is distinct from 'string'
       or (p_params ->> 'look') not in ('dusk', 'midnight', 'golden', 'neon', 'paper') then
      return 'look (one of dusk, midnight, golden, neon, paper) is required for voice_explainer';
    end if;
  elsif p_params ? 'look' then
    -- relight (0099): the light, from the closed list. The model must list it
    -- too (creative_price).
    if p_capability <> 'relight' then
      return format('look does not apply to %s', p_capability);
    end if;
    if jsonb_typeof(p_params -> 'look') is distinct from 'string'
       or (p_params ->> 'look') not in ('soft', 'warm', 'cool', 'golden_hour', 'dramatic', 'studio') then
      return 'look must be one of soft, warm, cool, golden_hour, dramatic, studio';
    end if;
  end if;
  if p_capability = 'relight' and (p_params ? 'look') = (p_params ? 'prompt') then
    -- A choice OR a short prompt, never both and never neither: what is sent
    -- to the provider is exactly one thing the person asked for.
    return 'relight takes a look or a short prompt: send exactly one of them';
  end if;
  if p_capability in ('expand', 'relight', 'erase') and p_params ? 'prompt' then
    -- Short, one line of plain text: it is a few words about the picture, not a brief.
    -- Control characters, the Unicode line / paragraph separators (U+2028, U+2029) and NEL (U+0085).
    if (p_params ->> 'prompt') ~ ('[[:cntrl:]' || chr(133) || chr(8232) || chr(8233) || ']') then
      return format('prompt must be plain text on one line for %s', p_capability);
    end if;
    if p_capability = 'erase' and char_length(p_params ->> 'prompt') > 200 then
      return 'the object to erase is named in at most 200 characters';
    end if;
    if p_capability <> 'erase' and char_length(p_params ->> 'prompt') > 300 then
      return format('prompt is longer than 300 characters for %s', p_capability);
    end if;
  end if;
  if p_capability = 'video_edit' then
    -- 0100: what to change, as a short line of plain text (prompt itself is
    -- required above, as for every capability that is asked by words).
    -- Control characters, the Unicode line / paragraph separators and NEL (as 0099's picture ops).
    if (p_params ->> 'prompt') ~ ('[[:cntrl:]' || chr(133) || chr(8232) || chr(8233) || ']') then
      return 'prompt must be plain text on one line for video_edit';
    end if;
    if char_length(p_params ->> 'prompt') > 500 then
      return 'prompt is longer than 500 characters for video_edit';
    end if;
  end if;
  if p_params ? 'style_kit_id' then
    if not styled then
      return format('style_kit_id does not apply to %s', p_capability);
    end if;
    -- Absent means "no style"; a present key must name one (never null).
    if jsonb_typeof(p_params -> 'style_kit_id') is distinct from 'string'
       or (p_params ->> 'style_kit_id') !~ uuid_re then
      return 'style_kit_id must be the id of a style kit';
    end if;
  end if;
  return null;
end
$$;

-- 0100's source check (still the live body), plus the voice video's recording (header).
create or replace function public.creative_source_problem(p_org uuid, p_capability text, p_params jsonb)
  returns text
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a       public.media_assets;
  problem text;
begin
  if p_capability = 'video_upscale' then
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid
       and org_id = p_org
       and deleted_at is null and purged_at is null;
    if not found then
      return 'source_asset_id names no video in this organization''s library';
    end if;
    if a.kind <> 'video' then
      return 'the source must be a video';
    end if;
    if a.mime not in ('video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska') then
      return 'this video type cannot be upscaled; use MP4, MOV, WebM or MKV';
    end if;
    if a.duration_s is null or a.duration_s <= 0 then
      return 'the length of this video is not known, so it cannot be priced; upload it again';
    end if;
    if a.bytes > 209715200 then
      return 'this video is larger than 200 MB; use a smaller copy';
    end if;
    return null;
  end if;

  if p_capability in ('video_edit', 'video_reframe', 'video_remove_bg') then
    -- The video ops (0100): a video of THIS organization, live, a container the
    -- provider takes, of a measured length, and small enough to travel inline
    -- (25 MB). Another organization's video reads exactly like a missing one.
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid
       and org_id = p_org
       and deleted_at is null and purged_at is null;
    if not found then
      return 'source_asset_id names no video in this organization''s library';
    end if;
    if a.kind <> 'video' then
      return 'the source must be a video';
    end if;
    if a.mime not in ('video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska') then
      return 'this video type cannot be used here; use MP4, MOV, WebM or MKV';
    end if;
    if a.duration_s is null or a.duration_s <= 0 then
      return 'the length of this video is not known, so it cannot be priced; upload it again';
    end if;
    if a.bytes > 26214400 then
      return 'this video is larger than 25 MB; use a smaller copy';
    end if;
    return null;
  end if;

  if p_capability = 'voice_explainer' then
    -- 0284: the person's own narration. An AUDIO file of THIS organization, live, a type the engine reads, of a measured
    -- length of at most ten minutes (one render holds the whole video; the model's own, possibly shorter, limit is
    -- creative_price's), small enough to copy to the worker. Another organization's file reads exactly like a missing one.
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid
       and org_id = p_org
       and deleted_at is null and purged_at is null;
    if not found then
      return 'source_asset_id names no recording in this organization''s library';
    end if;
    if a.kind <> 'audio' then
      return 'a voice video starts from an audio recording: pick an audio file (MP3, M4A, WAV, OGG, FLAC, AAC or WebM)';
    end if;
    if a.mime not in ('audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/aac', 'audio/webm') then
      return 'this audio type cannot be used here; use MP3, M4A, WAV, OGG, FLAC, AAC or WebM';
    end if;
    if a.duration_s is null or a.duration_s <= 0 then
      return 'the length of this recording is not known, so it cannot be priced; upload it again';
    end if;
    if a.duration_s > 600 then
      return 'a voice video takes recordings of up to 10 minutes; trim this one first';
    end if;
    if a.bytes > 209715200 then
      return 'this recording is larger than 200 MB; use a smaller copy';
    end if;
    return null;
  end if;

  if p_capability in ('voice_change', 'dub', 'captions') then
    -- 0050's recording check, unchanged.
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid
       and org_id = p_org
       and deleted_at is null and purged_at is null;
    if not found then
      return 'source_asset_id names no audio or video file in this organization''s library';
    end if;
    if a.kind not in ('audio', 'video') then
      return 'the source must be an audio or video file';
    end if;
    if a.mime not in ('audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/flac',
                      'video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska')
       and not (p_capability in ('dub', 'captions') and a.mime in ('audio/aac', 'audio/webm')) then
      return 'this file type cannot be used here; use MP3, M4A, WAV, OGG, FLAC, MP4, MOV, WebM or MKV';
    end if;
    if a.duration_s is null or a.duration_s <= 0 then
      return 'the length of this file is not known, so it cannot be priced; upload it again';
    end if;
    if p_capability = 'voice_change' and a.duration_s > 300 then
      return 'a voice change takes recordings of up to 5 minutes; trim this one first';
    end if;
    if p_capability = 'dub' and a.duration_s > 1800 then
      return 'a dub takes recordings of up to 30 minutes; trim this one first';
    end if;
    if p_capability = 'captions' and a.duration_s > 1800 then
      return 'captions take recordings of up to 30 minutes; trim this one first';
    end if;
    if a.bytes > 536870912 then
      return 'this file is larger than 512 MB; use a smaller copy';
    end if;
    return null;
  end if;

  -- 0046's picture check, unchanged in what it decides — now also for describe.
  if p_capability not in ('edit', 'i2v', 'upscale', 'remove_bg', 'describe', 'expand', 'relight', 'erase') then
    return null;
  end if;
  problem := public.creative_picture_problem(p_org, (p_params ->> 'source_asset_id')::uuid, 'source_asset_id');
  if problem is not null then
    return problem;
  end if;
  -- describe (0055): the picture travels inline and the provider caps a
  -- whole request at 20 MB (base64 grows it by a third). A HEIC photo is sent
  -- as its JPEG display copy, which is smaller. The asset was just checked
  -- for this organization by creative_picture_problem.
  if p_capability = 'describe' then
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid and org_id = p_org;
    if a.mime not in ('image/heic', 'image/heif') and a.bytes > 15728640 then
      return 'a description takes pictures of up to 15 MB; use a smaller copy';
    end if;
    return null;
  end if;
  -- expand / relight / erase (0099): the picture travels inline to the provider
  -- (a whole request is capped at 20 MB; base64 grows it by a third), so the
  -- limit is the description's. A HEIC photo is sent as its JPEG display
  -- copy, which is smaller. The asset was just checked for this organization.
  if p_capability in ('expand', 'relight', 'erase') then
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid and org_id = p_org;
    if a.mime not in ('image/heic', 'image/heif') and a.bytes > 15728640 then
      return 'this picture is larger than 15 MB; use a smaller copy';
    end if;
    return null;
  end if;
  -- The picture an i2v ends on: the same rules, the same silence about
  -- what another organization has.
  if p_capability = 'i2v' and p_params ? 'end_asset_id' then
    return public.creative_picture_problem(p_org, (p_params ->> 'end_asset_id')::uuid, 'end_asset_id');
  end if;
  return null;
end
$$;

-- 0265's quote (0228's: 0218's body with 0224's dated price, 0228's music hunk and 0265's preview rate by picture size), plus
-- the voice video's look, seconds and longest recording (header). Every other line is 0265's. Built as text with its two backslashes (0218's prompt patterns) written
-- @@0284_BACKSLASH@@ and put back with chr(92), 0224's and 0228's technique, so the live apply path cannot rewrite them.
do $cp$
begin
  execute replace($cp0284$create or replace function public.creative_price(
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
  -- 0284: nor a look of a voice video that the model was not proven (and listed) for.
  if cap = 'voice_explainer'
     and not coalesce(jsonb_typeof(m_spec -> 'explainer_looks') = 'array'
                      and (m_spec -> 'explainer_looks') @> jsonb_build_array(p_params ->> 'look'), false) then
    perform public.creative_refuse('invalid_params',
      format('%s does not draw the %s look', mdl, p_params ->> 'look'));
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
  if coalesce(p_params ->> 'negative_prompt', '') ~ '[^@@0284_BACKSLASH@@t@@0284_BACKSLASH@@n@@0284_BACKSLASH@@u000b@@0284_BACKSLASH@@f@@0284_BACKSLASH@@r@@0284_BACKSLASH@@u001c-@@0284_BACKSLASH@@u001f @@0284_BACKSLASH@@u0085@@0284_BACKSLASH@@u00a0@@0284_BACKSLASH@@u1680@@0284_BACKSLASH@@u2000-@@0284_BACKSLASH@@u200a@@0284_BACKSLASH@@u2028@@0284_BACKSLASH@@u2029@@0284_BACKSLASH@@u202f@@0284_BACKSLASH@@u205f@@0284_BACKSLASH@@u3000]'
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
             - char_length(regexp_replace(p_params ->> 'prompt', '[@@0284_BACKSLASH@@U00010000-@@0284_BACKSLASH@@U0010FFFF]', '', 'g'));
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

  if cap in ('voice_change', 'dub', 'video_upscale', 'captions', 'video_edit', 'video_reframe', 'video_remove_bg',
             'voice_explainer') then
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
  if cap = 'voice_explainer' then
    -- 0284: the model's own longest recording (limits.max_source_seconds), the video ops' rule: a model that states
    -- none is not sold a length its render may refuse after the hold.
    longest := case when jsonb_typeof(m_spec -> 'limits' -> 'max_source_seconds') = 'number'
                    then (m_spec -> 'limits' ->> 'max_source_seconds')::numeric end;
    if longest is null or longest <= 0 then
      perform public.creative_refuse('model_not_sellable',
        format('%s does not state the longest recording it takes', mdl));
    end if;
    if qty > longest then
      perform public.creative_refuse('source_unavailable',
        format('this model makes videos from recordings of up to %s seconds; trim this one first', longest));
    end if;
  end if;
  -- Rounded to 6 places before the upward cent, so numeric division noise
  -- never adds a cent (0030 does the same).
  price := public.credits_round_up(round(qty * rate.credits_per_unit * (1 + rate.margin), 6));
  select credits_per_unit into floor_c from public.credit_prices where unit = 'job_minimum';
  if floor_c is not null then
    minimum := public.credits_round_up(floor_c);
  end if;
  if price > 0 then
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
    || case when preview then jsonb_build_object('preview', true) else '{}'::jsonb end;
end
$$$cp0284$, '@@0284_BACKSLASH@@', chr(92));
end
$cp$;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. Privileges (each function keeps its earlier grants)
-- ───────────────────────────────────────────────────────────────────────────

revoke all on function public.model_registry_guard() from public, anon, authenticated;
revoke all on function public.sellable_models(text, text) from public, anon;
grant execute on function public.sellable_models(text, text) to authenticated, service_role;
revoke all on function public.creative_capability_supported(text) from public, anon, authenticated, service_role;
revoke all on function public.creative_params_problem(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.creative_source_problem(uuid, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- The end state, asserted inside the transaction
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  h text;
begin
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.model_registry_guard()'::regprocedure;
  if h is distinct from '05872300dd6ab32d6fb768e51250342a' then
    raise exception '0284 end state: model_registry_guard() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.sellable_models(text, text)'::regprocedure;
  if h is distinct from 'a225f6dd56a5009db6e41bd7f824fcbc' then
    raise exception '0284 end state: sellable_models() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_capability_supported(text)'::regprocedure;
  if h is distinct from '5de759d4adb2bbba5a696fa1795be2ac' then
    raise exception '0284 end state: creative_capability_supported() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_params_problem(text, jsonb)'::regprocedure;
  if h is distinct from '5271f3afa633b83f29392718af06d266' then
    raise exception '0284 end state: creative_params_problem() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_source_problem(uuid, text, jsonb)'::regprocedure;
  if h is distinct from 'c8e010087d738d3a35244f6b44c6db44' then
    raise exception '0284 end state: creative_source_problem() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  if h is distinct from '96b8aaede54dd45d6c7b4033ace7db2b' then
    raise exception '0284 end state: creative_price() does not hold 0284''s body (md5 %)', h;
  end if;
  select md5(pg_get_constraintdef(k.oid)) into h from pg_constraint k
   where k.conrelid = 'public.model_registry'::regclass and k.conname = 'model_registry_capabilities_check';
  if h is distinct from '75e27267b9c0c2b59d6cf2c4990ceb57' then
    raise exception '0284 end state: model_registry_capabilities_check is not 0284''s (md5 %)', h;
  end if;
  select md5(pg_get_constraintdef(k.oid)) into h from pg_constraint k
   where k.conrelid = 'public.model_probe_runs'::regclass and k.conname = 'model_probe_runs_capability_check';
  if h is distinct from '3478a7f59422e6ca58b4e312d05ad0fd' then
    raise exception '0284 end state: model_probe_runs_capability_check is not 0284''s (md5 %)', h;
  end if;
  -- The internals: no API role at all. A NULL ACL would mean "default privileges", and the default includes public.
  if exists (select 1 from pg_proc p
              where p.oid in ('public.creative_capability_supported(text)'::regprocedure, 'public.creative_params_problem(text, jsonb)'::regprocedure,
                              'public.creative_source_problem(uuid, text, jsonb)'::regprocedure, 'public.creative_price(uuid, text, text, jsonb)'::regprocedure)
                and (p.proacl is null
                     or exists (select 1 from aclexplode(p.proacl) a
                                 where a.grantee = 0
                                    or a.grantee in (select o.oid from pg_roles o where o.rolname in ('anon', 'authenticated', 'service_role'))))) then
    raise exception '0284 end state: an internal creative function is executable by an API role';
  end if;
  if has_function_privilege('anon', 'public.sellable_models(text, text)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.sellable_models(text, text)', 'EXECUTE') then
    raise exception '0284 end state: sellable_models has the wrong grants';
  end if;
  if exists (select 1 from pg_proc p
              where p.oid in ('public.sellable_models(text, text)'::regprocedure, 'public.creative_source_problem(uuid, text, jsonb)'::regprocedure,
                              'public.creative_price(uuid, text, text, jsonb)'::regprocedure, 'public.model_registry_guard()'::regprocedure)
                and (not p.prosecdef or not coalesce(p.proconfig @> array['search_path=public, pg_temp'], false))) then
    raise exception '0284 end state: a security-definer function lost its definer rights or its pinned search_path';
  end if;
  -- 0265's Breach F2: create or replace keeps a function's owner, and the md5 reads only the source, so a definer whose owner was
  -- changed by hand would pass every check above. Each of the six is the migrations' own role's.
  if exists (select 1 from pg_proc p
              where p.oid in ('public.model_registry_guard()'::regprocedure, 'public.sellable_models(text, text)'::regprocedure,
                              'public.creative_capability_supported(text)'::regprocedure, 'public.creative_params_problem(text, jsonb)'::regprocedure,
                              'public.creative_source_problem(uuid, text, jsonb)'::regprocedure, 'public.creative_price(uuid, text, text, jsonb)'::regprocedure)
                and p.proowner <> 'postgres'::regrole) then
    raise exception '0284 end state: a function it replaces is not owned by postgres: read its owner first';
  end if;
  -- The developer API and the MCP Studio tools do not know the capability: api_creative_models (0162) is not replaced.
  if position('voice_explainer' in (select prosrc from pg_proc where oid = 'public.api_creative_models(text, text, text)'::regprocedure)) > 0 then
    raise exception '0284 end state: api_creative_models lists voice_explainer; this file never puts it there';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (run after applying; every column should read true)
-- ───────────────────────────────────────────────────────────────────────────
-- select
--   public.creative_capability_supported('voice_explainer') as capability_on,
--   public.creative_params_problem('voice_explainer',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000","look":"dusk"}') is null
--     and public.creative_params_problem('voice_explainer',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000"}') is not null
--     and public.creative_params_problem('voice_explainer',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000","look":"sepia"}') is not null
--     and public.creative_params_problem('voice_explainer',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000","look":"dusk","prompt":"x"}') is not null
--     and public.creative_params_problem('voice_explainer', '{"look":"dusk"}') is not null as params_checked,
--   public.creative_params_problem('relight',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000","look":"warm"}') is null
--     and public.creative_params_problem('captions',
--       '{"source_asset_id":"00000000-0000-4000-8000-000000000000"}') is null
--     and public.creative_params_problem('t2v', '{"prompt":"x","duration_s":5,"resolution":"768p"}') is null as earlier_tools_kept,
--   -- Nothing is sold: the model is terms-gated (terms_review_required until the owner's written ElevenLabs OEM answer), hidden,
--   -- unprobed and has no credit_prices row.
--   not exists (select 1 from public.sellable_models('voice_explainer')) as nothing_sold,
--   not exists (select 1 from public.credit_prices where unit = 'model_nightshift_voice_explainer_second') as unpriced,
--   position('voice_explainer' in (select prosrc from pg_proc where oid = 'public.api_creative_models(text,text,text)'::regprocedure)) = 0
--     as not_on_the_api,
--   not has_function_privilege('authenticated', 'public.creative_price(uuid,text,text,jsonb)', 'EXECUTE')
--     and not has_function_privilege('authenticated', 'public.creative_source_problem(uuid,text,jsonb)', 'EXECUTE')
--     and not has_function_privilege('anon', 'public.sellable_models(text,text)', 'EXECUTE') as functions_scoped;
--
-- The model row once the registry is synced (tools/probe_models.py --sync): hidden, terms-gated, unproven, unpriced.
--   select id, availability, verified_at, spec ->> 'terms_gate', spec -> 'explainer_looks', spec -> 'limits' -> 'max_source_seconds'
--     from public.model_registry where 'voice_explainer' = any (capabilities);
