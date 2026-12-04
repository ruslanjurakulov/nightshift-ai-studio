-- 0268: settle a paid media generation only after its result was delivered to the workspace's library.
-- Before this, a worker whose library copy failed still reported success (result.storage 'worker'): the hold was captured for a file
-- that lived only in the worker's scratch folder, which nobody in the workspace can open. Now finish_creative_job captures for a
-- credit-paid media job only when every id attached to it (0046's attach_creative_job_assets) is a generated asset of this job in
-- this workspace; otherwise the job ends 'delivery_failed' through creative_end_locked and the whole hold is released, in the same
-- transaction, under the account and job locks finish_creative_job already takes. Older workers that still report success after a
-- failed library copy are held to the same rule.
-- A member deleting a delivered result before settlement does not undo the delivery: the row was in their library (they could open
-- and download it), so it is charged. Only a result that never reached the library is released.
-- Unchanged: describe and captions (their own result shapes), film takes (payer 'film', settled by the film worker), api_balance
-- jobs, every failure path, and rows already terminal. Previously completed jobs are not recalculated.
-- Replaces 0126's finish_creative_job body (no later migration redefined it; the guard below refuses any other body) and keeps its
-- service-only grant. Rollback: docs/sql/rollback_0268_creative_delivery_settlement.sql. Apply as one transaction.
begin;
set local lock_timeout = '5s';

do $$
declare
  body_hash text;
begin
  if to_regprocedure('public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)') is null then
    raise exception '0268 needs finish_creative_job; apply 0126_region_edit_run.sql first';
  end if;
  if to_regclass('public.media_assets') is null then
    raise exception '0268 needs media_assets; apply 0038_media_assets.sql first';
  end if;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into body_hash
    from pg_proc where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure;
  if body_hash is null or body_hash not in ('6af709d6345f32e8eef6e9dd64d04c44', 'd807fb8aaf183577fa02c0b2f6c9c22d') then
    raise exception '0268 found an unexpected finish_creative_job body (%); check 0126 before applying', body_hash;
  end if;
end
$$;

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
  n_deliverable integer;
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
  -- 0268: a paid media generation is complete only when every result attached to it reached this workspace's library as this job's
  -- generated output. A member's later soft delete does not count as undelivered (header): deleted_at and purged_at are not read.
  -- Describe and captions deliver through their own result shapes; film takes are payer 'film'.
  if j.kind = 'generate' and j.payer = 'credits' and j.capability not in ('describe', 'captions') then
    select count(*) into n_deliverable
      from public.media_assets a
     where a.id = any(j.result_asset_ids) and a.org_id = j.org_id and a.source = 'generated'
       and a.provenance ->> 'job_id' = j.id::text;
    if n_deliverable = 0 or n_deliverable <> coalesce(cardinality(j.result_asset_ids), 0) then
      perform public.creative_end_locked(p_job, 'failed', 'delivery_failed',
        'the result could not be saved to the media library; nothing was charged');
      select * into j from public.creative_jobs where id = p_job;
      return public.creative_job_json(j);
    end if;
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

commit;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (read-only; run after applying; every column should read true)
-- ───────────────────────────────────────────────────────────────────────────
-- select
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure)
--     = 'd807fb8aaf183577fa02c0b2f6c9c22d' as finish_creative_job_is_0268s,
--   (select prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc
--     where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure) as definer_and_path,
--   not has_function_privilege('anon', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     and not has_function_privilege('authenticated', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     and has_function_privilege('service_role', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     as service_only;
