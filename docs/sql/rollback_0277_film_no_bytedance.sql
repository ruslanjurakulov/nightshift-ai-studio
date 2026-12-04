-- rollback_0277_film_no_bytedance.sql — takes migration 0277 (Film Studio refuses every ByteDance model) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent.
--
-- WHEN YOU NEED IT. If the owner rules that a ByteDance model other than Seedance may be used in Film Studio (after a terms review),
--   or before the rollback (or a replay) of 0235, which refuses a four-argument film_check_model that is not its own.
-- WHAT COMES BACK, byte for byte: 0235's film_check_model(text, text[], text, uuid) (md5 of prosrc with white space folded
--   5a2c4ed8d8b56bc63d6d095085ab0361), with no grant to any API role. Seedance stays refused (that is 0166's rule, kept by 0235);
--   Seedream is again judged by sellable_models, where its terms gate keeps it off sale today.
-- WHAT IT DOES: 0. REFUSES (changes nothing) if the check is neither 0277's nor 0235's body. 1. Puts 0235's body back. 2. Asserts it.
-- The Film pickers (command-center/lib/films-models.ts) keep hiding ByteDance models; change them in the same decision.

begin;
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc x where x.oid = to_regprocedure('public.film_check_model(text, text[], text, uuid)');
  if h is null or h <> all (array['6f4b39340b26ed9bac3401453644fe0e', '5a2c4ed8d8b56bc63d6d095085ab0361']) then
    raise exception 'rollback 0277: film_check_model(text, text[], text, uuid) is neither 0277''s body nor 0235''s (md5 %): read it first', h;
  end if;
end $$;

-- 0235's body.
create or replace function public.film_check_model(p_model text, p_caps text[], p_field text, p_org uuid) returns void
  language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_model is null or p_model !~ '^[a-z0-9][a-z0-9._-]{0,63}$' then
    perform public.creative_refuse('invalid_params', format('%s must be a model id', p_field));
  end if;
  -- Seedance by name, adapter or the vendor's own model id; not every ByteDance model (a Seedream key-frame model is not Seedance,
  -- and is held by its own terms gate through sellable_models below, with its own refusal).
  if p_model ilike '%seedance%'
     or exists (select 1 from public.model_registry m
                 where m.id = p_model
                   and (m.adapter ilike 'video.seedance%' or coalesce(m.spec ->> 'vendor_model', '') ilike '%seedance%')) then
    perform public.creative_refuse('model_not_offered',
      format('%s: Seedance models are not offered in Film Studio (the vendor''s terms forbid it)', p_field));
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

do $$
declare
  got text;
begin
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got
    from pg_proc p where p.oid = 'public.film_check_model(text, text[], text, uuid)'::regprocedure;
  if got <> '5a2c4ed8d8b56bc63d6d095085ab0361' then
    raise exception 'rollback 0277 end state: film_check_model(text, text[], text, uuid) is not 0235''s body (md5 %)', got;
  end if;
end $$;

commit;
