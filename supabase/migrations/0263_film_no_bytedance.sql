-- 0263_film_no_bytedance.sql — Film Studio refuses every ByteDance / BytePlus model in its own model check, not only Seedance.
--
-- *** LIVE ON APPLY. *** No answer changes today for a model that is on sale: every ByteDance row in the registry is either Seedance
--   (already refused here, 0166) or terms-gated (written_consent_required), so not on sale (model_not_available). What changes is the
--   word and the reason for those gated Seedream rows (model_not_offered, "ByteDance models are not offered in Film Studio"), and
--   that no later change to the registry can put one on a film.
--
-- EVIDENCE.
--   * The standing rule: ByteDance models stay hidden on every surface, the web Studio included, until a terms review says otherwise
--     (docs/MIGRATIONS.md, 0219; BytePlus service terms 4.2.3). 0219's oauth_creative_bytedance refuses them for every connected
--     assistant; 0227's owner_accept_model_terms raises bytedance_forbidden, and its guard never clears a terms gate for provider
--     bytedance. Film's model pickers (command-center/lib/films-models.ts filmVendorAllowed) hide them.
--   * Film's own check did not: 0235's film_check_model(model, caps, field, org) (md5 5a2c4ed8d8b56bc63d6d095085ab0361) refuses
--     Seedance by name, adapter or vendor model, then accepts any model sellable_models(cap, 'web') lists, Seedream included. In the
--     security lab, with a Seedream row made sellable, save_film accepted it (tests/security/test_sec_film_bytedance_server.py), so
--     the picker and the database disagreed: a film saved that way would read "unavailable" in its settings and still run.
--   * Every Film path calls the four-argument check (directly, or through film_model_problem(.., org)): film_apply_settings and
--     film_save_scenes (0239's bodies), film_price (0239's), film_precheck and film_resume_precheck (0235's), so save, quote, start
--     and resume. The three-argument check (0166) is reached only through 0171's three-argument wrapper, which nothing calls.
-- DIAGNOSIS. The vendor rule lived in the browser only (CLAUDE.md rule 7: a rule that lives only in a form is a rule until someone
--   uses the API).
-- CHANGE. film_check_model(text, text[], text, uuid): 0235's body, unchanged except for one block after the Seedance refusal: any
--   other ByteDance / BytePlus model is refused model_not_offered. The test is 0219's oauth_creative_bytedance, written out here
--   rather than called (a rollback of 0219 drops that function, and Film must not start failing with "function does not exist"):
--   the id names seedance or seedream; or the registry row's provider or spec.vendor is bytedance or byteplus, its adapter starts
--   video.seedance or image.seedream, or its vendor model names seedance or seedream. The lab pins that the two agree on every row.
--   Nothing else changes: not the operator preview (asked after the vendor, so a preview is never a way round it), not the wrapper,
--   not any caller, not the three-argument check.
-- A FILM THAT ALREADY HOLDS ONE keeps it in its row (a model is checked when it changes); its next quote, start or resume refuses it by
--   name (model_not_offered), before anything is held, and the person picks another model.
-- NUMBER. 0263, provisional. Needs 0235 (the four-argument check) and refuses to apply without it or on a body that is neither 0235's
--   nor this file's.
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1). Idempotent: a replay finds
--   this file's body and writes it again. Rollback: docs/sql/rollback_0263_film_no_bytedance.sql (puts 0235's body back).
-- No backslash anywhere in this file.

set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  if to_regprocedure('public.film_check_model(text, text[], text, uuid)') is null
     or to_regprocedure('public.film_model_problem(text, text[], text, uuid)') is null then
    raise exception '0263 needs 0235_film_operator_preview.sql (the four-argument film_check_model): apply it first';
  end if;
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc x where x.oid = 'public.film_check_model(text, text[], text, uuid)'::regprocedure;
  if h <> all (array['5a2c4ed8d8b56bc63d6d095085ab0361', '47d012a2b2b5740f0f9bfc8aef6f7863']) then
    raise exception '0263 found a film_check_model(text, text[], text, uuid) that is neither 0235''s body nor 0263''s (md5 %): read the live body first', h;
  end if;
end $$;

