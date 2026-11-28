-- 0256: the 0107 database MFA switch also covers the legacy grant and price writes.
-- The audited owner RPCs are already gated. 0020's grant_credits and the three
-- credit_prices write policies only looked at the platform role. Keep the legacy
-- screens usable during the owner RPC rollout and apply the same MFA decision.
-- The service key and SQL editor keep the trusted grant path. The existing credit
-- ledger, price history, and security trail still record the accepted writes.
-- Apply in one transaction after 0020, 0084 and 0107.

set local lock_timeout = '5s';

create or replace function public.grant_credits(p_org uuid, p_amount numeric, p_note text default null)
  returns numeric
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  amt numeric := public.credits_round_up(p_amount);
  acc public.credit_accounts;
begin
  if not public.credits_trusted_caller() then
    if not public.is_platform_admin() then
      raise exception 'only a platform owner or admin may grant credits' using errcode = '42501';
    end if;
    if not public.admin_aal_ok() then
      raise exception 'mfa_required' using errcode = '42501';
    end if;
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

-- Keep the platform-role policies as the permissive half. Every policy allowing
-- one of these writes must satisfy the MFA condition. Reads keep their own policy.
drop policy if exists credit_prices_insert_mfa on public.credit_prices;
create policy credit_prices_insert_mfa on public.credit_prices
  as restrictive for insert to authenticated
  with check ((select public.admin_aal_ok()));

drop policy if exists credit_prices_update_mfa on public.credit_prices;
create policy credit_prices_update_mfa on public.credit_prices
  as restrictive for update to authenticated
  using ((select public.admin_aal_ok()))
  with check ((select public.admin_aal_ok()));

drop policy if exists credit_prices_delete_mfa on public.credit_prices;
create policy credit_prices_delete_mfa on public.credit_prices
  as restrictive for delete to authenticated
  using ((select public.admin_aal_ok()));
