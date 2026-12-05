-- rollback_0287_film_switch_at_submit.sql — takes migration 0287 (advance_creative_job refuses a Film Studio take's 'submitting' while
-- the organization's Film Studio is off) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent: harmless where 0287 is
-- not on, and when run twice (a body without the opening marker is left alone).
--
-- WHEN YOU NEED IT. Before the rollback (or a replay) of 0124, whose rollback refuses an advance_creative_job that is not its own
--   body. With it out, the worker's own re-check (#1013) is the only check right before the paid call again (ledger BR-0198-01).
-- WHAT COMES BACK, byte for byte: the body 0287 patched (0124's advance_creative_job, with 0273's hunk where 0273 is applied). The
--   hunk is taken out from the start of its opening marker's line to the end of its closing marker's line, newline included.
-- It REFUSES, and changes nothing, when the body carries the opening marker but the hunk cannot be taken out cleanly (no closing
--   marker after it, or a marker still there after the removal, e.g. a second copy).

begin;
set local lock_timeout = '5s';

do $rb$
declare
  sig regprocedure := to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)');
  def text;
  s   integer;
  e   integer;
  ls  integer;
  le  integer;
begin
  if sig is null then
    return;
  end if;
  def := pg_get_functiondef(sig);
  s := strpos(def, '-- 0287 film studio switch at submit {');
  if s = 0 then
    return;  -- 0287 is not on this body
  end if;
  e := strpos(def, '-- } 0287');
  if e = 0 or e < s then
    raise exception 'rollback 0287: advance_creative_job carries the opening marker but not a closing one after it: the hunk cannot be taken out cleanly; read the live body';
  end if;
  ls := s;
  while ls > 1 and substr(def, ls - 1, 1) <> chr(10) loop
    ls := ls - 1;
  end loop;
  le := e + strpos(substr(def, e), chr(10)) - 1;
  if le < e then
    raise exception 'rollback 0287: advance_creative_job has no line end after the closing marker';
  end if;
  execute left(def, ls - 1) || substr(def, le + 1);
  if (select strpos(prosrc, '0287 film studio switch at submit') > 0 or strpos(prosrc, '-- } 0287') > 0
        from pg_proc where oid = sig) then
    raise exception 'rollback 0287: advance_creative_job still carries a 0287 marker after the hunk was taken out (a second copy?): read the live body';
  end if;
end $rb$;

-- create or replace keeps the ACL; restated as 0124 left it.
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;

commit;

-- Verify (every column should read true):
--   select
--     (select strpos(prosrc, '0287 film studio switch at submit') = 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as hunk_out,
--     (select strpos(prosrc, 'model_temporarily_off') > 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as model_switch_gate_kept,
--     has_function_privilege('service_role', 'public.advance_creative_job(uuid,text,text,text,jsonb)', 'EXECUTE') as worker_can_call;
