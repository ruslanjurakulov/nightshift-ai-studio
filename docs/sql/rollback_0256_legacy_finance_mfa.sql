-- Restore the 0020 grant function and remove the extra write policies.
-- Run before rollback_0107_owner_safety.sql if both migrations are being removed.

begin;
set local lock_timeout = '5s';

drop policy if exists credit_prices_insert_mfa on public.credit_prices;
drop policy if exists credit_prices_update_mfa on public.credit_prices;
drop policy if exists credit_prices_delete_mfa on public.credit_prices;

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

commit;
