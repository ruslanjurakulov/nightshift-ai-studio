-- rollback_0273_vendor_balance_guard.sql — undo 0273: the hunk taken out of creative_price, advance_creative_job and
-- api_creative_refusal and start_workflow_run by its markers, the triggers and the guard's functions dropped.
--
-- Owner-applied. No BEGIN or COMMIT of its own (the repository's rule): the runner's transaction is the file's (the SQL editor, or
-- `psql --single-transaction`). Idempotent: harmless where 0273 is not on, and a second run is a no-op (a body without the opening
-- marker is left alone, every drop is `if exists`, the grants are restated).
-- It REFUSES, and changes nothing (BR-L-222):
--   * when a body carries the opening marker but the hunk cannot be taken out cleanly (no closing marker, the markers out of order,
--     or the marker still there after the removal, e.g. a second copy);
--   * when, after the hunks are out, any other function in public still names one of the guard's helpers
--     (model_vendor_balance_state, provider_balance_state, provider_balance_alert, vendor_balance_stop_unsent): dropping them would
--     make that function fail with 42883 on its next call (plpgsql keeps no dependency on a function it calls).
-- The body that remains is the one 0273 patched: 0228's creative_price (with 0265's and 0272's hunks where they were applied),
-- 0124's advance_creative_job, 0192's api_creative_refusal and start_workflow_run (0266's, or 0226's), byte for byte.
-- KEPT on purpose: public.provider_balance_floors (the owner's floors) and creative_jobs.vendor_balance_state (what was recorded on
-- the jobs made while 0273 was on). Neither is read by anything once the functions are gone, and applying 0273 again picks both up.
-- The alert_events rows 0273 wrote stay: alerts are a record.

set local lock_timeout = '5s';

do $rb$
declare
  sig    text;
  def    text;
  s      integer;
  e      integer;
  ls     integer;
  le     integer;
  users_ text;
begin
  foreach sig in array array['public.creative_price(uuid, text, text, jsonb)',
                             'public.advance_creative_job(uuid, text, text, text, jsonb)',
                             'public.api_creative_refusal(text, text, text)',
                             'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)'] loop
    if to_regprocedure(sig) is null then
      continue;
    end if;
    def := pg_get_functiondef(to_regprocedure(sig));
    s := strpos(def, '-- 0273 vendor balance gate {');
    if s = 0 then
      continue;  -- 0273 is not on this body
    end if;
    e := strpos(def, '-- } 0273');
    if e = 0 or e < s then
      raise exception 'rollback 0273: % carries the opening marker but not a closing one after it: the hunk cannot be taken out cleanly; read the live body', sig;
    end if;
    -- From the start of the opening line to the end of the closing line, its newline included.
    ls := s;
    while ls > 1 and substr(def, ls - 1, 1) <> chr(10) loop
      ls := ls - 1;
    end loop;
    le := e + strpos(substr(def, e), chr(10)) - 1;
    if le < e then
      raise exception 'rollback 0273: % has no line end after the closing marker', sig;
    end if;
    execute left(def, ls - 1) || substr(def, le + 1);
    if (select strpos(prosrc, '0273 vendor balance gate') > 0 from pg_proc where oid = to_regprocedure(sig)) then
      raise exception 'rollback 0273: % still carries a 0273 hunk after one was taken out (a second copy?): read the live body', sig;
    end if;
  end loop;

  -- No function outside the guard's own may still call a helper that is about to be dropped.
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into users_
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname not in ('provider_balance_state', 'model_vendor_balance_state', 'provider_balance_alert', 'vendor_balance_stop_unsent',
                           'provider_balances_guard_alert', 'provider_balance_floors_guard_alert', 'creative_jobs_vendor_balance',
                           'provider_balance_floors_touch')
     and p.prosrc ~ '(model_vendor_balance_state|provider_balance_state|provider_balance_alert|vendor_balance_stop_unsent)';
  if users_ is not null then
    raise exception 'rollback 0273: these functions still call a vendor balance helper, so nothing is dropped: %', users_;
  end if;
end $rb$;

drop trigger if exists creative_jobs_vendor_balance on public.creative_jobs;
drop trigger if exists provider_balances_guard_alert on public.provider_balances;
drop trigger if exists provider_balance_floors_guard_alert on public.provider_balance_floors;
-- The floors table stays (the owner's floors); its updated_at trigger goes with every other function 0273 made, and a re-apply makes it again.
drop trigger if exists provider_balance_floors_touch on public.provider_balance_floors;
drop function if exists public.creative_jobs_vendor_balance();
drop function if exists public.provider_balances_guard_alert();
drop function if exists public.provider_balance_floors_guard_alert();
drop function if exists public.provider_balance_floors_touch();
drop function if exists public.vendor_balance_stop_unsent(public.creative_jobs, text);
drop function if exists public.vendor_balance_stop_unsent(public.creative_jobs);
drop function if exists public.provider_balance_alert(text, jsonb);
drop function if exists public.model_vendor_balance_state(text);
drop function if exists public.provider_balance_state(text);

-- The patched bodies keep the grants 0124/0192/0228 gave them (create or replace keeps an ACL); restated.
revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;
revoke all on function public.api_creative_refusal(text, text, text) from public, anon, authenticated, service_role;


-- Verify (every column should read true):
--   select
--     (select strpos(prosrc, '0273 vendor balance gate') = 0 from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) as price_hunk_out,
--     (select strpos(prosrc, '0273 vendor balance gate') = 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as advance_hunk_out,
--     (select strpos(prosrc, '0273 vendor balance gate') = 0 from pg_proc
--       where oid = 'public.api_creative_refusal(text,text,text)'::regprocedure) as refusal_hunk_out,
--     to_regprocedure('public.provider_balance_state(text)') is null as guard_gone,
--     not exists (select 1 from pg_trigger where tgname in ('creative_jobs_vendor_balance', 'provider_balances_guard_alert',
--                                                         'provider_balance_floors_guard_alert')) as triggers_gone;
