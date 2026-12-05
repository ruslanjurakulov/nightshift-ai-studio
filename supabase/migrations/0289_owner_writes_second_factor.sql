-- 0289_owner_writes_second_factor.sql — the platform's money, price, spend-control and credential writes ask 0107's
-- second-factor gate, as 0107's own owner functions and 0182's set_internal already do.
-- docs/MIGRATIONS.md "0289". Undo: docs/sql/rollback_0289_owner_writes_second_factor.sql (owner-applied).
--
-- EVIDENCE (ledger BR-1286-03, high, older than this file; Breach on #1285). With owner_security_settings.admin_aal2_required
--   on, a platform owner session that proved only a password (aal1), or whose code is older than recent_mfa_minutes, ran
--   select public.grant_credits(<another workspace>, 100000000, 'x') and the credits were minted: up to 100,000,000 per call,
--   outside owner_grant_credits' caps and its second-factor check. The same session could change the credit price list, the
--   API price list, the provider billing settings and top-up log, a model's availability, Nightshift AI's model, limits, plan
--   caps and pilot list, the friend-invite reward, the inbox's YouTube quota ceiling, an API balance, and seal a new refresh
--   token for the operator's own YouTube channel.
-- DIAGNOSIS. 0107 put the gate only in its new owner functions and said so ("Known limits": grant_credits() and the browser's
--   direct writes still work and are only observed). These nine functions check is_platform_admin() (or 0182's
--   owner_analytics_is_owner()) and nothing else, and these eight write policies admit (select public.is_platform_admin()):
--     functions  grant_credits (0020), api_adjust_balance (0031), store_operator_channel_token (0115),
--                set_friend_invite_settings (0092), ai_chat_set_limits / _model / _pilot / _plan_cap (0199),
--                set_inbox_quota_ceiling (0081)
--     policies   credit_prices_insert / _update / _delete (0020), api_prices_update (0031),
--                provider_billing_settings_write / _update and provider_topups_insert (0033), model_registry_admin_update (0035)
-- CHANGE. Each function keeps its own first refusal, word for word, so a caller who is refused today is refused the same way
--   (a non-admin learns nothing about the gate). Right after it, 0182's three lines:
--     if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'; end if;
--   grant_credits and api_adjust_balance also admit credits_trusted_caller() (the service key, or no JWT: the worker, the SQL
--   editor, a test seed), which carries no second factor, so for those two the check reads
--     if not public.credits_trusted_caller() and not public.admin_aal_ok() then ...
--   i.e. Sentinel's predicate credits_trusted_caller() or (is_platform_admin() and admin_aal_ok()), with the two refusals kept
--   apart. The other seven never admitted a trusted caller and are not widened to one. Each policy becomes
--     (select public.is_platform_admin()) and (select public.admin_aal_ok())
--   (an UPDATE refused by its USING matches no row; an INSERT refused by its WITH CHECK is 42501). The service key bypasses
--   row level security and the security-definer writers (0107's owner_set_credit_price and the like, sync_model_registry) run
--   as the table owner, so none of them is changed by a policy.
--   store_operator_channel_token's token check reads '^[' || chr(92) || 'x21-' || chr(92) || 'x7e]+$', the same pattern as
--   0115's literal, spelled without a backslash in this file.
-- THE GATE OFF. admin_aal_ok() answers true to everyone while admin_aal2_required is false (the default, and the break-glass),
--   to a caller with no user id (the service key, no JWT), and to an owner or admin with no verified factor: turning the gate
--   off, or never turning it on, keeps every write working as before.
--
-- LIVE BODY. Each function and policy is defined once in the chain (no later file replaces it); the md5s below (prosrc with
--   white space folded; for a policy md5(qual || '|' || with_check) as pg_policies prints it with public on the search_path)
--   were read from the files and confirmed against the live project on 2026-12-05. The guard accepts those or this file's
--   own, and refuses anything else by name.
--
-- THE APP. The Command Center reads NS401 (and, for a table write, a refusal for which admin_aal_ok() answers false) as the
--   second-factor state: the grant form, the price editor, the invite settings, the billing settings and top-ups, the model
--   availability switch and the operator channel connect say "confirm your code" with a link to /login/verify and a sign-out,
--   never a generic error and never a success. Nothing calls api_adjust_balance, api_prices, ai_chat_set_* or
--   set_inbox_quota_ceiling from the app today.
--
-- APPLY. Statement by statement is safe: every check is in block 0 and raises before anything changes; what follows cannot
--   fail once it passed. Idempotent: a replay finds this file's bodies and policies and writes them again.

-- 0. Every check, before anything changes. The Supabase integration applies a merged file statement by statement with no
--    wrapping transaction, so this one block is the only place a refusal can still leave the database untouched: everything
--    after it is a create or replace, an alter policy or a grant that cannot fail once these hold.
do $$
declare
  h    text;
  pair text[];
  pol  record;
begin
  -- pg_policies prints a function without its schema only while that schema is on the search_path: read it as the
  -- baselines were read (local to this statement's own transaction).
  perform set_config('search_path', 'public, pg_temp', true);
  if to_regprocedure('public.admin_aal_ok()') is null or to_regprocedure('public.is_platform_admin()') is null
     or to_regprocedure('public.owner_analytics_is_owner()') is null or to_regprocedure('public.credits_trusted_caller()') is null then
    raise exception '0289 needs 0018 (is_platform_admin), 0020 (credits_trusted_caller), 0107 (admin_aal_ok) and 0182 (owner_analytics_is_owner): apply them first';
  end if;
  -- The exemption below means exactly "the service key, or no JWT at all" (0020). Any other body is refused by name.
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.credits_trusted_caller()');
  if h is distinct from 'fd61042efbf843a75f2645c84fbefcc3' then
    raise exception '0289: public.credits_trusted_caller() is not 0020''s body (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  -- The policies call these as the signed-in caller.
  if not has_function_privilege('authenticated', 'public.admin_aal_ok()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.is_platform_admin()', 'EXECUTE') then
    raise exception '0289: authenticated cannot execute admin_aal_ok() or is_platform_admin(); the policies below would refuse everyone';
  end if;
  foreach pair slice 1 in array array[
    ['public.grant_credits(uuid, numeric, text)', '63108088b6f70a8e1d7fbb8e416aa3ab', '874bdfa750d62a3609fc042b36503eb6', '0020'],
    ['public.api_adjust_balance(uuid, bigint, text)', '1730db1120c9d2932c0b2045b64c003a', '10ade931c61bad96ed4f2de632206d8e', '0031'],
    ['public.store_operator_channel_token(text, text, jsonb)', '2c2aa8e7eac6858711d98a509669f192', '7a04ea0edb84b1dbf231efeedf375165', '0115'],
    ['public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)', 'c43dfde36e2359e72e446382579f1613', 'd4d46f3010032df296ea36740459b0c1', '0092'],
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'd588b81289e4e6a355746f33f74a9ae5', 'ee9b02b1fc8bd4bf22697aa51a49f6c7', '0199'],
    ['public.ai_chat_set_model(text)', '7afce65df91232dcf83d6264e37148d9', '3f6ed9d94cbc9e3ccb7f4148872bdf3b', '0199'],
    ['public.ai_chat_set_pilot(uuid, boolean)', 'f1a6ebbb896c8a186dc74c2afd529988', '7e88cd31bfeaefa7b1b0340fae635920', '0199'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'c186c4f59d5f45cc72a5d423f185913f', 'ea06f29efa70627a028c51f415ad5d2c', '0199'],
    ['public.set_inbox_quota_ceiling(integer)', 'a4abbea48673384196de2986c06923b1', '76f170ab1c14d617b3a4e8fbe4ecb7e9', '0081']
  ] loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(pair[1]);
    if h is null or h <> all (array[pair[2], pair[3]]) then
      raise exception '0289: % is neither %''s body nor 0289''s (md5 %): read the live body first', pair[1], pair[4], coalesce(h, 'missing');
    end if;
  end loop;
  for pol in
    select * from (values
      ('credit_prices', 'credit_prices_insert', 'INSERT', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9', '0020'),
      ('credit_prices', 'credit_prices_update', 'UPDATE', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115', '0020'),
      ('credit_prices', 'credit_prices_delete', 'DELETE', 'b985f9fc32f14cba9f5fccb1ce0726c8', '7ac383595f7e569ec4b768790fdfa0e7', '0020'),
      ('api_prices', 'api_prices_update', 'UPDATE', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115', '0031'),
      ('provider_billing_settings', 'provider_billing_settings_write', 'INSERT', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9', '0033'),
      ('provider_billing_settings', 'provider_billing_settings_update', 'UPDATE', '8b1673a9b6fc93d81bb07c76fb96e8cc', 'bef684f347b392f2f4536584c6917115', '0033'),
      ('provider_topups', 'provider_topups_insert', 'INSERT', 'aa75f6b05341b409b12694ad86090c67', '4df6b0db3c5305d729f52d53008ee9c9', '0033'),
      ('model_registry', 'model_registry_admin_update', 'UPDATE', '4412351e3301e86e412ecdd86f4641d3', 'bef684f347b392f2f4536584c6917115', '0035')
    ) v(tbl, name, cmd, old_md5, new_md5, src)
  loop
    if to_regclass('public.' || pol.tbl) is null then
      raise exception '0289: table public.% is missing (%)', pol.tbl, pol.src;
    end if;
    if not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || pol.tbl)) then
      raise exception '0289: row level security is off on public.%: a policy there guards nothing', pol.tbl;
    end if;
    select md5(coalesce(x.qual, '') || '|' || coalesce(x.with_check, '')) into h
      from pg_policies x
     where x.schemaname = 'public' and x.tablename = pol.tbl and x.policyname = pol.name
       and x.cmd = pol.cmd and x.permissive = 'PERMISSIVE' and x.roles = array['authenticated']::name[];
    if h is null or h <> all (array[pol.old_md5, pol.new_md5]) then
      raise exception '0289: policy % on public.% is neither %''s nor 0289''s (md5 %): read the live policy first',
        pol.name, pol.tbl, pol.src, coalesce(h, 'missing, or no longer a permissive policy for authenticated');
    end if;
  end loop;
end $$;

-- 1. grant_credits: 0020's body, with the second-factor check right after the existing refusal.
create or replace function public.grant_credits(p_org uuid, p_amount numeric, p_note text default null)
  returns numeric
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  amt numeric := public.credits_round_up(p_amount);
  acc public.credit_accounts;
begin
  if not (public.is_platform_admin() or public.credits_trusted_caller()) then
    raise exception 'only a platform owner or admin may grant credits' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session mints no credits. NS401, so the app says "enter your code".
  -- The worker and the service key (credits_trusted_caller) carry no second factor and are not asked.
  if not public.credits_trusted_caller() and not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if amt is null or amt <= 0 or amt > 100000000 then
    raise exception 'amount must be a positive number of credits' using errcode = '22023';
  end if;
  acc := public.credit_account_lock(p_org);
  update public.credit_accounts
     set balance = balance + amt, updated_at = now()
   where org_id = p_org
  returning * into acc;
  perform public.credit_log(p_org, 'grant', amt, null, null, p_note);
  return acc.balance;
end
$$;

revoke all on function public.grant_credits(uuid, numeric, text) from public, anon;
grant execute on function public.grant_credits(uuid, numeric, text) to authenticated, service_role;

-- 2. api_adjust_balance: 0031's body, with the second-factor check right after the existing refusal.
create or replace function public.api_adjust_balance(p_org uuid, p_cents bigint, p_note text) returns bigint
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  acc public.api_accounts;
begin
  if not (public.is_platform_admin() or public.credits_trusted_caller()) then
    raise exception 'only a platform owner or admin may adjust an API balance' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session moves no API balance. NS401, so the app says "enter your code".
  -- The worker and the service key (credits_trusted_caller) carry no second factor and are not asked.
  if not public.credits_trusted_caller() and not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_cents is null or p_cents = 0 or coalesce(btrim(p_note), '') = '' then
    raise exception 'a non-zero amount and a note are required' using errcode = '22023';
  end if;
  acc := public.api_account_lock(p_org);
  if acc.balance_cents - acc.reserved_cents + p_cents < 0 then
    raise exception 'an adjustment cannot take more than is available' using errcode = '22023';
  end if;
  update public.api_accounts set balance_cents = balance_cents + p_cents, updated_at = now()
   where org_id = p_org returning * into acc;
  perform public.api_log(p_org, 'adjustment', p_cents, null, null, null, null, null, p_note);
  return acc.balance_cents;
end
$$;

revoke all on function public.api_adjust_balance(uuid, bigint, text) from public, anon;
grant execute on function public.api_adjust_balance(uuid, bigint, text) to authenticated, service_role;

-- 3. store_operator_channel_token: 0115's body, with the second-factor check right after the existing refusal.
create or replace function public.store_operator_channel_token(
  p_channel_id text, p_refresh_token text, p_meta jsonb default '{}'::jsonb
) returns jsonb
  language plpgsql volatile security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(p_meta, '{}'::jsonb);
  ch record;
  cur public.channel_token_refs;
  tok text := p_refresh_token;
  yt_id text;
  yt_title text;
  email text;
  client text;
  granted text[];
  sid uuid;
  reconnected boolean := false;
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'sign in to connect a channel' using errcode = '42501';
  end if;

  select c.channel_id, c.org_id, c.credential_ref into ch
    from public.channels c where c.channel_id = p_channel_id;
  -- One answer for "no such channel", "a customer's channel" and "not a platform admin": nothing is learned
  -- about another organization's ids, and a customer's admin (an org admin, not on the platform roster) is refused.
  if ch.channel_id is null
     or ch.org_id is distinct from public.default_org_id()
     or not public.is_platform_admin() then
    raise exception 'only the platform owner or an admin may connect an operator channel'
      using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session seals no channel credential. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;

  if tok is null or char_length(tok) < 10 or char_length(tok) > 2048 or tok !~ ('^[' || chr(92) || 'x21-' || chr(92) || 'x7e]+$') then
    raise exception 'invalid refresh token' using errcode = '22023';
  end if;

  if jsonb_typeof(meta) <> 'object' then
    raise exception 'meta must be an object' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(meta) k
     where k not in ('youtube_channel_id', 'youtube_channel_title', 'google_account_email',
                     'scopes', 'oauth_client_id')
  ) then
    raise exception 'meta has an unknown key' using errcode = '22023';
  end if;

  yt_id := nullif(btrim(coalesce(meta ->> 'youtube_channel_id', '')), '');
  yt_title := nullif(left(btrim(coalesce(meta ->> 'youtube_channel_title', '')), 200), '');
  email := nullif(lower(btrim(coalesce(meta ->> 'google_account_email', ''))), '');
  client := nullif(btrim(coalesce(meta ->> 'oauth_client_id', '')), '');

  if yt_id is null or yt_id !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'the YouTube channel this token was granted for is required' using errcode = '22023';
  end if;
  -- A channel the operator already pinned to a YouTube channel keeps it.
  if coalesce(ch.credential_ref ->> 'youtube_channel_id', '') <> ''
     and ch.credential_ref ->> 'youtube_channel_id' <> yt_id then
    raise exception 'wrong_youtube_channel: this Google account''s channel is not the one this channel was verified against'
      using errcode = '22023';
  end if;

  if jsonb_typeof(coalesce(meta -> 'scopes', '[]'::jsonb)) <> 'array' then
    raise exception 'scopes must be an array' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct s order by s), '{}') into granted
    from jsonb_array_elements_text(coalesce(meta -> 'scopes', '[]'::jsonb)) s;
  if not granted <@ public.channel_token_allowed_scopes() then
    raise exception 'scopes outside the connect flow''s request' using errcode = '22023';
  end if;

  select * into cur from public.channel_token_refs r where r.channel_id = ch.channel_id for update;

  if cur.channel_id is not null and cur.vault_secret_id is not null then
    perform vault.update_secret(cur.vault_secret_id, tok, null,
                                'Nightshift: YouTube refresh token for channel ' || ch.channel_id);
    sid := cur.vault_secret_id;
    reconnected := true;
  else
    sid := vault.create_secret(
      tok,
      'nightshift_yt_refresh:' || ch.channel_id || ':' || gen_random_uuid()::text,
      'Nightshift: YouTube refresh token for channel ' || ch.channel_id);
  end if;

  insert into public.channel_token_refs as r (
    channel_id, vault_secret_id, google_account_email, youtube_channel_id, youtube_channel_title,
    scopes, oauth_client_id, connected_by, connected_by_email, connected_at, revoked_at, revoked_by,
    updated_at)
  values (
    ch.channel_id, sid, email, yt_id, yt_title, granted, client, me,
    nullif(lower(coalesce(auth.jwt() ->> 'email', '')), ''), now(), null, null, now())
  on conflict (channel_id) do update set
    vault_secret_id       = excluded.vault_secret_id,
    google_account_email  = excluded.google_account_email,
    youtube_channel_id    = excluded.youtube_channel_id,
    youtube_channel_title = excluded.youtube_channel_title,
    scopes                = excluded.scopes,
    oauth_client_id       = excluded.oauth_client_id,
    connected_by          = excluded.connected_by,
    connected_by_email    = excluded.connected_by_email,
    connected_at          = excluded.connected_at,
    revoked_at            = null,
    revoked_by            = null,
    updated_at            = now();

  return jsonb_build_object(
    'channel_id', ch.channel_id,
    'connected', true,
    'reconnected', reconnected,
    'youtube_channel_id', yt_id,
    'scopes', to_jsonb(granted));
end
$$;

revoke all on function public.store_operator_channel_token(text, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.store_operator_channel_token(text, text, jsonb) to authenticated;

-- 4. set_friend_invite_settings: 0092's body, with the second-factor check right after the existing refusal.
create or replace function public.set_friend_invite_settings(
  p_enabled boolean, p_required_joins integer, p_reward_credits numeric,
  p_daily_reward_cap integer, p_link_hourly_cap integer default null
) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  if not public.is_platform_admin() then
    raise exception 'only a platform owner or admin may change this' using errcode = '42501';
  end if;
  -- 0289: the platform's second-factor gate (0107), as 0182's set_internal asks it. With admin_aal2_required on, a
  -- password-only (aal1) or stale owner/admin session changes no invite reward or cap. NS401, so the app says "enter your code".
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_enabled is null
     or p_required_joins is null or p_required_joins not between 1 and 100
     or p_reward_credits is null or p_reward_credits <= 0 or p_reward_credits > 100000
     or p_daily_reward_cap is null or p_daily_reward_cap not between 0 and 10000
     or (p_link_hourly_cap is not null and p_link_hourly_cap not between 1 and 1000) then
    raise exception 'a setting is out of range' using errcode = '22023';
  end if;
  update public.friend_invite_settings
     set enabled = p_enabled,
         required_joins = p_required_joins,
         reward_credits = public.credits_round_up(p_reward_credits),
         daily_reward_cap = p_daily_reward_cap,
         link_hourly_cap = coalesce(p_link_hourly_cap, link_hourly_cap),
         updated_by = auth.uid(),
         updated_at = now()
   where id;
  return public.friend_invite_admin();
end
$$;

revoke all on function public.set_friend_invite_settings(boolean, integer, numeric, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.set_friend_invite_settings(boolean, integer, numeric, integer, integer) to authenticated;

-- 5. ai_chat_set_limits: 0199's body, with the second-factor check right after the existing refusal.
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

-- 6. ai_chat_set_model: 0199's body, with the second-factor check right after the existing refusal.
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

-- 7. ai_chat_set_pilot: 0199's body, with the second-factor check right after the existing refusal.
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

-- 8. ai_chat_set_plan_cap: 0199's body, with the second-factor check right after the existing refusal.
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

-- 9. set_inbox_quota_ceiling: 0081's body, with the second-factor check right after the existing refusal.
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

-- 10. The admin-only write policies: the same platform owner/admin, and the second factor when the gate is on. ALTER POLICY
--    is one statement (no moment without the policy) and gives the same result however often it runs.
alter policy credit_prices_insert on public.credit_prices
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy credit_prices_update on public.credit_prices
  using ((select public.is_platform_admin()) and (select public.admin_aal_ok()))
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy credit_prices_delete on public.credit_prices
  using ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy api_prices_update on public.api_prices
  using ((select public.is_platform_admin()) and (select public.admin_aal_ok()))
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy provider_billing_settings_write on public.provider_billing_settings
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy provider_billing_settings_update on public.provider_billing_settings
  using ((select public.is_platform_admin()) and (select public.admin_aal_ok()))
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy provider_topups_insert on public.provider_topups
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));
alter policy model_registry_admin_update on public.model_registry
  using ((select public.is_platform_admin()) and (select public.admin_aal_ok()))
  with check ((select public.is_platform_admin()) and (select public.admin_aal_ok()));

-- 11. End state: every body, owner, setting, grant and policy as this file leaves them.
do $$
declare
  pair text[];
  fn   oid;
  got  text;
  pol  record;
begin
  perform set_config('search_path', 'public, pg_temp', true);
  foreach pair slice 1 in array array[
    ['public.grant_credits(uuid, numeric, text)', '874bdfa750d62a3609fc042b36503eb6', 'public, pg_temp', 'auth+svc'],
    ['public.api_adjust_balance(uuid, bigint, text)', '10ade931c61bad96ed4f2de632206d8e', 'public, pg_temp', 'auth+svc'],
    ['public.store_operator_channel_token(text, text, jsonb)', '7a04ea0edb84b1dbf231efeedf375165', '""', 'auth'],
    ['public.set_friend_invite_settings(boolean, integer, numeric, integer, integer)', 'd4d46f3010032df296ea36740459b0c1', 'public, pg_temp', 'auth'],
    ['public.ai_chat_set_limits(integer, integer, integer, integer)', 'ee9b02b1fc8bd4bf22697aa51a49f6c7', 'public, pg_temp', 'auth'],
    ['public.ai_chat_set_model(text)', '3f6ed9d94cbc9e3ccb7f4148872bdf3b', 'public, pg_temp', 'auth'],
    ['public.ai_chat_set_pilot(uuid, boolean)', '7e88cd31bfeaefa7b1b0340fae635920', 'public, pg_temp', 'auth'],
    ['public.ai_chat_set_plan_cap(text, integer)', 'ea06f29efa70627a028c51f415ad5d2c', 'public, pg_temp', 'auth'],
    ['public.set_inbox_quota_ceiling(integer)', '76f170ab1c14d617b3a4e8fbe4ecb7e9', 'public, pg_temp', 'auth']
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
                      and p.proconfig = array['search_path=' || pair[3]]) then
      raise exception '0289 end state: % is not owned by postgres as SECURITY DEFINER with search_path %', pair[1], pair[3];
    end if;
    if not has_function_privilege('authenticated', fn, 'EXECUTE')
       or has_function_privilege('anon', fn, 'EXECUTE')
       or has_function_privilege('service_role', fn, 'EXECUTE') is distinct from (pair[4] = 'auth+svc')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = fn and a.grantee = 0) then
      raise exception '0289 end state: % has the wrong grants (%)', pair[1], pair[4];
    end if;
  end loop;
  for pol in
    select * from (values
      ('credit_prices', 'credit_prices_insert', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('credit_prices', 'credit_prices_update', 'bef684f347b392f2f4536584c6917115'),
      ('credit_prices', 'credit_prices_delete', '7ac383595f7e569ec4b768790fdfa0e7'),
      ('api_prices', 'api_prices_update', 'bef684f347b392f2f4536584c6917115'),
      ('provider_billing_settings', 'provider_billing_settings_write', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('provider_billing_settings', 'provider_billing_settings_update', 'bef684f347b392f2f4536584c6917115'),
      ('provider_topups', 'provider_topups_insert', '4df6b0db3c5305d729f52d53008ee9c9'),
      ('model_registry', 'model_registry_admin_update', 'bef684f347b392f2f4536584c6917115')
    ) v(tbl, name, want)
  loop
    select md5(coalesce(x.qual, '') || '|' || coalesce(x.with_check, '')) into got
      from pg_policies x where x.schemaname = 'public' and x.tablename = pol.tbl and x.policyname = pol.name;
    if got is distinct from pol.want then
      raise exception '0289 end state: policy % on public.% is not this file''s (md5 %)', pol.name, pol.tbl, coalesce(got, 'missing');
    end if;
  end loop;
end $$;

-- Read-only check after applying (the SQL editor). Expected: one row, every column true.
--   select
--     (select count(*) = 9 from pg_proc p
--       where p.pronamespace = 'public'::regnamespace
--         and p.proname in ('grant_credits', 'api_adjust_balance', 'store_operator_channel_token', 'set_friend_invite_settings',
--                           'ai_chat_set_limits', 'ai_chat_set_model', 'ai_chat_set_pilot', 'ai_chat_set_plan_cap',
--                           'set_inbox_quota_ceiling')
--         and position('admin_aal_ok()' in p.prosrc) > 0) as functions_ask_the_second_factor,
--     (select count(*) = 8 from pg_policies x
--       where x.schemaname = 'public'
--         and x.policyname in ('credit_prices_insert', 'credit_prices_update', 'credit_prices_delete', 'api_prices_update',
--                              'provider_billing_settings_write', 'provider_billing_settings_update', 'provider_topups_insert',
--                              'model_registry_admin_update')
--         and position('admin_aal_ok()' in coalesce(x.qual, '') || coalesce(x.with_check, '')) > 0) as policies_ask_it;
