-- 0280_failed_job_cap.sql — an organization whose own credit-paid creative jobs were refused 5 times in a rolling 24 hours (the
-- provider's safety filter, or an input picture too large to edit) starts no new one until enough of those leave the window.
-- Refused before anything is held, with the remedy.
--
-- EVIDENCE:
--   * Owner decision, 2026-11-14: at most 5 failed or refused creative jobs per organization per rolling 24 hours; after that, new
--     creative jobs are refused before any hold, with a clear remedy.
--   * A creative job that fails releases its whole hold (creative_end_locked, 0036: charged_credits = 0), so the customer pays
--     nothing for it. Some refusals come AFTER the vendor generated: Ideogram answers is_image_safe:false on a finished picture
--     (modules/capabilities/image.py -> E_POLICY, 'policy'). If the vendor bills those calls, an account can loop them and our spend
--     has no bound: nothing in create_creative_job (0231's body, live) counts refusals.
--
-- DIAGNOSIS: every credit-paid creative_jobs row is written by create_creative_job (the Studio, the public API's
--   api_creative_create, the MCP server and connected apps through it, region edit, and each workflow step through
--   workflow_advance_locked). A workflow run is confirmed and started by start_workflow_run before its steps create their jobs.
--   Those two are the doors. Film Studio's take jobs (payer 'film') are written by film_take_job (0198) under the film's own money
--   rules; they are not counted here and not gated by this file.
--
-- WHICH REFUSALS COUNT (creative_failed_job_codes(), a closed list; status = 'failed', payer = 'credits', finished_at in the last
--   24 hours), checked against what today's worker writes (modules/creative_worker.py, modules/capabilities/base.py):
--     policy               the vendor's safety filter refused the prompt or the result. Written ONLY from the vendor's own verdict,
--                          mapped per adapter (an error code, a task status, a finish reason, a documented phrase); the shared
--                          word rule (base.safety_refusal_text) is a conservative last resort. The PR lists the rule per vendor.
--     source_too_large     the input picture has more pixels than the region editor takes (region_edit.py, before any call)
--     a 'policy' region    a region edit (0126) makes one vendor call per region (up to five). EACH region the worker recorded in
--                          the job's result as code 'policy' (the vendor's safety filter refused that call) counts as one, in a
--                          region edit that failed or COMPLETED: the unit is a refused, possibly billed vendor call, which is
--                          what this file's evidence is about, so one applied region does not hide four refused ones, and five
--                          refused regions in one press reach the limit as five refused presses would. A region refused before any
--                          call (out of the picture, too small) carries another code and is not counted.
--   NOT counted, because the failure is not shown to be the customer's doing (a closed list is the safe direction: a code a later
--   worker adds is not counted until a migration names it):
--     bad_request          the vendor's 4xx answer to the request, but also OUR preflight (creative_adapters.py: a missing tier,
--                          size, resolution or audio choice, a problems() refusal, an unpriced length; creative_worker.py: a job
--                          with no usable quality tier) and, until this PR, our transport (classify_http's 400/408/410/425 for a
--                          download or a slow upload). FOLLOW-UP: give our own failures codes of their own, then count it again.
--     invalid_params       the region editor's "no usable regions", and our preflight's word for a setting the database priced
--                          but the adapter cannot send: the same mixture.
--     provider_error       what the worker writes for an exception that carries no code of its own (error_code_of's default) and for
--                          a vendor task FAILED without one: an unclassified failure, which includes our own adapter's bugs. Today's
--                          adapters name a vendor's failed task by its own code ('unavailable' when the vendor gives no reason).
--     source_unavailable   written for a deleted or replaced input, but equally for this worker not reaching the media library
--                          ("this worker cannot read the media library", an OSError reading the file, an ffmpeg cut that failed,
--                          "the end frame cannot be used on this deployment yet"): our outage as often as the customer's act,
--                          and always before any vendor call.
--     an outage or quota of a provider (unavailable, unreachable, network, rate_limited, quota, provider_quota, auth,
--     not_configured, plan_required), a stale registry or our adapter (not_found, bad_response, vendor_tool_unsupported,
--     adapter_missing), our own worker and its sweeps (worker_error, worker_lost, submit_interrupted, provider_timeout (our poll
--     deadline), output_lost, result_not_stored, library_unavailable, credits_unavailable, hold_below_quote, no_credit_hold,
--     hold_not_open, payer_not_supported, mode_not_supported, style_unavailable, capability_not_supported, region_editor_off), a model
--     switched off or past its shutdown (model_temporarily_off and the other not_on_sale words), the region editor's
--     no_region_applied and region_quote_mismatch, and every job that ended expired or cancelled rather than failed. A failover
--     (0075/0115's reroute_creative_job) moves a job without failing it, so a failover attempt is never a row of its own.
--
-- OWNER DECISIONS (recorded, not built; tests/security/test_sec_breach_0280_cap.py keeps an expected-failure test for each):
--   B2  Film Studio takes are not gated and not counted. A take the vendor's safety filter refuses is charged 0 to the customer
--       and the platform pays the vendor for it; a film's retries per take bound that loop, this cap does not.
--   D1  The cap is per organization: any spender (a viewer, an API key, a connected app) can pause every creative job of the
--       whole organization for 24 hours, and there is no reset by an administrator; only the window frees it.
--
-- CHANGE (additive; four function bodies replaced, one marked 0280 hunk each, nothing else in them changed):
--   creative_failed_job_codes()      the list above (immutable).
--   creative_failed_job_gate(org)    counts the org's counted refusals in the last 24 hours. At 5 or more it raises NS429
--     'failed_job_limit' with detail 'failed=<n> limit=5 retry_at=<YYYY-MM-DDTHH:MI:SSZ>': retry_at is the moment the count
--     drops below the limit, i.e. when the (n - 5 + 1)-th oldest counted refusal leaves the window (with exactly 5, the
--     oldest), rounded UP to the next whole second, so that a retry at retry_at is never refused again. The operator's credits-exempt organization (credits_exempt) is not counted. The limit is a NAMED CONSTANT in
--     this function (failed_job_limit = 5): no existing settings table covers creative jobs, so changing it is a migration,
--     reviewed like one.
--   index creative_jobs_failed_window_idx (org_id, status, finished_at): the count reads only that window.
--   create_creative_job (0231's body): the gate after the idempotent replay (a job already made is answered, never refused) and
--     BEFORE the expiry sweep, the routing, the price, the acknowledgement, the ceiling, the hold and the job row. Nothing is held.
--   start_workflow_run (0266's body): the same gate after the run's replay and before the run row; nothing is held.
--   workflow_advance_locked (0266's body): a step whose job is refused by the gate WAITS (like run_limit_reached: the window
--     moves on its own) under its own word 'failed_job_limit', not as "your plan's runs are busy" (CLAUDE.md rule 5).
--   api_creative_refusal (0192's body): NS429 failed_job_limit answers 429 failed_job_limit with the count, the limit and
--     retry_at, and the remedy (change the prompt or the input, try after the time, or contact support). The MCP server
--     answers through the API.
--
-- THE RACE BOUND. Creates for one organization queue on its credit account (credit_account_lock, taken before the gate), so
--   each counts every refusal committed before it. A job that is still running is not refused yet: when the 5th counted
--   refusal lands, the jobs accepted earlier and not finished can still be refused. So within any 24 hours the counted refusals are
--   at most 4 + A, where A is the number of the org's jobs that were accepted and unfinished when the last create was allowed;
--   jobs that hold credits are bounded by the plan's parallel-run limit (0034, NS429 run_limit_reached). No create is allowed
--   once 5 are recorded, however many race. tests/security/test_sec_failed_job_cap.py measures this.
--
-- REPLACES (md5 drift guard: the live body, or this file's own on a replay; whitespace runs folded with [[:space:]]+):
--   create_creative_job 88c83aa87050731c96ce8a0a5bb28b0a (0231), start_workflow_run a365c34a0808569b6326f850503b3c12 (0266),
--   workflow_advance_locked 4c76f2001e62087c25816efa1e4de222 (0266), api_creative_refusal 2553f7ab2715949762b6fc6fd7cf3300 (0192). 0266 (a start's country carried,
--   live) replaced the two workflow bodies after this file was first built on 0226's and 0231's; it is rebuilt on 0266's.
--   Signatures, SECURITY DEFINER (or not), the pinned search_path and the grants stay as they were (restated below).
-- NOT CHANGED: workflow_quote_steps (a quote holds nothing and is not refused; start is), quote_creative_job, creative_price,
--   every price, hold and ledger rule, every model's availability, the worker, Film Studio.
--
-- NO BACKSLASH in this file or its rollback: an apply tool can rewrite escape sequences. The md5 fold is written with
--   [[:space:]]+; api_creative_refusal's live body holds two backslashes (0062's NS402 and NS429 patterns), so it is written as an
--   EXECUTE whose backslashes are a token that replace() turns back into chr(92). Its source, and its md5, is 0192's plus the hunk.
--
-- REPLAY. This file replays onto itself (drift guards accept its own bodies; create index if not exists). The EARLIER files do
--   not all protect it: 0192's, 0231's and 0266's guards refuse this file's bodies (loud), but 0083, 0073 and 0036 have none, and
--   re-running one SILENTLY puts back an older body without the gate. Undo 0280 (its rollback) before re-running any of them, then
--   apply 0280 again, and run the Verify query below.
--
-- NUMBER. 0280, assigned by the coordinator; first written as 0175, then 0177, on bodies (0174's and 0083's) that are no longer the
--   live ones. Needs 0020, 0036, 0083, 0192, 0215, 0226, 0231, 0266.
--
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only):
--   select p.oid::regprocedure, md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc p
--    where p.oid in ('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)'::regprocedure,
--                    'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)'::regprocedure,
--                    'public.workflow_advance_locked(uuid, boolean)'::regprocedure,
--                    'public.api_creative_refusal(text, text, text)'::regprocedure);
--   expected BEFORE the four md5s under REPLACES; AFTER 4ec51098e77b61fdc03e3b027413eda2, fde4420b78c69b63cb147b3447da983d, 1f1d639454eb0b9b682d7fae3677e63d, bc90eed67f261e1ac33a1b00a212e8b1 (this file).
-- Undo: docs/sql/rollback_0280_failed_job_cap.sql (owner-applied). It puts the four earlier bodies back and drops the two new
--   functions and the index. No row is written by this file, so there is nothing else to undo.

-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

do $$
declare
  r record;
  h text;
begin
  if to_regprocedure('public.credits_exempt(uuid)') is null or to_regprocedure('public.credit_account_lock(uuid)') is null then
    raise exception '0280 needs the credits: apply 0020_credits.sql first';
  end if;
  if to_regprocedure('public.creative_refuse(text, text, text)') is null or to_regclass('public.creative_jobs') is null then
    raise exception '0280 needs the creative jobs: apply 0036_creative_jobs.sql first';
  end if;
  if to_regprocedure('public.is_org_spender(uuid, text)') is null then
    raise exception '0280 is built on 0226''s and 0231''s bodies: apply 0215, 0226 and 0231 first';
  end if;
  if to_regclass('public.creative_geo_carry') is null then
    raise exception '0280 is built on 0266''s start_workflow_run and workflow_advance_locked: apply 0266_geo_claim_carry.sql first';
  end if;
  -- The four bodies this file replaces: the live one it was built on, or this file's own (a replay).
  for r in select * from (values
      ('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)', '88c83aa87050731c96ce8a0a5bb28b0a', '4ec51098e77b61fdc03e3b027413eda2', '0231'),
      ('public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)', 'a365c34a0808569b6326f850503b3c12', 'fde4420b78c69b63cb147b3447da983d', '0266'),
      ('public.workflow_advance_locked(uuid, boolean)', '4c76f2001e62087c25816efa1e4de222', '1f1d639454eb0b9b682d7fae3677e63d', '0266'),
      ('public.api_creative_refusal(text, text, text)', '2553f7ab2715949762b6fc6fd7cf3300', 'bc90eed67f261e1ac33a1b00a212e8b1', '0192')) v(sig, was, now_, src) loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h is null or h <> all (array[r.was, r.now_]) then
      raise exception '0280 found % with a body that is neither %''s nor 0280''s (md5 %): read the live body first', r.sig, r.src, h;
    end if;
  end loop;
  -- The functions this file creates: absent, or this file's own bodies (a replay). An earlier draft of this file (numbered 0175 and
  -- 0177, never applied) counted two more codes; a body that is not this one is refused here rather than silently replaced.
  for r in select * from (values
      ('public.creative_failed_job_codes()', 'd677baf7f22b8d239252159aaf3e09ca'),
      ('public.creative_failed_job_gate(uuid)', '7c3d2a96ef9fdceea374acbc42a14a48')) v(sig, want) loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h is not null and h <> r.want then
      raise exception '0280 found % with a body that is not this file''s (md5 %): read the live body first', r.sig, h;
    end if;
  end loop;
  -- The index this file creates: absent, or this file's own columns.
  if to_regclass('public.creative_jobs_failed_window_idx') is not null
     and pg_get_indexdef(to_regclass('public.creative_jobs_failed_window_idx'))
         <> 'CREATE INDEX creative_jobs_failed_window_idx ON public.creative_jobs USING btree (org_id, status, finished_at)' then
    raise exception '0280 found an index creative_jobs_failed_window_idx that is not this file''s: read it first';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. Which refusals count, and the gate
-- ───────────────────────────────────────────────────────────────────────────

-- The window's count reads (org_id, status = 'failed', finished_at > now() - 24 h) and nothing else.
create index if not exists creative_jobs_failed_window_idx on public.creative_jobs (org_id, status, finished_at);

-- The customer's request refused: see WHICH REFUSALS COUNT in the header. A closed list, so a code a later worker writes is not held
-- against a customer until a migration names it here.
create or replace function public.creative_failed_job_codes() returns text[]
  language sql immutable set search_path = public, pg_temp as $$
  select array['policy', 'source_too_large']::text[]
$$;

-- Raises NS429 'failed_job_limit' when p_org has failed_job_limit or more counted refusals in the last 24 hours. Called by
-- create_creative_job and start_workflow_run under the org's credit account lock, before anything is held.
create or replace function public.creative_failed_job_gate(p_org uuid) returns void
  language plpgsql stable set search_path = public, pg_temp as $$
declare
  -- The owner's number (2026-11-14). A named constant, not a setting: no settings table covers creative jobs, and a change is a
  -- migration, reviewed like one.
  failed_job_limit constant integer := 5;
  n     integer;
  frees timestamptz;
begin
  -- The operator's organization is paid by the platform and only a platform admin spends there (create_creative_job).
  if p_org is null or public.credits_exempt(p_org) then
    return;
  end if;
  -- Only the jobs create_creative_job wrote (payer 'credits'): a Film Studio take's job (payer 'film', written by film_take_job,
  -- 0198) is the film's, paid and retried under the film's own rules, and is neither counted here nor gated by this.
  -- The unit counted is ONE REFUSED VENDOR CALL, since that is what 0280's evidence bills: an ordinary job is one call, so a failed
  -- job with a counted code is one unit; a region edit (0126) makes one call per region, so each region the worker recorded as the
  -- vendor's 'policy' refusal is one unit, in a region edit that failed OR completed (one applied region does not hide four refused
  -- ones). A region refused before any call carries another code and is not counted. A region job's own code is never also
  -- counted: its refusals are its regions.
  select count(*) into n
    from public.creative_jobs j
    left join lateral jsonb_array_elements(case when jsonb_typeof(j.result -> 'regions') = 'array' then j.result -> 'regions'
                                                end) r on true
   where j.org_id = p_org and j.status in ('failed', 'completed') and j.finished_at > now() - interval '24 hours'
     and j.payer = 'credits'
     and case when jsonb_typeof(j.result -> 'regions') = 'array' then r ->> 'code' = 'policy'
              else j.status = 'failed' and j.error_code = any (public.creative_failed_job_codes()) end;
  if n < failed_job_limit then
    return;
  end if;
  -- When the count drops below the limit: the (n - limit + 1)-th oldest counted unit leaves the window then (a region job's units
  -- share its finished_at).
  select j.finished_at + interval '24 hours' into frees
    from public.creative_jobs j
    left join lateral jsonb_array_elements(case when jsonb_typeof(j.result -> 'regions') = 'array' then j.result -> 'regions'
                                                end) r on true
   where j.org_id = p_org and j.status in ('failed', 'completed') and j.finished_at > now() - interval '24 hours'
     and j.payer = 'credits'
     and case when jsonb_typeof(j.result -> 'regions') = 'array' then r ->> 'code' = 'policy'
              else j.status = 'failed' and j.error_code = any (public.creative_failed_job_codes()) end
   order by j.finished_at, j.id
  offset n - failed_job_limit
   limit 1;
  -- Rounded UP to the whole second the detail names: truncated, it would name a moment just before the refusal leaves the window,
  -- and a client that retries at retry_at would be refused again.
  frees := date_trunc('second', frees) + case when frees > date_trunc('second', frees) then interval '1 second' else interval '0' end;
  perform public.creative_refuse('failed_job_limit',
    format('failed=%s limit=%s retry_at=%s', n, failed_job_limit,
           to_char(frees at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), 'NS429');
end
$$;

revoke all on function public.creative_failed_job_codes() from public, anon, authenticated, service_role;
revoke all on function public.creative_failed_job_gate(uuid) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The job start path: 0231's create_creative_job, one marked hunk
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.create_creative_job(
  p_org uuid,
  p_capability text,
  p_model text,
  p_params jsonb default '{}'::jsonb,
  p_mode text default 'exact',
  p_idempotency_key text default null,
  p_max_credits numeric default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  uid   uuid := auth.uid();
  md    text := lower(btrim(coalesce(p_mode, 'exact')));
  idem  text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  hash_ text;
  prior public.creative_jobs;
  q     jsonb;
  price numeric;
  jid   uuid := gen_random_uuid();
  ref   text;
  res   jsonb;
  j     public.creative_jobs;
  jparams jsonb;
  -- 0075: the router's pick and the surface it was made for.
  surf  text;
  rt    jsonb;
  -- 0174: the first input this person has not acknowledged, for a model that requires an acknowledgement.
  ack   jsonb;
begin
  if uid is null or not public.is_org_member(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The exempt organization's generations are paid by the platform itself,
  -- and every account that existed before 0018 is a member of it: only a
  -- platform owner/admin may spend there (reserve_credits asks for its admins
  -- too, before answering exempt).
  if public.credits_exempt(p_org) and not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501',
      detail = 'generations in the operator''s organization are started by a platform admin';
  end if;
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. Asked of the session's person, an API key's or a connected app's (api_act_as) and a workflow's confirmer
  -- (workflow_advance_locked acts as them), before the account is locked, a replay answered or anything priced or held.
  if not public.is_org_spender(p_org, 'viewer') then
    perform public.creative_refuse('not_a_member', 'you are not a member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if md not in ('exact', 'auto', 'cheap', 'fast', 'quality') then
    perform public.creative_refuse('invalid_params', 'mode must be exact, auto, cheap, fast or quality');
  end if;
  -- Router modes need route_model() and failover, which are not built yet: a
  -- job only ever runs the model the person picked.
  -- 0075: they are built (route_model): this refusal now stands only for a
  -- database without the router.
  if md <> 'exact' and to_regprocedure('public.route_model(text, jsonb, text, uuid, text)') is null then
    perform public.creative_refuse('mode_not_supported',
      'only exact mode (the model you picked) is available on this deployment');
  end if;
  if idem is not null and idem !~ '^[A-Za-z0-9_:.-]{1,255}$' then
    perform public.creative_refuse('invalid_idempotency_key',
      'idempotency key: 1-255 characters of A-Z a-z 0-9 _ : . -');
  end if;
  -- 0231 (Breach 0231-R4-1): keys beginning wf: are a workflow run's own steps ('wf:<run>:<step>', made by workflow_advance_locked).
  -- A key is unique per organization, and run ids are readable by every member, so a member who took a later step's key first made
  -- that step fail (idempotency_conflict) and stopped the run around cancel_workflow_run's rule. Only the exact key the advance is
  -- making now, which it names in a transaction-local setting right before this call, may begin with wf:. No exposed function sets a
  -- setting a caller names, and the API and connected apps make their own keys (api-..., oa-...). Before anything is locked.
  if idem like 'wf:%' and idem is distinct from nullif(current_setting('nightshift.workflow_step_key', true), '') then
    perform public.creative_refuse('invalid_idempotency_key',
      'keys beginning wf: belong to a workflow run''s own steps: choose a key that does not begin with wf:');
  end if;

  -- The org's credit account, locked for the rest of this transaction: every
  -- create (and reserve_credits itself) for this org queues behind it, so two
  -- concurrent creates cannot both spend the same available credits, and a
  -- replay of the same idempotency key finds the first one's committed row.
  perform public.credit_account_lock(p_org);

  hash_ := md5(jsonb_build_object('capability', lower(btrim(coalesce(p_capability, ''))),
                                  'model', lower(btrim(coalesce(p_model, ''))),
                                  'mode', md, 'params', coalesce(p_params, 'null'::jsonb))::text);
  if idem is not null then
    select * into prior from public.creative_jobs
     where org_id = p_org and idempotency_key = idem;
    if found then
      if prior.request_hash is distinct from hash_ then
        perform public.creative_refuse('idempotency_conflict',
          'this idempotency key was used for a different request', 'NS409');
      end if;
      return jsonb_build_object('job', public.creative_job_json(prior), 'replay', true);
    end if;
  end if;

  -- 0280: an organization with 5 counted refusals of its own credit-paid jobs in the last 24 hours (creative_failed_job_gate)
  -- starts no new one. Here: after the replay (a job already made is answered, never refused), under the account lock (concurrent
  -- creates queue behind it and each counts what the one before it committed), and before the price, the ceiling, the hold and
  -- the job row: nothing is held. The operator's credits-exempt organization is not counted.
  perform public.creative_failed_job_gate(p_org);

  -- Holds of this org's jobs that nobody will run give their credits back
  -- before this one is checked against the balance.
  perform public.creative_expire_locked(p_org);

  -- 0075: a routed job (auto / cheap / fast / quality) runs the model its quote
  -- named, at the price it showed, and nothing else. Both come back with the
  -- press; the router is asked again here, under the account lock, and a
  -- different pick (a price, a probe or a plan changed since the quote) is
  -- refused for a new quote, never run in its place. The surface is the web
  -- unless api_creative_create said otherwise for this transaction (it can
  -- only narrow the list: the API sells a subset of the web's models).
  if md <> 'exact' then
    if nullif(btrim(coalesce(p_model, '')), '') is null or p_max_credits is null then
      perform public.creative_refuse('invalid_params',
        'a routed job names the model and the price its quote showed: quote first, then confirm both');
    end if;
    surf := coalesce(nullif(current_setting('nightshift.creative_surface', true), ''), 'web');
    if surf not in ('web', 'api', 'mcp') then
      surf := 'web';
    end if;
    rt := public.route_model(p_capability, p_params, md, p_org, surf);
    if (rt ->> 'model') is distinct from lower(btrim(p_model)) then
      perform public.creative_refuse('route_changed',
        'the automatic choice changed since the quote; quote again and confirm the new choice', 'NS409');
    end if;
  end if;

  q := public.creative_price(p_org, p_capability, p_model, p_params);
  price := (q ->> 'credits')::numeric;
  -- 0192: after the price and before 0174's acknowledgement, the ceiling, the hold and the job row: a person who said they are
  -- under 18 is refused every model (adult_only_service), and a requires_adult model is refused to a person without an adult
  -- attestation (adult_attestation_required). The person is auth.uid(): the session, or the key's / grant's person for the API
  -- and MCP (api_act_as). A replay of a job already created was answered above; a routed pick was made without such a model.
  perform public.adult_attestation_gate(uid, q ->> 'model');
  -- 0174: a model whose provider (or the law) makes the person confirm their rights to an input refuses here: after the
  -- price (a model refused anyway never asks) and before the ceiling, the hold and the job row, unless THIS person
  -- acknowledged THIS input in THIS organization at the CURRENT text version (rights_acknowledgement_missing). A replay of
  -- a job already created was answered above.
  ack := public.rights_acknowledgement_missing(p_org, uid, q ->> 'model', p_params);
  if ack is not null then
    perform public.creative_refuse('acknowledgement_required',
      format('kind=%s version=%s subject=%s', ack ->> 'kind', coalesce(ack ->> 'text_version', 'none'), ack ->> 'subject'));
  end if;
  if p_max_credits is not null and price > p_max_credits then
    perform public.creative_refuse('price_changed',
      format('price=%s confirmed=%s', price, p_max_credits), 'NS409');
  end if;

  -- The tier the quote priced is the tier the job carries (0060): stored in
  -- the job's params so the worker sends EXACTLY it and never a default of its
  -- own. Absent from the request = the quote's default, written down here.
  jparams := p_params;
  if q ? 'quality' then
    jparams := coalesce(p_params, '{}'::jsonb) || jsonb_build_object('quality', q ->> 'quality');
  end if;
  -- Likewise the resolution and soundtrack of a video (0070): written down as
  -- priced, so the worker sends exactly them and never a default of its own.
  if q ? 'resolution' then
    jparams := coalesce(jparams, '{}'::jsonb) || jsonb_build_object('resolution', q ->> 'resolution');
  end if;
  if q ? 'audio' then
    jparams := coalesce(jparams, '{}'::jsonb) || jsonb_build_object('audio', (q ->> 'audio')::boolean);
  end if;

  ref := 'cj:' || jid::text;
  if price > 0 then
    -- NS402 'insufficient credits' (available=… needed=…) comes from here.
    res := public.creative_platform_reserve(p_org, ref, price);
    if coalesce((res ->> 'exempt')::boolean, false) then
      ref := null;
    end if;
  else
    ref := null;
  end if;

  insert into public.creative_jobs
    (id, org_id, kind, capability, mode, requested_model, routed_model, params, status,
     payer, credit_ref, credit_unit, quantity, quoted_credits, idempotency_key, request_hash,
     requested_by, expires_at)
  values
    (jid, p_org, 'generate', q ->> 'capability', md, q ->> 'model', q ->> 'model',
     jparams, 'queued', 'credits', ref, q ->> 'unit', (q ->> 'quantity')::numeric, price,
     idem, hash_, uid, now() + interval '2 hours')
  returning * into j;
  -- 0075: what the router decided, written by this function only. The
  -- hold is the pick's price, like exact (BR-L-020): max_credits only
  -- refused a higher one. Members read the reason; the candidates are
  -- the platform's (creative_job_routes, BR-L-022).
  if md <> 'exact' then
    update public.creative_jobs
       set routed_credits = price,
           routing = jsonb_build_object('reason', rt ->> 'reason', 'surface', surf)
     where id = jid
    returning * into j;
    insert into public.creative_job_routes (job_id, quality_tier, candidates, tried)
    values (jid, coalesce((rt ->> 'quality_tier')::numeric, 0), coalesce(rt -> 'candidates', '[]'::jsonb),
            jsonb_build_array(rt ->> 'model'));
    perform public.creative_job_log(jid, p_org, 'routed', 'queued',
      jsonb_build_object('mode', md, 'model', rt ->> 'model', 'reason', rt ->> 'reason',
                         'credits', price));
  end if;
  perform public.creative_job_log(jid, p_org, 'created', 'queued',
    jsonb_build_object('quoted_credits', price, 'held', ref is not null));

  return jsonb_build_object('job', public.creative_job_json(j), 'replay', false);
end
$$;
revoke all on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) from public, anon, authenticated, service_role;
grant execute on function public.create_creative_job(uuid, text, text, jsonb, text, text, numeric) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. Workflows: 0266's start_workflow_run, one marked hunk
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.start_workflow_run(
  p_run uuid,
  p_workflow uuid,
  p_version integer,
  p_inputs jsonb default '{}'::jsonb,
  p_max_credits numeric default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  uid     uuid := auth.uid();
  w       public.workflows;
  prior   public.workflow_runs;
  vals    jsonb;
  hash_   text;
  q       jsonb;
  total   numeric;
  acc     public.credit_accounts;
  st      record;
  -- 0266: the starter's country, read once from this request's signed claim, and a step's country refusal.
  geo_c   text;
  geo_bad jsonb;
begin
  if uid is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_run is null then
    perform public.creative_refuse('invalid_params', 'a run id is required');
  end if;
  select * into w from public.workflows where id = p_workflow;
  if not found or w.archived_at is not null or not public.is_org_member(w.org_id) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not public.is_org_member(w.org_id, 'editor') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The operator's organization is paid by the platform: only a platform admin
  -- spends there (create_creative_job asks the same of every step).
  if public.credits_exempt(w.org_id) and not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501',
      detail = 'runs in the operator''s organization are started by a platform admin';
  end if;
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. Before the account is locked, a replay answered or a run written.
  if not public.is_org_spender(w.org_id, 'editor') then
    perform public.creative_refuse('not_a_member', 'you are not an owner, admin or editor member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if p_max_credits is null or p_max_credits < 0 then
    perform public.creative_refuse('confirm_price', 'the confirmed total is required');
  end if;

  -- The account first: every create (and reserve) for this organization queues
  -- behind it, so a replay of the same run finds the first one's committed rows.
  perform public.credit_account_lock(w.org_id);

  hash_ := md5(jsonb_build_object('workflow', p_workflow, 'inputs', coalesce(p_inputs, '{}'::jsonb),
                                  'max', round(p_max_credits, 2)::text)::text);
  select * into prior from public.workflow_runs where id = p_run;
  if found then
    -- The same id under another organization, another workflow, other inputs or
    -- another confirmed total is a different request: refused without saying
    -- anything about what it collided with.
    if prior.org_id <> w.org_id or prior.request_hash is distinct from hash_ then
      perform public.creative_refuse('idempotency_conflict',
        'this run id was used for a different request', 'NS409');
    end if;
    perform public.workflow_advance_locked(prior.id);
    return public.workflow_run_json(prior.id) || jsonb_build_object('replay', true);
  end if;

  -- 0280: the same gate as create_creative_job, before the run row and before anything is held. A replay of a run already
  -- started was answered above.
  perform public.creative_failed_job_gate(w.org_id);

  if p_version is distinct from w.version then
    perform public.creative_refuse('workflow_changed',
      format('the workflow is now version %s, not %s', w.version, p_version), 'NS409');
  end if;

  vals := public.workflow_bind_inputs(w, p_inputs);
  q := public.workflow_quote_steps(w, vals);
  -- 0192: every step's adult problem before step 1 is held (rule 6, as film_adult_refusals for a film): a person who said they are
  -- under 18 starts nothing (adult_only_service); a step whose model's vendor terms are 18+ needs an adult answer
  -- (adult_attestation_required, the model named). The later steps ask again when they are made, as the confirmer.
  for st in select v, ord from jsonb_array_elements(w.steps) with ordinality as t(v, ord) loop
    perform public.adult_attestation_gate(uid, st.v ->> 'model');
  end loop;
  -- 0266: a later step is made at an advance, often from no visitor's request (the worker's poll, another member's page), where the
  -- country gate has no claim of the starter's to read. The country is read HERE, in the starter's own request, from the claim our
  -- web server signed for this person (geo_claim_country; never a parameter or an input), and every step's model is asked the
  -- gate's own question (creative_geo_refusal) before the account is read or anything held: a run the gate would refuse at a later
  -- step is refused now, by name.
  geo_c := public.geo_claim_country();
  for st in select v, ord from jsonb_array_elements(w.steps) with ordinality as t(v, ord) loop
    geo_bad := public.creative_geo_refusal(st.v ->> 'model', geo_c);
    if geo_bad is not null then
      perform public.creative_refuse(geo_bad ->> 'reason', format('step %s: %s', st.ord, geo_bad ->> 'detail'));
    end if;
  end loop;
  -- 0174: named, before the generic 'unpriced': which steps need the Studio's acknowledgement (workflow_quote_steps).
  if exists (select 1 from jsonb_array_elements(q -> 'steps') e where e.value ->> 'reason' = 'acknowledgement_required') then
    perform public.creative_refuse('acknowledgement_required',
      format('step(s) %s use a model that asks you to confirm your rights to its input; make them in the Studio',
             (select string_agg(((e.value ->> 'step_index')::integer + 1)::text, ', ') from jsonb_array_elements(q -> 'steps') e
               where e.value ->> 'reason' = 'acknowledgement_required')));
  end if;
  if not (q ->> 'priced')::boolean then
    perform public.creative_refuse('unpriced',
      format('step(s) %s cannot be priced, so the workflow has no price',
             (select string_agg((u.x::integer + 1)::text, ', ') from jsonb_array_elements_text(q -> 'unpriced_steps') u(x))));
  end if;
  total := (q ->> 'total')::numeric;
  if round(p_max_credits, 2) <> round(total, 2) then
    perform public.creative_refuse('price_changed',
      format('price=%s confirmed=%s', total, round(p_max_credits, 2)), 'NS409');
  end if;
  if not public.credits_exempt(w.org_id) then
    select * into acc from public.credit_accounts where org_id = w.org_id;
    if coalesce(acc.balance - acc.reserved, 0) < total then
      perform public.creative_refuse('insufficient_credits',
        format('available=%s needed=%s', coalesce(acc.balance - acc.reserved, 0), total), 'NS402');
    end if;
  end if;

  insert into public.workflow_runs
    (id, org_id, workflow_id, workflow_name, workflow_version, inputs, max_credits, request_hash, started_by)
  values
    (p_run, w.org_id, w.id, w.name, w.version, vals, round(total, 2), hash_, uid);
  -- 0266: the country this run's steps carry to the gate, until the run's own deadline (created_at + 24 hours, the bound
  -- workflow_advance_locked ends a run at: confirmation_expired). Written once, for a new run; never updated, never read for another run.
  if geo_c is not null then
    insert into public.creative_geo_carry (workflow_run_id, country, recorded_by) values (p_run, geo_c, uid);
  end if;
  for st in select v, ord from jsonb_array_elements(w.steps) with ordinality as t(v, ord) loop
    insert into public.workflow_run_steps (run_id, step_index, org_id, capability, model, params, quoted_credits)
    values (p_run, st.ord - 1, w.org_id, st.v ->> 'capability', st.v ->> 'model',
            public.workflow_fill_params(st.v -> 'params', vals),
            (q -> 'steps' -> (st.ord - 1)::integer ->> 'credits')::numeric);
  end loop;

  perform public.workflow_advance_locked(p_run, true);
  return public.workflow_run_json(p_run) || jsonb_build_object('replay', false);
end
$$;
revoke all on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) from public, anon, authenticated, service_role;
grant execute on function public.start_workflow_run(uuid, uuid, integer, jsonb, numeric) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. A waiting workflow step: 0266's workflow_advance_locked, one marked hunk
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.workflow_advance_locked(p_run uuid, p_strict boolean default false)
  returns void
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  r        public.workflow_runs;
  s        public.workflow_run_steps;
  j        public.creative_jobs;
  out_     jsonb;
  params   jsonb;
  pr       record;
  src_job  public.creative_jobs;
  asset    uuid;
  committed numeric;
  why_code text;
  why      text;
  detail   text;
  guard    integer := 0;
  -- BR-L-011: the step could not start for a reason that passes; it waits.
  wait_    boolean := false;
  -- 0192: the session's claims while a later step is made as the member who confirmed the run (see below).
  saved_c  text;  -- 0192
  saved_s  text;  -- 0192
  saved_e  text;  -- 0192
begin
  select * into r from public.workflow_runs where id = p_run for update;
  if not found then
    return;
  end if;
  loop
    guard := guard + 1;
    exit when guard > 8;
    exit when r.status <> 'running';

    select * into s from public.workflow_run_steps
     where run_id = r.id and status in ('pending', 'running')
     order by step_index limit 1;

    if not found then
      -- Every step is settled and none failed (a failure ends the run below).
      update public.workflow_runs
         set status = 'completed', finished_at = now(), updated_at = now(),
             charged_credits = (select coalesce(sum(charged_credits), 0) from public.workflow_run_steps where run_id = r.id)
       where id = r.id returning * into r;
      exit;
    end if;

    if s.status = 'running' then
      select * into j from public.creative_jobs where id = s.job_id;
      if j.status = 'completed' then
        update public.workflow_run_steps
           set status = 'completed', charged_credits = coalesce(j.charged_credits, 0),
               finished_at = coalesce(j.finished_at, now())
         where run_id = s.run_id and step_index = s.step_index;
        update public.workflow_runs
           set updated_at = now(),
               charged_credits = (select coalesce(sum(charged_credits), 0) from public.workflow_run_steps where run_id = r.id)
         where id = r.id returning * into r;
        continue;
      elsif j.status in ('failed', 'cancelled', 'expired') then
        update public.workflow_run_steps
           set status = case when j.status = 'cancelled' then 'cancelled' else 'failed' end,
               charged_credits = 0, error_code = coalesce(j.error_code, j.status), error = left(j.error, 2000),
               finished_at = coalesce(j.finished_at, now())
         where run_id = s.run_id and step_index = s.step_index;
        -- Later steps were never created, so they never held anything.
        update public.workflow_run_steps set status = 'skipped'
         where run_id = r.id and status = 'pending';
        update public.workflow_runs
           set status = case when r.cancel_requested_at is not null then 'cancelled' else 'failed' end,
               error_code = case when r.cancel_requested_at is not null then 'cancelled' else 'step_failed' end,
               error = format('step %s did not finish (%s); later steps were not started and nothing was held for them',
                              s.step_index + 1, coalesce(j.error_code, j.status)),
               finished_at = now(), updated_at = now(),
               charged_credits = (select coalesce(sum(charged_credits), 0) from public.workflow_run_steps where run_id = r.id)
         where id = r.id returning * into r;
        exit;
      else
        exit; -- the job is still being made
      end if;
    end if;

    -- s is the next step to start; every step before it has completed.
    if r.cancel_requested_at is not null then
      update public.workflow_run_steps set status = 'skipped' where run_id = r.id and status = 'pending';
      update public.workflow_runs
         set status = 'cancelled', error_code = 'cancelled', finished_at = now(), updated_at = now(),
             charged_credits = (select coalesce(sum(charged_credits), 0) from public.workflow_run_steps where run_id = r.id)
       where id = r.id returning * into r;
      exit;
    end if;

    why_code := null;
    wait_ := false;
    if r.created_at < now() - interval '24 hours' then
      why_code := 'confirmation_expired';
      why := 'the price was confirmed more than 24 hours ago; run the workflow again to confirm it afresh';
    end if;

    -- BR-L-006: a later step spends on the confirmation of the member who
    -- pressed Run now, whoever's page carries the run on. Once that member may
    -- no longer run things in the run's organization, nothing more starts.
    if why_code is null and s.step_index > 0
       and not public.workflow_confirmer_may_spend(r.started_by, r.org_id) then
      why_code := 'confirmation_revoked';
      why := 'the member who confirmed this run may no longer run workflows in this organization';
    end if;

    if why_code is null then
      -- Fill in the file an earlier step made.
      params := s.params;
      for pr in select key, value from jsonb_each(s.params) loop
        if jsonb_typeof(pr.value) = 'object' and pr.value ? '$step' then
          asset := null;
          select cj.* into src_job
            from public.workflow_run_steps ss
            join public.creative_jobs cj on cj.id = ss.job_id
           where ss.run_id = r.id and ss.step_index = (pr.value ->> '$step')::integer
             and ss.status = 'completed' and cj.org_id = r.org_id;
          asset := case when found then src_job.result_asset_ids[1] end;
          if asset is null then
            why_code := 'missing_output';
            why := format('step %s made no file for this step to start from', (pr.value ->> '$step')::integer + 1);
          else
            params := params || jsonb_build_object(pr.key, asset::text);
          end if;
        end if;
      end loop;
    end if;

    if why_code is null then
      -- The steps together may not pass what was confirmed.
      select coalesce(sum(quoted_credits), 0) into committed
        from public.workflow_run_steps where run_id = r.id and status in ('running', 'completed');
      if committed + s.quoted_credits > r.max_credits then
        why_code := 'over_confirmed_total';
        why := 'starting this step would pass the total that was confirmed';
      end if;
    end if;

    if why_code is null then
      begin
        -- 0192: a step spends on the confirmation of the member who pressed Run now (BR-L-006), so it is made AS that member:
        -- create_creative_job's gates (the adult answer, membership, rights acknowledgements) read the confirmer, never whoever's
        -- page carries the run on. A minor viewer neither fails an adult's paid run nor, as an adult viewer, makes an adults-only
        -- step for a member without an answer (or a paid one for a member who answered "under 18" after Run now). Only this
        -- internal function acts as the confirmer, and only for a run of theirs; a direct create_creative_job is still the caller's.
        saved_c := current_setting('request.jwt.claims', true);
        saved_s := current_setting('request.jwt.claim.sub', true);
        saved_e := current_setting('request.jwt.claim.email', true);
        perform public.api_act_as(r.started_by);
        -- 0231 (Breach 0231-R4-1): create_creative_job takes a wf: key only when it is the one named here, for this call only (the
        -- block's rollback puts the setting back on a refusal, and it is cleared right after).
        perform set_config('nightshift.workflow_step_key', 'wf:' || r.id::text || ':' || s.step_index::text, true);
        -- 0266: and in a row only a definer can write (creative_geo_carry_marks, this transaction's id), the one mark the country
        -- gate accepts for carrying the run's recorded country to this step's job (a setting any connection can name is not one).
        insert into public.creative_geo_carry_marks (txid, workflow_run_id, step_index) values (txid_current(), r.id, s.step_index);
        out_ := public.create_creative_job(
          r.org_id, s.capability, s.model, params, 'exact',
          'wf:' || r.id::text || ':' || s.step_index::text, s.quoted_credits);
        perform set_config('nightshift.workflow_step_key', '', true);   -- 0231
        delete from public.creative_geo_carry_marks
         where txid = txid_current() and workflow_run_id = r.id and step_index = s.step_index;   -- 0266
        -- 0192: the session is the viewer's again (on a refusal the block's rollback puts the claims back by itself).
        perform set_config('request.jwt.claims', coalesce(saved_c, ''), true);
        perform set_config('request.jwt.claim.sub', coalesce(saved_s, ''), true);
        perform set_config('request.jwt.claim.email', coalesce(saved_e, ''), true);
        if out_ is null or (out_ -> 'job' ->> 'id') is null or (out_ -> 'job' ->> 'org_id')::uuid <> r.org_id then
          raise exception 'creative job not created' using errcode = 'NS400';
        end if;
        -- BR-L-005: a step flips to running in the same transaction that creates
        -- its job, so its own start is never a replay. A replay means a job was
        -- made beforehand under this step's key (keys and run ids are readable
        -- by members): it was not priced against this step's confirmed price and
        -- is never adopted.
        if coalesce((out_ ->> 'replay')::boolean, false) then
          raise exception 'idempotency_conflict' using errcode = 'NS409',
            detail = 'a job already holds this step''s idempotency key; it was not made by this run';
        end if;
        update public.workflow_run_steps
           set status = 'running', job_id = (out_ -> 'job' ->> 'id')::uuid, started_at = now()
         where run_id = s.run_id and step_index = s.step_index;
        -- BR-L-011: a step that waited starts with no stale reason on it.
        update public.workflow_run_steps set error_code = null, error = null
         where run_id = s.run_id and step_index = s.step_index and error_code is not null;
        update public.workflow_runs set updated_at = now() where id = r.id;
        continue;
      exception when others then
        get stacked diagnostics detail = pg_exception_detail;
        -- A transient failure (SQLSTATE class 40: deadlock victim, serialization
        -- failure) is not a refusal: raised, nothing is committed, and the step
        -- is still pending for the next poll. Never a failed, already-paid run.
        if sqlstate like '40%' then
          raise;
        end if;
        if p_strict and s.step_index = 0 then
          raise;
        end if;
        -- BR-L-011: the plan's parallel runs all in use (NS429, 0034's hold
        -- trigger) or a balance short for this step (NS402, reserve_credits)
        -- passes: another job finishes, credits are added. The job and its hold
        -- were rolled back with this block, so the step waits, holding nothing.
        wait_ := sqlstate in ('NS429', 'NS402');
        why_code := case
          when sqlstate = 'NS402' then 'insufficient_credits'
          -- 0280: the failed-job limit is NS429 too, and it passes too (the window moves); the step waits under its own word.
          when sqlstate = 'NS429' and sqlerrm = 'failed_job_limit' then 'failed_job_limit'
          when sqlstate = 'NS429' then 'run_limit_reached'
          when sqlstate = '42501' then 'forbidden'
          when sqlstate in ('NS400', 'NS409') and sqlerrm ~ '^[a-z0-9_]{1,64}$' then sqlerrm
          else 'refused' end;
        why := left(coalesce(nullif(detail, ''), sqlerrm), 500);
      end;
    end if;

    -- BR-L-011: waiting, not failed. The step stays pending with the reason on
    -- record (written only when it changed, so a polling page does not rewrite
    -- it), later steps stay pending, and the run stays running. The next
    -- advance tries again; after 24 hours confirmation_expired (above) ends it.
    if wait_ then
      update public.workflow_run_steps set error_code = why_code, error = why
       where run_id = s.run_id and step_index = s.step_index and status = 'pending'
         and (error_code is distinct from why_code or error is distinct from why);
      exit;
    end if;

    -- This step could not start (or its input is missing): it fails, the run
    -- with it, and the steps after it are skipped without ever being created.
    update public.workflow_run_steps
       set status = 'failed', charged_credits = 0, error_code = why_code, error = why, finished_at = now()
     where run_id = s.run_id and step_index = s.step_index;
    update public.workflow_run_steps set status = 'skipped' where run_id = r.id and status = 'pending';
    update public.workflow_runs
       set status = 'failed', error_code = 'step_failed',
           error = format('step %s could not start (%s); later steps were not started and nothing was held for them',
                          s.step_index + 1, why_code),
           finished_at = now(), updated_at = now(),
           charged_credits = (select coalesce(sum(charged_credits), 0) from public.workflow_run_steps where run_id = r.id)
     where id = r.id returning * into r;
    exit;
  end loop;
  -- BR-L-011: a step that was waiting and is now skipped (Stop, or a step
  -- before it failed) never started; it keeps no waiting reason.
  update public.workflow_run_steps set error_code = null, error = null
   where run_id = r.id and status = 'skipped' and error_code is not null;
end
$$;
revoke all on function public.workflow_advance_locked(uuid, boolean) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. The public API's answer: 0192's api_creative_refusal, one marked hunk
-- ───────────────────────────────────────────────────────────────────────────

-- This body holds a backslash (0062's two NS402 / NS429 patterns, unchanged). A backslash can be rewritten on its way through an
-- apply tool, so this file holds none: the statement is run through EXECUTE, each backslash spelled <0280:backslash> and turned back into
-- chr(92). Its source is 0192's plus the marked hunk, which itself uses [[:space:]]+.
do $bsfn0280$
begin
  execute replace($fn0280$create or replace function public.api_creative_refusal(p_state text, p_msg text, p_detail text)
  returns jsonb
  language plpgsql immutable set search_path = public, pg_temp as $$
declare
  word text := btrim(coalesce(p_msg, ''));
  det  text := left(coalesce(p_detail, ''), 300);
  m    text[];
  extra jsonb := case when det <> '' and det <> word then jsonb_build_object('detail', det) else '{}'::jsonb end;
begin
  case p_state
    when '42501' then
      return public.api_err(403, 'forbidden', 'This key may not start generations in this organization.');
    when 'P0002' then
      return public.api_err(404, 'job_not_found', 'No generation with that id for this key.');
    when '22023' then
      return public.api_err(400, 'invalid_params', 'The request has a parameter this API does not accept.');
    when 'NS402' then
      m := regexp_match(coalesce(p_detail, ''), 'available=(-?[0-9.]+)<0280:backslash>s+needed=([0-9.]+)');
      return public.api_err(402, 'insufficient_credits',
        'The organization does not have enough credits for this generation. Nothing was held.',
        case when m is null then '{}'::jsonb
             else jsonb_build_object('available_credits', m[1]::numeric, 'needed_credits', m[2]::numeric) end);
    when 'NS429' then
      -- 0280: too many of the organization's generations were refused in 24 hours (the provider's safety filter, or an input
      -- picture too large to edit). The detail names the count, the limit and the moment the count drops below the limit (UTC);
      -- without it the answer says so and names no number.
      if word = 'failed_job_limit' then
        m := regexp_match(coalesce(p_detail, ''),
          'failed=([0-9]+)[[:space:]]+limit=([0-9]+)[[:space:]]+retry_at=([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2}):([0-9]{2})Z');
        if m is null then
          return public.api_err(429, 'failed_job_limit',
            'Too many generations in this organization were refused in the last 24 hours (by the provider''s safety filter, or with an input file too large for the model), so new ones are paused for now. Nothing was held or charged. Change the prompt or the input file, or contact support.');
        end if;
        return public.api_err(429, 'failed_job_limit',
          format('%s generations in this organization were refused in the last 24 hours (the limit is %s), so new ones are paused. Nothing was held or charged. Try again after %s UTC; change the prompt or the input file (a refusal is usually the provider''s safety filter), or contact support.',
                 m[1], m[2],
                 -- The minute named is rounded UP: at a truncated hh:mm the window has not freed yet.
                 to_char(date_trunc('minute', (m[3] || 'T' || m[4] || ':' || m[5] || 'Z')::timestamptz + interval '59 seconds')
                           at time zone 'UTC', 'YYYY-MM-DD HH24:MI')),
          jsonb_build_object('failed_jobs', m[1]::int, 'limit', m[2]::int,
                             'retry_at', m[3] || 'T' || m[4] || ':' || m[5] || 'Z'));
      end if;
      m := regexp_match(coalesce(p_detail, ''), 'active=([0-9]+)<0280:backslash>s+limit=([0-9]+)');
      return public.api_err(429, 'run_limit_reached',
        'All of the plan''s parallel runs are in use. Wait for one to finish.',
        jsonb_build_object('retry_after', 60) || case when m is null then '{}'::jsonb
             else jsonb_build_object('active', m[1]::int, 'limit', m[2]::int) end);
    when 'NS409' then
      if word = 'price_changed' then
        return public.api_err(409, 'price_changed',
          'The price is now above max_credits. Quote again and confirm the new price.', extra);
      elsif word = 'idempotency_conflict' then
        return public.api_err(422, 'idempotency_key_reused',
          'This Idempotency-Key was already used for a different generation.');
      -- 0075: the router's pick changed since the quote.
      elsif word = 'route_changed' then
        return public.api_err(409, 'route_changed',
          'The automatic choice changed since the quote. Quote again and confirm the new choice.', extra);
      end if;
    when 'NS400' then
      return case word
        when 'registry_missing' then public.api_err(503, 'registry_missing', 'The model registry is not set up on this deployment.')
        when 'model_not_sellable' then public.api_err(422, 'model_not_sellable', 'That model is not available for this capability through the API.', extra)
        when 'entitlement_required' then public.api_err(403, 'entitlement_required', 'The organization''s plan does not include this model.', extra)
        when 'unpriced' then public.api_err(422, 'unpriced', 'That model has no price yet, so it cannot be sold.')
        when 'capability_not_supported' then public.api_err(422, 'capability_not_supported', 'That capability cannot be generated on this deployment.', extra)
        when 'source_unavailable' then public.api_err(422, 'source_unavailable', 'A media-library file in the request is not available to this organization.', extra)
        -- 0174: the model needs the person to confirm their rights to an input file; the API has no call for that.
        when 'acknowledgement_required' then public.api_err(428, 'acknowledgement_required', 'This model needs a person to confirm, in the Studio, their rights to the input file (for example the consent of every person shown). Confirm it there, then retry. Nothing was held or charged.', extra)
        -- 0192: the model's vendor's terms are 18+ and the key's person has not confirmed their age (in the app; the API has no call
        -- for it), or that person said they are under 18 (nothing is sold to them).
        when 'adult_attestation_required' then public.api_err(428, 'adult_attestation_required', 'This model is for adults only: its provider''s terms require users to be 18 or older. Confirm you are 18 or older in the app, then retry. Nothing was held or charged.', extra)
        when 'adult_only_service' then public.api_err(403, 'adult_only_service', 'Nightshift is for adults (18 or older). Nothing was held or charged.')
        when 'style_unavailable' then public.api_err(422, 'style_unavailable', 'The style kit in the request is not available to this organization.')
        when 'mode_not_supported' then public.api_err(422, 'mode_not_supported', 'Only mode "exact" (the model you named) is available.')
        -- 0075: no available, priced model of this plan takes these settings.
        when 'no_model_available' then public.api_err(422, 'no_model_available', 'No available, priced model can make this with these settings.', extra)
        -- 0124: the owner switched this model off for now. Nothing was held or charged; the caller chooses another or waits.
        when 'model_temporarily_off' then public.api_err(503, 'model_temporarily_off', 'That model is temporarily unavailable. Nothing was held or charged. Choose another model, or try again later.', extra)
        when 'invalid_idempotency_key' then public.api_err(400, 'invalid_idempotency_key', 'Idempotency-Key: 1-255 characters of A-Z a-z 0-9 _ : . -')
        else public.api_err(400, 'invalid_params', 'The request has a parameter this API does not accept.', extra)
      end;
    else
      null;
  end case;
  return public.api_err(500, 'internal_error',
    'The request failed inside the database. Nothing was created or charged; retry with backoff.');
end
$$$fn0280$, '<0280:backslash>', chr(92));
end $bsfn0280$;
revoke all on function public.api_creative_refusal(text, text, text) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. End state (refuses the whole transaction if any of it is not so)
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r record;
begin
  for r in select * from (values
      ('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)', '4ec51098e77b61fdc03e3b027413eda2'),
      ('public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)', 'fde4420b78c69b63cb147b3447da983d'),
      ('public.workflow_advance_locked(uuid, boolean)', '1f1d639454eb0b9b682d7fae3677e63d'),
      ('public.api_creative_refusal(text, text, text)', 'bc90eed67f261e1ac33a1b00a212e8b1'),
      ('public.creative_failed_job_codes()', 'd677baf7f22b8d239252159aaf3e09ca'),
      ('public.creative_failed_job_gate(uuid)', '7c3d2a96ef9fdceea374acbc42a14a48')) v(sig, want) loop
    if (select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc p where p.oid = to_regprocedure(r.sig)) is distinct from r.want then
      raise exception '0280 end state: % is not 0280''s body', r.sig;
    end if;
  end loop;
  -- The two doors a member calls stay SECURITY DEFINER with the pinned search_path, executable by signed-in users only.
  for r in select * from (values
      ('public.create_creative_job(uuid, text, text, jsonb, text, text, numeric)', true),
      ('public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)', true),
      ('public.workflow_advance_locked(uuid, boolean)', false)) v(sig, member) loop
    if exists (select 1 from pg_proc p where p.oid = to_regprocedure(r.sig)
                and (not p.prosecdef or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)
                     or not exists (select 1 from unnest(p.proconfig) c where c = 'search_path=public, pg_temp')))
       or has_function_privilege('anon', r.sig, 'EXECUTE')
       or has_function_privilege('service_role', r.sig, 'EXECUTE')
       or has_function_privilege('authenticated', r.sig, 'EXECUTE') is distinct from r.member then
      raise exception '0280 end state: % is not a SECURITY DEFINER with the pinned search_path and the intended grants', r.sig;
    end if;
  end loop;
  -- Internal: no API role calls these; the gate is not a way to read another organization's failures.
  for r in select * from unnest(array['public.api_creative_refusal(text, text, text)', 'public.creative_failed_job_codes()',
                                      'public.creative_failed_job_gate(uuid)']) sig,
                         unnest(array['anon', 'authenticated', 'service_role']) role_ loop
    if has_function_privilege(r.role_, r.sig, 'EXECUTE') then
      raise exception '0280 end state: % may call %', r.role_, r.sig;
    end if;
  end loop;
  if pg_get_indexdef(to_regclass('public.creative_jobs_failed_window_idx'))
     is distinct from 'CREATE INDEX creative_jobs_failed_window_idx ON public.creative_jobs USING btree (org_id, status, finished_at)' then
    raise exception '0280 end state: the failed-window index is missing or not this file''s';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (run after applying, AND after any manual replay of 0083, 0192, 0226 or 0231; every column should read true). A false
-- gate column means an older file was re-run over this one and the cap is gone: apply 0280 again (see REPLAY above).
-- ───────────────────────────────────────────────────────────────────────────
-- select
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.create_creative_job(uuid,text,text,jsonb,text,text,numeric)'::regprocedure) = '4ec51098e77b61fdc03e3b027413eda2' as job_gate,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.start_workflow_run(uuid,uuid,integer,jsonb,numeric)'::regprocedure) = 'fde4420b78c69b63cb147b3447da983d'         as workflow_start_gate,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.workflow_advance_locked(uuid,boolean)'::regprocedure) = '1f1d639454eb0b9b682d7fae3677e63d'                        as workflow_wait_word,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.api_creative_refusal(text,text,text)'::regprocedure) = 'bc90eed67f261e1ac33a1b00a212e8b1'                         as api_answer,
--   public.creative_failed_job_codes() = array['policy','source_too_large']                                         as counted_codes,
--   to_regclass('public.creative_jobs_failed_window_idx') is not null                                                as window_index,
--   not has_function_privilege('authenticated', 'public.creative_failed_job_gate(uuid)', 'EXECUTE')
--     and not has_function_privilege('service_role', 'public.creative_failed_job_gate(uuid)', 'EXECUTE')             as gate_internal;
