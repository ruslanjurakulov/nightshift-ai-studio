-- 0273_vendor_balance_guard.sql — before a job reserves a person's credits for a model, the vendor account behind that model must not
-- be KNOWN to be empty or below the floor the platform set for it. Known-low or known-empty is refused before the hold, with a word
-- that names no money, and the operator is alerted. A balance that is stale or was never read is "unknown": the job goes on, is never
-- counted as verified, and the operator is alerted.
--
-- *** LIVE ON APPLY. *** From the moment this file commits, a Runway model is refused while Runway's newest balance measurement is
-- fresh and empty. Nothing else is refused: ElevenLabs' floor row is seeded DISABLED (BR-L-229, below), and every other vendor has no
-- balance API behind it (Google, OpenAI, Kling, MiniMax, ByteDance ...): their models are quoted exactly as before.
--
-- NUMBER. 0273, assigned by Atlas for stream S4. Needs 0225 (members read named creative_jobs columns), 0226 (start_workflow_run),
-- 0010 (alert_events), 0012 (provider_balances), 0035 (model_registry), 0036
-- (creative_jobs, creative_refuse, creative_end_locked), 0020 (credit_account_lock), 0124 (advance_creative_job's last gate,
-- model_switch_job_model, model_is_available), 0192 (api_creative_refusal) and 0228 (creative_price). Applies after 0265 and/or 0272
-- or without either (BR-L-221: the hunks are placed by anchor lines, not by a whole-body hash).
-- Rollback: docs/sql/rollback_0273_vendor_balance_guard.sql (owner-applied).
--
-- EVIDENCE (what exists before this file; read on main, ce9134a7).
--   * public.provider_balances (0012) is append-only snapshots (provider, metric, remaining, ..., source 'api' | 'manual', checked_at).
--     modules/provider_balance.py writes `api` rows every 6 hours (.github/workflows/provider_balances.yml), at the end of each daily
--     run and on a Billing refresh. A read that FAILED writes nothing, and parse_elevenlabs can write a row with no amount: an old
--     row, no row, or a row that measures nothing is all "unknown" can look like. Only elevenlabs (credits), runway (credits) and
--     leonardo (api_tokens; no registry model) are ever written.
--   * Nothing in the database read those rows before a hold. creative_price refused only the owner's switch (0124,
--     model_temporarily_off); a vendor account at zero was found out by the vendor's own refusal AFTER the person's credits were held
--     and the job had waited in the queue.
--
-- POLICY (the owner's, through Atlas).
--   provider_balance_state(provider) reads the provider's ENABLED floor rows (provider_balance_floors) and, for each metric, the newest
--   snapshot that is a MEASUREMENT (BR-L-219, BR-L-220): source 'api', an amount that is a finite number, and a finite time no later
--   than five minutes from now. A row that measures nothing (no amount, NaN, an infinite or a future time) is skipped, never "newest":
--   it can neither hide a fresh empty reading nor break the reader. max_age then applies to the measurement found. The states, worst
--   first when a provider has several metrics:
--     empty      fresh and remaining <= 0                                                   -> REFUSED before the hold
--     low        fresh and low_below is set and remaining < low_below                       -> REFUSED before the hold
--     unknown    no measurement, or the newest one older than max_age                       -> PROCEEDS, recorded 'unknown', alerted
--     ok         fresh and none of the above                                                -> proceeds, recorded 'ok'
--     unchecked  the provider has no enabled floor row (no balance API: the guard does not
--                apply)                                                                     -> proceeds, recorded 'unchecked'
--   Why unknown proceeds: the 6-hourly read fails now and then (a vendor's API hiccups, a key is rotated). Refusing on unknown would
--   stop every vendor with a floor each time, which the person would read as an outage that is not one. Why it is never "enough": the
--   job carries vendor_balance_state = 'unknown', so the record says it was not verified (rule 5), and the operator is told.
--   Manual rows (source 'manual') are ignored on purpose: a number the owner typed is not the provider's word (0184 keeps the owner's
--   typed balances in a table of their own for the same reason).
--   The customer's word is `provider_unavailable` (NS400; HTTP 503 on the API): "<model> is temporarily unavailable from its provider:
--   try again later or choose another model". Never the vendor's money (BR-L-021, 0124:58-59): the vendor account is the platform's
--   business, and the real reason goes to the operator only, in alert_events rows no customer can read.
--
-- SEEDS (Atlas's decisions B and BR-L-229).
--   runway/credits     low_below NULL, enabled: nobody has measured what a Runway job needs, so only an empty account refuses.
--   elevenlabs/credits low_below NULL, DISABLED. modules/provider_balance.parse_elevenlabs records limit - used floored at 0 and
--                      drops the account's `allowed_to_extend_character_limit`, while modules/audio_mixer.py:248 already reads that
--                      flag as "not short": an account with usage-based overage would be recorded as 0 and every ElevenLabs job would
--                      be refused for a balance that is not empty. The row stays off until a Scout check confirms what the flag means
--                      and the reader records it. ElevenLabs is not sold to customers today, so this costs nothing. The existing
--                      provider.balance_low warning (ELEVENLABS_LOW_CREDITS) is unchanged. A NULL floor is "no floor set", never 0.
--
-- WHERE IT RUNS (every path that holds credits for a creative job).
--   a. creative_price: one marked hunk right after 0124's model_is_available gate. Every quote and every start goes through it: the
--      Studio's quote and create, workflow quotes and steps, the API (api_creative_quote / api_creative_create), the connected apps
--      (oauth_creative_quote / oauth_creative_create), the router (route_model asks it for every candidate and skips an NS400 one, so a
--      routed job picks a healthy vendor when one exists, and ends in 0075's own `no_model_available` when none does), the failover
--      (reroute_creative_job) and Film's price (film_price -> creative_price: start_film refuses before reserve_credits).
--      creative_price stays STABLE and writes nothing: a refusal there aborts the caller's transaction, so no alert written in it could
--      survive. The refused-alert is written where it can commit (below).
--   a2. start_workflow_run (0266's body, or 0226's where 0266 is held back; one marked hunk): workflow_quote_steps prices each step through creative_price, and a step on a
--      refused vendor is now refused as `provider_unavailable`, naming the steps, before the generic `unpriced`. Nothing is held.
--   b. advance_creative_job('submitting'): one marked hunk before the job is locked. A job that has not been sent and whose vendor turned
--      empty or low after it was created is ended, `provider_unavailable`, by vendor_balance_stop_unsent: it takes the organization's
--      account and then the job FOR UPDATE, and acts only if the job is still this worker's, running, and unsent (BR-L-224); the hold
--      is released by 0036's creative_end_locked, the text names no payer (BR-L-230), and the operator is alerted.
--   c. creative_jobs, BEFORE INSERT (and before an update of the model, the failover's move): records vendor_balance_state on the row,
--      alerts on `unknown`, and refuses an insert on a known-empty or known-low vendor. On the Studio's, the API's and the apps' paths
--      creative_price refused first, so this only restates it; it is what gates Film's takes: film_take_job (0198) inserts the take's
--      job directly. The refusal reaches modules/film_orchestrator.py as FilmRefused('provider_unavailable'), which fails the take
--      through 0171's film_take_failed (failure 'provider_error', nothing captured for a take that never reached a vendor).
--   d. NOT COVERED HERE (BR-L-235): the channel pipeline (approve_storyboard, request_scene_regenerate, request_repurpose,
--      start_series_episode, the agent run, api_create_video, oauth_create_video). Their holds are render_jobs holds and the vendor is
--      chosen by main.py at run time. A follow-up for modules/model_switch.py; provider_balance_state is granted to service_role for it.
--   e. Character swap (request_character_swap, 0137/0226): its two models belong to vendors with no balance API (kling, bytedance), so
--      every swap would read `unchecked`. Unchanged.
--
-- ALERTS (alert_events, 0010; channel_id null, so only a platform admin reads them, 0033).
--   provider.balance_refused  severity critical (empty) / warn (low). Written when the guard starts refusing a vendor: an `api`
--                             snapshot inserted (provider_balances trigger), a floor inserted or changed (provider_balance_floors
--                             trigger, BR-L-228), and by the last gate (b) when it ends a job. A refusal at quote or create cannot
--                             write one: it aborts its own transaction.
--   provider.balance_unknown  severity warn. Written by (c) when a job proceeds on an unknown balance.
--   At most one row per kind, provider and title per hour. The recent-row check runs FIRST, without a lock; only a writer that finds
--   none tries a transaction-level advisory lock, and one that cannot get it at once writes nothing (another transaction is writing
--   the same alert): no job ever waits on another workspace's open transaction (BR-L-223). Title and body name the provider, the
--   metric, the remaining amount, the floor ("no floor set" when NULL) and when it was read: never an organization, a person, a job or
--   a prompt. An alert that cannot be written never costs the reading or the floor (a warning in the database log).
--   The operator bot reads both kinds (modules/operator_bot, provider_guard_alerts).
--
-- WHO MAY DO WHAT.
--   provider_balance_floors   RLS on. A platform admin may select; no API role writes it. The owner changes a floor in the SQL editor
--                             (or the service role does: select, insert, update, delete, nothing more).
--   provider_balance_state    service_role only (the worker-side follow-up in d; internal callers run as the definer).
--   every other new function  nobody (called by the security-definer functions and triggers above).
--   creative_jobs.vendor_balance_state is NOT granted to `authenticated` (0225 grants members named columns only): a member must not
--   read that a vendor account is low. (0225 replayed later stops on this column by its own design: BR-L-232.)
--
-- REPLACES, BY ANCHOR (BR-L-221). Each body gets one hunk, delimited by "-- 0273 vendor balance gate {" ... "-- } 0273" so the rollback
-- can take it out again, at a line that is stable in that function's body whatever else was patched into it:
--   creative_price        after 0124's model_is_available(mdl) gate block, whose first line must occur exactly once (0228's body,
--                         0228+0265, 0228+0272, or all three);
--   advance_creative_job  before "select * into j from public.creative_jobs where id = p_job for update;" (0124's body);
--   api_creative_refusal  before the NS400 "when 'invalid_idempotency_key' then" branch (0192's body);
--   start_workflow_run    before the generic 'unpriced' refusal (0266's body or 0226's), after 0174's acknowledgement_required: a step on a
--                         refused vendor is named, "step(s) N use a model that is temporarily unavailable from its provider".
-- A body that already holds the hunk is left as it is (a replay). The end state checks, for each function, that the hunk is there
-- exactly once and directly at its anchor. The bodies are patched in place from pg_get_functiondef (0259/0260/0272's technique): no
-- body is retyped, so creative_price's backslashes are never rewritten.
--
-- APPLYING (the repository's rule since the Supabase integration applies merged migrations itself). The file carries no BEGIN or
-- COMMIT of its own: the runner's transaction is the file's (the integration, the SQL editor and `psql --single-transaction` each run
-- it as one). The prerequisite guard comes first; everything after it is idempotent, so running the file again is a no-op, never an
-- error and never a second hunk: a body that already carries its 0273 hunk intact at its anchor is skipped, and one that carries the
-- marker but not the hunk as this file writes it is refused with the function named. Tables, columns, constraints and triggers are
-- made only when missing, the seeds never overwrite (on conflict do nothing), and the grants are restated.
--
-- LOCKS. Adding the column and the CHECK takes ACCESS EXCLUSIVE on creative_jobs until the runner's transaction commits (a catalog
-- change only: the column is new, so no row is rewritten). The CHECK stays NOT VALID: in one transaction a VALIDATE would scan the
-- table under the lock already held, and gain nothing, since every existing row is NULL; a NOT VALID check still binds every row
-- written or updated from now on. lock_timeout 5s stops the file rather than queueing writers behind it (SET LOCAL: it ends with
-- the runner's transaction).

set local lock_timeout = '5s';

-- ───────────────────────────────────────────────────────────────────────────
-- 0. Prerequisites
-- ───────────────────────────────────────────────────────────────────────────

do $$
begin
  if to_regclass('public.provider_balances') is null or to_regclass('public.alert_events') is null
     or to_regclass('public.model_registry') is null or to_regclass('public.creative_jobs') is null then
    raise exception '0273 needs 0010 (alert_events), 0012 (provider_balances), 0035 (model_registry) and 0036 (creative_jobs): apply them first';
  end if;
  if to_regprocedure('public.creative_end_locked(uuid, text, text, text)') is null
     or to_regprocedure('public.model_switch_job_model(public.creative_jobs)') is null
     or to_regprocedure('public.model_is_available(text)') is null
     or to_regprocedure('public.credit_account_lock(uuid)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null
     or to_regprocedure('public.is_platform_admin()') is null
     or to_regprocedure('public.creative_price(uuid, text, text, jsonb)') is null
     or to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)') is null
     or to_regprocedure('public.api_creative_refusal(text, text, text)') is null then
    raise exception '0273 needs 0018, 0020, 0036, 0124, 0192 and 0228 (creative_price, advance_creative_job, api_creative_refusal and their helpers): apply them first';
  end if;
  if to_regprocedure('public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)') is null then
    raise exception '0273 needs 0226''s start_workflow_run: apply 0226 first';
  end if;
  -- The new column must not be readable by members, which holds only once 0225 has replaced the table-wide grant with named columns.
  if has_table_privilege('authenticated', 'public.creative_jobs', 'SELECT') then
    raise exception '0273 needs 0225 (members read named creative_jobs columns only), or vendor_balance_state would be readable by every member: apply 0225 first';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The floors: which vendor accounts are guarded, and below what
-- ───────────────────────────────────────────────────────────────────────────

create table if not exists public.provider_balance_floors (
  provider   text not null check (provider ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  metric     text not null check (metric ~ '^[a-z0-9][a-z0-9_]{0,39}$'),
  -- NULL: no floor set, so only an empty balance refuses. Never a guessed number (rule 5), and never shown as 0.
  low_below  double precision check (low_below is null or (low_below >= 0 and low_below < 'Infinity'::double precision)),
  -- A measurement older than this is unknown. 30 hours: the operator bot's PROVIDER_STALE (modules/operator_bot/reliability.py), so
  -- the guard and the bot call the same read stale.
  max_age    interval not null default interval '30 hours' check (max_age > interval '0' and max_age <= interval '30 days'),
  enabled    boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (provider, metric)
);

comment on table public.provider_balance_floors is
  'Migration 0273: the vendor accounts whose recorded balance (provider_balances, source api, the newest measurement) is checked before a creative job holds credits. A provider with no enabled row is unchecked. low_below NULL = no floor set: only an empty balance refuses. Platform admins read it; the owner writes it in the SQL editor (no API role writes it).';

create or replace function public.provider_balance_floors_touch() returns trigger
  language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  return new;
end
$$;

create or replace trigger provider_balance_floors_touch before update on public.provider_balance_floors
  for each row execute function public.provider_balance_floors_touch();

alter table public.provider_balance_floors enable row level security;
revoke all on public.provider_balance_floors from public, anon, authenticated, service_role;
grant select on public.provider_balance_floors to authenticated;
grant select, insert, update, delete on public.provider_balance_floors to service_role;

drop policy if exists provider_balance_floors_select on public.provider_balance_floors;
create policy provider_balance_floors_select on public.provider_balance_floors
  for select to authenticated using ((select public.is_platform_admin()));

-- The seeds (header, SEEDS). A replay never undoes what the owner changed since (do nothing on conflict).
insert into public.provider_balance_floors (provider, metric, low_below, enabled)
values ('elevenlabs', 'credits', null, false),
       ('runway', 'credits', null, true)
on conflict (provider, metric) do nothing;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The state of a vendor account, and of the vendor behind a model
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.provider_balance_state(p_provider text) returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  prov  text := lower(btrim(coalesce(p_provider, '')));
  f     public.provider_balance_floors;
  snap  public.provider_balances;
  st    text;
  rk    integer;
  best  jsonb;
  top   integer := -1;
begin
  for f in select * from public.provider_balance_floors x where x.provider = prov and x.enabled order by x.metric loop
    snap := null;
    -- The newest MEASUREMENT from the provider's own API (BR-L-219, BR-L-220). A manual row is the owner's typing; a row with no
    -- amount, a non-finite amount (NaN compares above every number), an infinite time or a time in the future measures nothing and
    -- is skipped, so it can neither hide a fresh reading nor make the arithmetic below raise.
    select * into snap from public.provider_balances b
     where b.provider = prov and b.metric = f.metric and b.source = 'api'
       and b.remaining is not null
       and b.remaining not in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
       and isfinite(b.checked_at)
       and b.checked_at <= now() + interval '5 minutes'
     order by b.checked_at desc, b.id desc
     limit 1;
    st := case
            when snap.id is null then 'unknown'
            when snap.checked_at < now() - f.max_age then 'unknown'
            when snap.remaining <= 0 then 'empty'
            when f.low_below is not null and snap.remaining < f.low_below then 'low'
            else 'ok'
          end;
    rk := case st when 'empty' then 3 when 'low' then 2 when 'unknown' then 1 else 0 end;
    if rk > top then
      top := rk;
      best := jsonb_build_object(
        'state', st, 'provider', prov, 'metric', f.metric,
        'remaining', snap.remaining,
        'low_below', f.low_below, 'checked_at', snap.checked_at,
        'age_s', case when snap.checked_at is null then null
                      else floor(extract(epoch from (now() - snap.checked_at)))::bigint end,
        'max_age_s', floor(extract(epoch from f.max_age))::bigint);
    end if;
  end loop;
  if best is null then
    -- No enabled floor: this vendor has no balance the platform reads, so the guard has nothing to say about it.
    return jsonb_build_object('state', 'unchecked', 'provider', nullif(prov, ''), 'metric', null, 'remaining', null,
                              'low_below', null, 'checked_at', null, 'age_s', null, 'max_age_s', null);
  end if;
  return best;
end
$$;

comment on function public.provider_balance_state(text) is
  'Migration 0273: the guard''s reading of one vendor account: {state ok|low|empty|unknown|unchecked, provider, metric, remaining, low_below, checked_at, age_s, max_age_s}, from the newest source=api snapshot that is a measurement. Service role only.';

-- The vendor behind a model: model_registry.provider. A model the registry does not know (or that names no provider) is unchecked:
-- creative_price refuses it as model_not_sellable before this is asked.
create or replace function public.model_vendor_balance_state(p_model text) returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  prov text;
begin
  select lower(btrim(r.provider)) into prov from public.model_registry r where r.id = lower(btrim(coalesce(p_model, '')));
  return public.provider_balance_state(prov);
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. The operator's alert, at most one an hour per kind, provider and title
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.provider_balance_alert(p_kind text, p_state jsonb) returns boolean
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  prov  text := p_state ->> 'provider';
  st    text := p_state ->> 'state';
  met   text := coalesce(p_state ->> 'metric', '?');
  ttl   text;
  body_ text;
  sev   text;
begin
  if p_kind not in ('provider.balance_refused', 'provider.balance_unknown') or prov is null or prov !~ '^[a-z0-9][a-z0-9_-]{0,39}$'
     or (p_kind = 'provider.balance_refused' and st not in ('low', 'empty'))
     or (p_kind = 'provider.balance_unknown' and st is distinct from 'unknown') then
    return false;
  end if;
  if p_kind = 'provider.balance_refused' then
    sev := case st when 'empty' then 'critical' else 'warn' end;
    ttl := format('%s: new jobs refused (%s %s)', prov, met, st);
  else
    sev := 'warn';
    ttl := format('%s: balance unknown, jobs run unverified', prov);
  end if;
  -- The common case first, and without a lock: the alert of this hour is already there (BR-L-223).
  if exists (select 1 from public.alert_events a
              where a.kind = p_kind and a.title = ttl and a.channel_id is null and a.at > now() - interval '1 hour') then
    return false;
  end if;
  -- Two writers of the same alert in the same moment: the one that gets the lock writes it; the other never waits for it (a job of
  -- another workspace must not queue behind an open transaction), and writes nothing.
  if not pg_try_advisory_xact_lock(hashtextextended('0273:' || p_kind || ':' || prov, 0)) then
    return false;
  end if;
  if exists (select 1 from public.alert_events a
              where a.kind = p_kind and a.title = ttl and a.channel_id is null and a.at > now() - interval '1 hour') then
    return false;
  end if;
  -- Names the vendor account and the reading, nothing of who was refused (no organization, person, job or prompt).
  body_ := format('provider=%s metric=%s state=%s remaining=%s threshold=%s checked_at=%s age_s=%s',
                  prov, met, st,
                  coalesce(p_state ->> 'remaining', 'unknown'),
                  coalesce(p_state ->> 'low_below', 'no floor set (only empty refuses)'),
                  coalesce(p_state ->> 'checked_at', 'never'),
                  coalesce(p_state ->> 'age_s', 'unknown'));
  insert into public.alert_events (kind, severity, channel_id, title, body) values (p_kind, sev, null, ttl, body_);
  return true;
end
$$;

-- A fresh `api` snapshot that leaves its vendor empty or low is the moment the guard starts refusing: the operator hears it then, not
-- from the refusals (which abort their own transactions and can write nothing).
create or replace function public.provider_balances_guard_alert() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  st jsonb;
begin
  if new.source is distinct from 'api' then
    return null;
  end if;
  begin
    st := public.provider_balance_state(new.provider);
    if st ->> 'state' in ('low', 'empty') then
      perform public.provider_balance_alert('provider.balance_refused', st);
    end if;
  exception when others then
    -- The snapshot is what the guard reads: an alert that cannot be written must never cost the reading itself. Said in the
    -- database log, never swallowed in silence.
    raise warning '0273: the vendor balance alert for % was not written (%)', new.provider, sqlstate;
  end;
  return null;
end
$$;

create or replace trigger provider_balances_guard_alert after insert on public.provider_balances
  for each row execute function public.provider_balances_guard_alert();

-- A floor added, raised over the current reading, or switched on starts refusals just as a reading does (BR-L-228).
create or replace function public.provider_balance_floors_guard_alert() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  st jsonb;
begin
  begin
    st := public.provider_balance_state(new.provider);
    if st ->> 'state' in ('low', 'empty') then
      perform public.provider_balance_alert('provider.balance_refused', st);
    end if;
  exception when others then
    -- The owner's floor is the decision: an alert that cannot be written must never undo it. Said in the database log.
    raise warning '0273: the vendor balance alert for % was not written (%)', new.provider, sqlstate;
  end;
  return null;
end
$$;

create or replace trigger provider_balance_floors_guard_alert after insert or update on public.provider_balance_floors
  for each row execute function public.provider_balance_floors_guard_alert();

-- ───────────────────────────────────────────────────────────────────────────
-- 4. The job records what was known, and a job on a known-low vendor is not made
-- ───────────────────────────────────────────────────────────────────────────

alter table public.creative_jobs add column if not exists vendor_balance_state text;
-- Added NOT VALID and left so (see LOCKS above): every existing row is NULL, and every row written from now on is checked. A replay
-- finds it and does nothing.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'creative_jobs_vendor_balance_state_check'
                                               and conrelid = 'public.creative_jobs'::regclass) then
    alter table public.creative_jobs add constraint creative_jobs_vendor_balance_state_check
      check (vendor_balance_state is null or vendor_balance_state in ('ok', 'low', 'empty', 'unknown', 'unchecked')) not valid;
  end if;
end $$;
comment on column public.creative_jobs.vendor_balance_state is
  'Migration 0273: the vendor account''s state (provider_balance_state) when the job was made or moved to another model. unknown = not verified (stale or never measured), never "enough". NULL = made before 0273. Not readable by members.';

create or replace function public.creative_jobs_vendor_balance() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  st  jsonb;
  mdl text;
begin
  if tg_op = 'UPDATE' and new.routed_model is not distinct from old.routed_model
     and new.requested_model is not distinct from old.requested_model then
    return new;
  end if;
  mdl := public.model_switch_job_model(new);
  st := public.model_vendor_balance_state(mdl);
  new.vendor_balance_state := st ->> 'state';
  -- A new job on a vendor known to be empty or low is not made: on most paths creative_price refused it already; Film's take
  -- (film_take_job) asks nothing else at take time. A move (the failover) was chosen by creative_price, which refuses the same.
  if tg_op = 'INSERT' and st ->> 'state' in ('low', 'empty') then
    perform public.creative_refuse('provider_unavailable',
      format('%s is temporarily unavailable from its provider: try again later or choose another model', mdl));
  end if;
  if st ->> 'state' = 'unknown' then
    begin
      perform public.provider_balance_alert('provider.balance_unknown', st);
    exception when others then
      -- An alert must never cost the work: the job is made, and the failure is said in the database log.
      raise warning '0273: the vendor balance alert for % was not written (%)', st ->> 'provider', sqlstate;
    end;
  end if;
  return new;
end
$$;

create or replace trigger creative_jobs_vendor_balance before insert or update of routed_model, requested_model on public.creative_jobs
  for each row execute function public.creative_jobs_vendor_balance();

-- The last gate's work (b). TRUE when it ended the job. The row the caller read was not locked (0124's g0), so the job is taken again
-- here, in the lock order every function of 0036 uses (the organization's account, then the job), and acted on only if it is still
-- this worker's, running and unsent (BR-L-224): a job another worker began sending is never ended. The text names no payer: a Film
-- take's job held nothing of its own (BR-L-230).
drop function if exists public.vendor_balance_stop_unsent(public.creative_jobs);
create or replace function public.vendor_balance_stop_unsent(p_job public.creative_jobs, p_worker text) returns boolean
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  st jsonb := public.model_vendor_balance_state(public.model_switch_job_model(p_job));
  j  public.creative_jobs;
begin
  if st ->> 'state' not in ('low', 'empty') or p_job.id is null then
    return false;
  end if;
  perform public.credit_account_lock(p_job.org_id);
  select * into j from public.creative_jobs where id = p_job.id for update;
  if not found or j.worker_id is distinct from p_worker or j.status <> 'running'
     or j.submit_started_at is not null or j.provider_task_id is not null then
    return false;
  end if;
  perform public.creative_end_locked(j.id, 'failed', 'provider_unavailable',
    'this model is temporarily unavailable from its provider; nothing was submitted and nothing is charged');
  -- The job is ended and its hold released whatever happens to the alert: a failed alert write never undoes the stop (as at the
  -- three trigger call sites).
  begin
    perform public.provider_balance_alert('provider.balance_refused', st);
  exception when others then
    raise warning '0273: the operator alert for a stopped job was not written (%)', sqlstate;
  end;
  return true;
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. The three patched bodies: one marked hunk each, placed by an anchor line, checked in place
-- ───────────────────────────────────────────────────────────────────────────

do $patch$
declare
  sig    regprocedure;
  def    text;
  src    text;
  anchor text;
  hunk   text;
  n      integer;
begin
  -- a. creative_price: right after 0124's model_is_available gate, before anything is priced.
  sig := 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  anchor := $a$  if not public.model_is_available(mdl) then
    perform public.creative_refuse('model_temporarily_off',
      format('%s is temporarily unavailable', mdl));
  end if;
$a$;
  hunk := $h$  -- 0273 vendor balance gate {
  -- The vendor account behind this model is known to be empty, or below the floor the platform set for it (provider_balance_floors):
  -- refused before anything is priced, held or charged, in words that name no money (BR-L-021). Unknown is not refused here; the job
  -- records it (creative_jobs_vendor_balance). The route skips this model like any NS400 one.
  if public.model_vendor_balance_state(mdl) ->> 'state' in ('low', 'empty') then
    perform public.creative_refuse('provider_unavailable',
      format('%s is temporarily unavailable from its provider: try again later or choose another model', mdl));
  end if;
  -- } 0273
$h$;
  def := pg_get_functiondef(sig);
  n := (length(def) - length(replace(def, '  if not public.model_is_available(mdl) then', ''))) / length('  if not public.model_is_available(mdl) then');
  if n <> 1 then
    raise exception '0273: the live creative_price differs from 0228/0265/0272 at the model_is_available gate (% copies of its line, not one): read it with pg_get_functiondef and compare', n;
  end if;
  if strpos(def, '-- 0273 vendor balance gate {') = 0 then
    if (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 then
      raise exception '0273: the live creative_price differs from 0228/0265/0272 at the model_is_available gate: read it with pg_get_functiondef and compare';
    end if;
    execute replace(def, anchor, anchor || hunk);
  elsif strpos(def, anchor || hunk) = 0 then
    -- A replay finds its own hunk and leaves the body alone; a marker without the hunk this file writes was edited by hand.
    raise exception '0273: creative_price carries the 0273 marker but not 0273''s hunk, intact, at its anchor (altered since it was applied): read it with pg_get_functiondef and compare';
  end if;
  select prosrc into src from pg_proc where oid = sig;
  if (length(src) - length(replace(src, '0273 vendor balance gate {', ''))) / length('0273 vendor balance gate {') <> 1
     or strpos(src, anchor || hunk) = 0
     or strpos(src, anchor || hunk) > strpos(src, '''entitlement_required''') then
    raise exception '0273 end state: creative_price does not carry the gate exactly once, right after the owner''s switch';
  end if;

  -- b. advance_creative_job: after 0124's last gate, before the job is locked (vendor_balance_stop_unsent takes the account first).
  sig := 'public.advance_creative_job(uuid, text, text, text, jsonb)'::regprocedure;
  anchor := $a$  select * into j from public.creative_jobs where id = p_job for update;
$a$;
  hunk := $h$  -- 0273 vendor balance gate {
  -- The vendor account turned empty or low after this job was made: a job that is still this worker's and was not sent is ended
  -- here, its hold released, and the operator told (vendor_balance_stop_unsent re-reads it under lock). Never sent to another model.
  if p_step = 'submitting' and g0.id is not null and g0.worker_id is not distinct from w and g0.status = 'running'
     and g0.submit_started_at is null and g0.provider_task_id is null then
    if public.vendor_balance_stop_unsent(g0, w) then
      return false;
    end if;
  end if;
  -- } 0273
$h$;
  def := pg_get_functiondef(sig);
  if strpos(def, 'model_temporarily_off') = 0 then
    raise exception '0273: advance_creative_job does not carry 0124''s last gate: apply 0124 first, or read the live body';
  end if;
  if strpos(def, '-- 0273 vendor balance gate {') = 0 then
    if (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 then
      raise exception '0273: advance_creative_job has no single job lock to insert before: read the live body first';
    end if;
    execute replace(def, anchor, hunk || anchor);
  elsif strpos(def, hunk || anchor) = 0 then
    -- A replay finds its own hunk and leaves the body alone; a marker without the hunk this file writes was edited by hand.
    raise exception '0273: advance_creative_job carries the 0273 marker but not 0273''s hunk, intact, at its anchor (altered since it was applied): read it with pg_get_functiondef and compare';
  end if;
  select prosrc into src from pg_proc where oid = sig;
  if (length(src) - length(replace(src, '0273 vendor balance gate {', ''))) / length('0273 vendor balance gate {') <> 1
     or strpos(src, hunk || anchor) = 0 then
    raise exception '0273 end state: advance_creative_job does not carry the gate exactly once, right before the job lock';
  end if;

  -- c. api_creative_refusal: the API's and the connected apps' answer for the new word.
  sig := 'public.api_creative_refusal(text, text, text)'::regprocedure;
  anchor := $a$        when 'invalid_idempotency_key' then$a$;
  hunk := $h$        -- 0273 vendor balance gate {
        -- The vendor behind this model cannot serve it now. Temporary, so 503 like the owner's switch; never the vendor's money.
        when 'provider_unavailable' then public.api_err(503, 'provider_unavailable', 'That model is temporarily unavailable from its provider. Nothing was held or charged. Choose another model, or try again later.', extra)
        -- } 0273
$h$;
  def := pg_get_functiondef(sig);
  if strpos(def, '-- 0273 vendor balance gate {') = 0 then
    if (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 then
      raise exception '0273: api_creative_refusal has no single invalid_idempotency_key branch to insert before: read the live body first';
    end if;
    execute replace(def, anchor, hunk || anchor);
  elsif strpos(def, hunk || anchor) = 0 then
    -- A replay finds its own hunk and leaves the body alone; a marker without the hunk this file writes was edited by hand.
    raise exception '0273: api_creative_refusal carries the 0273 marker but not 0273''s hunk, intact, at its anchor (altered since it was applied): read it with pg_get_functiondef and compare';
  end if;
  select prosrc into src from pg_proc where oid = sig;
  if (length(src) - length(replace(src, '0273 vendor balance gate {', ''))) / length('0273 vendor balance gate {') <> 1
     or strpos(src, hunk || anchor) = 0 then
    raise exception '0273 end state: api_creative_refusal does not carry the word exactly once, in the NS400 branch';
  end if;

  -- d. start_workflow_run: a step whose model's vendor is refused is named with its own word, before the generic 'unpriced' (Lens
  -- M1: "cannot be priced" names a pricing problem; the remedy is later or another model). workflow_quote_steps records each step's
  -- creative_price word as its reason, as 0174's acknowledgement_required is read just above.
  sig := 'public.start_workflow_run(uuid, uuid, integer, jsonb, numeric)'::regprocedure;
  anchor := $a$  if not (q ->> 'priced')::boolean then
    perform public.creative_refuse('unpriced',$a$;
  hunk := $h$  -- 0273 vendor balance gate {
  -- A step on a model whose vendor is known to be empty or low: named, before the generic 'unpriced'. Nothing is held.
  if exists (select 1 from jsonb_array_elements(q -> 'steps') e where e.value ->> 'reason' = 'provider_unavailable') then
    perform public.creative_refuse('provider_unavailable',
      format('step(s) %s use a model that is temporarily unavailable from its provider: try again later or choose another model',
             (select string_agg(((e.value ->> 'step_index')::integer + 1)::text, ', ') from jsonb_array_elements(q -> 'steps') e
               where e.value ->> 'reason' = 'provider_unavailable')));
  end if;
  -- } 0273
$h$;
  def := pg_get_functiondef(sig);
  if strpos(def, '-- 0273 vendor balance gate {') = 0 then
    if (length(def) - length(replace(def, anchor, ''))) / length(anchor) <> 1 then
      raise exception '0273: the live start_workflow_run differs from 0226''s at the unpriced refusal: read it with pg_get_functiondef and compare';
    end if;
    execute replace(def, anchor, hunk || anchor);
  elsif strpos(def, hunk || anchor) = 0 then
    -- A replay finds its own hunk and leaves the body alone; a marker without the hunk this file writes was edited by hand.
    raise exception '0273: start_workflow_run carries the 0273 marker but not 0273''s hunk, intact, at its anchor (altered since it was applied): read it with pg_get_functiondef and compare';
  end if;
  select prosrc into src from pg_proc where oid = sig;
  if (length(src) - length(replace(src, '0273 vendor balance gate {', ''))) / length('0273 vendor balance gate {') <> 1
     or strpos(src, hunk || anchor) = 0 then
    raise exception '0273 end state: start_workflow_run does not name provider_unavailable exactly once, right before unpriced';
  end if;
end $patch$;

-- ───────────────────────────────────────────────────────────────────────────
-- 6. Grants
-- ───────────────────────────────────────────────────────────────────────────

revoke all on function public.provider_balance_state(text) from public, anon, authenticated, service_role;
grant execute on function public.provider_balance_state(text) to service_role;
revoke all on function public.model_vendor_balance_state(text) from public, anon, authenticated, service_role;
revoke all on function public.provider_balance_alert(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.provider_balances_guard_alert() from public, anon, authenticated, service_role;
revoke all on function public.provider_balance_floors_guard_alert() from public, anon, authenticated, service_role;
revoke all on function public.creative_jobs_vendor_balance() from public, anon, authenticated, service_role;
revoke all on function public.vendor_balance_stop_unsent(public.creative_jobs, text) from public, anon, authenticated, service_role;
revoke all on function public.provider_balance_floors_touch() from public, anon, authenticated, service_role;
-- The patched bodies keep their own grants (create or replace keeps them); restated as 0124/0192/0228 left them.
revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;
revoke all on function public.api_creative_refusal(text, text, text) from public, anon, authenticated, service_role;
-- start_workflow_run keeps 0226's grant (an editor member starts a run); create or replace kept it.

-- ───────────────────────────────────────────────────────────────────────────
-- End state (the hunks are checked in place in section 5)
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r record;
begin
  for r in select * from unnest(array['anon', 'authenticated']) role_ loop
    if has_function_privilege(r.role_, 'public.provider_balance_state(text)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.model_vendor_balance_state(text)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.provider_balance_alert(text, jsonb)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.vendor_balance_stop_unsent(public.creative_jobs, text)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'INSERT')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'UPDATE')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'DELETE')
       or has_column_privilege(r.role_, 'public.creative_jobs', 'vendor_balance_state', 'SELECT') then
      raise exception '0273 end state: % can reach the vendor balance guard, its floors or a job''s vendor state', r.role_;
    end if;
  end loop;
  if not has_function_privilege('service_role', 'public.provider_balance_state(text)', 'EXECUTE')
     or has_table_privilege('service_role', 'public.provider_balance_floors', 'TRUNCATE')
     or has_table_privilege('service_role', 'public.provider_balance_floors', 'REFERENCES')
     or has_table_privilege('service_role', 'public.provider_balance_floors', 'TRIGGER') then
    raise exception '0273 end state: the service role''s reach is not exactly the state reader and select/insert/update/delete on the floors';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.provider_balance_floors'::regclass) then
    raise exception '0273 end state: provider_balance_floors has no row-level security';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'creative_jobs_vendor_balance_state_check'
                                               and conrelid = 'public.creative_jobs'::regclass and contype = 'c') then
    raise exception '0273 end state: the vendor state check on creative_jobs is missing';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select position('0273 vendor balance gate {' in prosrc) > position('model_is_available(mdl)' in prosrc) from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) as price_gate_after_switch,
--     (select position('vendor_balance_stop_unsent(g0, w)' in prosrc) > 0 from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) as advance_gate_in,
--     (select position('''provider_unavailable''' in prosrc) > 0 from pg_proc
--       where oid = 'public.api_creative_refusal(text,text,text)'::regprocedure) as api_word_in,
--     (select enabled and low_below is null from public.provider_balance_floors where provider = 'runway' and metric = 'credits') as runway_empty_only,
--     (select not enabled from public.provider_balance_floors where provider = 'elevenlabs' and metric = 'credits') as elevenlabs_off,
--     not has_function_privilege('authenticated', 'public.provider_balance_state(text)', 'EXECUTE') as members_cannot_read_state,
--     not has_column_privilege('authenticated', 'public.creative_jobs', 'vendor_balance_state', 'SELECT') as members_cannot_read_job_state,
--     exists (select 1 from pg_trigger where tgname = 'creative_jobs_vendor_balance' and not tgisinternal) as job_gate_on,
--     exists (select 1 from pg_trigger where tgname = 'provider_balances_guard_alert' and not tgisinternal) as snapshot_alert_on,
--     exists (select 1 from pg_trigger where tgname = 'provider_balance_floors_guard_alert' and not tgisinternal) as floor_alert_on;
--   -- What the guard reads right now, per seeded vendor:
--   select public.provider_balance_state('elevenlabs'), public.provider_balance_state('runway');
