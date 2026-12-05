-- oneoff_duplicate_film_cost_rows.sql — find, and only then remove, the second cost row a film take's ONE vendor call got
-- from the resume window of PR #964 (fixed by the PR after it). Owner-run, by hand, in the Supabase SQL editor. Never run by
-- a worker, a migration or an agent. No backslash anywhere in this file.
--
-- THE WINDOW. #964's film worker wrote a take's delivered cost row as soon as the vendor answered, before the job recorded
-- 'processing'. A worker that died (or whose 'processing' step was refused or out of reach) between the two left a
-- 'submitted' job; the claim that resumed it polled the same task again and wrote the same row a second time. The vendor
-- billed once. The same could happen before #964 to a job resumed while already 'processing'. Since #978 the row is still
-- written as the vendor answers, and a resuming claim first asks the database whether the call has one (resumed_call), so
-- no new copy is written; this one-off is for the rows written before it.
--
-- THE KEY, and why it is safe. A film take's creative job (payer 'film', 0198's film_take_job) makes exactly ONE vendor
-- call, except the narration (capability 'tts'), which makes one call per scene and may give two scenes rows that look
-- alike (same unit, same character count): the narration is left out. A retry is a new take with a new job, never a
-- second call on the same job. So two DELIVERED rows (price_source NULL, usd_estimate NULL, as the adapters write them) of
-- one such job with the same provider, model, unit and quantity are one call written twice. The first one written is
-- kept. A failed_call row is never a candidate, nor is a row with a price.
--
-- The readers do not drop these rows on their own: a key that is safe here (it reads creative_jobs.payer and capability)
-- cannot be asked by the dashboards, which read creative_job_costs alone.

-- 1. READ FIRST. Every candidate, with the row it duplicates. Nothing is changed.
with c as (
  select c.id, c.job_id, j.film_take_id, c.provider, c.vendor_model, c.unit, c.quantity, c.recorded_at,
         row_number() over (partition by c.job_id, c.provider, c.vendor_model, c.unit, c.quantity
                            order by c.recorded_at, c.id) as n,
         first_value(c.id) over (partition by c.job_id, c.provider, c.vendor_model, c.unit, c.quantity
                                 order by c.recorded_at, c.id) as kept_id
    from public.creative_job_costs c
    join public.creative_jobs j on j.id = c.job_id
   where j.payer = 'film' and j.film_take_id is not null and j.capability <> 'tts'
     and c.price_source is null and c.usd_estimate is null
)
select id as duplicate_id, kept_id, job_id, film_take_id, provider, vendor_model, unit, quantity, recorded_at
  from c
 where n > 1
 order by job_id, recorded_at;

-- 2. ONLY IF step 1 listed exactly the rows to remove: delete THOSE ids and nothing else, in one transaction. Paste step 1's
--    duplicate_id values into the array below (comma separated, inside the braces). The block deletes a pasted id only if it
--    is still a second copy under step 1's predicate, and raises (nothing is deleted) when the list is empty, names an id
--    twice, or when the number deleted is not the number pasted: then run ROLLBACK instead of COMMIT and read step 1 again.
--    creative_job_costs is append-only (0037's trigger), so the trigger is switched off for this transaction's delete and
--    back on before the commit.
--
-- begin;
-- alter table public.creative_job_costs disable trigger creative_job_costs_append_only;
-- do $$
-- declare
--   ids bigint[] := '{}';   -- PASTE step 1's duplicate_id values here, for example '{101,102}'
--   gone integer;
-- begin
--   if coalesce(cardinality(ids), 0) = 0 then
--     raise exception 'one-off: no id pasted; nothing deleted';
--   end if;
--   if (select count(distinct x) from unnest(ids) x) <> cardinality(ids) then
--     raise exception 'one-off: an id is pasted twice; nothing deleted';
--   end if;
--   with c as (
--     select c.id,
--            row_number() over (partition by c.job_id, c.provider, c.vendor_model, c.unit, c.quantity
--                               order by c.recorded_at, c.id) as n
--       from public.creative_job_costs c
--       join public.creative_jobs j on j.id = c.job_id
--      where j.payer = 'film' and j.film_take_id is not null and j.capability <> 'tts'
--        and c.price_source is null and c.usd_estimate is null
--   )
--   delete from public.creative_job_costs d using c where d.id = c.id and c.n > 1 and d.id = any(ids);
--   get diagnostics gone = row_count;
--   if gone <> cardinality(ids) then
--     raise exception 'one-off: % of the % pasted ids are second copies now; nothing deleted, run ROLLBACK', gone, cardinality(ids);
--   end if;
-- end $$;
-- alter table public.creative_job_costs enable trigger creative_job_costs_append_only;
-- commit;
