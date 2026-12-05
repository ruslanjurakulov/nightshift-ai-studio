-- rollback_0287_film_switch_at_submit.sql — takes migration 0287 (advance_creative_job refuses a Film Studio take's 'submitting' while
-- the organization's Film Studio is off) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor. Nothing in the app runs it. No begin/commit (Atlas's rule): the guard runs first,
-- and everything after it is idempotent. Running it twice, or where 0287 is not on, changes nothing.
--
-- WHEN YOU NEED IT. Before the rollback (or a replay) of 0124, whose rollback refuses an advance_creative_job that is not its own
--   body. With it out, the worker's own re-check (#1013) is the only check right before the paid call again (ledger BR-0198-01,
--   BR-0287-01).
-- WHAT COMES BACK, byte for byte: the body 0287 patched (0124's advance_creative_job, with 0273's hunk where 0273 is applied). Each
--   of 0287's two hunks ("0287 film studio switch at submit" after 0124's gate, "0287 lock recheck" under the job lock) is taken out
--   only when it is there exactly once and intact, byte for byte as 0287 wrote it (the texts below are 0287's own;
--   tests/test_film_switch_at_submit_migration.py pins that they match). A body with only the first draft's hunk loses that one.
-- It REFUSES, naming the function and changing nothing, when a 0287 marker is there but its hunk is altered or doubled.

-- Guard: what it patches must exist, and every 0287 marker in it must belong to an intact hunk.
do $guard$
declare
  sig   regprocedure := to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)');
  def   text;
  h1    text := $h$  -- 0287 film studio switch at submit {
  -- BR-0198-01: a Film Studio take's job is not sent while its organization's Film Studio is off (film_studio_on_for, 0198), even
  -- when film_take_job made it while on and the worker asked again just before. Refused with film_take_job's own word, before
  -- anything is written: the job stays unsent and the worker ends the take film_studio_off (0171 charges it 0).
  -- A job whose submit began does not match (it is polled, never abandoned). Every other job (no film_take_id) is unchanged.
  if p_step = 'submitting' and g0.id is not null and g0.film_take_id is not null and g0.worker_id is not distinct from w
     and g0.status = 'running' and g0.submit_started_at is null and g0.provider_task_id is null
     and not public.film_studio_on_for(g0.org_id) then
    perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
  end if;
  -- } 0287
$h$;
  h2    text := $h2$    -- 0287 lock recheck {
    -- Under the job's row lock: Film Studio switched off while this call waited for the lock (Breach on #1286). Same word, nothing
    -- written. The job is this worker's, running and unsent (checked just above).
    if j.film_take_id is not null and not public.film_studio_on_for(j.org_id) then
      perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
    end if;
    -- } 0287 lock recheck
$h2$;
begin
  if sig is null then
    return;  -- nothing to take out
  end if;
  def := pg_get_functiondef(sig);
  if (strpos(def, '0287 film studio switch at submit') > 0
      and (length(def) - length(replace(def, h1, ''))) / length(h1) <> 1)
     or (strpos(def, '0287 lock recheck') > 0
      and (length(def) - length(replace(def, h2, ''))) / length(h2) <> 1)
     or strpos(replace(replace(def, h1, ''), h2, ''), '0287') > 0 then
    raise exception 'rollback 0287: advance_creative_job(uuid, text, text, text, jsonb) carries a 0287 marker whose hunk is altered or doubled (not byte for byte 0287''s): read the live body with pg_get_functiondef; nothing was changed';
  end if;
end $guard$;

-- Inside the SQL editor's single transaction this bounds every lock wait; outside a transaction it is a no-op.
set local lock_timeout = '5s';

do $rb$
declare
  sig   regprocedure := to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)');
  def   text;
  h1    text := $h$  -- 0287 film studio switch at submit {
  -- BR-0198-01: a Film Studio take's job is not sent while its organization's Film Studio is off (film_studio_on_for, 0198), even
  -- when film_take_job made it while on and the worker asked again just before. Refused with film_take_job's own word, before
  -- anything is written: the job stays unsent and the worker ends the take film_studio_off (0171 charges it 0).
  -- A job whose submit began does not match (it is polled, never abandoned). Every other job (no film_take_id) is unchanged.
  if p_step = 'submitting' and g0.id is not null and g0.film_take_id is not null and g0.worker_id is not distinct from w
     and g0.status = 'running' and g0.submit_started_at is null and g0.provider_task_id is null
     and not public.film_studio_on_for(g0.org_id) then
    perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
  end if;
  -- } 0287
$h$;
  h2    text := $h2$    -- 0287 lock recheck {
    -- Under the job's row lock: Film Studio switched off while this call waited for the lock (Breach on #1286). Same word, nothing
    -- written. The job is this worker's, running and unsent (checked just above).
    if j.film_take_id is not null and not public.film_studio_on_for(j.org_id) then
      perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
    end if;
    -- } 0287 lock recheck
$h2$;
begin
  if sig is null then
    return;
  end if;
  def := pg_get_functiondef(sig);
  if strpos(def, h1) > 0 or strpos(def, h2) > 0 then
    execute replace(replace(def, h1, ''), h2, '');
  end if;
  if (select strpos(prosrc, '0287') > 0 from pg_proc where oid = sig) then
    raise exception 'rollback 0287 end state: advance_creative_job(uuid, text, text, text, jsonb) still carries a 0287 marker';
  end if;
end $rb$;

-- create or replace keeps the ACL; restated as 0124 left it (idempotent).
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;

-- Verify (every column should read true; running the file again changes nothing):
--   select
--     (select strpos(prosrc, '0287 film studio switch at submit') = 0 and strpos(prosrc, '0287 lock recheck') = 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as hunks_out,
--     (select strpos(prosrc, 'model_temporarily_off') > 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as model_switch_gate_kept,
--     has_function_privilege('service_role', 'public.advance_creative_job(uuid,text,text,text,jsonb)', 'EXECUTE') as worker_can_call;
