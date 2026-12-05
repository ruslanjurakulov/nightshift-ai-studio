-- rollback_0287_film_switch_at_submit.sql — takes migration 0287 (advance_creative_job refuses a Film Studio take's 'submitting' while
-- the organization's Film Studio is off) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent: harmless where 0287 is
-- not on, and when run twice (a body without an opening marker is left alone).
--
-- WHEN YOU NEED IT. Before the rollback (or a replay) of 0124, whose rollback refuses an advance_creative_job that is not its own
--   body. With it out, the worker's own re-check (#1013) is the only check right before the paid call again (ledger BR-0198-01).
-- WHAT COMES BACK, byte for byte: the body 0287 patched (0124's advance_creative_job, with 0273's hunk where 0273 is applied). Each
--   of 0287's two hunks ("0287 film studio switch at submit" after 0124's gate, "0287 lock recheck" under the job lock) is taken out
--   from the start of its opening marker's line to the end of its closing marker's line (the first one after the opening marker),
--   newline included. A body that holds only one of them (the first draft of 0287) loses that one.
-- It REFUSES, and changes nothing, when the body carries an opening marker but its hunk cannot be taken out cleanly (no closing
--   marker after it, or a marker still there after the removal, e.g. a second copy).

begin;
set local lock_timeout = '5s';

do $rb$
declare
  sig   regprocedure := to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)');
  def   text;
  pairs text[][] := array[['-- 0287 film studio switch at submit {', '-- } 0287' || chr(10)],
                          ['-- 0287 lock recheck {', '-- } 0287 lock recheck' || chr(10)]];
  i     integer;
  s     integer;
  e     integer;
  ls    integer;
  le    integer;
begin
  if sig is null then
    return;
  end if;
  for i in 1 .. array_length(pairs, 1) loop
    def := pg_get_functiondef(sig);
    s := strpos(def, pairs[i][1]);
    if s = 0 then
      continue;  -- this hunk is not on this body
    end if;
    e := strpos(substr(def, s), pairs[i][2]);
    if e = 0 then
      raise exception 'rollback 0287: advance_creative_job carries "%" but not its closing marker after it: the hunk cannot be taken out cleanly; read the live body', pairs[i][1];
    end if;
    e := s + e - 1;
    ls := s;
    while ls > 1 and substr(def, ls - 1, 1) <> chr(10) loop
      ls := ls - 1;
    end loop;
    le := e + length(pairs[i][2]) - 1;  -- the closing marker's newline
    execute left(def, ls - 1) || substr(def, le + 1);
  end loop;
  if (select strpos(prosrc, '0287 film studio switch at submit') > 0 or strpos(prosrc, '0287 lock recheck') > 0
             or strpos(prosrc, '-- } 0287') > 0
        from pg_proc where oid = sig) then
    raise exception 'rollback 0287: advance_creative_job still carries a 0287 marker after the hunks were taken out (a second copy?): read the live body';
  end if;
end $rb$;

-- create or replace keeps the ACL; restated as 0124 left it.
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;

commit;

-- Verify (every column should read true):
--   select
--     (select strpos(prosrc, '0287 film studio switch at submit') = 0 and strpos(prosrc, '0287 lock recheck') = 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as hunks_out,
--     (select strpos(prosrc, 'model_temporarily_off') > 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as model_switch_gate_kept,
--     has_function_privilege('service_role', 'public.advance_creative_job(uuid,text,text,text,jsonb)', 'EXECUTE') as worker_can_call;
