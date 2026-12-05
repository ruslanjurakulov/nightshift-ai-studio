-- rollback_0271_legacy_finance_mfa.sql — takes migration 0271 (0107's database MFA gate on the platform-admin money and price
-- writes) out again. OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent.
--
-- WHAT COMES BACK: grant_credits (0020, md5 63108088b6f70a8e1d7fbb8e416aa3ab), api_adjust_balance (0031, md5
--   1730db1120c9d2932c0b2045b64c003a) and set_friend_invite_settings (0092, md5 c43dfde36e2359e72e446382579f1613) verbatim (comments
--   cut and white space folded, 0230's fingerprint), and the tables without 0271's twenty restrictive *_mfa policies. With the gate on,
--   a password-only administrator can then mint credits and API balance, reprice and change plans through PostgREST again
--   (BR-S-026 reopens for these doors).
-- WHAT IS KEPT: the grants (neither file changes them), every permissive policy, 0107's gate, triggers and history, every row.
-- WHAT IT DOES: 0. REFUSES (changes nothing) if a function is neither 0271's body nor its owner file's (a later file changed it: take
--   that out first). 1. Drops the twenty policies. 2. Puts the three bodies back. 3. Asserts the end state.
-- ORDER: run this before docs/sql/rollback_0107_owner_safety.sql; that file's drop of admin_aal_ok() fails while 0271's policies use it.

begin;
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.grant_credits(uuid, numeric, text)');
  if h is null or h <> all (array['7d7d047b58f413f1395541fb6eac22f6', '63108088b6f70a8e1d7fbb8e416aa3ab']) then
    raise exception 'rollback 0271: grant_credits() is neither 0271''s body nor 0020''s (md5 %): read it first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.api_adjust_balance(uuid, bigint, text)');
  if h is null or h <> all (array['0b20011c3136196e15ef93dee7f21516', '1730db1120c9d2932c0b2045b64c003a']) then
    raise exception 'rollback 0271: api_adjust_balance() is neither 0271''s body nor 0031''s (md5 %): read it first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = to_regprocedure('public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)');
  if h is null or h <> all (array['0fb3794898b638a5762c61ef7865e9fa', 'c43dfde36e2359e72e446382579f1613']) then
    raise exception 'rollback 0271: set_friend_invite_settings() is neither 0271''s body nor 0092''s (md5 %): read it first', h;
  end if;
end $$;

drop policy if exists credit_prices_insert_mfa on public.credit_prices;
drop policy if exists credit_prices_update_mfa on public.credit_prices;
drop policy if exists credit_prices_delete_mfa on public.credit_prices;
drop policy if exists api_prices_update_mfa on public.api_prices;
drop policy if exists model_registry_update_mfa on public.model_registry;
drop policy if exists plans_insert_mfa on public.plans;
drop policy if exists plans_update_mfa on public.plans;
drop policy if exists plans_delete_mfa on public.plans;
drop policy if exists plan_entitlements_insert_mfa on public.plan_entitlements;
drop policy if exists plan_entitlements_update_mfa on public.plan_entitlements;
drop policy if exists plan_entitlements_delete_mfa on public.plan_entitlements;
drop policy if exists entitlement_keys_insert_mfa on public.entitlement_keys;
drop policy if exists entitlement_keys_update_mfa on public.entitlement_keys;
drop policy if exists entitlement_keys_delete_mfa on public.entitlement_keys;
drop policy if exists credit_lot_policies_insert_mfa on public.credit_lot_policies;
drop policy if exists credit_lot_policies_update_mfa on public.credit_lot_policies;
drop policy if exists credit_lot_policies_delete_mfa on public.credit_lot_policies;
drop policy if exists provider_billing_settings_insert_mfa on public.provider_billing_settings;
drop policy if exists provider_billing_settings_update_mfa on public.provider_billing_settings;
drop policy if exists provider_topups_insert_mfa on public.provider_topups;

-- 0020's grant_credits.
create or replace function public.grant_credits(p_org uuid, p_amount numeric, p_note text default null)
  returns numeric
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  amt numeric := public.credits_round_up(p_amount);
  acc public.credit_accounts;
