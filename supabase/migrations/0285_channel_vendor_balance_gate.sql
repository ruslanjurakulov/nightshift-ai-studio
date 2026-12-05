-- 0285_channel_vendor_balance_gate.sql — a channel-pipeline run is refused BEFORE its hold when a vendor it is configured to spend on is
-- KNOWN to be empty or below its floor (0273's provider_balance_state), with a named reason and the operator alerted. An unknown
-- (stale, never read) balance lets the run go on, is recorded as not verified, and alerts the operator. Ledger BR-L-235 (Lens H2, #1271).
--
-- *** NO EFFECT ON APPLY TODAY. *** 0273 guards one vendor account: Runway (the only enabled floor). No channel run calls Runway: a run's
-- voice is the channel's tts_provider (elevenlabs or edge), its footage one of minimax, higgsfield, kling, veo, seedance, wan (video)
-- or pexels, leonardo, gpt-image, nano-banana, flux, ideogram, fal (image) (modules/run_request.py), and a scene repair one of the
-- six video generators (0076 scene_regen_plan). So every run reads `ok`/`unchecked`/`unresolved` and goes on exactly as before. What
-- this file changes is what happens when the owner switches on ElevenLabs' floor (BR-L-229, seeded disabled by 0273) or adds a floor
-- for any vendor a run uses: from then on such a run is refused before any credit is held, instead of paying for a topic, research,
-- a script and a fact-check and then failing at the audio stage (rule 6).
--
-- NUMBER. 0285, assigned by Atlas (stream S4). Applies after 0273 (whose state reader, floors and alert helper it calls) and before
-- 0287. Needs 0017/0019 (render_jobs), 0076 (scene_regenerations, render_jobs.scene_regeneration_id), 0018 (accessible_channel_ids),
-- 0036 (creative_refuse), 0031/0042 (api_err, api_finish, api_idem_end) and the bodies it patches: 0196's api_create_video and
-- oauth_create_video, 0226's approve_storyboard, request_scene_regenerate and start_series_episode.
-- Rollback: docs/sql/rollback_0285_channel_vendor_balance_gate.sql (owner-applied).
--
-- EVIDENCE (read on #1271's branch, 9b276f6f).
--   * Every channel-pipeline hold is taken in the database before the run's vendors are called: reserve_credits ('rj-'/'gh-' holds)
--     from approve_storyboard, request_scene_regenerate, start_series_episode, oauth_create_video and /api/agent/run (the agent run:
--     the route reserves, then inserts the render_jobs row in a second request), and an API balance hold ('ah-') in
--     api_create_video. None of them reads a vendor balance; 0273 covers creative_jobs only (its header §d).
--   * The vendors are chosen at run time by main.py: the voice from the channel's agent_config.tts_provider (0005) or, when the
--     channel names none, the runner's TTS_PROVIDER / ElevenLabs key (config.py); the footage from the run's video_provider /
--     image_provider or the runner's CHRONOS_* defaults. The database can read the first of each pair, never the second.
--   * request_repurpose ('rp-' hold) cuts clips from the existing master with ffmpeg (modules/repurpose.py calls no vendor with a
--     balance): there is nothing for this gate to read, so it is not patched. Recorded here so the omission is a decision.
--
-- POLICY (Atlas's, as 0273's).
--   run_vendor_balance_state(channel, kind, params, scene_provider, voice_fallback) lists the vendors the run will spend on, as far as
--   the database can know them, and asks 0273's provider_balance_state for each:
--     voice    kind 'daily': agent_config ->> 'tts_provider' of the channel row. When the channel names none, p_voice_fallback (the
--              queue worker passes the provider its runner resolves); with no fallback the voice reads `unresolved`.
--     video    params ->> 'video_provider' when the run names one (a string).
--     image    params ->> 'image_provider' when the run names one (a string).
--     scene    kind 'repair': the scene's generator (scene_regenerations.provider, or p_scene_provider).
--   The run's state is the worst of them: empty > low > unknown > unresolved > ok > unchecked.
--     empty / low   REFUSED before any hold: NS400 `provider_unavailable` (HTTP 503 on the API and the connected apps). The words name
--                   the role ("the voice service this run is made with"), never the vendor's money (BR-L-021).
--     unknown       PROCEEDS; recorded on the job as `unknown` (never "ok", never "empty": rule 5); provider.balance_unknown alert.
--     unresolved    PROCEEDS; recorded: the channel names no voice provider, so the database could not ask. The queue worker asks
--                   again before the run spends anything, with the provider its runner resolves (modules/vendor_balance_gate.py).
--     ok/unchecked  proceed, recorded.
--
-- WHERE IT RUNS.
--   a. run_vendor_balance_gate(channel, kind, params, scene_provider): THE shared pre-hold gate. Refuses empty/low, alerts unknown.
--      One marked hunk, placed before the hold (and before the exempt branch, so a platform-paid run is gated too) in:
--        approve_storyboard (0226; approve_storyboard_at calls it), request_scene_regenerate (0226), start_series_episode (0226).
--   b. api_create_video, oauth_create_video (0196): one marked hunk each, after the request's own checks and 0196's adult check and
--      before the concurrency lock, the price and the hold: a typed 503 `provider_unavailable` (their `when others` block would turn a
--      raise into a 500 "retry").
--   c. run_vendor_balance_check(channel, params): the agent run's door. /api/agent/run (Run now, queue and Actions) calls it as the
--      signed-in user BEFORE reserve_credits: the route holds in one request and inserts the job in another, so a refusal at the
--      insert would leave the hold open until it expires. An admin of the channel only (accessible_channel_ids('admin')); answers
--      {"ok": true} or the refusal, never a state, an amount or a vendor.
--   d. render_jobs, AFTER INSERT (render_jobs_vendor_balance): every queued run goes through the gate once more and its state is
--      recorded in render_job_vendor_balance. On the paths above this restates the refusal (in the same transaction as the hold, so
--      nothing is held); it is the last word for any other writer of a render_jobs row.
--   e. Second layer, outside the database: the queue worker asks run_vendor_balance_state with the service key right after the owner's
--      model switch, before it opens the hold or starts main.py (tools/queue_worker.py, modules/vendor_balance_gate.py).
--
-- RECORDED, NOT SHOWN. render_jobs is readable by the channel's members (0019 grants select on the table), so a column there would show
-- a customer that a vendor account is low. The state goes into its own table, render_job_vendor_balance: RLS on, a platform admin
-- may select, the service role may select, nobody writes it but the trigger.
--
-- REPLACES, BY ANCHOR (0273's technique, BR-L-221). Each body gets one hunk, "-- 0285 channel vendor balance gate {" ... "-- } 0285",
-- placed at a line that occurs exactly once in it; the file stops and names the function when it does not. A body that already carries
-- its hunk intact at its anchor is left as it is (a replay); one that carries the marker but not this file's hunk is refused, naming
-- the function. The bodies are patched in place from pg_get_functiondef: nothing is retyped.
--
-- APPLYING (the repository's rule: docs/MIGRATIONS.md). No BEGIN or COMMIT: the runner's transaction is the file's. The guard comes
-- first; everything after it is idempotent (a second run is a no-op).

set local lock_timeout = '5s';

-- ───────────────────────────────────────────────────────────────────────────
-- 0. Prerequisites
-- ───────────────────────────────────────────────────────────────────────────

do $$
begin
  if to_regprocedure('public.provider_balance_state(text)') is null
     or to_regprocedure('public.provider_balance_alert(text, jsonb)') is null
     or to_regclass('public.provider_balance_floors') is null then
    raise exception '0285 needs 0273 (provider_balance_state, provider_balance_alert, provider_balance_floors): apply 0273 first';
  end if;
  if to_regclass('public.render_jobs') is null or to_regclass('public.channels') is null
     or to_regclass('public.scene_regenerations') is null
     or to_regprocedure('public.accessible_channel_ids(text)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null
     or to_regprocedure('public.api_err(integer, text, text, jsonb)') is null
     or to_regprocedure('public.api_finish(jsonb, jsonb, bigint)') is null
     or to_regprocedure('public.api_idem_end(jsonb, text, jsonb)') is null then
    raise exception '0285 needs 0017, 0018, 0031/0042, 0036 and 0076 (render_jobs, accessible_channel_ids, api_err, creative_refuse, scene_regenerations): apply them first';
  end if;
  if to_regprocedure('public.approve_storyboard(uuid, numeric, text)') is null
     or to_regprocedure('public.request_scene_regenerate(text, text, text, text, numeric, text)') is null
     or to_regprocedure('public.start_series_episode(uuid, numeric, text, boolean)') is null
     or to_regprocedure('public.api_create_video(text, text, jsonb, text, text, text)') is null
     or to_regprocedure('public.oauth_create_video(text, text, jsonb, text, text)') is null then
    raise exception '0285 needs 0196 (api_create_video, oauth_create_video) and 0226 (approve_storyboard, request_scene_regenerate, start_series_episode): apply them first';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. What a run will spend on, and the state of each vendor account
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.run_vendor_balance_state(p_channel text, p_kind text, p_params jsonb,
                                                           p_scene_provider text default null,
                                                           p_voice_fallback text default null) returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p       jsonb := case when jsonb_typeof(p_params) = 'object' then p_params else '{}'::jsonb end;
  cfg     jsonb;
  voice   text;
  vendors jsonb := '[]'::jsonb;
  v       jsonb;
  worst   jsonb;
  rk      integer;
  top     integer := -1;
  r       record;
begin
  -- The vendors, as far as the database can know them (header, POLICY). A name is the pipeline's own provider id, which is the id
  -- modules/provider_balance.py writes its readings under (elevenlabs, runway, leonardo).
  for r in
    select x.role_, lower(btrim(x.prov)) as prov
      from (
        select 'voice'::text as role_,
               coalesce(nullif(btrim(coalesce(
                 (select case when jsonb_typeof(c.agent_config -> 'tts_provider') = 'string' then c.agent_config ->> 'tts_provider' end
                    from public.channels c where c.channel_id = p_channel), '')), ''),
                        nullif(btrim(coalesce(p_voice_fallback, '')), '')) as prov
         where coalesce(p_kind, '') = 'daily'
        union all
        select 'video', p ->> 'video_provider' where jsonb_typeof(p -> 'video_provider') = 'string'
        union all
        select 'image', p ->> 'image_provider' where jsonb_typeof(p -> 'image_provider') = 'string'
        union all
        select 'scene', p_scene_provider where coalesce(p_kind, '') = 'repair' and nullif(btrim(coalesce(p_scene_provider, '')), '') is not null
      ) x
  loop
    if r.prov is null or r.prov = '' then
      -- Only the voice can be unnamed here: the channel names no tts_provider and the caller had no fallback. Not "unchecked": the
      -- database did not ask anyone (rule 5).
      v := jsonb_build_object('role', r.role_, 'state', 'unresolved', 'provider', null);
    else
      v := public.provider_balance_state(r.prov) || jsonb_build_object('role', r.role_);
    end if;
    vendors := vendors || jsonb_build_array(v);
    rk := case v ->> 'state' when 'empty' then 5 when 'low' then 4 when 'unknown' then 3 when 'unresolved' then 2 when 'ok' then 1 else 0 end;
    if rk > top then
      top := rk;
      worst := v;
    end if;
  end loop;
  return jsonb_build_object('state', coalesce(worst ->> 'state', 'unchecked'), 'role', worst ->> 'role',
                            'provider', worst ->> 'provider', 'vendors', vendors);
end
$$;

comment on function public.run_vendor_balance_state(text, text, jsonb, text, text) is
  'Migration 0285: the vendor accounts a channel-pipeline run will spend on (voice: the channel''s tts_provider or the fallback; video/image: the run''s named providers; scene: a repair''s generator) and 0273''s state of each: {state (worst of empty, low, unknown, unresolved, ok, unchecked), role, provider, vendors}. Service role only (the queue worker); internal callers run as the definer.';

-- THE shared gate. Refuses known-empty and known-low before anything is held; tells the operator about an unknown one; returns the state.
create or replace function public.run_vendor_balance_gate(p_channel text, p_kind text, p_params jsonb,
                                                          p_scene_provider text default null) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  st jsonb := public.run_vendor_balance_state(p_channel, p_kind, p_params, p_scene_provider, null);
  v  jsonb;
begin
  if st ->> 'state' in ('low', 'empty') then
    -- The role, never the vendor's money (BR-L-021). The operator was told when the reading or the floor closed the vendor (0273's
    -- triggers): this refusal aborts its own transaction and could write nothing.
    perform public.creative_refuse('provider_unavailable',
      format('the %s service this run is made with is temporarily unavailable from its provider: nothing was held; try again later',
             st ->> 'role'));
  end if;
  for v in select e from jsonb_array_elements(st -> 'vendors') e where e ->> 'state' = 'unknown' loop
    begin
      perform public.provider_balance_alert('provider.balance_unknown', v);
    exception when others then
      -- An alert must never cost the run: said in the database log.
      raise warning '0285: the vendor balance alert for % was not written (%)', v ->> 'provider', sqlstate;
    end;
  end loop;
  return st;
end
$$;

-- The agent run's door (header, WHERE c): asked by /api/agent/run as the signed-in user before reserve_credits. An admin of the channel
-- only; the answer is {"ok": true} or the refusal, never a state.
create or replace function public.run_vendor_balance_check(p_channel text, p_params jsonb default '{}'::jsonb) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if p_channel is null or p_channel not in (select public.accessible_channel_ids('admin')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform public.run_vendor_balance_gate(p_channel, 'daily', p_params, null);
  return jsonb_build_object('ok', true);
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The record of what was known when a run was queued (never readable by members)
-- ───────────────────────────────────────────────────────────────────────────

create table if not exists public.render_job_vendor_balance (
  render_job_id bigint primary key references public.render_jobs (id) on delete cascade,
  state         text not null check (state in ('ok', 'low', 'empty', 'unknown', 'unresolved', 'unchecked')),
  vendors       jsonb not null default '[]'::jsonb check (jsonb_typeof(vendors) = 'array'),
  recorded_at   timestamptz not null default now()
);

comment on table public.render_job_vendor_balance is
  'Migration 0285: the vendor accounts'' state (run_vendor_balance_state) when a channel-pipeline run was queued. unknown = not verified (stale or never measured), unresolved = the channel names no voice provider (the queue worker asks again with the one its runner resolves); neither is "enough". Platform admins and the service role read it; members never do (render_jobs is theirs to read).';

alter table public.render_job_vendor_balance enable row level security;
revoke all on public.render_job_vendor_balance from public, anon, authenticated, service_role;
grant select on public.render_job_vendor_balance to authenticated;
grant select on public.render_job_vendor_balance to service_role;
drop policy if exists render_job_vendor_balance_select on public.render_job_vendor_balance;
create policy render_job_vendor_balance_select on public.render_job_vendor_balance
  for select to authenticated using ((select public.is_platform_admin()));

create or replace function public.render_jobs_vendor_balance() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
declare
  scene text;
  st    jsonb;
begin
  if new.scene_regeneration_id is not null then
    select r.provider into scene from public.scene_regenerations r where r.id = new.scene_regeneration_id;
  end if;
  -- Refuses known-empty/low (the whole insert, and with it the hold taken in the same transaction, is undone).
  st := public.run_vendor_balance_gate(new.channel_id, new.kind, new.params, scene);
  insert into public.render_job_vendor_balance (render_job_id, state, vendors)
  values (new.id, st ->> 'state', coalesce(st -> 'vendors', '[]'::jsonb))
  on conflict (render_job_id) do nothing;
  return null;
end
$$;

create or replace trigger render_jobs_vendor_balance after insert on public.render_jobs
  for each row execute function public.render_jobs_vendor_balance();

-- ───────────────────────────────────────────────────────────────────────────
-- 3. The patched bodies: one marked hunk each, placed by an anchor line, checked in place
-- ───────────────────────────────────────────────────────────────────────────

do $patch$
declare
  r      record;
  def    text;
  src    text;
  marker constant text := '-- 0285 channel vendor balance gate {';
  n      integer;
begin
  for r in select * from (values
    -- a. approve_storyboard: before the exempt branch that prices and holds (a platform-paid approval is gated too).
    ('public.approve_storyboard(uuid, numeric, text)', 'approve_storyboard',
     $a$  if not public.credits_exempt(v_org) then
    if p_amount is null then
$a$,
     $h$  -- 0285 channel vendor balance gate {
  -- A vendor this run is configured to spend on (the channel's voice) is known to be empty or below its floor: refused before
  -- anything is held, with a word that names no money. Unknown goes on and is recorded on the job (render_job_vendor_balance).
  perform public.run_vendor_balance_gate(sb.channel_id, 'daily', '{}'::jsonb, null);
  -- } 0285
$h$),
    -- b. request_scene_regenerate: the scene's generator, before it is priced and held.
    ('public.request_scene_regenerate(text, text, text, text, numeric, text)', 'request_scene_regenerate',
     $a$  v_exempt := public.credits_exempt(v_org);
$a$,
     $h$  -- 0285 channel vendor balance gate {
  -- The generator this scene would be made with is known to be empty or below its floor: refused before it is priced or held.
  perform public.run_vendor_balance_gate(v.channel_id, 'repair', '{}'::jsonb, plan ->> 'provider');
  -- } 0285
$h$),
    -- c. start_series_episode: before the price and the hold (and before the exempt branch skips them).
    ('public.start_series_episode(uuid, numeric, text, boolean)', 'start_series_episode',
     $a$  if not v_ex then
    v_price := public.series_episode_price(ep.duration_s);
$a$,
     $h$  -- 0285 channel vendor balance gate {
  -- The channel's voice vendor is known to be empty or below its floor: refused before the price and the hold.
  perform public.run_vendor_balance_gate(pl.channel_id, 'daily', '{}'::jsonb, null);
  -- } 0285
$h$),
    -- d. api_create_video: after the request's own checks and 0196's adult check, before the concurrency lock, the price and the hold.
    ('public.api_create_video(text, text, jsonb, text, text, text)', 'api_create_video',
     $a$    -- Concurrency, under a per-organization lock so two creates cannot both
$a$,
     $h$    -- 0285 channel vendor balance gate {
    -- A typed 503, never a raise: this block's "when others" would answer a raise as a 500 "retry".
    if public.run_vendor_balance_state(ch.channel_id, 'daily', v_p, null, null) ->> 'state' in ('low', 'empty') then
      return public.api_finish(ctx, public.api_idem_end(ctx, p_idem_key, public.api_err(503, 'provider_unavailable',
        'A service this video is made with is temporarily unavailable from its provider. Nothing was held or charged. Try again later.')));
    end if;
    -- } 0285
$h$),
    -- e. oauth_create_video: the same place (a replay of a job made before is answered above it, as that job).
    ('public.oauth_create_video(text, text, jsonb, text, text)', 'oauth_create_video',
     $a$    -- A limit of 0 is a read-only connection, whoever pays: the operator's exempt
$a$,
     $h$    -- 0285 channel vendor balance gate {
    -- A typed 503, never a raise: this block's "when others" would answer a raise as a 500 "retry".
    if public.run_vendor_balance_state(ch.channel_id, 'daily', v_p, null, null) ->> 'state' in ('low', 'empty') then
      return public.api_finish(ctx, public.api_err(503, 'provider_unavailable',
        'A service this video is made with is temporarily unavailable from its provider. Nothing was held or charged. Try again later.'));
    end if;
    -- } 0285
$h$)) v(sig, fn, anchor, hunk)
  loop
    def := pg_get_functiondef(to_regprocedure(r.sig));
    if strpos(def, marker) = 0 then
      n := (length(def) - length(replace(def, r.anchor, ''))) / length(r.anchor);
      if n <> 1 then
        raise exception '0285: the live % has % copies of its anchor line, not one (%): read it with pg_get_functiondef and compare with 0196/0226',
          r.fn, n, split_part(r.anchor, chr(10), 1);
      end if;
      execute replace(def, r.anchor, r.hunk || r.anchor);
    elsif strpos(def, r.hunk || r.anchor) = 0 then
      -- A replay finds its own hunk and leaves the body alone; a marker without the hunk this file writes was edited by hand.
      raise exception '0285: % carries the 0285 marker but not 0285''s hunk, intact, at its anchor (altered since it was applied): read it with pg_get_functiondef and compare', r.fn;
    end if;
    select prosrc into src from pg_proc where oid = to_regprocedure(r.sig);
    if (length(src) - length(replace(src, marker, ''))) / length(marker) <> 1 or strpos(src, r.hunk || r.anchor) = 0 then
      raise exception '0285 end state: % does not carry the gate exactly once, right before its anchor', r.fn;
    end if;
  end loop;
end $patch$;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. Grants (restated on every run)
-- ───────────────────────────────────────────────────────────────────────────

revoke all on function public.run_vendor_balance_state(text, text, jsonb, text, text) from public, anon, authenticated, service_role;
grant execute on function public.run_vendor_balance_state(text, text, jsonb, text, text) to service_role;
revoke all on function public.run_vendor_balance_gate(text, text, jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.run_vendor_balance_check(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.run_vendor_balance_check(text, jsonb) to authenticated;
revoke all on function public.render_jobs_vendor_balance() from public, anon, authenticated, service_role;
-- The patched bodies keep their grants (create or replace keeps an ACL); restated as 0196/0226 left them.
revoke all on function public.api_create_video(text, text, jsonb, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.api_create_video(text, text, jsonb, text, text, text) to anon;

-- ───────────────────────────────────────────────────────────────────────────
-- End state (the hunks are checked in place in section 3)
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.run_vendor_balance_state(text, text, jsonb, text, text)', 'EXECUTE')
       or has_function_privilege(r, 'public.run_vendor_balance_gate(text, text, jsonb, text)', 'EXECUTE')
       or has_function_privilege(r, 'public.render_jobs_vendor_balance()', 'EXECUTE')
       or has_table_privilege(r, 'public.render_job_vendor_balance', 'INSERT')
       or has_table_privilege(r, 'public.render_job_vendor_balance', 'UPDATE')
       or has_table_privilege(r, 'public.render_job_vendor_balance', 'DELETE') then
      raise exception '0285 end state: % can reach the run vendor gate''s state, its writer or its record', r;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.run_vendor_balance_check(text, jsonb)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.run_vendor_balance_check(text, jsonb)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.run_vendor_balance_state(text, text, jsonb, text, text)', 'EXECUTE') then
    raise exception '0285 end state: the check is not exactly the signed-in user''s, or the worker cannot read the state';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.render_job_vendor_balance'::regclass) then
    raise exception '0285 end state: render_job_vendor_balance has no row-level security';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'render_jobs_vendor_balance' and tgrelid = 'public.render_jobs'::regclass
                                             and not tgisinternal) then
    raise exception '0285 end state: render_jobs has no vendor balance trigger';
  end if;
end $$;

-- Verify (the SQL editor, after applying; every column should read true):
--   select
--     (select count(*) = 5 from pg_proc where pronamespace = 'public'::regnamespace
--        and proname in ('approve_storyboard', 'request_scene_regenerate', 'start_series_episode', 'api_create_video', 'oauth_create_video')
--        and position('0285 channel vendor balance gate {' in prosrc) > 0) as five_bodies_gated,
--     exists (select 1 from pg_trigger where tgname = 'render_jobs_vendor_balance' and not tgisinternal) as job_gate_on,
--     not has_function_privilege('authenticated', 'public.run_vendor_balance_state(text,text,jsonb,text,text)', 'EXECUTE') as members_cannot_read_state,
--     not has_table_privilege('anon', 'public.render_job_vendor_balance', 'SELECT') as anon_reads_no_record,
--     (select relrowsecurity from pg_class where oid = 'public.render_job_vendor_balance'::regclass) as record_rls_on;
--   -- What a run on a channel would read right now (state per vendor):
--   select public.run_vendor_balance_state('<channel id>', 'daily', '{}'::jsonb, null, null);
