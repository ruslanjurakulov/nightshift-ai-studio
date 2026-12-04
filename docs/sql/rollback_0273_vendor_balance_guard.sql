-- rollback_0273_vendor_balance_guard.sql — undo 0273: creative_price (0228's), advance_creative_job (0124's) and
-- api_creative_refusal (0192's) back byte for byte, the two triggers and the guard's functions dropped.
--
-- Owner-applied, one transaction. Harmless where 0273 is not on (and run twice): a body is put back only from 0273's own (any other
-- body is left alone), by taking out exactly the lines between "-- 0273 vendor balance gate {" and "-- } 0273", and the result must
-- hash to the old body or nothing is changed.
-- KEPT on purpose: public.provider_balance_floors (the owner's floors) and creative_jobs.vendor_balance_state (what was recorded on
-- the jobs made while 0273 was on). Neither is read by anything once the functions are gone, and applying 0273 again picks both up.
-- The alert_events rows 0273 wrote stay: alerts are a record.

begin;
set local lock_timeout = '5s';

do $rb$
declare
  fn     record;
  def    text;
  h      text;
  s      integer;
  e      integer;
  ls     integer;
  le     integer;
begin
  for fn in select * from (values
      ('public.creative_price(uuid, text, text, jsonb)', '5449687b63927d3f9a70f00183c66701', '33bb0ea77aedd1ffc3df339034adc6d3'),
      ('public.advance_creative_job(uuid, text, text, text, jsonb)', '458ab99772b61964f8db9624f6d91f69', '758e3dc731acf7bc6af319d45198873a'),
      ('public.api_creative_refusal(text, text, text)', 'bafa1711a1de6c39443640bd6239eaeb', '2553f7ab2715949762b6fc6fd7cf3300')
    ) v(sig, after_, before_) loop
    select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = to_regprocedure(fn.sig);
    if h is distinct from fn.after_ then
      continue;
    end if;
    def := pg_get_functiondef(to_regprocedure(fn.sig));
    s := strpos(def, '-- 0273 vendor balance gate {');
    e := strpos(def, '-- } 0273');
    if s = 0 or e = 0 or e < s then
      raise exception 'rollback 0273: % hashes as 0273''s body but its hunk markers are not found', fn.sig;
    end if;
    -- From the start of the opening line to the end of the closing line, its newline included.
    ls := s;
    while ls > 1 and substr(def, ls - 1, 1) <> chr(10) loop
      ls := ls - 1;
    end loop;
    le := e + strpos(substr(def, e), chr(10)) - 1;
    execute left(def, ls - 1) || substr(def, le + 1);
    select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = to_regprocedure(fn.sig);
    if h is distinct from fn.before_ then
      raise exception 'rollback 0273: % did not come back as its old body (md5 %)', fn.sig, h;
    end if;
  end loop;
end $rb$;

drop trigger if exists creative_jobs_vendor_balance on public.creative_jobs;
drop trigger if exists provider_balances_guard_alert on public.provider_balances;
drop function if exists public.creative_jobs_vendor_balance();
drop function if exists public.provider_balances_guard_alert();
drop function if exists public.vendor_balance_stop_unsent(public.creative_jobs);
drop function if exists public.provider_balance_alert(text, jsonb);
drop function if exists public.model_vendor_balance_state(text);
drop function if exists public.provider_balance_state(text);

-- The replaced bodies keep the grants 0124/0192/0228 gave them (create or replace keeps an ACL); restated.
revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;
revoke all on function public.api_creative_refusal(text, text, text) from public, anon, authenticated, service_role;

commit;

-- Verify (every column should read true):
--   select
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) = '33bb0ea77aedd1ffc3df339034adc6d3' as price_is_0228s,
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) = '758e3dc731acf7bc6af319d45198873a' as advance_is_0124s,
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.api_creative_refusal(text,text,text)'::regprocedure) = '2553f7ab2715949762b6fc6fd7cf3300' as refusal_is_0192s,
--     to_regprocedure('public.provider_balance_state(text)') is null as guard_gone,
--     not exists (select 1 from pg_trigger where tgname in ('creative_jobs_vendor_balance', 'provider_balances_guard_alert')) as triggers_gone;
