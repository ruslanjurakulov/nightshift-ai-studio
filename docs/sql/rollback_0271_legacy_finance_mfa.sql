-- rollback_0271_legacy_finance_mfa.sql — takes migration 0271 (0107's database MFA gate on the legacy grant and price writes) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent.
--
-- WHAT COMES BACK: 0020's grant_credits verbatim (md5 63108088b6f70a8e1d7fbb8e416aa3ab with comments cut and white space folded,
--   0230's fingerprint), and credit_prices without 0271's three restrictive policies. With the gate on, a password-only administrator
--   can then grant credits and write prices through PostgREST again (BR-S-026 reopens for these two doors).
-- WHAT IS KEPT: the grants (0020's: neither file changes them), 0020's permissive policies, 0107's gate, triggers and history, and
--   every ledger and price row.
-- WHAT IT DOES: 0. REFUSES (changes nothing) if grant_credits is neither 0271's body nor 0020's (a later file changed it: take that
--   out first). 1. Drops the three policies. 2. Puts 0020's body back. 3. Asserts the end state.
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
end $$;

drop policy if exists credit_prices_insert_mfa on public.credit_prices;
drop policy if exists credit_prices_update_mfa on public.credit_prices;
drop policy if exists credit_prices_delete_mfa on public.credit_prices;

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

do $$
begin
  if (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))
        from pg_proc p where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure) <> '63108088b6f70a8e1d7fbb8e416aa3ab'
     or exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'credit_prices'
                 and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa')) then
    raise exception 'rollback 0271: the end state is not 0020''s: nothing was committed';
  end if;
end $$;

commit;
