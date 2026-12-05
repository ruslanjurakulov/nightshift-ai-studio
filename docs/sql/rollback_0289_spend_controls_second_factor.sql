-- rollback_0289_spend_controls_second_factor.sql — puts back the six bodies 0289 replaced, exactly as 0199, 0081 and 0090 left
-- them. Owner-applied, in the Supabase SQL editor, only to undo 0289. It reopens BR-1286-03's spend-control part and BR-1289-04.
--
-- HOW. One DO block, so it is one transaction even when run statement by statement: every check first (each body must be
-- 0289's or already the original, owned by postgres as SECURITY DEFINER with its search_path; anything else is refused by
-- name), then each body 0289 wrote is read back with pg_get_functiondef, 0289's marked lines are taken out, and the result
-- is checked against the original md5 before the block ends. A body that is already the original is left alone, so
-- running this twice is safe. Grants and settings are kept by create or replace and asserted at the end.

do $rb$
declare
  h    text;
  def  text;
  pair text[];
begin
  -- 1. Checks: nothing has changed yet.
  foreach pair slice 1 in array array[
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5', 'ee9b02b1fc8bd4bf22697aa51a49f6c7'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9', '3f6ed9d94cbc9e3ccb7f4148872bdf3b'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988', '7e88cd31bfeaefa7b1b0340fae635920'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f', 'ea06f29efa70627a028c51f415ad5d2c'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1', '76f170ab1c14d617b3a4e8fbe4ecb7e9'],
    ['public.set_inbox_org_share(integer)', '9b17b3f30b4c7130687b71020949c210', '256b5debe38a766ed46f1295c6011c1f']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is null or h <> all (array[pair[2], pair[3]]) then
      raise exception 'rollback 0289: % is neither 0289''s body nor the original (md5 %): read the live body first', pair[1], coalesce(h, 'missing');
    end if;
    if not exists (select 1 from pg_proc p
                    where p.oid = to_regprocedure(pair[1])
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array['search_path=public, pg_temp']) then
      raise exception 'rollback 0289: % is not owned by postgres as SECURITY DEFINER with search_path public, pg_temp', pair[1];
    end if;
  end loop;

  -- BR-1289-09 (a): PostgREST picks an overload by its parameter names, so a second function with one of these six names
  -- would be a door this rollback cannot see. Only the six exact signatures may exist.
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid) into h
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('ai_chat_set_limits', 'ai_chat_set_model', 'ai_chat_set_pilot', 'ai_chat_set_plan_cap',
                       'set_inbox_quota_ceiling', 'set_inbox_org_share')
     and replace(p.oid::regprocedure::text, ' ', '') <> all (array['ai_chat_set_limits(integer,integer,integer,integer)', 'ai_chat_set_model(text)', 'ai_chat_set_pilot(uuid,boolean)', 'ai_chat_set_plan_cap(text,integer)', 'set_inbox_quota_ceiling(integer)', 'set_inbox_org_share(integer)']);
  if h is not null then
    raise exception 'rollback 0289: another overload of a gated name exists, outside the gate: %', h;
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
      raise exception 'rollback 0289: % is not postgres''s SECURITY DEFINER body (md5 %, %): read the live function first', pair[1], pair[2], pair[3];
    end if;
  end loop;

  -- 2. Bodies: 0289's minus its marked lines.
  -- ai_chat_set_limits
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_limits(integer, integer, integer, integer)');
  if h = 'ee9b02b1fc8bd4bf22697aa51a49f6c7' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI spend limit. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;
  -- ai_chat_set_model
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_model(text)');
  if h = '3f6ed9d94cbc9e3ccb7f4148872bdf3b' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI model. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;
  -- ai_chat_set_pilot
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_pilot(uuid, boolean)');
  if h = '7e88cd31bfeaefa7b1b0340fae635920' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session opens Nightshift AI to no workspace. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;
  -- ai_chat_set_plan_cap
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_plan_cap(text, integer)');
  if h = 'ea06f29efa70627a028c51f415ad5d2c' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no plan's Nightshift AI cap. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;
  -- set_inbox_quota_ceiling
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.set_inbox_quota_ceiling(integer)');
  if h = '76f170ab1c14d617b3a4e8fbe4ecb7e9' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no YouTube quota ceiling. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;
  -- set_inbox_org_share
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.set_inbox_org_share(integer)');
  if h = '256b5debe38a766ed46f1295c6011c1f' then
    execute replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no workspace's share of the YouTube quota. NS401, so the app
  -- says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
  end if;

  -- 3. End state: the originals, every one, with their owner, setting and grants.
  foreach pair slice 1 in array array[
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1'],
    ['public.set_inbox_org_share(integer)', '9b17b3f30b4c7130687b71020949c210']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is distinct from pair[2] then
      raise exception 'rollback 0289 end state: % is not the original (md5 %)', pair[1], coalesce(h, 'missing');
    end if;
    if not exists (select 1 from pg_proc p
                    where p.oid = to_regprocedure(pair[1])
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig = array['search_path=public, pg_temp'])
       or not has_function_privilege('authenticated', to_regprocedure(pair[1]), 'EXECUTE')
       or has_function_privilege('anon', to_regprocedure(pair[1]), 'EXECUTE')
       or has_function_privilege('service_role', to_regprocedure(pair[1]), 'EXECUTE')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                   where p.oid = to_regprocedure(pair[1]) and a.grantee = 0) then
      raise exception 'rollback 0289 end state: % lost its owner, setting or grants', pair[1];
    end if;
  end loop;
end $rb$;
