-- 0271_legacy_finance_mfa.sql — 0107's database second-factor gate on every platform-admin-only money and price write the
-- browser can still make straight through PostgREST, not only on the audited owner functions.
--
-- LIVE ON APPLY ONLY WHERE THE GATE IS ON. While owner_security_settings.admin_aal2_required is false (0107's default, and the
--   state until the owner runs enable_admin_mfa()), admin_aal_ok() answers true for everyone and nothing changes. With the gate on,
--   a platform owner/admin who has a verified factor and a password-only (aal1) or stale session is refused every write below:
--   the three functions raise `mfa_required` (SQLSTATE 42501, the remedy as HINT); the tables refuse it by row-level security.
--
-- EVIDENCE. docs/security/LEDGER.md BR-S-026: a password-only token plus the anon key could mint credits
--   (`POST /rest/v1/rpc/grant_credits`, uncapped) and write credit_prices, gate on or off. Breach then showed the same token, gate on,
--   still minting API balance (api_adjust_balance), repricing the public API (api_prices), repointing a model at a cheaper credit unit
--   (model_registry.credit_unit), raising a plan's monthly credits (plans) and the invite reward (set_friend_invite_settings, the
--   ungated sibling of 0165's gated set_referral_settings). tests/security/test_sec_finance_mfa_0271_breach.py keeps the repros.
-- DIAGNOSIS. The second factor was checked per object: 0107 put it in new owner functions, and nothing put it in front of the
--   older writers that ask only is_platform_admin(). The gate stays out of platform_role() on purpose (hundreds of reads must keep
--   working for an aal1 administrator), so each write gets it; tests/security/test_sec_owner_safety.py
--   test_every_platform_admin_only_finance_write_asks_the_second_factor now reads the catalog, so a new ungated one fails.
-- CHANGE.
--   1. grant_credits (0020) and api_adjust_balance (0031): their bodies, each with one marked check after the role check. The
--      trusted path (service key, SQL editor: credits_trusted_caller()) never asks the gate, as before. A non-admin still gets the
--      role refusal first, so the MFA answer is only ever given to a real administrator.
--   2. set_friend_invite_settings (0092): its body with the same check after its role check. No trusted skip: 0092 grants it to
--      `authenticated` only, and the SQL editor (no auth.uid()) was never an administrator here.
--   3. RESTRICTIVE policies for `authenticated`, named <table>_<command>_mfa, each admin_aal_ok(), one per write command the
--      permissive admin policy allows (never `for all`, which would gate reads too): credit_prices insert/update/delete;
--      api_prices update; model_registry update (the whole update, availability included: putting a model on sale is a sale
--      decision); plans, plan_entitlements, entitlement_keys and credit_lot_policies insert/update/delete;
--      provider_billing_settings insert/update; provider_topups insert. Postgres admits a row only if one permissive policy AND
--      every restrictive one pass, so the existing is_platform_admin() policies stay the "who" and these add the "how freshly".
--      service_role and the table owner bypass row-level security: the owner functions (SECURITY DEFINER), workers and
--      migrations are unaffected. A refused UPDATE or DELETE matches zero rows with no error; the Command Center asks
--      admin_aal_ok() to name the remedy.
-- LOCKOUT. admin_aal_ok() keeps 0107's rules unchanged: an account with no verified factor, or whose factors cannot be read, is
--   never refused; enable_admin_mfa() refuses to switch on unless every owner/admin has two factors and the caller is fresh aal2;
--   the break-glass (`update public.owner_security_settings set admin_aal2_required = false;` in the SQL editor) runs as the table
--   owner and is not gated, nor is a grant or a table fix made there.
-- NOT GATED (named residuals, LEDGER BR-S-026): an administrator's spend in an exempt workspace (the start_*/request_* functions
--   that let is_platform_admin() spend where credits_exempt()), the owner AI's caps and model (ai_chat_set_*, 0199, behind
--   owner_analytics_is_owner()), and the inbox quota (set_inbox_org_share, set_inbox_quota_ceiling).
-- NOT CHANGED. Grants (restated below as each owner file set them), caps, ledger rows, 0107's price history and trail triggers,
--   0224's dated-price guard, every read policy, every permissive policy.
-- REPLACES (drift guard: md5 of prosrc with every `--` comment cut to the end of its line, chr(10) or chr(13), and then every run
--   of white space folded to one space, 0230's fingerprint; the pattern is written [-][-] so no literal here holds one):
--   grant_credits(uuid, numeric, text)                                   0020's 63108088b6f70a8e1d7fbb8e416aa3ab -> 0271's 7d7d047b58f413f1395541fb6eac22f6
--   api_adjust_balance(uuid, bigint, text)                               0031's 1730db1120c9d2932c0b2045b64c003a -> 0271's 0b20011c3136196e15ef93dee7f21516
--   set_friend_invite_settings(boolean, integer, numeric, integer, integer) 0092's c43dfde36e2359e72e446382579f1613 -> 0271's 0fb3794898b638a5762c61ef7865e9fa
--   No migration between those files and this one replaces any of the three.
-- IDEMPOTENT. A second run finds 0271's bodies, which the guards accept, writes the same bodies and recreates the same twenty policies.
-- NUMBER. 0271, assigned by Atlas. Needs 0012 (provider billing, top-ups), 0018 (is_platform_admin), 0020, 0031 (API balance and
--   prices), 0034 (plans, entitlements, credit lot policies), 0035 (model_registry), 0092 and 0107 (admin_aal_ok); the preflight
--   names what is missing.
-- Rollback: docs/sql/rollback_0271_legacy_finance_mfa.sql (owner-applied; puts the three bodies back, drops the twenty policies).
--   Run it before docs/sql/rollback_0107_owner_safety.sql: the policies depend on admin_aal_ok(), so 0107's rollback stops at its drop.

-- APPLIED BY THE SUPABASE INTEGRATION when this file is merged, as one implicit transaction: nothing here is run by hand, and the
--   file carries no begin / commit of its own. The guard below comes first and raises before anything is changed; everything after
--   it is idempotent (create or replace, drop policy if exists then create, an end-state check), so a re-run changes nothing.

do $$
declare
  h text;
  missing text;
begin
  select string_agg(o, ', ') into missing from unnest(array[
      'public.grant_credits(uuid, numeric, text)', 'public.api_adjust_balance(uuid, bigint, text)',
      'public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)', 'public.is_platform_admin()',
      'public.credits_trusted_caller()', 'public.admin_aal_ok()']) o where to_regprocedure(o) is null;
  if missing is not null then
    raise exception '0271 needs these functions, which are missing: %. Apply 0018, 0020, 0031, 0092 and 0107 first', missing;
  end if;
  select string_agg(o, ', ') into missing from unnest(array[
      'public.credit_prices', 'public.api_prices', 'public.model_registry', 'public.plans', 'public.plan_entitlements',
      'public.entitlement_keys', 'public.credit_lot_policies', 'public.provider_billing_settings', 'public.provider_topups']) o
   where to_regclass(o) is null;
  if missing is not null then
    raise exception '0271 needs these tables, which are missing: %', missing;
  end if;
  -- A restrictive policy alone admits nothing: without the permissive admin policy a table would close to everyone.
  select string_agg(w.t || '.' || w.p, ', ') into missing
    from (values ('credit_prices', 'credit_prices_insert'), ('credit_prices', 'credit_prices_update'),
                 ('credit_prices', 'credit_prices_delete'), ('api_prices', 'api_prices_update'),
                 ('model_registry', 'model_registry_admin_update'), ('plans', 'plans_write'),
                 ('plan_entitlements', 'plan_entitlements_write'), ('entitlement_keys', 'entitlement_keys_write'),
                 ('credit_lot_policies', 'credit_lot_policies_write'), ('provider_billing_settings', 'provider_billing_settings_write'),
                 ('provider_billing_settings', 'provider_billing_settings_update'), ('provider_topups', 'provider_topups_insert')) w(t, p)
   where not exists (select 1 from pg_policies q where q.schemaname = 'public' and q.tablename = w.t and q.policyname = w.p
                       and q.permissive = 'PERMISSIVE');
  if missing is not null then
    raise exception '0271 found these permissive write policies missing: %. Read the live policies first', missing;
  end if;

  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure;
  if h is null or h <> all (array['63108088b6f70a8e1d7fbb8e416aa3ab', '7d7d047b58f413f1395541fb6eac22f6']) then
    raise exception '0271 found a grant_credits() that is neither 0020''s body nor 0271''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.api_adjust_balance(uuid, bigint, text)'::regprocedure;
  if h is null or h <> all (array['1730db1120c9d2932c0b2045b64c003a', '0b20011c3136196e15ef93dee7f21516']) then
    raise exception '0271 found an api_adjust_balance() that is neither 0031''s body nor 0271''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)'::regprocedure;
  if h is null or h <> all (array['c43dfde36e2359e72e446382579f1613', '0fb3794898b638a5762c61ef7865e9fa']) then
    raise exception '0271 found a set_friend_invite_settings() that is neither 0092''s body nor 0271''s (md5 %): read the live body first', h;
  end if;
end $$;

-- Inside the integration's transaction: a write that would wait on a busy table fails instead of queueing behind it.
set local lock_timeout = '5s';

-- ───────────────────────────────────────────────────────────────────────────
-- 1. grant_credits: 0020's body, with 0271's check after the role check
-- ───────────────────────────────────────────────────────────────────────────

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
  -- 0271: with 0107's gate on, a signed-in administrator needs a fresh second factor; the trusted path never asks.
  if not public.credits_trusted_caller() and not coalesce(public.admin_aal_ok(), false) then
    raise exception 'mfa_required' using errcode = '42501',
      hint = 'Sign in again and enter your authenticator code, then retry. Nothing was granted.';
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

revoke all on function public.grant_credits(uuid, numeric, text) from public, anon;
grant execute on function public.grant_credits(uuid, numeric, text) to authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. api_adjust_balance: 0031's body (grant_credits' twin for the public API's cents), with the same check
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.api_adjust_balance(p_org uuid, p_cents bigint, p_note text) returns bigint
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  acc public.api_accounts;
begin
  if not (public.is_platform_admin() or public.credits_trusted_caller()) then
    raise exception 'only a platform owner or admin may adjust an API balance' using errcode = '42501';
  end if;
  -- 0271: with 0107's gate on, a signed-in administrator needs a fresh second factor; the trusted path never asks.
  if not public.credits_trusted_caller() and not coalesce(public.admin_aal_ok(), false) then
    raise exception 'mfa_required' using errcode = '42501',
      hint = 'Sign in again and enter your authenticator code, then retry. Nothing was adjusted.';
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

revoke all on function public.api_adjust_balance(uuid, bigint, text) from public, anon;
grant execute on function public.api_adjust_balance(uuid, bigint, text) to authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. set_friend_invite_settings: 0092's body, with the check after its role check
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.set_friend_invite_settings(
  p_enabled boolean, p_required_joins integer, p_reward_credits numeric,
  p_daily_reward_cap integer, p_link_hourly_cap integer default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform owner or admin may change this' using errcode = '42501';
  end if;
  -- 0271: 0165's set_referral_settings writes the same row through owner_guard; this older door asks the same second factor.
  if not coalesce(public.admin_aal_ok(), false) then
    raise exception 'mfa_required' using errcode = '42501',
      hint = 'Sign in again and enter your authenticator code, then retry. Nothing was changed.';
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

revoke all on function public.set_friend_invite_settings(boolean, integer, numeric, integer, integer) from public, anon, service_role;
grant execute on function public.set_friend_invite_settings(boolean, integer, numeric, integer, integer) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. The gate as restrictive write policies, one per command the admin policy allows
-- ───────────────────────────────────────────────────────────────────────────

drop policy if exists credit_prices_insert_mfa on public.credit_prices;
create policy credit_prices_insert_mfa on public.credit_prices
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists credit_prices_update_mfa on public.credit_prices;
create policy credit_prices_update_mfa on public.credit_prices
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists credit_prices_delete_mfa on public.credit_prices;
create policy credit_prices_delete_mfa on public.credit_prices
  as restrictive for delete to authenticated
  using (coalesce((select public.admin_aal_ok()), false));

drop policy if exists api_prices_update_mfa on public.api_prices;
create policy api_prices_update_mfa on public.api_prices
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists model_registry_update_mfa on public.model_registry;
create policy model_registry_update_mfa on public.model_registry
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plans_insert_mfa on public.plans;
create policy plans_insert_mfa on public.plans
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plans_update_mfa on public.plans;
create policy plans_update_mfa on public.plans
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plans_delete_mfa on public.plans;
create policy plans_delete_mfa on public.plans
  as restrictive for delete to authenticated
  using (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plan_entitlements_insert_mfa on public.plan_entitlements;
create policy plan_entitlements_insert_mfa on public.plan_entitlements
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plan_entitlements_update_mfa on public.plan_entitlements;
create policy plan_entitlements_update_mfa on public.plan_entitlements
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists plan_entitlements_delete_mfa on public.plan_entitlements;
create policy plan_entitlements_delete_mfa on public.plan_entitlements
  as restrictive for delete to authenticated
  using (coalesce((select public.admin_aal_ok()), false));

drop policy if exists entitlement_keys_insert_mfa on public.entitlement_keys;
create policy entitlement_keys_insert_mfa on public.entitlement_keys
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists entitlement_keys_update_mfa on public.entitlement_keys;
create policy entitlement_keys_update_mfa on public.entitlement_keys
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists entitlement_keys_delete_mfa on public.entitlement_keys;
create policy entitlement_keys_delete_mfa on public.entitlement_keys
  as restrictive for delete to authenticated
  using (coalesce((select public.admin_aal_ok()), false));

drop policy if exists credit_lot_policies_insert_mfa on public.credit_lot_policies;
create policy credit_lot_policies_insert_mfa on public.credit_lot_policies
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists credit_lot_policies_update_mfa on public.credit_lot_policies;
create policy credit_lot_policies_update_mfa on public.credit_lot_policies
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists credit_lot_policies_delete_mfa on public.credit_lot_policies;
create policy credit_lot_policies_delete_mfa on public.credit_lot_policies
  as restrictive for delete to authenticated
  using (coalesce((select public.admin_aal_ok()), false));

drop policy if exists provider_billing_settings_insert_mfa on public.provider_billing_settings;
create policy provider_billing_settings_insert_mfa on public.provider_billing_settings
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists provider_billing_settings_update_mfa on public.provider_billing_settings;
create policy provider_billing_settings_update_mfa on public.provider_billing_settings
  as restrictive for update to authenticated
  using (coalesce((select public.admin_aal_ok()), false))
  with check (coalesce((select public.admin_aal_ok()), false));

drop policy if exists provider_topups_insert_mfa on public.provider_topups;
create policy provider_topups_insert_mfa on public.provider_topups
  as restrictive for insert to authenticated
  with check (coalesce((select public.admin_aal_ok()), false));

-- ───────────────────────────────────────────────────────────────────────────
-- 5. The end state, or nothing
-- ───────────────────────────────────────────────────────────────────────────

do $$
begin
  if (select count(*) from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa', 'api_prices_update_mfa', 'model_registry_update_mfa', 'plans_insert_mfa', 'plans_update_mfa', 'plans_delete_mfa', 'plan_entitlements_insert_mfa', 'plan_entitlements_update_mfa', 'plan_entitlements_delete_mfa', 'entitlement_keys_insert_mfa', 'entitlement_keys_update_mfa', 'entitlement_keys_delete_mfa', 'credit_lot_policies_insert_mfa', 'credit_lot_policies_update_mfa', 'credit_lot_policies_delete_mfa', 'provider_billing_settings_insert_mfa', 'provider_billing_settings_update_mfa', 'provider_topups_insert_mfa')) <> 20
     or exists (select 1 from pg_policies where schemaname = 'public' and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa', 'api_prices_update_mfa', 'model_registry_update_mfa', 'plans_insert_mfa', 'plans_update_mfa', 'plans_delete_mfa', 'plan_entitlements_insert_mfa', 'plan_entitlements_update_mfa', 'plan_entitlements_delete_mfa', 'entitlement_keys_insert_mfa', 'entitlement_keys_update_mfa', 'entitlement_keys_delete_mfa', 'credit_lot_policies_insert_mfa', 'credit_lot_policies_update_mfa', 'credit_lot_policies_delete_mfa', 'provider_billing_settings_insert_mfa', 'provider_billing_settings_update_mfa', 'provider_topups_insert_mfa') and cmd = 'ALL') then
    raise exception '0271: the twenty restrictive write policies are not all in place: nothing was committed';
  end if;
end $$;


-- Verify (read-only, in the SQL editor once the integration has applied it; every column should read true):
--   select
--     (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
--        where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure) = '7d7d047b58f413f1395541fb6eac22f6' as grant_0271,
--     (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
--        where p.oid = 'public.api_adjust_balance(uuid, bigint, text)'::regprocedure) = '0b20011c3136196e15ef93dee7f21516' as api_adjust_0271,
--     (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
--        where p.oid = 'public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)'::regprocedure) = '0fb3794898b638a5762c61ef7865e9fa' as invite_0271,
--     has_function_privilege('authenticated', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE')
--       and has_function_privilege('service_role', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE')
--       and not has_function_privilege('anon', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE')
--       and has_function_privilege('authenticated', 'public.api_adjust_balance(uuid,bigint,text)', 'EXECUTE')
--       and has_function_privilege('service_role', 'public.api_adjust_balance(uuid,bigint,text)', 'EXECUTE')
--       and not has_function_privilege('anon', 'public.api_adjust_balance(uuid,bigint,text)', 'EXECUTE')
--       and has_function_privilege('authenticated', 'public.set_friend_invite_settings(boolean,integer,numeric,integer,integer)', 'EXECUTE')
--       and not has_function_privilege('service_role', 'public.set_friend_invite_settings(boolean,integer,numeric,integer,integer)', 'EXECUTE')
--       and not has_function_privilege('anon', 'public.set_friend_invite_settings(boolean,integer,numeric,integer,integer)', 'EXECUTE') as grants_kept,
--     (select count(*) from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and cmd <> 'ALL'
--        and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa', 'api_prices_update_mfa', 'model_registry_update_mfa', 'plans_insert_mfa', 'plans_update_mfa', 'plans_delete_mfa', 'plan_entitlements_insert_mfa', 'plan_entitlements_update_mfa', 'plan_entitlements_delete_mfa', 'entitlement_keys_insert_mfa', 'entitlement_keys_update_mfa', 'entitlement_keys_delete_mfa', 'credit_lot_policies_insert_mfa', 'credit_lot_policies_update_mfa', 'credit_lot_policies_delete_mfa', 'provider_billing_settings_insert_mfa', 'provider_billing_settings_update_mfa', 'provider_topups_insert_mfa')) = 20 as policies_0271;
