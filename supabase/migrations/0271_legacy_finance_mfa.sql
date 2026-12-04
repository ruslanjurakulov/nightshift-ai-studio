-- 0271_legacy_finance_mfa.sql — 0107's database second-factor gate also covers the two legacy money writes the Credits page
-- still makes straight from the browser: grant_credits() (0020) and the credit_prices insert/update/delete policies (0020).
--
-- LIVE ON APPLY ONLY WHERE THE GATE IS ON. While owner_security_settings.admin_aal2_required is false (0107's default, and the
--   state until the owner runs enable_admin_mfa()), admin_aal_ok() answers true for everyone and nothing changes. With the gate on,
--   a platform owner/admin who has a verified factor and a password-only (aal1) or stale session is refused a direct grant
--   (`mfa_required`, SQLSTATE 42501, with the remedy as HINT) and a direct price insert/update/delete (row-level security).
--
-- EVIDENCE. docs/security/LEDGER.md BR-S-026: a password-only token plus the anon key could
--   `POST /rest/v1/rpc/grant_credits` (uncapped, up to 100,000,000 credits) and write credit_prices, gate on or off. 0107's header
--   names this follow-up ("flag-governed restrictive policies"); no migration up to 0261 made it. 0233 closed the roster half.
-- DIAGNOSIS. Both doors ask only is_platform_admin(). The gate was put in new owner functions instead of platform_role() so that
--   hundreds of reads keep working for an aal1 admin; the same holds here: only these four writes ask it, reads are untouched.
-- CHANGE.
--   1. grant_credits: 0020's body, with one marked check after 0020's role check. The trusted path (service key, SQL editor:
--      credits_trusted_caller()) never asks the gate, as before; a non-admin still gets 0020's refusal first, so the MFA
--      answer is only ever given to a real administrator.
--   2. credit_prices: three RESTRICTIVE policies (insert, update, delete) for `authenticated`, each `admin_aal_ok()`. Postgres
--      lets a row through only if at least one permissive policy AND every restrictive policy pass, so 0020's permissive
--      is_platform_admin() policies stay the "who" and these add the "how freshly". service_role and the table owner bypass RLS,
--      so the owner functions (0107, SECURITY DEFINER) and migrations are unaffected. A refused delete removes zero rows with no
--      error (that is how USING works): the Credits page counts the rows and asks admin_aal_ok() to name the remedy.
-- LOCKOUT. admin_aal_ok() keeps 0107's rules unchanged: an account with no verified factor, or whose factors cannot be read, is
--   never refused; enable_admin_mfa() refuses to switch on unless every owner/admin has two factors and the caller is fresh aal2;
--   the break-glass (`update public.owner_security_settings set admin_aal2_required = false;` in the SQL editor) and a grant from
--   the SQL editor both run as the table owner / a trusted caller and are not gated.
-- NOT CHANGED. Grants (0020's, restated below), the cap of 100,000,000, the ledger row (credit_log, created_by), 0107's price
--   history and security-trail triggers, 0224's dated-price guard, every read policy, provider billing and top-up rows.
-- REPLACES (drift guard: md5 of prosrc with every `--` comment cut to the end of its line, chr(10) or chr(13), and then every run
--   of white space folded to one space, 0230's fingerprint; the pattern is written [-][-] so no literal here holds one):
--   grant_credits(uuid, numeric, text)  0020's 63108088b6f70a8e1d7fbb8e416aa3ab -> 0271's 7d7d047b58f413f1395541fb6eac22f6
--   No migration between 0020 and this one replaces grant_credits.
-- IDEMPOTENT. A second run finds 0271's body, which the guard accepts, and drops and recreates the same three policies.
-- NUMBER. 0271, assigned by Atlas. Needs 0020 (grant_credits, credit_prices), 0018 (is_platform_admin) and 0107 (admin_aal_ok).
-- Rollback: docs/sql/rollback_0271_legacy_finance_mfa.sql (owner-applied; puts 0020's body back). Run it before
--   docs/sql/rollback_0107_owner_safety.sql: the policies depend on admin_aal_ok(), so 0107's rollback stops at its drop.

-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  if to_regprocedure('public.grant_credits(uuid, numeric, text)') is null
     or to_regprocedure('public.is_platform_admin()') is null
     or to_regprocedure('public.credits_trusted_caller()') is null
     or to_regprocedure('public.admin_aal_ok()') is null
     or to_regclass('public.credit_prices') is null then
    raise exception '0271 needs 0018 (is_platform_admin), 0020 (grant_credits, credit_prices) and 0107 (admin_aal_ok): apply them first';
  end if;
  -- A restrictive policy alone admits nothing: without 0020's permissive write policies the price list would close to everyone.
  if (select count(*) from pg_policies where schemaname = 'public' and tablename = 'credit_prices' and permissive = 'PERMISSIVE'
         and policyname in ('credit_prices_insert', 'credit_prices_update', 'credit_prices_delete')) <> 3 then
    raise exception '0271 found credit_prices without 0020''s three permissive write policies: read the live policies first';
  end if;
  select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) into h from pg_proc p
   where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure;
  if h is null or h <> all (array['63108088b6f70a8e1d7fbb8e416aa3ab', '7d7d047b58f413f1395541fb6eac22f6']) then
    raise exception '0271 found a grant_credits() that is neither 0020''s body nor 0271''s (md5 %): read the live body first', h;
  end if;
end $$;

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
-- 2. credit_prices: the gate as restrictive write policies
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

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select md5(regexp_replace(regexp_replace(p.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g')) from pg_proc p
--        where p.oid = 'public.grant_credits(uuid, numeric, text)'::regprocedure) = '7d7d047b58f413f1395541fb6eac22f6' as grant_0271,
--     has_function_privilege('authenticated', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE')
--       and has_function_privilege('service_role', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE')
--       and not has_function_privilege('anon', 'public.grant_credits(uuid,numeric,text)', 'EXECUTE') as grant_grants_0020,
--     (select count(*) from pg_policies where schemaname = 'public' and tablename = 'credit_prices' and permissive = 'RESTRICTIVE'
--        and policyname in ('credit_prices_insert_mfa', 'credit_prices_update_mfa', 'credit_prices_delete_mfa')) = 3 as policies_0271,
--     (select count(*) from pg_policies where schemaname = 'public' and tablename = 'credit_prices' and permissive = 'PERMISSIVE'
--        and policyname in ('credit_prices_insert', 'credit_prices_update', 'credit_prices_delete')) = 3 as permissive_0020;
