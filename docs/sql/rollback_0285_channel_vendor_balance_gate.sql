-- rollback_0285_channel_vendor_balance_gate.sql — undo 0285: each marked hunk taken out of approve_storyboard,
-- request_scene_regenerate, start_series_episode, api_create_video and oauth_create_video, the render_jobs trigger and the gate's
-- functions dropped.
--
-- Owner-applied. No BEGIN or COMMIT of its own (the repository's rule): the runner's transaction is the file's (the SQL editor, or
-- `psql --single-transaction`). Idempotent: harmless where 0285 is not on, and a second run is a no-op (a body without the opening
-- marker is left alone, every drop is `if exists`, the grants are restated).
-- It REFUSES, and changes nothing:
--   * when a body carries the opening marker but the hunk cannot be taken out cleanly (no closing marker, the markers out of order,
--     or a marker still there after the removal, e.g. a second copy);
--   * when, after the hunks are out, any other function in public still names one of the gate's functions (run_vendor_balance_state,
--     run_vendor_balance_gate, run_vendor_balance_check): dropping them would make that function fail with 42883 on its next call.
-- The bodies that remain are the ones 0285 patched (0196's and 0226's), byte for byte.
-- KEPT on purpose: public.render_job_vendor_balance (what was recorded on the runs queued while 0285 was on). Nothing reads it once
-- the functions are gone, and applying 0285 again picks it up. The alert_events rows stay: alerts are a record.
-- After this, /api/agent/run's call to run_vendor_balance_check answers "function not found", which the route reads as "the gate is
-- not applied" and goes on as before 0285 (lib/server/run-vendor-gate.ts).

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
  foreach sig in array array['public.approve_storyboard(uuid, numeric, text)',
                             'public.request_scene_regenerate(text, text, text, text, numeric, text)',
                             'public.start_series_episode(uuid, numeric, text, boolean)',
                             'public.api_create_video(text, text, jsonb, text, text, text)',
                             'public.oauth_create_video(text, text, jsonb, text, text)'] loop
    if to_regprocedure(sig) is null then
      continue;
    end if;
    def := pg_get_functiondef(to_regprocedure(sig));
    s := strpos(def, '-- 0285 channel vendor balance gate {');
    if s = 0 then
      continue;  -- 0285 is not on this body
    end if;
    e := strpos(def, '-- } 0285');
    if e = 0 or e < s then
      raise exception 'rollback 0285: % carries the opening marker but not a closing one after it: the hunk cannot be taken out cleanly; read the live body', sig;
    end if;
    -- From the start of the opening line to the end of the closing line, its newline included.
    ls := s;
    while ls > 1 and substr(def, ls - 1, 1) <> chr(10) loop
      ls := ls - 1;
    end loop;
    le := e + strpos(substr(def, e), chr(10)) - 1;
    if le < e then
      raise exception 'rollback 0285: % has no line end after the closing marker', sig;
    end if;
    execute left(def, ls - 1) || substr(def, le + 1);
    if (select strpos(prosrc, '0285 channel vendor balance gate') > 0 or strpos(prosrc, '} 0285') > 0
          from pg_proc where oid = to_regprocedure(sig)) then
      raise exception 'rollback 0285: % still carries a 0285 marker after its hunk was taken out (a second copy?): read the live body', sig;
    end if;
  end loop;

  -- No function outside the gate's own may still call one that is about to be dropped.
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into users_
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname not in ('run_vendor_balance_state', 'run_vendor_balance_gate', 'run_vendor_balance_check', 'render_jobs_vendor_balance')
     and p.prosrc ~ '(run_vendor_balance_state|run_vendor_balance_gate|run_vendor_balance_check)';
  if users_ is not null then
    raise exception 'rollback 0285: these functions still call a run vendor gate function, so nothing is dropped: %', users_;
  end if;
end $rb$;

drop trigger if exists render_jobs_vendor_balance on public.render_jobs;
drop function if exists public.render_jobs_vendor_balance();
drop function if exists public.run_vendor_balance_check(text, jsonb);
drop function if exists public.run_vendor_balance_gate(text, text, jsonb, text);
drop function if exists public.run_vendor_balance_state(text, text, jsonb, text, text);

-- The patched bodies keep the grants 0196/0226 gave them (create or replace keeps an ACL); restated where 0285 restated them.
do $$
begin
  if to_regprocedure('public.api_create_video(text, text, jsonb, text, text, text)') is not null then
    revoke all on function public.api_create_video(text, text, jsonb, text, text, text) from public, anon, authenticated, service_role;
    grant execute on function public.api_create_video(text, text, jsonb, text, text, text) to anon;
  end if;
end $$;

-- Verify (every column should read true):
--   select
--     (select count(*) = 0 from pg_proc where pronamespace = 'public'::regnamespace
--        and position('0285 channel vendor balance gate' in prosrc) > 0) as hunks_out,
--     to_regprocedure('public.run_vendor_balance_state(text,text,jsonb,text,text)') is null as gate_gone,
--     not exists (select 1 from pg_trigger where tgname = 'render_jobs_vendor_balance') as trigger_gone;
