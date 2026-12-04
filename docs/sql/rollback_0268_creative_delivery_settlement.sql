-- rollback_0268_creative_delivery_settlement.sql — takes migration 0268 (settle a paid media job only after library delivery) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent.
--
-- WHEN YOU NEED IT. If 0268 fails jobs it should settle, or before the rollback (or a replay) of 0126: 0126 and its rollback refuse a
-- finish_creative_job body that is not 0126's own.
-- WHAT COMES BACK, byte for byte (md5 of prosrc with white space folded): finish_creative_job 0126's 6af709d6345f32e8eef6e9dd64d04c44
--   and creative_end_locked 0036's a22314d13f14437a65b70401364a1bbc, with their grants (finish: service_role only; end_locked: no API
--   role; CREATE OR REPLACE keeps them).
-- WHAT IT DOES: 0. REFUSES (changes nothing) if either live body is neither 0268's (finish d807fb8aaf183577fa02c0b2f6c9c22d, end_locked
--   4345b3ee2c9a01e0ae5f016783b2113a) nor the one 0268 was written on. 1. Drops 0268's trigger media_assets_ended_job_guard and its
--   function, and puts both bodies back. 2. Asserts it.
-- Generated rows 0268 soft-deleted when it released a job stay deleted (the purge worker may already have removed their files).
-- Afterwards a credit-paid media job whose result never reached the library is charged again when an older worker reports success. Run
--   this only with a worker that refuses to report success without attached results (modules/creative_worker.py after 0268), or with
--   the creative worker stopped.

begin;
set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure;
  if h is null or h not in ('d807fb8aaf183577fa02c0b2f6c9c22d', '6af709d6345f32e8eef6e9dd64d04c44') then
    raise exception 'rollback_0268 found a finish_creative_job body that is neither 0268''s nor 0126''s (%); read it first', h;
  end if;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc where oid = 'public.creative_end_locked(uuid, text, text, text)'::regprocedure;
  if h is null or h not in ('4345b3ee2c9a01e0ae5f016783b2113a', 'a22314d13f14437a65b70401364a1bbc') then
    raise exception 'rollback_0268 found a creative_end_locked body that is neither 0268''s nor 0036''s (%); read it first', h;
  end if;
end
$$;

-- 0268's ended-job guard on media_assets: an output registered after its job ended is live again, as before 0268.
drop trigger if exists media_assets_ended_job_guard on public.media_assets;
drop function if exists public.media_assets_ended_job_guard();

-- 0036's creative_end_locked, verbatim.
create or replace function public.creative_end_locked(
  p_job uuid, p_status text, p_code text, p_error text
) returns numeric
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  j public.creative_jobs;
  org uuid;
  released numeric := 0;
begin
  -- The account first, then the job: the order every function here and in
  -- 0020 takes, so two of them never wait on each other.
  select org_id into org from public.creative_jobs where id = p_job;
  if org is null then
    return 0;
  end if;
  perform public.credit_account_lock(org);
  select * into j from public.creative_jobs where id = p_job for update;
  if j.status in ('completed', 'failed', 'cancelled', 'expired') then
    return 0;
  end if;
  update public.creative_jobs
     set status = p_status, error_code = p_code, error = left(p_error, 2000),
         charged_credits = 0, worker_id = null, finished_at = now(), updated_at = now()
   where id = p_job;
  if j.payer = 'credits' then
    released := public.creative_platform_release(j.credit_ref);
  end if;
  perform public.creative_job_log(p_job, j.org_id, p_status, p_status,
    jsonb_build_object('code', p_code, 'released', released));
  return released;
end
$$;

