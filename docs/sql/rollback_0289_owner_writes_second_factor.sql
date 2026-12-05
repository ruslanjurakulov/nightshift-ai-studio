-- rollback_0289_owner_writes_second_factor.sql — puts back the bodies and policies 0289 replaced, exactly as 0020, 0031,
-- 0033, 0035, 0081, 0092, 0115 and 0199 left them. Owner-applied, in the Supabase SQL editor, only to undo 0289.
--
-- WHAT IT UNDOES. With the gate on, a password-only (aal1) or stale owner/admin session can again mint credits through
-- grant_credits, change prices and spend controls, and seal an operator channel token (ledger BR-1286-03 opens again).
-- The Command Center keeps working either way: it reads NS401 only when the database sends it.
--
-- HOW. One DO block, so it is one transaction even when run statement by statement: every check first (each body must be
-- 0289's or already the original, each policy likewise, anything else is refused by name), then each body 0289 wrote is
-- read back with pg_get_functiondef, 0289's marked lines are taken out, and the result is checked against the original md5
-- before the block ends. A body or policy that is already the original is left alone, so running this twice is safe.
-- store_operator_channel_token's original token pattern holds two backslashes; they are spelled chr(92) here.

do $rb$
declare
  h    text;
  def  text;
  pair text[];
  pol  record;
  bs_new constant text := $q$tok !~ ('^[' || chr(92) || 'x21-' || chr(92) || 'x7e]+$')$q$;
  bs_old constant text := 'tok !~ ''^[' || chr(92) || 'x21-' || chr(92) || 'x7e]+$''';
begin
  perform set_config('search_path', 'public, pg_temp', true);
  -- 1. Checks: nothing has changed yet.
  foreach pair slice 1 in array array[
    ['public.grant_credits(uuid, numeric, text)', '63108088b6f70a8e1d7fbb8e416aa3ab', '874bdfa750d62a3609fc042b36503eb6', 'grant_credits'],
    ['public.api_adjust_balance(uuid, bigint, text)', '1730db1120c9d2932c0b2045b64c003a', '10ade931c61bad96ed4f2de632206d8e', 'api_adjust_balance'],
    ['public.store_operator_channel_token(text, text, jsonb)', '2c2aa8e7eac6858711d98a509669f192', '7a04ea0edb84b1dbf231efeedf375165', 'store_operator_channel_token'],
    ['public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)', 'c43dfde36e2359e72e446382579f1613', 'd4d46f3010032df296ea36740459b0c1', 'set_friend_invite_settings'],
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5', 'ee9b02b1fc8bd4bf22697aa51a49f6c7', 'ai_chat_set_limits'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9', '3f6ed9d94cbc9e3ccb7f4148872bdf3b', 'ai_chat_set_model'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988', '7e88cd31bfeaefa7b1b0340fae635920', 'ai_chat_set_pilot'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f', 'ea06f29efa70627a028c51f415ad5d2c', 'ai_chat_set_plan_cap'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1', '76f170ab1c14d617b3a4e8fbe4ecb7e9', 'set_inbox_quota_ceiling']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is null or h <> all (array[pair[2], pair[3]]) then
      raise exception 'rollback 0289: % is neither 0289''s body nor the original (md5 %): read the live body first', pair[1], coalesce(h, 'missing');
    end if;
  end loop;
  for pol in
    select * from (values
      ('credit_prices', 'credit_prices_insert', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('credit_prices', 'credit_prices_update', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115'),
      ('credit_prices', 'credit_prices_delete', 'b985f9fc32f14cba9f5fccb1ce0726c8', '7ac383595f7e569ec4b768790fdfa0e7'),
      ('api_prices', 'api_prices_update', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115'),
      ('provider_billing_settings', 'provider_billing_settings_write', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('provider_billing_settings', 'provider_billing_settings_update', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115'),
      ('provider_topups', 'provider_topups_insert', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('model_registry', 'model_registry_admin_update', '4412351e3301e86e412ecdd86f4641d3', 'bef684f347b392f2f4536584c6917115')
    ) v(tbl, name, old_md5, new_md5)
  loop
    select md5(coalesce(x.qual, '') || '|' || coalesce(x.with_check, '')) into h
      from pg_policies x where x.schemaname = 'public' and x.tablename = pol.tbl and x.policyname = pol.name;
    if h is null or h <> all (array[pol.old_md5, pol.new_md5]) then
      raise exception 'rollback 0289: policy % on public.% is neither 0289''s nor the original (md5 %)', pol.name, pol.tbl, coalesce(h, 'missing');
    end if;
  end loop;

  -- 2. Bodies: 0289's minus its marked lines (grants and settings are kept by create or replace).
  -- grant_credits
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.grant_credits(uuid, numeric, text)');
  if h = '874bdfa750d62a3609fc042b36503eb6' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session mints no credits. NS401, so the app says "enter your code".
  -- The worker and the service key (credits_trusted_caller) carry no second factor and are not asked.
  if not public.credits_trusted_caller() and not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.grant_credits(uuid, numeric, text)');
    if h is distinct from '63108088b6f70a8e1d7fbb8e416aa3ab' then
      raise exception 'rollback 0289: public.grant_credits(uuid, numeric, text) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- api_adjust_balance
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.api_adjust_balance(uuid, bigint, text)');
  if h = '10ade931c61bad96ed4f2de632206d8e' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session moves no API balance. NS401, so the app says "enter your code".
  -- The worker and the service key (credits_trusted_caller) carry no second factor and are not asked.
  if not public.credits_trusted_caller() and not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.api_adjust_balance(uuid, bigint, text)');
    if h is distinct from '1730db1120c9d2932c0b2045b64c003a' then
      raise exception 'rollback 0289: public.api_adjust_balance(uuid, bigint, text) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- store_operator_channel_token
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.store_operator_channel_token(text, text, jsonb)');
  if h = '7a04ea0edb84b1dbf231efeedf375165' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session seals no channel credential. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    def := replace(def, bs_new, bs_old);
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.store_operator_channel_token(text, text, jsonb)');
    if h is distinct from '2c2aa8e7eac6858711d98a509669f192' then
      raise exception 'rollback 0289: public.store_operator_channel_token(text, text, jsonb) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- set_friend_invite_settings
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)');
  if h = 'd4d46f3010032df296ea36740459b0c1' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no invite reward or cap. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)');
    if h is distinct from 'c43dfde36e2359e72e446382579f1613' then
      raise exception 'rollback 0289: public.set_friend_invite_settings(boolean, integer, numeric, integer, integer) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- ai_chat_set_limits
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_limits(integer, integer, integer, integer)');
  if h = 'ee9b02b1fc8bd4bf22697aa51a49f6c7' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI spend limit. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_limits(integer, integer, integer, integer)');
    if h is distinct from 'd588b81289e4e6a355746f33f74a9ae5' then
      raise exception 'rollback 0289: public.ai_chat_set_limits(integer, integer, integer, integer) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- ai_chat_set_model
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_model(text)');
  if h = '3f6ed9d94cbc9e3ccb7f4148872bdf3b' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no Nightshift AI model. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_model(text)');
    if h is distinct from '7afce65df91232dcf83d6264e37148d9' then
      raise exception 'rollback 0289: public.ai_chat_set_model(text) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- ai_chat_set_pilot
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_pilot(uuid, boolean)');
  if h = '7e88cd31bfeaefa7b1b0340fae635920' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session opens Nightshift AI to no workspace. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_pilot(uuid, boolean)');
    if h is distinct from 'f1a6ebbb896c8a186dc74c2afd529988' then
      raise exception 'rollback 0289: public.ai_chat_set_pilot(uuid, boolean) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- ai_chat_set_plan_cap
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_plan_cap(text, integer)');
  if h = 'ea06f29efa70627a028c51f415ad5d2c' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no plan's Nightshift AI cap. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.ai_chat_set_plan_cap(text, integer)');
    if h is distinct from 'c186c4f59d5f45cc72a5d423f185913f' then
      raise exception 'rollback 0289: public.ai_chat_set_plan_cap(text, integer) did not come back as the original (md5 %)', h;
    end if;
  end if;
  -- set_inbox_quota_ceiling
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')), pg_get_functiondef(p.oid) into h, def
    from pg_proc p where p.oid = to_regprocedure('public.set_inbox_quota_ceiling(integer)');
  if h = '76f170ab1c14d617b3a4e8fbe4ecb7e9' then
    def := replace(def, $h$  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no YouTube quota ceiling. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
$h$, '');
    execute def;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure('public.set_inbox_quota_ceiling(integer)');
    if h is distinct from 'a4abbea48673384196de2986c06923b1' then
      raise exception 'rollback 0289: public.set_inbox_quota_ceiling(integer) did not come back as the original (md5 %)', h;
    end if;
  end if;

  -- 3. Policies, as their files wrote them.
  alter policy credit_prices_insert on public.credit_prices with check ((select public.is_platform_admin()));
  alter policy credit_prices_update on public.credit_prices using ((select public.is_platform_admin())) with check ((select public.is_platform_admin()));
  alter policy credit_prices_delete on public.credit_prices using ((select public.is_platform_admin()));
  alter policy api_prices_update on public.api_prices using ((select public.is_platform_admin())) with check ((select public.is_platform_admin()));
  alter policy provider_billing_settings_write on public.provider_billing_settings with check ((select public.is_platform_admin()));
  alter policy provider_billing_settings_update on public.provider_billing_settings using ((select public.is_platform_admin())) with check ((select public.is_platform_admin()));
  alter policy provider_topups_insert on public.provider_topups with check ((select public.is_platform_admin()));
  alter policy model_registry_admin_update on public.model_registry using (public.is_platform_admin()) with check (public.is_platform_admin());

  -- 4. End state: the originals, every one.
  for pol in
    select * from (values
      ('credit_prices', 'credit_prices_insert', 'aa75f6b05341b409b12694ad86090c67'),
      ('credit_prices', 'credit_prices_update', '8b1673a9b6fc93d81bb07c76fb96e8cc'),
      ('credit_prices', 'credit_prices_delete', 'b985f9fc32f14cba9f5fccb1ce0726c8'),
      ('api_prices', 'api_prices_update', '8b1673a9b6fc93d81bb07c76fb96e8cc'),
      ('provider_billing_settings', 'provider_billing_settings_write', 'aa75f6b05341b409b12694ad86090c67'),
      ('provider_billing_settings', 'provider_billing_settings_update', '8b1673a9b6fc93d81bb07c76fb96e8cc'),
      ('provider_topups', 'provider_topups_insert', 'aa75f6b05341b409b12694ad86090c67'),
      ('model_registry', 'model_registry_admin_update', '4412351e3301e86e412ecdd86f4641d3')
    ) v(tbl, name, want)
  loop
    select md5(coalesce(x.qual, '') || '|' || coalesce(x.with_check, '')) into h
      from pg_policies x where x.schemaname = 'public' and x.tablename = pol.tbl and x.policyname = pol.name;
    if h is distinct from pol.want then
      raise exception 'rollback 0289 end state: policy % on public.% is not the original (md5 %)', pol.name, pol.tbl, coalesce(h, 'missing');
    end if;
  end loop;
  foreach pair slice 1 in array array[
    ['public.grant_credits(uuid, numeric, text)', '63108088b6f70a8e1d7fbb8e416aa3ab'],
    ['public.api_adjust_balance(uuid, bigint, text)', '1730db1120c9d2932c0b2045b64c003a'],
    ['public.store_operator_channel_token(text, text, jsonb)', '2c2aa8e7eac6858711d98a509669f192'],
    ['public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)', 'c43dfde36e2359e72e446382579f1613'],
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is distinct from pair[2] then
      raise exception 'rollback 0289 end state: % is not the original (md5 %)', pair[1], coalesce(h, 'missing');
    end if;
  end loop;
end $rb$;
