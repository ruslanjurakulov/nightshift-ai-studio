-- 0289_spend_controls_second_factor.sql — the platform's spend controls ask 0107's second-factor gate, as 0182's set_internal
-- already does. docs/MIGRATIONS.md "0289". Undo: docs/sql/rollback_0289_spend_controls_second_factor.sql (owner-applied).
--
-- EVIDENCE (ledger BR-1286-03, Breach on #1285; BR-1289-04, Breach on #1289). With owner_security_settings.admin_aal2_required
--   on, a platform owner or admin session that proved only a password (aal1), or whose code is older than
--   recent_mfa_minutes, still changed what the platform may spend: Nightshift AI's model, input and daily limits
--   (ai_chat_set_model, ai_chat_set_limits), a plan's daily cap (ai_chat_set_plan_cap), which workspaces may use it
--   (ai_chat_set_pilot), and the comment inbox's daily YouTube quota ceiling and one workspace's share of it
--   (set_inbox_quota_ceiling, set_inbox_org_share).
-- DIAGNOSIS. 0107 put the gate only in its own owner functions. These six check owner_analytics_is_owner() (0199's four) or
--   auth.uid() and is_platform_admin() (0081's and 0090's) and nothing else.
-- CHANGE. Each keeps its first refusal word for word, so a caller refused today (42501) is refused the same way and learns
--   nothing about the gate. Right after it, 0182's three lines:
--     if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'; end if;
--   None of the six admitted the service key or a call with no JWT, and none is widened to one.
-- NOT HERE. The money and catalogue writes of BR-1286-03 (grant_credits, api_adjust_balance, set_friend_invite_settings and
--   the price, billing, model and plan tables) are 0271 (#1015). The operator channel's credential and the OAuth routes
--   (store_operator_channel_token, revoke_channel_token, set_channel_credential; BR-1289-08/02/07, OAuth BR-1289-03/06) are 0292.
-- THE GATE OFF. admin_aal_ok() answers true to everyone while admin_aal2_required is false (the default, and the break-glass),
--   to a caller with no user id, and to an owner or admin with no verified factor: nothing changes for them.
-- LIVE BODY. Each is defined once in the chain (0199, 0081, 0090; no later file replaces it). The md5s (prosrc, white space
--   folded) were read from the files and confirmed against the live project on 2026-12-05. The guard accepts those or this
--   file's own, and refuses anything else by name.
-- THE APP. Nothing in the Command Center, the worker or the MCP server calls these six today, so there is no screen to change.
-- APPLY. Statement by statement is safe: every check is in block 0 and raises before anything changes; what follows is
--   create or replace, revoke/grant as their files set them, and the end-state check. Idempotent: a replay finds this
--   file's bodies, which the guard accepts.

-- 0. Every check, before anything changes. The Supabase integration applies a merged file statement by statement with no
--    wrapping transaction, so this one block is the only place a refusal can still leave the database untouched.
do $$
declare
  h    text;
  pair text[];
begin
  if to_regprocedure('public.admin_aal_ok()') is null or to_regprocedure('public.is_platform_admin()') is null
     or to_regprocedure('public.owner_analytics_is_owner()') is null then
    raise exception '0289 needs 0018 (is_platform_admin), 0107 (admin_aal_ok) and 0182 (owner_analytics_is_owner): apply them first';
  end if;
  foreach pair slice 1 in array array[
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5', 'ee9b02b1fc8bd4bf22697aa51a49f6c7', '0199'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9', '3f6ed9d94cbc9e3ccb7f4148872bdf3b', '0199'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988', '7e88cd31bfeaefa7b1b0340fae635920', '0199'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f', 'ea06f29efa70627a028c51f415ad5d2c', '0199'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1', '76f170ab1c14d617b3a4e8fbe4ecb7e9', '0081'],
    ['public.set_inbox_org_share(integer)', '9b17b3f30b4c7130687b71020949c210', '256b5debe38a766ed46f1295c6011c1f', '0090']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is null or h <> all (array[pair[2], pair[3]]) then
      raise exception '0289: % is neither %''s body nor 0289''s (md5 %): read the live body first', pair[1], pair[4], coalesce(h, 'missing');
    end if;
    -- create or replace keeps the owner, SECURITY DEFINER and the setting it finds: they must already be right.
    if not exists (select 1 from pg_proc p
                    where p.oid = to_regprocedure(pair[1])
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array['search_path=public, pg_temp']) then
      raise exception '0289: % is not owned by postgres as SECURITY DEFINER with search_path public, pg_temp', pair[1];
    end if;
  end loop;
  -- BR-1289-09 (a): PostgREST picks an overload by its parameter names, so a second function with one of these six names
  -- would be a door without the gate. Only the six exact signatures may exist.
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid) into h
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('ai_chat_set_limits', 'ai_chat_set_model', 'ai_chat_set_pilot', 'ai_chat_set_plan_cap',
                       'set_inbox_quota_ceiling', 'set_inbox_org_share')
     and replace(p.oid::regprocedure::text, ' ', '') <> all (array['ai_chat_set_limits(integer,integer,integer,integer)', 'ai_chat_set_model(text)', 'ai_chat_set_pilot(uuid,boolean)', 'ai_chat_set_plan_cap(text,integer)', 'set_inbox_quota_ceiling(integer)', 'set_inbox_org_share(integer)']);
  if h is not null then
    raise exception '0289: another overload of a gated name exists, outside the gate: %', h;
  end if;
  -- BR-1289-09 (b): the gate and the first refusals the six trust. Whoever owns them could replace them with select true
  -- after this file; they must be postgres's SECURITY DEFINER bodies, with the setting and body md5 the live project has.
  foreach pair slice 1 in array array[
    ['public.admin_aal_ok()', '34899de88b814e1a8310f61f40bb1b66', 'search_path=public, pg_temp'],
    ['public.is_platform_admin()', 'c9909d30bf2e069ed8c56a03aa1a537d', 'search_path=public'],
    ['public.owner_analytics_is_owner()', 'f15d88e6a0c0c54cd2f34bffa23966af', 'search_path=public, pg_temp']
  ] loop
    if not exists (select 1 from pg_proc p
                    where p.oid = to_regprocedure(pair[1])
                      and md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) = pair[2]
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array[pair[3]]) then
      raise exception '0289: % is not postgres''s SECURITY DEFINER body (md5 %, %): read the live function first', pair[1], pair[2], pair[3];
    end if;
  end loop;
end $$;

-- 1. ai_chat_set_limits: 0199's body, with the second-factor check right after the existing refusal.
create or replace function public.ai_chat_set_limits(p_max_input_chars integer, p_per_user_daily integer, p_global_daily integer,
                                                    p_sessions_per_user_daily integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI spend limit. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  update public.ai_chat_settings
     set max_input_chars = coalesce(p_max_input_chars, max_input_chars),
         per_user_daily = coalesce(p_per_user_daily, per_user_daily),
         global_daily = coalesce(p_global_daily, global_daily),
         sessions_per_user_daily = coalesce(p_sessions_per_user_daily, sessions_per_user_daily),
         updated_by = auth.uid(), updated_at = now()
   where id;
  return public.ai_chat_owner_settings();
end
$$;

revoke all on function public.ai_chat_set_limits(integer, integer, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_set_limits(integer, integer, integer, integer) to authenticated;

-- 2. ai_chat_set_model: 0199's body, with the second-factor check right after the existing refusal.
create or replace function public.ai_chat_set_model(p_model text) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI model. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  -- A text model the registry knows. Whether it is on sale right now is asked on every turn (sellable_models), never assumed here.
  if not exists (select 1 from public.model_registry m where m.id = p_model and 'describe' = any (m.capabilities)) then
    perform public.creative_refuse('invalid_params', 'not a text model the registry knows');
  end if;
  update public.ai_chat_settings set model = p_model, updated_by = auth.uid(), updated_at = now() where id;
  return (select jsonb_build_object('model', model, 'max_input_chars', max_input_chars) from public.ai_chat_settings where id);
end
$$;

revoke all on function public.ai_chat_set_model(text) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_set_model(text) to authenticated;

-- 3. ai_chat_set_pilot: 0199's body, with the second-factor check right after the existing refusal.
create or replace function public.ai_chat_set_pilot(p_org uuid, p_on boolean) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session opens Nightshift AI to no workspace. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_org is null or not exists (select 1 from public.organizations o where o.id = p_org) then
    perform public.creative_refuse('invalid_params', 'a workspace that exists');
  end if;
  if coalesce(p_on, false) then
    insert into public.ai_chat_pilot_orgs (org_id, added_by) values (p_org, auth.uid()) on conflict (org_id) do nothing;
  else
    delete from public.ai_chat_pilot_orgs where org_id = p_org;
  end if;
  return jsonb_build_object('pilot', coalesce(p_on, false));
end
$$;

revoke all on function public.ai_chat_set_pilot(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_set_pilot(uuid, boolean) to authenticated;

-- 4. ai_chat_set_plan_cap: 0199's body, with the second-factor check right after the existing refusal.
create or replace function public.ai_chat_set_plan_cap(p_plan text, p_per_day integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'owner only' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no plan's Nightshift AI cap. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_per_day is null or p_per_day < 0 or p_per_day > 10000 or not exists (select 1 from public.plans p where p.id = p_plan) then
    perform public.creative_refuse('invalid_params', 'a known plan and a cap between 0 and 10000');
  end if;
  insert into public.ai_chat_plan_caps (plan_id, per_day, updated_by, updated_at) values (p_plan, p_per_day, auth.uid(), now())
  on conflict (plan_id) do update set per_day = excluded.per_day, updated_by = excluded.updated_by, updated_at = now();
  return (select jsonb_object_agg(plan_id, per_day) from public.ai_chat_plan_caps);
end
$$;

revoke all on function public.ai_chat_set_plan_cap(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_set_plan_cap(text, integer) to authenticated;

-- 5. set_inbox_quota_ceiling: 0081's body, with the second-factor check right after the existing refusal.
create or replace function public.set_inbox_quota_ceiling(p_units integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no YouTube quota ceiling. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_units is null or p_units < 0 or p_units > 10000 then
    raise exception 'invalid_ceiling' using errcode = 'NS400', detail = 'between 0 and 10000';
  end if;
  update public.inbox_settings set daily_quota_ceiling = p_units, updated_by = auth.uid(), updated_at = now() where id;
  return jsonb_build_object('daily_quota_ceiling', p_units, 'remaining', public.inbox_quota_remaining());
end
$$;

revoke all on function public.set_inbox_quota_ceiling(integer) from public, anon, authenticated, service_role;
grant execute on function public.set_inbox_quota_ceiling(integer) to authenticated;

-- 6. set_inbox_org_share: 0090's body, with the second-factor check right after the existing refusal.
create or replace function public.set_inbox_org_share(p_percent integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no workspace's share of the YouTube quota. NS401, so the app
  -- says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_percent is null or p_percent < 1 or p_percent > 100 then
    raise exception 'invalid_share' using errcode = 'NS400', detail = 'between 1 and 100';
  end if;
  update public.inbox_settings set org_share_percent = p_percent, updated_by = auth.uid(), updated_at = now() where id;
  return jsonb_build_object('org_share_percent', p_percent);
end
$$;

revoke all on function public.set_inbox_org_share(integer) from public, anon, authenticated, service_role;
grant execute on function public.set_inbox_org_share(integer) to authenticated;

-- 7. End state: every body, owner, setting and grant as this file leaves them.
do $$
declare
  pair text[];
  fn   oid;
  got  text;
begin
  foreach pair slice 1 in array array[
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'ee9b02b1fc8bd4bf22697aa51a49f6c7'],
    ['public.ai_chat_set_model(text)', '3f6ed9d94cbc9e3ccb7f4148872bdf3b'],
    ['public.ai_chat_set_pilot(uuid, boolean)', '7e88cd31bfeaefa7b1b0340fae635920'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'ea06f29efa70627a028c51f415ad5d2c'],
    ['public.set_inbox_quota_ceiling(integer)', '76f170ab1c14d617b3a4e8fbe4ecb7e9'],
    ['public.set_inbox_org_share(integer)', '256b5debe38a766ed46f1295c6011c1f']
  ] loop
    fn := to_regprocedure(pair[1]);
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p where p.oid = fn;
    if got is distinct from pair[2] then
      raise exception '0289 end state: % does not hold this file''s body (md5 %)', pair[1], coalesce(got, 'missing');
    end if;
    if not exists (select 1 from pg_proc p
                    where p.oid = fn
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array['search_path=public, pg_temp']) then
      raise exception '0289 end state: % is not owned by postgres as SECURITY DEFINER with search_path public, pg_temp', pair[1];
    end if;
    if not has_function_privilege('authenticated', fn, 'EXECUTE')
       or has_function_privilege('anon', fn, 'EXECUTE')
       or has_function_privilege('service_role', fn, 'EXECUTE')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = fn and a.grantee = 0) then
      raise exception '0289 end state: % has the wrong grants (authenticated only)', pair[1];
    end if;
  end loop;
  -- BR-1289-09 (a): PostgREST picks an overload by its parameter names, so a second function with one of these six names
  -- would be a door without the gate. Only the six exact signatures may exist.
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid) into got
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('ai_chat_set_limits', 'ai_chat_set_model', 'ai_chat_set_pilot', 'ai_chat_set_plan_cap',
                       'set_inbox_quota_ceiling', 'set_inbox_org_share')
     and replace(p.oid::regprocedure::text, ' ', '') <> all (array['ai_chat_set_limits(integer,integer,integer,integer)', 'ai_chat_set_model(text)', 'ai_chat_set_pilot(uuid,boolean)', 'ai_chat_set_plan_cap(text,integer)', 'set_inbox_quota_ceiling(integer)', 'set_inbox_org_share(integer)']);
  if got is not null then
    raise exception '0289 end state: another overload of a gated name exists, outside the gate: %', got;
  end if;
  -- BR-1289-09 (b): the gate and the first refusals the six trust. Whoever owns them could replace them with select true
  -- after this file; they must be postgres's SECURITY DEFINER bodies, with the setting and body md5 the live project has.
  foreach pair slice 1 in array array[
    ['public.admin_aal_ok()', '34899de88b814e1a8310f61f40bb1b66', 'search_path=public, pg_temp'],
    ['public.is_platform_admin()', 'c9909d30bf2e069ed8c56a03aa1a537d', 'search_path=public'],
    ['public.owner_analytics_is_owner()', 'f15d88e6a0c0c54cd2f34bffa23966af', 'search_path=public, pg_temp']
  ] loop
    if not exists (select 1 from pg_proc p
                    where p.oid = to_regprocedure(pair[1])
                      and md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) = pair[2]
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array[pair[3]]) then
      raise exception '0289 end state: % is not postgres''s SECURITY DEFINER body (md5 %, %): read the live function first', pair[1], pair[2], pair[3];
    end if;
  end loop;
end $$;

-- Read-only check after applying (the SQL editor). Expected: true.
--   select count(*) = 6 from pg_proc p
--    where p.pronamespace = 'public'::regnamespace
--      and p.proname in ('ai_chat_set_limits', 'ai_chat_set_model', 'ai_chat_set_pilot', 'ai_chat_set_plan_cap',
--                        'set_inbox_quota_ceiling', 'set_inbox_org_share')
--      and position('admin_aal_ok()' in p.prosrc) > 0;
