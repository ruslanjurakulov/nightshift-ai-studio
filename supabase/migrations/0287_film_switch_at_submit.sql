-- 0287_film_switch_at_submit.sql — a Film Studio take is not sent to its vendor while the organization's Film Studio is switched off,
-- asked by the database at the last step before the paid call (advance_creative_job 'submitting'), not only by the worker.
--
-- *** LIVE ON APPLY. *** From the moment this file commits, advance_creative_job(job, worker, 'submitting') refuses a Film Studio
--   take's job (creative_jobs.film_take_id is set) that has not been sent while film_studio_on_for(its org) is false. Nothing else
--   changes: a job of the Studio, the API, a workflow or any other caller (film_take_id null) is advanced exactly as before, and so
--   is a film job whose submit already began or whose task id is stored (it is polled and settled as 0171 and #1013 promise).
--
-- EVIDENCE (ledger BR-0198-01, Probe on #1013).
--   * 0198's film_take_job checks film_studio_on_for(org) when it makes a take's job. 0124's advance_creative_job('submitting') is the
--     last database call before the vendor is paid, and it checks only the owner's model switch. In the lab, an organization switched
--     off between film_take_job and 'submitting' had its key frame sent and 3 credits captured.
--   * #1013 asks the switch again in the worker right before advance_job('submitting') (modules/film_orchestrator.py, _make). The
--     window between that read and 'submitting' is still open: tests/security/test_sec_film_studio_off_lab.py::
--     test_switch_off_after_the_worker_asked_and_before_submitting_sends_nothing_to_the_vendor switches the org off right after the
--     worker's read, and on main the key frame reaches the vendor ({'img-key': 1}).
-- DIAGNOSIS. A rule the worker asks is a rule until the switch moves between two calls (CLAUDE.md rule 7). Only the call that marks
--   the job as sent can close it.
-- CHANGE. advance_creative_job gets two marked hunks. The first ("-- 0287 film studio switch at submit {" ... "-- } 0287") is placed
--   right after 0124's model switch gate (the anchor is that gate's last four lines, which 0124's body holds exactly once) and before
--   the job is locked, so a switched-off film is refused before anything else (0273's vendor balance gate included) is asked. The
--   second ("-- 0287 lock recheck {" ... "-- } 0287 lock recheck") asks the switch again under the job's row lock, right before the
--   job is marked sent (anchor: 0124's 'sent' update), so a switch committed while the call waited for the lock is seen (Breach on
--   #1286: the first read alone let a session holding the row stretch the gap). A film take's job that is this worker's, running
--   and not sent, while film_studio_on_for(org) is false, is refused with film_take_job's own word and text: film_studio_disabled,
--   NS409, "Film Studio is switched off: no new take is sent". The refusal
--   writes nothing (the call raises), so the job stays unsent. The worker (modules/film_orchestrator.py, _submitting) reads the
--   word and ends the take at once with film_studio_off, exactly as it does for film_take_job's refusal: charged 0, its job
--   ended, its retry never begun, the segment settled film_studio_off and the hold's rest returned (0171). A worker without that
--   change reads the refusal as the database out of reach and leaves the claim; the next claim's film_take_job then refuses the
--   same word and ends the take the same way. Either way nothing is sent. The second read and the 'sent' mark are one call under
--   the job lock: a switch that goes off after that read is "off after the submit began", which 0198 and #1013 already treat as
--   sent (polled, never abandoned).
-- WITH 0273. 0273 (vendor balance guard) puts its own hunk before the job lock line. The two do not overlap: this file's anchor is
--   0124's gate, which 0273 leaves as it is, and 0273's anchor is the job lock line, which this file leaves as it is. Either may be
--   applied first; both end states hold (lab: tests/security/test_sec_film_switch_at_submit_0287.py). A film job refused here never
--   reaches 0273's gate, so a switched-off film never alerts the operator about a vendor balance.
-- NUMBER. 0287, assigned by Atlas. Needs 0036 (creative_refuse), 0124 (advance_creative_job's last gate), 0171
--   (creative_jobs.film_take_id) and 0198 (film_studio_on_for). Apply after 0273 and 0285 when those are applied (number order).
-- The body is patched in place from pg_get_functiondef (0259/0260/0272/0273's technique): no body is retyped.
-- No begin/commit in the file (Atlas's rule for every migration): the guard runs first, and everything after it is idempotent. A
-- hunk is placed only when its opening marker is absent; present and intact (byte for byte as below) it is skipped; present but
-- altered, the file refuses and names the function. Applying the file twice is a no-op.
-- Rollback: docs/sql/rollback_0287_film_switch_at_submit.sql (takes both hunks out, each only when intact; the body that remains
-- is the one this file patched, byte for byte).
-- No backslash anywhere in this file.

-- ───────────────────────────────────────────────────────────────────────────
-- 0. Prerequisites
-- ───────────────────────────────────────────────────────────────────────────

do $$
begin
  if to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null
     or to_regprocedure('public.model_switch_job_model(public.creative_jobs)') is null then
    raise exception '0287 needs 0036 and 0124 (advance_creative_job with its last gate, creative_refuse): apply them first';
  end if;
  if to_regprocedure('public.film_studio_on_for(uuid)') is null then
    raise exception '0287 needs 0198 (film_studio_on_for): apply it first';
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.creative_jobs'::regclass and attname = 'film_take_id'
                                              and not attisdropped) then
    raise exception '0287 needs 0171 (creative_jobs.film_take_id): apply it first';
  end if;
end $$;

-- Inside the SQL editor's single transaction this bounds every lock wait; outside a transaction it is a no-op.
set local lock_timeout = '5s';

-- ───────────────────────────────────────────────────────────────────────────
-- 1. advance_creative_job: one marked hunk after 0124's model switch gate, one under the job's row lock, each checked in place
-- ───────────────────────────────────────────────────────────────────────────

do $patch$
declare
  sig    regprocedure := 'public.advance_creative_job(uuid, text, text, text, jsonb)'::regprocedure;
  def    text;
  src    text;
  anchor text;
  hunk   text;
  anchor2 text;
  hunk2  text;
  lock_  text := '  select * into j from public.creative_jobs where id = p_job for update;';
begin
  anchor := $a$        'this model was switched off before the job was sent to the vendor; nothing was submitted and the credits were released');
      return false;
    end if;
  end if;
$a$;
  hunk := $h$  -- 0287 film studio switch at submit {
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
  def := pg_get_functiondef(sig);
  if strpos(def, '-- 0287 film studio switch at submit {') > 0 and strpos(def, anchor || hunk) = 0 then
    raise exception '0287: advance_creative_job carries the "0287 film studio switch at submit" marker but its hunk is altered (not byte for byte this file''s): read the live body with pg_get_functiondef; nothing was changed';
  end if;
  if strpos(def, '-- 0287 film studio switch at submit {') = 0 then
    if (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 then
      raise exception '0287: advance_creative_job does not end 0124''s model switch gate exactly once as 0124 wrote it: read the live body with pg_get_functiondef and compare with 0124_model_switch.sql';
    end if;
    execute replace(def, anchor, anchor || hunk);
  end if;

  -- The second hunk: the switch asked again under the job's row lock, right before the job is marked sent (Breach on #1286).
  -- The first read happens before 0124's `for update`; a session holding the job's row (a heartbeat, a second 'submitting', a
  -- sweep) can stretch that gap while the organization is switched off and committed. After the lock, this statement reads a
  -- fresh snapshot (read committed), so a switch committed while this call waited is seen; one committed after this read is
  -- "off after the submit began", which 0198 and #1013 treat as sent. Its anchor is 0124's 'sent' mark, which 0273 leaves as is.
  anchor2 := $a2$    update public.creative_jobs
       set submit_started_at = now(), heartbeat_at = now(), updated_at = now()
     where id = p_job;
$a2$;
  hunk2 := $h2$    -- 0287 lock recheck {
    -- Under the job's row lock: Film Studio switched off while this call waited for the lock (Breach on #1286). Same word, nothing
    -- written. The job is this worker's, running and unsent (checked just above).
    if j.film_take_id is not null and not public.film_studio_on_for(j.org_id) then
      perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
    end if;
    -- } 0287 lock recheck
$h2$;
  def := pg_get_functiondef(sig);
  if strpos(def, '-- 0287 lock recheck {') > 0 and strpos(def, hunk2 || anchor2) = 0 then
    raise exception '0287: advance_creative_job carries the "0287 lock recheck" marker but its hunk is altered (not byte for byte this file''s): read the live body with pg_get_functiondef; nothing was changed';
  end if;
  if strpos(def, '-- 0287 lock recheck {') = 0 then
    if (length(def) - length(replace(def, anchor2, ''))) / length(anchor2) <> 1 then
      raise exception '0287: advance_creative_job does not mark a job sent exactly once as 0124 wrote it: read the live body with pg_get_functiondef and compare with 0124_model_switch.sql';
    end if;
    execute replace(def, anchor2, hunk2 || anchor2);
  end if;

  select prosrc into src from pg_proc where oid = sig;
  if (length(src) - length(replace(src, '0287 film studio switch at submit {', ''))) / length('0287 film studio switch at submit {') <> 1
     or (length(src) - length(replace(src, '-- } 0287' || chr(10), ''))) / length('-- } 0287' || chr(10)) <> 1
     or (length(src) - length(replace(src, '0287 lock recheck {', ''))) / length('0287 lock recheck {') <> 1
     or (length(src) - length(replace(src, '-- } 0287 lock recheck', ''))) / length('-- } 0287 lock recheck') <> 1
     or strpos(src, anchor || hunk) = 0
     or strpos(src, hunk2 || anchor2) = 0
     or strpos(src, lock_) = 0
     or strpos(src, anchor || hunk) > strpos(src, lock_)
     or strpos(src, hunk2 || anchor2) < strpos(src, lock_) then
    raise exception '0287 end state: advance_creative_job does not carry the Film Studio switch exactly once right after 0124''s gate, and once under the job lock right before the job is marked sent';
  end if;
end $patch$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. Grants (create or replace keeps the ACL; restated as 0124 left it)
-- ───────────────────────────────────────────────────────────────────────────

revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- End state
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  fn regprocedure := 'public.advance_creative_job(uuid, text, text, text, jsonb)'::regprocedure;
begin
  if has_function_privilege('anon', fn, 'EXECUTE') or has_function_privilege('authenticated', fn, 'EXECUTE')
     or not has_function_privilege('service_role', fn, 'EXECUTE') then
    raise exception '0287 end state: advance_creative_job is not the service role''s only';
  end if;
  if not exists (select 1 from pg_proc p where p.oid = fn and p.prosecdef and p.proconfig @> array['search_path=public, pg_temp']) then
    raise exception '0287 end state: advance_creative_job is not security definer with a pinned search_path';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true; applying the file again changes nothing):
--   select
--     (select strpos(prosrc, '0287 film studio switch at submit {') > strpos(prosrc, 'model_temporarily_off')
--         and strpos(prosrc, '0287 film studio switch at submit {')
--             < strpos(prosrc, 'select * into j from public.creative_jobs where id = p_job for update;')
--        from pg_proc where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as switch_gate_in,
--     (select strpos(prosrc, 'film_studio_on_for(g0.org_id)') > 0 and strpos(prosrc, 'g0.film_take_id is not null') > 0
--        from pg_proc where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as film_jobs_only,
--     (select strpos(prosrc, '0287 lock recheck {') > strpos(prosrc, 'select * into j from public.creative_jobs where id = p_job for update;')
--         and strpos(prosrc, '0287 lock recheck {') < strpos(prosrc, 'set submit_started_at = now()')
--        from pg_proc where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as asked_again_under_the_lock,
--     not has_function_privilege('authenticated', 'public.advance_creative_job(uuid,text,text,text,jsonb)', 'EXECUTE') as members_cannot_call,
--     has_function_privilege('service_role', 'public.advance_creative_job(uuid,text,text,text,jsonb)', 'EXECUTE') as worker_can_call;
--   -- Film jobs that are running and not sent, in organizations switched off now (each is refused at 'submitting'):
--   select j.id, j.org_id from public.creative_jobs j
--    where j.film_take_id is not null and j.status = 'running' and j.submit_started_at is null and j.provider_task_id is null
--      and not public.film_studio_on_for(j.org_id);
