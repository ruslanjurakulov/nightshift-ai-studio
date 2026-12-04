-- 0273_vendor_balance_guard.sql — before a job reserves a person's credits for a model, the vendor account behind that model must not
-- be KNOWN to be empty or below the floor the platform set for it. Known-low or known-empty is refused before the hold, with a word
-- that names no money, and the operator is alerted. A balance that is stale or was never read is "unknown": the job goes on, is never
-- counted as verified, and the operator is alerted.
--
-- *** LIVE ON APPLY. *** From the moment this file commits, a model whose vendor has a floor row (seeded: ElevenLabs and Runway) is
-- refused while that vendor's newest balance read from its API is fresh and empty (ElevenLabs: also while it is below 15000 credits).
-- Every other model (no balance API behind it: Google, OpenAI, Kling, MiniMax, ByteDance ...) is quoted exactly as before.
--
-- NUMBER. 0273, assigned by Atlas for stream S4. Needs 0010 (alert_events), 0012 (provider_balances), 0035 (model_registry), 0036
-- (creative_jobs, creative_refuse, creative_end_locked), 0124 (advance_creative_job's last gate, model_switch_job_model), 0192
-- (api_creative_refusal) and 0228 (creative_price). Rollback: docs/sql/rollback_0273_vendor_balance_guard.sql (owner-applied).
--
-- EVIDENCE (what exists before this file; read on main, ce9134a7).
--   * public.provider_balances (0012) is append-only snapshots (provider, metric, remaining, ..., source 'api' | 'manual', checked_at).
--     modules/provider_balance.py writes `api` rows every 6 hours (.github/workflows/provider_balances.yml), at the end of each daily
--     run and on a Billing refresh. A read that FAILED writes nothing: an old row, no row, or a null `remaining` is all "unknown" can
--     look like. Only elevenlabs (credits), runway (credits) and leonardo (api_tokens; no registry model) are ever written.
--   * Nothing in the database read those rows before a hold. creative_price refused only the owner's switch (0124,
--     model_temporarily_off); a vendor account at zero was found out by the vendor's own refusal AFTER the person's credits were held
--     and the job had waited in the queue.
--
-- POLICY (the owner's, through Atlas).
--   provider_balance_state(provider) reads the provider's ENABLED floor rows (provider_balance_floors) and, for each metric, the newest
--   `api` snapshot. The states, worst first when a provider has several metrics:
--     empty      fresh and remaining <= 0                                                   -> REFUSED before the hold
--     low        fresh and low_below is set and remaining < low_below                       -> REFUSED before the hold
--     unknown    no snapshot, remaining null or not a finite number, older than max_age,
--                or dated in the future                                                     -> PROCEEDS, recorded 'unknown', alerted
--     ok         fresh and none of the above                                                -> proceeds, recorded 'ok'
--     unchecked  the provider has no enabled floor row (no balance API: the guard does not
--                apply)                                                                     -> proceeds, recorded 'unchecked'
--   Why unknown proceeds: the 6-hourly read fails now and then (a vendor's API hiccups, a key is rotated). Refusing on unknown would
--   stop every vendor with a floor each time, which the person would read as an outage that is not one. Why it is never "enough": the
--   job carries vendor_balance_state = 'unknown', so the record says it was not verified (rule 5), and the operator is told.
--   Manual rows (source 'manual') are ignored on purpose: a number the owner typed is not the provider's word (0184 keeps the owner's
--   typed balances in a table of their own for the same reason).
--   The customer's word is `provider_unavailable` (NS400; HTTP 503 on the API): "<model> is temporarily unavailable from its provider:
--   try again later or choose another model". Never "funds", "balance" or "credits" of the vendor (BR-L-021, 0124:58-59): the vendor
--   account is the platform's business, and the real reason goes to the operator only, in alert_events rows no customer can read.
--
-- WHERE IT RUNS (every path that holds credits for a creative job).
--   a. creative_price (0228's body, one marked hunk right after 0124's model_temporarily_off gate). Every quote and every start goes
--      through it: the Studio's quote and create, workflow quotes and steps, the API (api_creative_quote / api_creative_create), the
--      connected apps (oauth_creative_quote / oauth_creative_create), the router (route_model asks it for every candidate and skips an
--      NS400 one, so a routed job picks a healthy vendor when one exists, and ends in 0075's own `no_model_available` when none does),
--      the failover (reroute_creative_job) and Film's price (film_price -> creative_price: start_film refuses before reserve_credits).
--      creative_price stays STABLE and writes nothing: a refusal there aborts the caller's transaction, so no alert written in it could
--      survive. The refused-alert is written where it can commit (below).
--   b. advance_creative_job('submitting') (0124's body, one marked hunk after 0124's own last gate): a job that has not been sent and
--      whose vendor turned empty or low after it was created is ended here, `provider_unavailable`, its hold released by 0036's
--      creative_end_locked (as 0124's switch does), and the operator is alerted. Never sent to another model.
--   c. creative_jobs, BEFORE INSERT (and before an update of the model, the failover's move): records vendor_balance_state on the row,
--      alerts once an hour per provider on `unknown`, and refuses an insert on a known-empty or known-low vendor. On the Studio's, the
--      API's and the apps' paths creative_price refused first, so this only restates it; it is what gates Film's takes:
--      film_take_job (0198) inserts the take's job directly and never asks creative_price at take time. The insert's refusal reaches
--      modules/film_orchestrator.py as FilmRefused('provider_unavailable'), which fails the take through 0171's film_take_failed
--      (failure 'provider_error', nothing captured for a take that never reached a vendor).
--   d. NOT COVERED HERE: the channel pipeline (approve_storyboard, request_scene_regenerate, request_repurpose, start_series_episode,
--      the agent run, api_create_video, oauth_create_video). Their holds are render_jobs holds and the vendor (the narration voice,
--      the video and image providers) is chosen by main.py at run time, not in SQL. Checked in the worker before the vendor call is a
--      follow-up (modules/model_switch.py is the place: it already stops a run before it spends when its provider is switched off);
--      provider_balance_state is granted to service_role for it. docs/studio/S4_VENDOR_BALANCE_GUARD.md lists them.
--   e. Character swap (request_character_swap, 0137/0226): its two models (kling-4.0-omni-edit, seedance-2.5-edit) belong to vendors
--      with no balance API (kling, bytedance), so every swap would read `unchecked`; no provider column is added for a guard that
--      cannot say anything. Unchanged.
--
-- ALERTS (alert_events, 0010; channel_id null, so only a platform admin reads them, 0033).
--   provider.balance_refused  severity critical (empty) / warn (low). Written (1) by a provider_balances AFTER INSERT trigger when an
--                             `api` snapshot leaves its provider empty or low (the moment the guard starts refusing), and (2) by the
--                             last gate (b) when it ends a job. A refusal at quote or create cannot write one: it aborts its own
--                             transaction (above).
--   provider.balance_unknown  severity warn. Written by (c) when a job proceeds on an unknown balance.
--   At most one row per kind, provider and title per hour (an advisory lock per kind and provider serializes the check and the
--   insert), so a burst of jobs makes one alert. Title and body name the provider, the metric, the remaining amount, the floor and
--   when it was read: never an organization, a person, a job or a prompt.
--   The operator bot reads both kinds (modules/operator_bot, provider_guard_alerts); modules/provider_balance.py keeps its own
--   provider.balance_low alert unchanged.
--
-- WHO MAY DO WHAT.
--   provider_balance_floors   RLS on. A platform admin may select (the Billing page's future reader); no API role writes it. The owner
--                             changes a floor in the SQL editor (or the service role does): a setter for the browser is not part of this
--                             file, because a security-definer setter needs 0107's second factor and audit, which is a UI feature of
--                             its own.
--   provider_balance_state    service_role only (the worker-side follow-up in d; internal callers run as the definer).
--   every other new function  nobody (called by the security-definer functions and triggers above).
--   creative_jobs.vendor_balance_state is NOT granted to `authenticated` (0225 grants members named columns only): a member must not
--   read that a vendor account is low.
--
-- REPLACES (md5 drift guard, white space folded; each body is the old body with exactly one marked hunk, inserted at a fixed marker
-- and delimited by "-- 0273 vendor balance gate {" ... "-- } 0273" so the rollback can take it out again; this file accepts only the
-- old bodies, or its own on a replay):
--   creative_price        (0228) before 33bb0ea77aedd1ffc3df339034adc6d3, after 5449687b63927d3f9a70f00183c66701
--   advance_creative_job  (0124) before 758e3dc731acf7bc6af319d45198873a, after 458ab99772b61964f8db9624f6d91f69
--   api_creative_refusal  (0192) before 2553f7ab2715949762b6fc6fd7cf3300, after bafa1711a1de6c39443640bd6239eaeb
-- The bodies are patched in place from pg_get_functiondef (0259/0260's technique) rather than copied out: creative_price's body carries
-- backslashes that the live apply path must never rewrite (0224/0228), and a copy would be 440 lines that differ from the live body
-- in one hunk. The md5 before and after is what makes that safe: a live body that is not exactly the expected one is refused.
--
-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

-- ───────────────────────────────────────────────────────────────────────────
-- 0. Prerequisites and the drift guard
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  h text;
begin
  if to_regclass('public.provider_balances') is null or to_regclass('public.alert_events') is null
     or to_regclass('public.model_registry') is null or to_regclass('public.creative_jobs') is null then
    raise exception '0273 needs 0010 (alert_events), 0012 (provider_balances), 0035 (model_registry) and 0036 (creative_jobs): apply them first';
  end if;
  if to_regprocedure('public.creative_end_locked(uuid, text, text, text)') is null
     or to_regprocedure('public.model_switch_job_model(public.creative_jobs)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null
     or to_regprocedure('public.is_platform_admin()') is null then
    raise exception '0273 needs 0018 (is_platform_admin), 0036 (creative_refuse, creative_end_locked) and 0124 (model_switch_job_model): apply them first';
  end if;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = to_regprocedure('public.creative_price(uuid, text, text, jsonb)');
  if h is null or h <> all (array['33bb0ea77aedd1ffc3df339034adc6d3', '5449687b63927d3f9a70f00183c66701']) then
    raise exception '0273 found a creative_price() that is neither 0228''s body nor 0273''s (md5 %): apply 0228 first, or read the live body', h;
  end if;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = to_regprocedure('public.advance_creative_job(uuid, text, text, text, jsonb)');
  if h is null or h <> all (array['758e3dc731acf7bc6af319d45198873a', '458ab99772b61964f8db9624f6d91f69']) then
    raise exception '0273 found an advance_creative_job() that is neither 0124''s body nor 0273''s (md5 %): read the live body first', h;
  end if;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = to_regprocedure('public.api_creative_refusal(text, text, text)');
  if h is null or h <> all (array['2553f7ab2715949762b6fc6fd7cf3300', 'bafa1711a1de6c39443640bd6239eaeb']) then
    raise exception '0273 found an api_creative_refusal() that is neither 0192''s body nor 0273''s (md5 %): read the live body first', h;
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The floors: which vendor accounts are guarded, and below what
-- ───────────────────────────────────────────────────────────────────────────

create table if not exists public.provider_balance_floors (
  provider   text not null check (provider ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  metric     text not null check (metric ~ '^[a-z0-9][a-z0-9_]{0,39}$'),
  -- NULL: no low threshold is set, so only an empty balance refuses. Never a guessed number (rule 5).
  low_below  double precision check (low_below is null or (low_below >= 0 and low_below < 'Infinity'::double precision)),
  -- A snapshot older than this is unknown. 30 hours: the operator bot's PROVIDER_STALE (modules/operator_bot/reliability.py), so the
  -- guard and the bot call the same read stale.
  max_age    interval not null default interval '30 hours' check (max_age > interval '0' and max_age <= interval '30 days'),
  enabled    boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (provider, metric)
);

comment on table public.provider_balance_floors is
  'Migration 0273: the vendor accounts whose recorded balance (provider_balances, source api) is checked before a creative job holds credits. A provider with no enabled row is unchecked. low_below NULL = only an empty balance refuses. Platform admins read it; the owner writes it in the SQL editor (no API role writes it).';

create or replace function public.provider_balance_floors_touch() returns trigger
  language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists provider_balance_floors_touch on public.provider_balance_floors;
create trigger provider_balance_floors_touch before update on public.provider_balance_floors
  for each row execute function public.provider_balance_floors_touch();

alter table public.provider_balance_floors enable row level security;
revoke all on public.provider_balance_floors from public, anon, authenticated;
grant select on public.provider_balance_floors to authenticated;
grant all on public.provider_balance_floors to service_role;

drop policy if exists provider_balance_floors_select on public.provider_balance_floors;
create policy provider_balance_floors_select on public.provider_balance_floors
  for select to authenticated using ((select public.is_platform_admin()));

-- The seeds. ElevenLabs at 15000 credits: modules/provider_balance.py's ELEVENLABS_LOW_CREDITS default (one 15-minute narration on
-- multilingual v2), the number the platform already alerts on. Runway with NO low threshold: nobody has measured what a Runway job
-- needs, so only an empty account refuses until the owner sets one. Leonardo is not seeded: no registry model sells through it. A
-- replay never undoes what the owner changed since (do nothing on conflict).
insert into public.provider_balance_floors (provider, metric, low_below)
values ('elevenlabs', 'credits', 15000),
       ('runway', 'credits', null)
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
    -- The newest reading from the provider's own API. A manual row is the owner's typing, never the provider's word.
    select * into snap from public.provider_balances b
     where b.provider = prov and b.metric = f.metric and b.source = 'api'
     order by b.checked_at desc, b.id desc
     limit 1;
    st := case
            when snap.id is null or snap.remaining is null then 'unknown'
            -- NaN and the infinities are not a measurement (NaN compares above every number, so it would read as "ok").
            when snap.remaining in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision) then 'unknown'
            when snap.checked_at < now() - f.max_age then 'unknown'
            -- A reading dated in the future is a clock or a writer that cannot be trusted, not a fresh one.
            when snap.checked_at > now() + interval '5 minutes' then 'unknown'
            when snap.remaining <= 0 then 'empty'
            when f.low_below is not null and snap.remaining < f.low_below then 'low'
            else 'ok'
          end;
    rk := case st when 'empty' then 3 when 'low' then 2 when 'unknown' then 1 else 0 end;
    if rk > top then
      top := rk;
      best := jsonb_build_object(
        'state', st, 'provider', prov, 'metric', f.metric,
        'remaining', case when snap.remaining in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
                          then null else snap.remaining end,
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
  'Migration 0273: the guard''s reading of one vendor account: {state ok|low|empty|unknown|unchecked, provider, metric, remaining, low_below, checked_at, age_s, max_age_s}. Only source=api snapshots count. Service role only.';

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
  -- Names the vendor account and the reading, nothing of who was refused (no organization, person, job or prompt).
  body_ := format('provider=%s metric=%s state=%s remaining=%s threshold=%s checked_at=%s age_s=%s',
                  prov, met, st,
                  coalesce(p_state ->> 'remaining', 'unknown'),
                  coalesce(p_state ->> 'low_below', 'none (only empty refuses)'),
                  coalesce(p_state ->> 'checked_at', 'never'),
                  coalesce(p_state ->> 'age_s', 'unknown'));
  -- Two jobs on the same vendor in the same moment would otherwise both find no alert and both write one.
  perform pg_advisory_xact_lock(hashtextextended('0273:' || p_kind || ':' || prov, 0));
  if exists (select 1 from public.alert_events a
              where a.kind = p_kind and a.title = ttl and a.channel_id is null and a.at > now() - interval '1 hour') then
    return false;
  end if;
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

drop trigger if exists provider_balances_guard_alert on public.provider_balances;
create trigger provider_balances_guard_alert after insert on public.provider_balances
  for each row execute function public.provider_balances_guard_alert();

-- ───────────────────────────────────────────────────────────────────────────
-- 4. The job records what was known, and a job on a known-low vendor is not made
-- ───────────────────────────────────────────────────────────────────────────

alter table public.creative_jobs add column if not exists vendor_balance_state text;
alter table public.creative_jobs drop constraint if exists creative_jobs_vendor_balance_state_check;
alter table public.creative_jobs add constraint creative_jobs_vendor_balance_state_check
  check (vendor_balance_state is null or vendor_balance_state in ('ok', 'low', 'empty', 'unknown', 'unchecked'));
comment on column public.creative_jobs.vendor_balance_state is
  'Migration 0273: the vendor account''s state (provider_balance_state) when the job was made or moved to another model. unknown = not verified (stale or never read), never "enough". NULL = made before 0273. Not readable by members.';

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
    perform public.provider_balance_alert('provider.balance_unknown', st);
  end if;
  return new;
end
$$;

drop trigger if exists creative_jobs_vendor_balance on public.creative_jobs;
create trigger creative_jobs_vendor_balance before insert or update of routed_model, requested_model on public.creative_jobs
  for each row execute function public.creative_jobs_vendor_balance();

-- The last gate's work (b): ends a job that was not sent when its vendor is known to be empty or low, the hold released by
-- creative_end_locked, and tells the operator. TRUE when it ended the job.
create or replace function public.vendor_balance_stop_unsent(p_job public.creative_jobs) returns boolean
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  st jsonb := public.model_vendor_balance_state(public.model_switch_job_model(p_job));
begin
  if st ->> 'state' not in ('low', 'empty') then
    return false;
  end if;
  perform public.creative_end_locked(p_job.id, 'failed', 'provider_unavailable',
    'this model is temporarily unavailable from its provider; nothing was submitted and the credits were released');
  perform public.provider_balance_alert('provider.balance_refused', st);
  return true;
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 5. The three replaced bodies: one marked hunk each, inserted at a fixed marker
-- ───────────────────────────────────────────────────────────────────────────

do $patch$
declare
  sig    regprocedure;
  def    text;
  h      text;
  marker text;
  hunk   text;
  n      integer;
begin
  -- a. creative_price: right after 0124's model_temporarily_off gate, before the plan's entitlement.
  sig := 'public.creative_price(uuid, text, text, jsonb)'::regprocedure;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = sig;
  if h = '33bb0ea77aedd1ffc3df339034adc6d3' then
    def := pg_get_functiondef(sig);
    marker := $m$  -- 0139: a plan entitlement is what a customer's plan buys$m$;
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
    n := (length(def) - length(replace(def, marker, ''))) / length(marker);
    if n <> 1 then
      raise exception '0273: creative_price has % copies of its marker, not one', n;
    end if;
    execute replace(def, marker, hunk || marker);
  end if;

  -- b. advance_creative_job: after 0124's last gate, before the job is locked (creative_end_locked takes the account first).
  sig := 'public.advance_creative_job(uuid, text, text, text, jsonb)'::regprocedure;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = sig;
  if h = '758e3dc731acf7bc6af319d45198873a' then
    def := pg_get_functiondef(sig);
    marker := $m$  select * into j from public.creative_jobs where id = p_job for update;$m$;
    hunk := $h$  -- 0273 vendor balance gate {
  -- The vendor account turned empty or low after this job was made: a job that was not sent is ended here, its hold released, and
  -- the operator told. Never sent to another model. A job whose submit began is sent and continues.
  if p_step = 'submitting' and g0.id is not null and g0.worker_id is not distinct from w and g0.status = 'running'
     and g0.submit_started_at is null and g0.provider_task_id is null then
    if public.vendor_balance_stop_unsent(g0) then
      return false;
    end if;
  end if;
  -- } 0273
$h$;
    n := (length(def) - length(replace(def, marker, ''))) / length(marker);
    if n <> 1 then
      raise exception '0273: advance_creative_job has % copies of its marker, not one', n;
    end if;
    execute replace(def, marker, hunk || marker);
  end if;

  -- c. api_creative_refusal: the API's and the connected apps' answer for the new word.
  sig := 'public.api_creative_refusal(text, text, text)'::regprocedure;
  select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc where oid = sig;
  if h = '2553f7ab2715949762b6fc6fd7cf3300' then
    def := pg_get_functiondef(sig);
    marker := $m$        when 'invalid_idempotency_key' then$m$;
    hunk := $h$        -- 0273 vendor balance gate {
        -- The vendor behind this model cannot serve it now. Temporary, so 503 like the owner's switch; never the vendor's money.
        when 'provider_unavailable' then public.api_err(503, 'provider_unavailable', 'That model is temporarily unavailable from its provider. Nothing was held or charged. Choose another model, or try again later.', extra)
        -- } 0273
$h$;
    n := (length(def) - length(replace(def, marker, ''))) / length(marker);
    if n <> 1 then
      raise exception '0273: api_creative_refusal has % copies of its marker, not one', n;
    end if;
    execute replace(def, marker, hunk || marker);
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
revoke all on function public.creative_jobs_vendor_balance() from public, anon, authenticated, service_role;
revoke all on function public.vendor_balance_stop_unsent(public.creative_jobs) from public, anon, authenticated, service_role;
revoke all on function public.provider_balance_floors_touch() from public, anon, authenticated, service_role;
-- The replaced bodies keep their own grants (create or replace keeps them); restated as 0124/0192/0228 left them.
revoke all on function public.creative_price(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.advance_creative_job(uuid, text, text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.advance_creative_job(uuid, text, text, text, jsonb) to service_role;
revoke all on function public.api_creative_refusal(text, text, text) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- End state
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r record;
begin
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.creative_price(uuid, text, text, jsonb)'::regprocedure) <> '5449687b63927d3f9a70f00183c66701' then
    raise exception '0273 end state: creative_price is not 0273''s body';
  end if;
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.advance_creative_job(uuid, text, text, text, jsonb)'::regprocedure) <> '458ab99772b61964f8db9624f6d91f69' then
    raise exception '0273 end state: advance_creative_job is not 0273''s body';
  end if;
  if (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc where oid = 'public.api_creative_refusal(text, text, text)'::regprocedure) <> 'bafa1711a1de6c39443640bd6239eaeb' then
    raise exception '0273 end state: api_creative_refusal is not 0273''s body';
  end if;
  for r in select * from unnest(array['anon', 'authenticated']) role_ loop
    if has_function_privilege(r.role_, 'public.provider_balance_state(text)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.model_vendor_balance_state(text)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.provider_balance_alert(text, jsonb)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.vendor_balance_stop_unsent(public.creative_jobs)', 'EXECUTE')
       or has_function_privilege(r.role_, 'public.creative_price(uuid, text, text, jsonb)', 'EXECUTE')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'INSERT')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'UPDATE')
       or has_table_privilege(r.role_, 'public.provider_balance_floors', 'DELETE')
       or has_column_privilege(r.role_, 'public.creative_jobs', 'vendor_balance_state', 'SELECT') then
      raise exception '0273 end state: % can reach the vendor balance guard, its floors or a job''s vendor state', r.role_;
    end if;
  end loop;
  if not has_function_privilege('service_role', 'public.provider_balance_state(text)', 'EXECUTE') then
    raise exception '0273 end state: the service role cannot read a vendor''s state';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.provider_balance_floors'::regclass) then
    raise exception '0273 end state: provider_balance_floors has no row-level security';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.creative_price(uuid,text,text,jsonb)'::regprocedure) = '5449687b63927d3f9a70f00183c66701' as price_is_0273s,
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.advance_creative_job(uuid,text,text,text,jsonb)'::regprocedure) = '458ab99772b61964f8db9624f6d91f69' as advance_is_0273s,
--     (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--       where oid = 'public.api_creative_refusal(text,text,text)'::regprocedure) = 'bafa1711a1de6c39443640bd6239eaeb' as refusal_is_0273s,
--     (select count(*) from public.provider_balance_floors where enabled) >= 2 as floors_seeded,
--     not has_function_privilege('authenticated', 'public.provider_balance_state(text)', 'EXECUTE') as members_cannot_read_state,
--     not has_column_privilege('authenticated', 'public.creative_jobs', 'vendor_balance_state', 'SELECT') as members_cannot_read_job_state,
--     exists (select 1 from pg_trigger where tgname = 'creative_jobs_vendor_balance' and not tgisinternal) as job_gate_on,
--     exists (select 1 from pg_trigger where tgname = 'provider_balances_guard_alert' and not tgisinternal) as snapshot_alert_on;
--   -- What the guard reads right now, per seeded vendor:
--   select public.provider_balance_state('elevenlabs'), public.provider_balance_state('runway');