-- 0235's check, with ByteDance refused after Seedance.
create or replace function public.film_check_model(p_model text, p_caps text[], p_field text, p_org uuid) returns void
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_model is null or p_model !~ '^[a-z0-9][a-z0-9._-]{0,63}$' then
    perform public.creative_refuse('invalid_params', format('%s must be a model id', p_field));
  end if;
  -- Seedance by name, adapter or the vendor's own model id, with its own reason (the vendor's terms); every other ByteDance model
  -- (Seedream) is refused by the 0263 block below, never called Seedance.
  if p_model ilike '%seedance%'
     or exists (select 1 from public.model_registry m
                 where m.id = p_model
                   and (m.adapter ilike 'video.seedance%' or coalesce(m.spec ->> 'vendor_model', '') ilike '%seedance%')) then
    perform public.creative_refuse('model_not_offered',
      format('%s: Seedance models are not offered in Film Studio (the vendor''s terms forbid it)', p_field));
  end if;
  -- 0263: every other ByteDance / BytePlus model, by 0219's oauth_creative_bytedance test (written out, not called). Asked before the
  -- sale and before the operator preview, so neither a registry change nor a preview flag puts one on a film.
  if lower(p_model) ~ '(seedance|seedream)'
     or exists (select 1 from public.model_registry m
                 where m.id = p_model
                   and (lower(m.provider) in ('bytedance', 'byteplus')
                        or m.adapter ~* '^(video[.]seedance|image[.]seedream)'
                        or coalesce(m.spec ->> 'vendor_model', '') ~* '(seedance|seedream)'
                        or lower(coalesce(m.spec ->> 'vendor', '')) in ('bytedance', 'byteplus'))) then
    perform public.creative_refuse('model_not_offered',
      format('%s: ByteDance models are not offered in Film Studio (choose a model from the list)', p_field));
  end if;
  if exists (select 1 from unnest(p_caps) c, lateral public.sellable_models(c, 'web') s where s.id = p_model) then
    return;
  end if;
  -- 0235: not on sale, but the operator's own preview in the exempt organization (0139's rule, from the caller's JWT), with the proofs
  -- operator_preview_models asks and the role's capability listed. Nobody else, and no caller without a JWT, ever passes here.
  if p_org is not null
     and exists (select 1 from public.model_registry m
                  where m.id = p_model
                    and public.creative_operator_preview(p_org, m.availability, m.spec)
                    and m.verified_at is not null
                    and m.verified_probe_id is not null
                    and not public.model_past_shutdown(m.spec)
                    and public.model_is_available(m.id)
                    and m.capabilities && p_caps) then
    return;
  end if;
  perform public.creative_refuse('model_not_available', format('%s: %s is not on sale for this', p_field, p_model));
end
$$;

revoke all on function public.film_check_model(text, text[], text, uuid) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (end state, inside the transaction: the file fails rather than leave another body or a grant)
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  fn  oid := 'public.film_check_model(text, text[], text, uuid)'::regprocedure;
  got text;
begin
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p where p.oid = fn;
  if got <> '47d012a2b2b5740f0f9bfc8aef6f7863' then
    raise exception '0263 end state: film_check_model(text, text[], text, uuid) does not hold this file''s body (md5 %)', got;
  end if;
  if exists (select 1 from pg_proc p
              where p.oid = fn
                and (p.proacl is null
                     or exists (select 1 from aclexplode(p.proacl) a
                                 where a.grantee = 0
                                    or a.grantee in (select o.oid from pg_roles o
                                                      where o.rolname in ('anon', 'authenticated', 'service_role'))))) then
    raise exception '0263 end state: film_check_model(text, text[], text, uuid) is executable by an API role';
  end if;
  if not exists (select 1 from pg_proc p where p.oid = fn and p.prosecdef and p.proconfig @> array['search_path=public, pg_temp']) then
    raise exception '0263 end state: film_check_model(text, text[], text, uuid) is not security definer with a pinned search_path';
  end if;
  -- The rule itself, on ids no registry row needs to exist for.
  if public.film_model_problem('seedream-anything', array['t2i'], 'keyframe_model', null) ->> 'reason' is distinct from 'model_not_offered' then
    raise exception '0263 end state: a Seedream model id is not refused as model_not_offered';
  end if;
end $$;

-- Read-only checks after applying (the SQL editor). Expected: one row, all true.
--   select (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.film_check_model(text, text[], text, uuid)'::regprocedure) = '47d012a2b2b5740f0f9bfc8aef6f7863' as check_is_0263s,
--          public.film_model_problem('seedream-4.5', array['t2i'], 'keyframe_model', public.default_org_id()) ->> 'reason'
--            = 'model_not_offered' as seedream_refused,
--          public.film_model_problem('seedance-1.5-pro', array['i2v'], 'clip_model', public.default_org_id()) ->> 'detail'
--            like '%Seedance models are not offered%' as seedance_unchanged;