-- 0126's finish_creative_job, verbatim.
create or replace function public.finish_creative_job(
  p_job uuid, p_worker text, p_ok boolean,
  p_charge numeric default null, p_result jsonb default null,
  p_error_code text default null, p_error text default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  j       public.creative_jobs;
  w       text := left(btrim(coalesce(p_worker, '')), 120);
  charge  numeric;
  charged numeric := 0;
  code    text;
  -- 0126: a region edit is settled per region (below).
  n_regions integer;
  n_applied integer;
begin
  if not public.credits_trusted_caller() then
    raise exception 'creative jobs are finished by the platform''s worker only' using errcode = '42501';
  end if;
  select * into j from public.creative_jobs where id = p_job;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform public.credit_account_lock(j.org_id);
  select * into j from public.creative_jobs where id = p_job for update;
  if j.status in ('completed', 'failed', 'cancelled', 'expired') then
    return public.creative_job_json(j);
  end if;
  if j.worker_id is distinct from w then
    raise exception 'this creative job belongs to another worker' using errcode = '42501';
  end if;

  if not coalesce(p_ok, false) then
    code := case when coalesce(p_error_code, '') ~ '^[a-z0-9_]{1,64}$' then p_error_code
                 else 'provider_error' end;
    perform public.creative_end_locked(p_job, 'failed', code, coalesce(p_error, code));
    select * into j from public.creative_jobs where id = p_job;
    return public.creative_job_json(j);
  end if;

  if j.provider_task_id is null then
    raise exception 'a completed job needs its provider task id' using errcode = '22023';
  end if;
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or octet_length(p_result::text) > 16384) then
    raise exception 'result must be a JSON object of at most 16 KB' using errcode = '22023';
  end if;
  -- 0126: a region edit (an edit with params.regions) is charged by its regions. The hold is the price of n regions (creative_quantity = n,
  -- held at create); each region's share is quoted_credits / n. The worker reports the outcome of EVERY region (applied, failed or refused,
  -- with a closed code: creative_region_outcomes); the database counts the applied ones and charges their shares, rounded up to the cent
  -- like every amount, never above the hold. A region that failed or was refused is not charged: its share is released by capture_credits
  -- below, in this transaction, once. No region applied: the job ends failed, the whole hold released, nothing charged. A charge the worker
  -- names must be the one the regions make; it is never what sets the price.
  if j.capability = 'edit' and jsonb_typeof(j.params -> 'regions') = 'array' then
    n_regions := jsonb_array_length(j.params -> 'regions');
    if j.quantity is distinct from n_regions then
      -- The hold was made for another number of regions than these params carry: nothing is charged on a quote that does not match.
      perform public.creative_end_locked(p_job, 'failed', 'region_quote_mismatch',
        'the held quote is not the price of these regions; nothing was charged');
      select * into j from public.creative_jobs where id = p_job;
      return public.creative_job_json(j);
    end if;
    p_result := public.creative_region_outcomes(j.params, p_result);
    select count(*) into n_applied from jsonb_array_elements(p_result -> 'regions') o where o ->> 'status' = 'applied';
    if n_applied = 0 then
      update public.creative_jobs set result = p_result, updated_at = now() where id = p_job;
      perform public.creative_end_locked(p_job, 'failed', 'no_region_applied',
        'no region could be applied; nothing was charged');
      select * into j from public.creative_jobs where id = p_job;
      return public.creative_job_json(j);
    end if;
    -- Charging for pixels that were never stored would be charging for nothing.
    if cardinality(j.result_asset_ids) <> 1 then
      raise exception 'a region edit with applied regions has exactly one stored result' using errcode = '22023';
    end if;
    if p_charge is not null
       and public.credits_round_up(p_charge) is distinct from public.credits_round_up(j.quoted_credits * n_applied / n_regions) then
      raise exception 'a region edit is charged by its applied regions, not by the worker' using errcode = '22023';
    end if;
    p_charge := j.quoted_credits * n_applied / n_regions;
  end if;
  charge := public.credits_round_up(coalesce(p_charge, j.quoted_credits));
  -- 0075: a routed job is charged at most the price of the model that made
  -- it (after a failover, a model that may cost less than the hold).
  if j.routed_credits is not null and charge > j.routed_credits then
    charge := j.routed_credits;
  end if;
  if charge < 0 or charge > j.quoted_credits then
    raise exception 'a charge of % is not within the hold of %', charge, j.quoted_credits
      using errcode = '22023';
  end if;
  if j.payer = 'credits' and j.credit_ref is not null
     and exists (select 1 from public.credit_reservations where job_id = j.credit_ref) then
    -- 0 when the hold is no longer open (it expired): the job still completes,
    -- and what was charged is what the ledger says.
    charged := coalesce(public.capture_credits(j.credit_ref, charge, false), 0);
  end if;
  update public.creative_jobs
     set status = 'completed', charged_credits = charged, result = p_result,
         error_code = null, error = null, worker_id = null,
         finished_at = now(), updated_at = now()
   where id = p_job
  returning * into j;
  perform public.creative_job_log(p_job, j.org_id, 'completed', 'completed',
    jsonb_build_object('charged', charged));
  return public.creative_job_json(j);
end
$$;

do $$
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
       where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure)
     is distinct from '6af709d6345f32e8eef6e9dd64d04c44'
     or (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
          where oid = 'public.creative_end_locked(uuid, text, text, text)'::regprocedure)
     is distinct from 'a22314d13f14437a65b70401364a1bbc'
     or has_function_privilege('service_role', 'public.creative_end_locked(uuid, text, text, text)', 'EXECUTE')
     or to_regprocedure('public.media_assets_ended_job_guard()') is not null
     or has_function_privilege('anon', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE') then
    raise exception 'rollback_0268 did not restore 0126''s finish_creative_job and 0036''s creative_end_locked';
  end if;
end
$$;

commit;
