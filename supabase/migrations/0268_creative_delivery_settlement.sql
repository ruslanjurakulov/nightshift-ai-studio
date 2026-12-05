-- 0268: settle a paid media generation only after its result was delivered to the workspace's library.
-- Before this, a worker whose library copy failed still reported success (result.storage 'worker'): the hold was captured for a file
-- that lived only in the worker's scratch folder, which nobody in the workspace can open. Now finish_creative_job captures for a
-- credit-paid media job only when every id attached to it (0046's attach_creative_job_assets) is a generated asset of this job in
-- this workspace; otherwise the job ends 'delivery_failed' through creative_end_locked and the whole hold is released, in the same
-- transaction, under the account and job locks finish_creative_job already takes. Older workers that still report success after a
-- failed library copy are held to the same rule.
-- A member deleting a delivered result before settlement does not undo the delivery: the row was in their library (they could open
-- and download it), so it is charged. Only a result that never reached the library is released.
-- A release takes back what was registered. The worker registers each output (a live library row a member can open) before it
-- attaches them, so a delivery that fails half way (output 2 refused, retries exhausted, the lease lost on the last attempt, an
-- older worker reporting success without attaching) used to leave output 1 live in the library with the whole hold released:
-- provider media for free. creative_end_locked (0036's body plus one hunk) now soft-deletes, in the same transaction as the
-- release, every generated row of a credit-paid job that ends without completing. The purge worker removes the files and gives
-- the bytes back as for any member delete. An output whose register lands after that ending (the worker was mid-store) is
-- inserted already deleted (media_assets_ended_job_guard, below). Film jobs (payer 'film') are untouched: their takes keep their
-- own asset discipline.
-- Unchanged: describe and captions (their own result shapes), film takes (payer 'film', settled by the film worker), api_balance
-- jobs, every failure path, and rows already terminal. Previously completed jobs are not recalculated.
-- Replaces 0126's finish_creative_job body and 0036's creative_end_locked body (no later migration redefined either; the guards
-- below refuse any other body) and restates their grants. Rollback (owner-run): docs/sql/rollback_0268_creative_delivery_settlement.sql.
-- Applied by the Supabase integration on merge, as one implicit transaction: no BEGIN/COMMIT here, nothing is applied by hand.
-- The drift guard runs first; everything after it is idempotent (create or replace, revoke/grant, drop trigger if exists), and
-- the end-state check before the Verify block rolls the whole file back if anything is not as written.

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
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into body_hash
    from pg_proc where oid = 'public.creative_end_locked(uuid, text, text, text)'::regprocedure;
  if body_hash is null or body_hash not in ('a22314d13f14437a65b70401364a1bbc', '4345b3ee2c9a01e0ae5f016783b2113a') then
    raise exception '0268 found an unexpected creative_end_locked body (%); check 0036 before applying', body_hash;
  end if;
end
$$;

set local lock_timeout = '5s';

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

-- 0036's body plus the 0268 hunk (marked). Every path that ends a job without completing it comes through here: the worker's
-- failure, 0268's delivery_failed, the stale sweeps, expiry, cancel, the model switch and the region refusals.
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
    -- 0268: nothing was charged, so nothing the job generated stays the workspace's. Rows are only ever registered after the job
    -- was created, which keeps this on the (org_id, created_at) index instead of the whole library.
    update public.media_assets a
       set deleted_at = now()
     where a.org_id = j.org_id and a.created_at >= j.created_at and a.deleted_at is null
       and a.source = 'generated' and a.provenance ->> 'job_id' = j.id::text;
  end if;
  perform public.creative_job_log(p_job, j.org_id, p_status, p_status,
    jsonb_build_object('code', p_code, 'released', released));
  return released;
end
$$;

revoke all on function public.creative_end_locked(uuid, text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text) from public, anon, authenticated, service_role;
grant execute on function public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text) to service_role;

-- A late output of an ended job is registered already deleted. creative_end_locked takes back what was registered when the job
-- ends, but a worker can be inside store_generated at that moment (it checked its lease, then copied, hashed and derived for
-- seconds): its register_asset would then add a NEW live row for a job whose hold went back in full. This trigger runs for every
-- writer of media_assets. It locks the job row FOR SHARE, so it either waits for an ending in progress (and then sees it) or makes
-- the ending wait for this insert (whose row creative_end_locked then soft-deletes). The row is inserted, not refused, so the purge
-- worker removes its files and gives the bytes back; refused, the files store_generated already moved into place would have no row
-- to be purged by. Film jobs (payer 'film'), completed jobs and every other source are untouched.
create or replace function public.media_assets_ended_job_guard() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  jid text := new.provenance ->> 'job_id';
  j_status text;
  j_payer text;
begin
  if new.source <> 'generated' or new.deleted_at is not null or jid is null
     or jid !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return new;
  end if;
  select status, payer into j_status, j_payer from public.creative_jobs where id = jid::uuid for share;
  if found and j_payer = 'credits' and j_status in ('failed', 'cancelled', 'expired') then
    new.deleted_at := now();
  end if;
  return new;
end
$$;

revoke all on function public.media_assets_ended_job_guard() from public, anon, authenticated, service_role;

drop trigger if exists media_assets_ended_job_guard on public.media_assets;
create trigger media_assets_ended_job_guard
  before insert on public.media_assets
  for each row execute function public.media_assets_ended_job_guard();

-- The end state, checked before commit: a body or grant that is not this file's rolls the whole migration back.
do $$
declare
  f text := 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)';
  e text := 'public.creative_end_locked(uuid, text, text, text)';
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = f::regprocedure) is distinct from 'd807fb8aaf183577fa02c0b2f6c9c22d'
     or (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = e::regprocedure) is distinct from '4345b3ee2c9a01e0ae5f016783b2113a'
     or exists (select 1 from pg_proc where oid in (f::regprocedure, e::regprocedure)
                 and (not prosecdef or proconfig is distinct from array['search_path=public, pg_temp']))
     or has_function_privilege('anon', f, 'EXECUTE') or has_function_privilege('authenticated', f, 'EXECUTE')
     or not has_function_privilege('service_role', f, 'EXECUTE')
     or has_function_privilege('anon', e, 'EXECUTE') or has_function_privilege('authenticated', e, 'EXECUTE')
     or has_function_privilege('service_role', e, 'EXECUTE')
     or (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
          where oid = 'public.media_assets_ended_job_guard()'::regprocedure) is distinct from 'c5d4b62ce763282565afec8565c550e7'
     or not exists (select 1 from pg_trigger where tgrelid = 'public.media_assets'::regclass
                     and tgname = 'media_assets_ended_job_guard' and tgenabled = 'O') then
    raise exception '0268 did not leave finish_creative_job, creative_end_locked and the ended-job guard as written';
  end if;
end
$$;


-- ───────────────────────────────────────────────────────────────────────────
-- Verify (read-only; run after applying; every column should read true)
-- ───────────────────────────────────────────────────────────────────────────
-- select
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure)
--     = 'd807fb8aaf183577fa02c0b2f6c9c22d' as finish_creative_job_is_0268s,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.creative_end_locked(uuid, text, text, text)'::regprocedure) = '4345b3ee2c9a01e0ae5f016783b2113a' as creative_end_locked_is_0268s,
--   not has_function_privilege('service_role', 'public.creative_end_locked(uuid, text, text, text)', 'EXECUTE') as end_locked_internal,
--   exists (select 1 from pg_trigger where tgrelid = 'public.media_assets'::regclass
--            and tgname = 'media_assets_ended_job_guard' and tgenabled = 'O') as ended_job_guard_on,
--   (select prosecdef and proconfig @> array['search_path=public, pg_temp'] from pg_proc
--     where oid = 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)'::regprocedure) as definer_and_path,
--   not has_function_privilege('anon', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     and not has_function_privilege('authenticated', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     and has_function_privilege('service_role', 'public.finish_creative_job(uuid, text, boolean, numeric, jsonb, text, text)', 'EXECUTE')
--     as service_only;