begin
  if not (public.is_platform_admin() or public.credits_trusted_caller()) then
    raise exception 'only a platform owner or admin may grant credits' using errcode = '42501';
  end if;
  if amt is null or amt <= 0 or amt > 100000000 then
    raise exception 'amount must be a positive number of credits' using errcode = '22023';
  end if;
  acc := public.credit_account_lock(p_org);
  update public.credit_accounts
     set balance = balance + amt, updated_at = now()
   where org_id = p_org
  returning * into acc;
  perform public.credit_log(p_org, 'grant', amt, null, null, p_note);
  return acc.balance;
end
$$;

-- 0031's api_adjust_balance.
create or replace function public.api_adjust_balance(p_org uuid, p_cents bigint, p_note text) returns bigint
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  acc public.api_accounts;
begin
  if not (public.is_platform_admin() or public.credits_trusted_caller()) then
    raise exception 'only a platform owner or admin may adjust an API balance' using errcode = '42501';
  end if;
  if p_cents is null or p_cents = 0 or coalesce(btrim(p_note), '') = '' then
    raise exception 'a non-zero amount and a note are required' using errcode = '22023';
  end if;
  acc := public.api_account_lock(p_org);
  if acc.balance_cents - acc.reserved_cents + p_cents < 0 then
    raise exception 'an adjustment cannot take more than is available' using errcode = '22023';
  end if;
  update public.api_accounts set balance_cents = balance_cents + p_cents, updated_at = now()
   where org_id = p_org returning * into acc;
  perform public.api_log(p_org, 'adjustment', p_cents, null, null, null, null, null, p_note);
  return acc.balance_cents;
end
$$;

-- 0092's set_friend_invite_settings.
create or replace function public.set_friend_invite_settings(
  p_enabled boolean, p_required_joins integer, p_reward_credits numeric,
  p_daily_reward_cap integer, p_link_hourly_cap integer default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform owner or admin may change this' using errcode = '42501';
  end if;
  if p_enabled is null
     or p_required_joins is null or p_required_joins not between 1 and 100
     or p_reward_credits is null or p_reward_credits <= 0 or p_reward_credits > 100000
     or p_daily_reward_cap is null or p_daily_reward_cap not between 0 and 10000
     or (p_link_hourly_cap is not null and p_link_hourly_cap not between 1 and 1000) then
    raise exception 'a setting is out of range' using errcode = '22023';
  end if;
  update public.friend_invite_settings
     set enabled = p_enabled,
         required_joins = p_required_joins,
         reward_credits = public.credits_round_up(p_reward_credits),
         daily_reward_cap = p_daily_reward_cap,
         link_hourly_cap = coalesce(p_link_hourly_cap, link_hourly_cap),
         updated_by = auth.uid(),
         updated_at = now()
   where id;
  return public.friend_invite_admin();
end
$$;

do $$
begin
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure) <> '63108088b6f70a8e1d7fbb8e416aa3ab'
     or (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p where p.oid = 'public.api_adjust_balance(uuid, bigint, text)'::regprocedure) <> '1730db1120c9d2932c0b2045b64c003a'
     or (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p where p.oid = 'public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)'::regprocedure) <> 'c43dfde36e2359e72e446382579f1613'
     or exists (select 1 from pg_policies where schemaname = 'public' and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa', 'api_prices_update_mfa', 'model_registry_update_mfa', 'plans_insert_mfa', 'plans_update_mfa', 'plans_delete_mfa', 'plan_entitlements_insert_mfa', 'plan_entitlements_update_mfa', 'plan_entitlements_delete_mfa', 'entitlement_keys_insert_mfa', 'entitlement_keys_update_mfa', 'entitlement_keys_delete_mfa', 'credit_lot_policies_insert_mfa', 'credit_lot_policies_update_mfa', 'credit_lot_policies_delete_mfa', 'provider_billing_settings_insert_mfa', 'provider_billing_settings_update_mfa', 'provider_topups_insert_mfa')) then
    raise exception 'rollback 0271: the end state is not the owner files'' state: nothing was committed';
  end if;
end $$;

commit;
