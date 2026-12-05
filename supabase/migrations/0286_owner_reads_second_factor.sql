-- 0286_owner_reads_second_factor.sql — the owner analytics reads ask 0107's second-factor gate, as 0182's own writes already do.
-- docs/MIGRATIONS.md "0286". Undo: docs/sql/rollback_0286_owner_reads_second_factor.sql (owner-applied).
--
-- EVIDENCE (Breach B882-5, medium, older than this file). 0182's owner_analytics_set_internal and owner_analytics_record_export
--   refuse a session that fails admin_aal_ok() (0107) with 'mfa_required' / NS401. Its four reads, owner_analytics_money,
--   owner_analytics_people, owner_analytics_activity and owner_analytics_jobs, check owner_analytics_is_owner() only. So with
--   owner_security_settings.admin_aal2_required on, an owner session whose second factor is stale, or that proved only a
--   password (aal1), still read every payment and every person: through the Command Center's owner-analytics pages
--   (/{channel}/owner-analytics/* and /owner/<section>/tools/owner-analytics/*) or by calling the RPC with the raw token.
--   Only lib/server/owner-brain-facts.ts asked admin_aal_ok() before reading.
-- DIAGNOSIS. The gate lives in the functions (0107: "the gate lives ONLY in the owner functions"), and these four never call it.
--   Nor do seven more owner reads that 0182, 0184 and 0185 wrote beside writes that do (Lens M1): 0184's
--   owner_analytics_provider_spend, _balances, _costs and _model_activity (provider cost, account balances, the owner's typed
--   costs, per-model jobs), 0185's owner_analytics_fx_rates (the frozen rates behind every UZS figure), and 0182's
--   owner_analytics_internal_list and _export_log (which workspaces are excluded, and who exported what).
-- CHANGE. Each of the eleven gets the same three lines 0182's gated functions carry, right after the owner check and before any
--   read or any look at the arguments: if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'.
--   A non-owner is refused exactly as before (42501 'not available', asked first, so a non-owner learns nothing about the gate).
--   Nothing else in the bodies changes; the comments name 0286; owner, SECURITY DEFINER, search_path and grants stay as their
--   files set them, and the end state asserts all four for each function.
-- THE GATE OFF. admin_aal_ok() answers true to everyone while admin_aal2_required is false (the default, and the break-glass), and
--   to an owner with no verified factor: turning the gate off, or never turning it on, keeps every read working.
--   The Command Center's own switch (NIGHTSHIFT_ADMIN_MFA) and this database gate must agree: with the gate on and the app's
--   switch off, the app never asks for the code and every owner page says "verify your code" until the owner does.
--
-- LIVE BODY. In the migration chain each function is defined once (no later file replaces it): money, people, activity, jobs,
--   internal_list and export_log by 0182; provider_spend, balances, costs and model_activity by 0184; fx_rates by 0185. Their
--   md5s (prosrc, white space folded), from the files and confirmed against the live project on 2026-12-04 for the seven 0184 /
--   0185 / 0182 reads added here: money bdfaa4744c8ac591314a48f4f343b52f, people 65601b04ab14a5cc8f4ad022639ebc60, activity
--   e1c1d3054c6324d66e9f2b66155d2934, jobs 72019f1f345661acc1416e1f500b9ac0, provider_spend 5a562451cf1637c5b34278ab21d8073b,
--   balances 0667330504c2ca25f04dce15e2b9fd01, costs b7b9c959bc0bc7e1ec58129f8c6fc657, model_activity
--   f381a88523135b59a1bbdb5eb0ad4519, fx_rates 4b397d7db5e9455f0da14b0407ae95f5, internal_list 21c4db89271eef97b0a0c916f5eaad0c,
--   export_log 680f17b00756c61160170d379d2e7d45. The guard below accepts those or this file's own, and refuses anything else by
--   name, so a live body that drifted stops the file here.
--
-- THE APP. lib/server/owner-analytics.ts, lib/owner-console/data.ts and the Models hub read NS401 as "second_factor": the hub's
--   pages show the owner the second-factor refusal with a link to the code page (/login/verify?next=<this page>) and a sign-out,
--   never an empty chart, a zero balance or an empty table. The export route answers mfa_required (record_export refuses first).
--
-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1). Idempotent.

set local lock_timeout = '5s';

-- 0. The bodies this file may replace: 0182's (the earlier one) or its own (a replay). Anything else is refused by name.
do $$
declare
  h text;
begin
  if to_regprocedure('public.admin_aal_ok()') is null or to_regprocedure('public.owner_analytics_is_owner()') is null
     or to_regprocedure('public.owner_analytics_costs(date, date)') is null or to_regprocedure('public.owner_analytics_fx_rates(date, date)') is null then
    raise exception '0286 needs 0107_owner_safety.sql (admin_aal_ok), 0182_owner_analytics.sql, 0184_owner_costs.sql and 0185_owner_fx_rates.sql: apply them first';
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_money(timestamp with time zone, timestamp with time zone)');
  if h is null or h <> all (array['bdfaa4744c8ac591314a48f4f343b52f', 'fb746360b009cb268d1c21c6f1cafd81']) then
    raise exception '0286: public.owner_analytics_money(timestamp with time zone, timestamp with time zone) is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_people()');
  if h is null or h <> all (array['65601b04ab14a5cc8f4ad022639ebc60', '9c827a21d69674cd151f9930f42a2c25']) then
    raise exception '0286: public.owner_analytics_people() is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_activity(timestamp with time zone, timestamp with time zone)');
  if h is null or h <> all (array['e1c1d3054c6324d66e9f2b66155d2934', 'd1aa77de08911be8de2b39bcccbdd61e']) then
    raise exception '0286: public.owner_analytics_activity(timestamp with time zone, timestamp with time zone) is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_jobs(timestamp with time zone, timestamp with time zone)');
  if h is null or h <> all (array['72019f1f345661acc1416e1f500b9ac0', 'c9cfde92b42c8631055eb1e75529e4b4']) then
    raise exception '0286: public.owner_analytics_jobs(timestamp with time zone, timestamp with time zone) is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_provider_spend(timestamp with time zone, timestamp with time zone)');
  if h is null or h <> all (array['5a562451cf1637c5b34278ab21d8073b', '7b80321989b44156fbf3f14d0c03952f']) then
    raise exception '0286: public.owner_analytics_provider_spend(timestamp with time zone, timestamp with time zone) is neither 0184''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_balances()');
  if h is null or h <> all (array['0667330504c2ca25f04dce15e2b9fd01', 'ab57e481f1152b7ceea6284b8d5740e2']) then
    raise exception '0286: public.owner_analytics_balances() is neither 0184''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_costs(date, date)');
  if h is null or h <> all (array['b7b9c959bc0bc7e1ec58129f8c6fc657', '04857eb1dffa422180a28dc31ae50fed']) then
    raise exception '0286: public.owner_analytics_costs(date, date) is neither 0184''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_model_activity(timestamp with time zone, timestamp with time zone)');
  if h is null or h <> all (array['f381a88523135b59a1bbdb5eb0ad4519', '3373846051d429d5acbe8ed8841403d1']) then
    raise exception '0286: public.owner_analytics_model_activity(timestamp with time zone, timestamp with time zone) is neither 0184''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_fx_rates(date, date)');
  if h is null or h <> all (array['4b397d7db5e9455f0da14b0407ae95f5', '3461dfda5ae8116b15c13ddb044556f1']) then
    raise exception '0286: public.owner_analytics_fx_rates(date, date) is neither 0185''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_internal_list()');
  if h is null or h <> all (array['21c4db89271eef97b0a0c916f5eaad0c', '2cd77faa71acacf437276b8f3c8c78ba']) then
    raise exception '0286: public.owner_analytics_internal_list() is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h
    from pg_proc p where p.oid = to_regprocedure('public.owner_analytics_export_log(integer)');
  if h is null or h <> all (array['680f17b00756c61160170d379d2e7d45', 'c16a8953e52362f86df9e3a672697e8f']) then
    raise exception '0286: public.owner_analytics_export_log(integer) is neither 0182''s body nor 0286''s (md5 %): read the live body first', coalesce(h, 'missing');
  end if;
end $$;

-- 1. Money: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_money(p_from timestamptz, p_to timestamptz)
  returns table (
    event            text,
    at               timestamptz,
    provider         text,
    payment_ref      text,
    org_ref          uuid,
    kind             text,
    item             text,
    charge           text,
    currency         text,
    amount_minor     bigint,
    fee_minor        bigint,
    period_start     timestamptz,
    period_end       timestamptz,
    subscription_ref bigint,
    internal         boolean
  )
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  -- First, before any read or any look at the arguments.
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as 0182's export record and internal flag already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads no payment and no person. NS401, so the app
  -- says "enter your code", not "forbidden". With the gate off admin_aal_ok() is true for everyone and nothing changes.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to <= p_from then
    raise exception 'a window needs a start before its end' using errcode = '22023';
  end if;

  return query
  with sales as (select * from public.owner_analytics_sales_all()),
  backs as (
    -- One row per refund or dispute. Paddle sends adjustment.created and then .updated for the same adjustment: the latest wins.
    select distinct on (e.provider, coalesce(e.adjustment_id, e.event_id))
           e.provider, e.transaction_id, e.event_type, e.adjustment_id, coalesce(e.occurred_at, e.received_at) as at,
           e.currency, e.amount_minor
      from public.payment_events e
     -- 'rejected' with an amount: the money went back to the customer, but the webhook could not size the credits to take
     -- back (a partial refund of an API top-up). The cash still left, so it is a refund here.
     where (e.status = 'processed' or (e.status = 'rejected' and e.amount_minor is not null))
       and e.transaction_id is not null
       and ((e.provider = 'dodo' and e.event_type in ('refund.succeeded', 'dispute.accepted', 'dispute.lost'))
            or (e.provider = 'paddle' and e.event_type in ('adjustment.created', 'adjustment.updated')))
     order by e.provider, coalesce(e.adjustment_id, e.event_id), (e.status = 'processed') desc, e.received_at desc, e.event_id
  ),
  uncredited as (
    -- Money that arrived but was not credited (a webhook decision of 'rejected': a plan change, a discount it could not size,
    -- another currency, bad metadata). Real cash, so it is returned — as its own event, never folded into credited sales, and
    -- only when the same payment was not credited under another delivery.
    select distinct on (e.provider, e.transaction_id)
           e.provider, e.transaction_id, coalesce(e.occurred_at, e.received_at) as at, e.org_id, e.currency, e.amount_minor
      from public.payment_events e
     where ((e.provider = 'dodo' and e.event_type = 'payment.succeeded')
            or (e.provider = 'paddle' and e.event_type = 'transaction.completed'))
       and e.status = 'rejected'
       and e.transaction_id is not null
       and (e.amount_minor is null or e.amount_minor > 0)
       and not exists (select 1 from public.payment_events c
                        where c.provider = e.provider and c.transaction_id = e.transaction_id
                          and c.event_type = e.event_type and c.status in ('processed', 'duplicate'))
     order by e.provider, e.transaction_id, e.received_at, e.event_id
  ),
  io as (select array(select public.owner_analytics_internal_org_ids()) as ids)
  select 'sale'::text, s.at, s.provider, s.payment_ref, s.org_ref, s.kind, s.item, s.charge, s.currency, s.amount_minor,
         null::bigint, s.period_start, s.period_end, s.subscription_ref, s.internal
    from sales s
   where s.at >= p_from and s.at < p_to
  union all
  select case when b.event_type in ('dispute.accepted', 'dispute.lost') then 'dispute'
              when b.provider = 'paddle' and exists (select 1 from public.credit_refunds r
                                                     where r.refund_id = b.adjustment_id and r.reason = 'chargeback') then 'dispute'
              else 'refund' end,
         b.at, b.provider, b.transaction_id, s.org_ref, coalesce(s.kind, 'unknown'), s.item, s.charge,
         coalesce(b.currency, s.currency),
         -- A refund that carries no amount is unknown, not zero: the app says "refund recorded, amount unknown".
         b.amount_minor,
         null::bigint, null::timestamptz, null::timestamptz, s.subscription_ref, coalesce(s.internal, false)
    from backs b
    left join sales s on s.provider = b.provider and s.payment_ref = b.transaction_id
   where b.at >= p_from and b.at < p_to
  union all
  select 'uncredited'::text, u.at, u.provider, u.transaction_id, u.org_id, 'unknown'::text, null::text, null::text, u.currency,
         u.amount_minor, null::bigint, null::timestamptz, null::timestamptz, null::bigint,
         coalesce(u.org_id = any (io.ids), false)
    from uncredited u, io
   where u.at >= p_from and u.at < p_to
   order by 2, 4
   limit 50000;
end
$$;

comment on function public.owner_analytics_money(timestamptz, timestamptz) is
  'Migrations 0182 and 0286: the owner''s money events in [p_from, p_to): each credited sale (plan / pack / api_topup / unknown, initial or renewal when known) and each refund or dispute, with the amount the provider reported (null = not reported) and fee_minor (always null: no provider fee is stored). At most 50000 rows. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_money(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_money(timestamptz, timestamptz) to authenticated;

-- 2. People: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_people()
  returns table (
    user_ref            uuid,
    signed_up_at        timestamptz,
    confirmed           boolean,
    last_sign_in_at     timestamptz,
    locale              text,
    acquisition         text,
    internal            boolean,
    first_project_at    timestamptz,
    first_generation_at timestamptz,
    first_export_at     timestamptz,
    first_payment_at    timestamptz,
    first_plan          text
  )
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as 0182's export record and internal flag already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads no payment and no person. NS401, so the app
  -- says "enter your code", not "forbidden". With the gate off admin_aal_ok() is true for everyone and nothing changes.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;

  -- Each milestone is one grouped scan joined by hash, not a subquery per person: per-person min() over unindexed columns is
  -- people x jobs row visits, which times out long before the business is large.
  return query
  with io as (select array(select public.owner_analytics_internal_org_ids()) as ids),
  sales as (select * from public.owner_analytics_sales_all() s where not s.internal),
  owned as (
    -- A payment is a workspace's; a person is its payer when they own it (one person per workspace since 0091).
    select m.user_id, s.at, s.kind, s.item
      from public.org_members m
      join sales s on s.org_ref = m.org_id
     where m.role = 'owner' and m.user_id is not null
  ),
  pay  as (select o.user_id, min(o.at) as at from owned o group by o.user_id),
  plan as (select distinct on (o.user_id) o.user_id, o.item from owned o where o.kind = 'plan' order by o.user_id, o.at),
  gen  as (select j.requested_by as uid, min(j.created_at) as at from public.creative_jobs j
            where j.requested_by is not null group by j.requested_by),
  proj as (select p.created_by as uid, min(p.created_at) as at from public.editor_projects p
            where p.created_by is not null group by p.created_by),
  expo as (select x.requested_by as uid, min(x.finished_at) as at from public.editor_exports x
            where x.status = 'done' group by x.requested_by),
  ref  as (select r.invitee_id as uid from public.referral_rewards r group by r.invitee_id),
  inv  as (select f.invitee_id as uid from public.friend_invite_joins f group by f.invitee_id),
  roster as (select a.user_id as uid from public.app_members a
              where a.user_id is not null and a.role in ('owner', 'admin') group by a.user_id),
  internal_owner as (select m.user_id as uid from public.org_members m, io
                      where m.role = 'owner' and m.user_id is not null and m.org_id = any (io.ids) group by m.user_id)
  select u.id,
         u.created_at,
         -- An unconfirmed address is a signup attempt, not a person: returned, so the page counts confirmed signups only.
         u.email_confirmed_at is not null,
         u.last_sign_in_at,
         -- Only a language the person chose: the column defaults to 'en' for rows other code created, which is not a choice.
         case when ep.locale_chosen then ep.locale end,
         -- What is recorded, and only that: no UTM or signup-source field exists, so everyone else is null ("not recorded").
         case when ref.uid is not null then 'referral' when inv.uid is not null then 'invite' else null end,
         -- On the roster, or the owner of an internal workspace (a demo account under another address).
         roster.uid is not null or internal_owner.uid is not null,
         proj.at,
         gen.at,
         expo.at,
         pay.at,
         plan.item
    from auth.users u
    left join public.email_preferences ep on ep.user_id = u.id
    left join pay on pay.user_id = u.id
    left join plan on plan.user_id = u.id
    left join gen on gen.uid = u.id
    left join proj on proj.uid = u.id
    left join expo on expo.uid = u.id
    left join ref on ref.uid = u.id
    left join inv on inv.uid = u.id
    left join roster on roster.uid = u.id
    left join internal_owner on internal_owner.uid = u.id
   order by u.created_at, u.id
   limit 100000;
end
$$;

comment on function public.owner_analytics_people() is
  'Migrations 0182 and 0286: one row per person (an opaque id, never an e-mail): signup, whether the address is confirmed, last sign-in, locale, acquisition when recorded (referral / invite, else null), whether they are on the platform roster, and when they first made a project, a generation, an export and a payment, and their first plan. At most 100000 rows. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_people() from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_people() to authenticated;

-- 3. Activity: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_activity(p_from timestamptz, p_to timestamptz)
  returns table (day date, user_ref uuid, internal boolean)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as 0182's export record and internal flag already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads no payment and no person. NS401, so the app
  -- says "enter your code", not "forbidden". With the gate off admin_aal_ok() is true for everyone and nothing changes.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '400 days' then
    raise exception 'a window is a start before its end, at most 400 days' using errcode = '22023';
  end if;

  -- "Active" is an act that left a row: a generation asked for, a project made, an export asked for. Sign-ins are not counted:
  -- auth.users keeps only the LAST one, so each new sign-in would erase the person's earlier active day from history. A page view
  -- is not here either (site_page_views holds no person), so DAU here is "people who made something", and the page says so.
  return query
  with io as (select array(select public.owner_analytics_internal_org_ids()) as ids)
  select d.day, d.uid,
         -- The roster and the owners of internal workspaces: returned flagged, so the hub leaves them out unless asked.
         exists (select 1 from public.app_members m where m.user_id = d.uid and m.role in ('owner', 'admin'))
           or exists (select 1 from public.org_members om, io
                       where om.user_id = d.uid and om.role = 'owner' and om.org_id = any (io.ids))
    from (select distinct (a.at at time zone 'Asia/Tashkent')::date as day, a.uid
    from (
      select j.created_at as at, j.requested_by as uid from public.creative_jobs j
       where j.created_at >= p_from and j.created_at < p_to and j.requested_by is not null
      union all
      select p.created_at, p.created_by from public.editor_projects p
       where p.created_at >= p_from and p.created_at < p_to and p.created_by is not null
      union all
      select x.created_at, x.requested_by from public.editor_exports x
       where x.created_at >= p_from and x.created_at < p_to
    ) a) d
   order by 1, 2
   limit 200000;
end
$$;

comment on function public.owner_analytics_activity(timestamptz, timestamptz) is
  'Migrations 0182 and 0286: distinct (Tashkent day, person) pairs in [p_from, p_to) where the person asked for a generation, made a project, or asked for an export, each flagged internal when the person is on the roster or owns an internal workspace. At most 400 days and 200000 rows. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_activity(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_activity(timestamptz, timestamptz) to authenticated;

-- 4. Jobs: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_jobs(p_from timestamptz, p_to timestamptz)
  returns table (
    day             date,
    kind            text,
    capability      text,
    model           text,
    status          text,
    payer           text,
    internal        boolean,
    jobs            bigint,
    credits_charged numeric,
    credits_counted bigint,
    seconds_total   numeric,
    seconds_counted bigint
  )
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_internal uuid[];
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as 0182's export record and internal flag already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads no payment and no person. NS401, so the app
  -- says "enter your code", not "forbidden". With the gate off admin_aal_ok() is true for everyone and nothing changes.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '1100 days' then
    raise exception 'a window is a start before its end, at most 1100 days' using errcode = '22023';
  end if;
  v_internal := array(select public.owner_analytics_internal_org_ids());

  return query
  select (j.created_at at time zone 'Asia/Tashkent')::date,
         j.kind,
         j.capability,
         coalesce(j.routed_model, j.requested_model),
         j.status,
         j.payer,
         coalesce(j.org_id = any (v_internal), false),
         count(*),
         -- Credits a job was actually charged; a job that was never charged adds nothing (sum ignores the null).
         coalesce(sum(j.charged_credits), 0),
         -- How many jobs carry a charge at all: a running or API-paid job has none, and must not read as a free one.
         count(j.charged_credits),
         -- Time to result: from the request to the finish, for the jobs that have both. The count says how many were timed, so
         -- an average is never drawn from fewer jobs than it seems.
         coalesce(sum(extract(epoch from (j.finished_at - j.created_at))) filter (where j.finished_at is not null), 0),
         count(*) filter (where j.finished_at is not null)
    from public.creative_jobs j
   where j.created_at >= p_from and j.created_at < p_to
   group by 1, 2, 3, 4, 5, 6, 7
   order by 1, 2, 3, 4, 5, 6, 7
   limit 50000;
end
$$;

comment on function public.owner_analytics_jobs(timestamptz, timestamptz) is
  'Migrations 0182 and 0286: creative jobs in [p_from, p_to) grouped by Tashkent day, kind, capability, model, status, payer and whether they are the operator''s own: count, credits charged, and the seconds from request to finish with how many jobs were timed. At most 1100 days. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_jobs(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_jobs(timestamptz, timestamptz) to authenticated;

-- 5. Provider spend: 0184's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_provider_spend(p_from timestamptz, p_to timestamptz)
  returns table (
    day            date,
    source         text,
    provider       text,
    model          text,
    internal       boolean,
    cost_rows      bigint,
    usd_known      numeric,
    unpriced_count bigint
  )
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_internal uuid[];
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '1100 days' then
    raise exception 'a window is a start before its end, at most 1100 days' using errcode = '22023';
  end if;
  v_internal := array(select public.owner_analytics_internal_org_ids());

  return query
  select (c.recorded_at at time zone 'Asia/Tashkent')::date,
         'creative'::text,
         c.provider,
         coalesce(c.vendor_model, c.route, 'unknown'),
         coalesce(c.org_id = any (v_internal), false),
         count(*),
         -- Only the priced rows are summed; the unpriced ones are counted beside it, never added as 0.
         coalesce(sum(c.usd_estimate), 0),
         count(*) filter (where c.usd_estimate is null)
    from public.creative_job_costs c
   where c.recorded_at >= p_from and c.recorded_at < p_to
   group by 1, 3, 4, 5
  union all
  -- The pipeline's own videos (the operator's channels): internal by nature, so flagged as such and left out unless asked. The
  -- provider is named as 0106's owner_provider_spend names it (tts_characters -> elevenlabs, gemini_* -> gemini, broll:<p>,
  -- image:<p>), so the same vendor is one row, not a unit. recorded_at is text (0002): an ISO-dated row is placed on its day
  -- (prefiltered as text, so the scan stays cheap); a row whose date cannot be read is returned with day = null — undated,
  -- counted, and making the total incomplete — never silently dropped.
  select case when v.recorded_at ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])' then left(v.recorded_at, 10)::date end,
         'pipeline'::text,
         coalesce(nullif(lower(btrim(case
               when v.unit = 'tts_characters' then 'elevenlabs'
               when v.unit in ('gemini_input_tokens', 'gemini_output_tokens') then 'gemini'
               when v.unit = 'video_gen_clips' and v.stage ~ '^broll:.+' then substring(v.stage from '^broll:(.+)$')
               when v.unit = 'image_generations' and v.stage ~ '^image:.+' then substring(v.stage from '^image:(.+)$')
               else split_part(v.unit, '_', 1) end)), ''), 'unknown'),
         v.unit,
         true,
         count(*),
         coalesce(sum(v.estimated_usd), 0)::numeric,
         count(*) filter (where v.estimated_usd is null)
    from public.video_costs v
   where (v.recorded_at ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])'
          and left(v.recorded_at, 10) >= to_char((p_from at time zone 'Asia/Tashkent')::date, 'YYYY-MM-DD')
          and left(v.recorded_at, 10) < to_char((p_to at time zone 'Asia/Tashkent')::date + 1, 'YYYY-MM-DD'))
      or v.recorded_at !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])'
   group by 1, 3, 4
   -- Every grouping column, so OFFSET paging never repeats or skips a row on a tie.
   order by 1 nulls first, 2, 3, 4, 5
   limit 50000;
end
$$;

comment on function public.owner_analytics_provider_spend(timestamptz, timestamptz) is
  'Migrations 0184 and 0286: provider cost in [p_from, p_to) by Tashkent day (pipeline rows by their recorded date; undated ones with day = null), source (creative jobs / the pipeline), provider and model: how many cost rows, the sum of the priced ones, and how many were unpriced (unknown, never 0). Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_provider_spend(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_provider_spend(timestamptz, timestamptz) to authenticated;

-- 6. Balances: 0184's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_balances()
  returns table (provider text, metric text, remaining double precision, total double precision, unit text, source text,
                 checked_at timestamptz)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  -- The provider's own newest reading and the owner's newest typed one, each per provider and metric, side by side: the page
  -- shows both, labelled, and never lets one stand in for the other.
  return query
  (select distinct on (b.provider, b.metric)
          b.provider, b.metric, b.remaining, b.total, b.unit, 'api'::text, b.checked_at
     from public.provider_balances b
    where b.source = 'api'
    order by b.provider, b.metric, b.checked_at desc, b.id desc
    limit 500)
  union all
  (select distinct on (m.provider, m.metric)
          m.provider, m.metric, m.remaining, null::double precision, m.unit, 'manual'::text, m.entered_at
     from public.owner_manual_balances m
    order by m.provider, m.metric, m.entered_at desc, m.id desc
    limit 500);
end
$$;

comment on function public.owner_analytics_balances() is
  'Migrations 0184 and 0286: the newest balance per provider and metric from the provider''s API (provider_balances, source api) and, separately, the newest one the owner typed in (owner_manual_balances, source manual), each with its time. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_balances() from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_balances() to authenticated;

-- 7. Cost entries: 0184's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_costs(p_from_month date, p_to_month date)
  returns table (id bigint, month date, category text, amount_usd numeric, note text, entered_by uuid, entered_at timestamptz)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from_month is null or p_to_month is null or p_to_month < p_from_month then
    raise exception 'a range of months is a first month no later than the last' using errcode = '22023';
  end if;
  return query
  select e.id, e.month, e.category, e.amount_usd, e.note, e.entered_by, e.entered_at
    from public.owner_cost_entries e
   where e.month >= date_trunc('month', p_from_month)::date and e.month <= p_to_month
   order by e.month, e.category, e.id
   limit 5000;
end
$$;

comment on function public.owner_analytics_costs(date, date) is
  'Migrations 0184 and 0286: the owner''s cost entries for a range of months. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_costs(date, date) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_costs(date, date) to authenticated;

-- 8. Model activity: 0184's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_model_activity(p_from timestamptz, p_to timestamptz)
  returns table (
    model           text,
    unit            text,
    jobs            bigint,
    completed       bigint,
    failed          bigint,
    quota_failed    bigint,
    units           numeric,
    units_counted   bigint,
    first_at        timestamptz,
    last_at         timestamptz,
    last_status     text,
    last_error_code text,
    last_ok_at      timestamptz,
    last_quota_at   timestamptz
  )
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '200 days' then
    raise exception 'a window is a start before its end, at most 200 days' using errcode = '22023';
  end if;

  return query
  with w as (
    select j.id, coalesce(j.routed_model, j.requested_model, 'unknown') as m,
           coalesce(j.credit_unit, 'unknown') as u,
           j.status, j.error_code, j.quantity, j.created_at, coalesce(j.finished_at, j.created_at) as ended_at
      from public.creative_jobs j
     where j.created_at >= p_from and j.created_at < p_to
  ),
  newest as (
    select distinct on (w.m) w.m, w.status, w.error_code
      from w
     order by w.m, w.created_at desc
  ),
  -- A routed job that a model refused for want of balance moves on to the next model (reroute_creative_job, 0088): the job row
  -- then names the model that ran, and the refusal lives only in the platform-only route row, tried[k] refused with reasons[k].
  -- Without this, a provider whose balance is spent would never read as empty while routing hides it.
  refused as (
    select r.tried ->> (k.i - 1)::int as m, w.created_at as at
      from w
      join public.creative_job_routes r on r.job_id = w.id
      cross join lateral jsonb_array_elements_text(r.reasons) with ordinality as k(reason, i)
     where k.reason = 'quota'
  ),
  marks as (
    select m,
           max(at) filter (where kind = 'ok') as ok_at,
           max(at) filter (where kind = 'quota') as quota_at
      from (
        select w.m, w.ended_at as at, 'ok' as kind from w where w.status = 'completed'
        union all
        select w.m, w.ended_at, 'quota' from w where w.status = 'failed' and w.error_code = 'quota'
        union all
        select refused.m, refused.at, 'quota' from refused where refused.m is not null
      ) e
     group by m
  )
  select w.m, w.u,
         count(*),
         count(*) filter (where w.status = 'completed'),
         count(*) filter (where w.status = 'failed'),
         count(*) filter (where w.status = 'failed' and w.error_code = 'quota'),
         coalesce(sum(w.quantity), 0),
         -- How many jobs said how much they used: a job with no quantity must not read as one that used nothing.
         count(w.quantity),
         min(w.created_at),
         max(w.created_at),
         n.status,
         n.error_code,
         mk.ok_at,
         mk.quota_at
    from w
    join newest n on n.m = w.m
    left join marks mk on mk.m = w.m
   group by w.m, w.u, n.status, n.error_code, mk.ok_at, mk.quota_at
  union all
  -- A model that only ever refused inside routing has no job row of its own: it still gets a line, with no job counted.
  select mk.m, 'unknown', 0, 0, 0, 0, 0, 0, null, null, null, null, mk.ok_at, mk.quota_at
    from marks mk
   where not exists (select 1 from w where w.m = mk.m)
   order by 1, 2
   limit 5000;
end
$$;

comment on function public.owner_analytics_model_activity(timestamptz, timestamptz) is
  'Migrations 0184 and 0286: creative jobs in [p_from, p_to) by model and unit — counts by outcome, units used, first and last time, how the newest job of each model ended — and per model the last completion and the last refusal for want of balance (quota), routing failovers included. At most 200 days. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_model_activity(timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_model_activity(timestamptz, timestamptz) to authenticated;

-- 9. Frozen exchange rates: 0185's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_fx_rates(p_from date, p_to date)
  returns table (rate_date date, currency text, uzs_per_unit numeric, source text, entered_at timestamptz)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 1100 then
    raise exception 'a range of days is a first day no later than the last, at most 1100 days' using errcode = '22023';
  end if;
  return query
  select r.rate_date, r.currency, r.uzs_per_unit, r.source, r.entered_at
    from public.owner_fx_rates r
   where r.rate_date between p_from and p_to
   order by r.rate_date, r.currency
   limit 5000;
end
$$;

comment on function public.owner_analytics_fx_rates(date, date) is
  'Migrations 0185 and 0286: the frozen rates for a range of days. Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_fx_rates(date, date) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_fx_rates(date, date) to authenticated;

-- 10. Internal workspaces: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_internal_list()
  returns table (org_id uuid, name text, source text, reason text, flagged_at timestamptz)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  return query
  select o.id,
         o.name,
         case when o.id = public.default_org_id() then 'default'
              when f.org_id is not null then 'flag'
              else 'roster' end,
         f.reason,
         f.flagged_at
    from public.organizations o
    left join public.owner_analytics_internal_orgs f on f.org_id = o.id
   where o.id in (select public.owner_analytics_internal_org_ids())
   order by 3, o.name
   limit 500;
end
$$;

comment on function public.owner_analytics_internal_list() is
  'Migrations 0182 and 0286: the workspaces the analytics hub treats as internal, and why (default, roster-owned, or flagged with a reason). Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_internal_list() from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_internal_list() to authenticated;

-- 11. Export log: 0182's body, with the second-factor check right after the owner check.
create or replace function public.owner_analytics_export_log(p_limit integer default 50)
  returns table (id bigint, actor_user_id uuid, what text, format text, period_from timestamptz, period_to timestamptz,
                 present_mode boolean, created_at timestamptz)
  language plpgsql stable security definer set search_path = public, pg_temp
as $$
#variable_conflict use_column
begin
  if not public.owner_analytics_is_owner() then
    raise exception 'not available' using errcode = '42501';
  end if;
  -- 0286: the platform's own second-factor gate (0107), as the owner's writes (0182, 0184, 0185) already ask it. With
  -- admin_aal2_required on, a password-only (aal1) or stale owner session reads nothing here. NS401, so the app says
  -- "enter your code", never an empty table or a zero. With the gate off admin_aal_ok() is true for everyone.
  if not public.admin_aal_ok() then
    raise exception 'mfa_required' using errcode = 'NS401';
  end if;
  return query
  select e.id, e.actor_user_id, e.what, e.format, e.period_from, e.period_to, e.present_mode, e.created_at
    from public.owner_analytics_exports e
   order by e.created_at desc, e.id desc
   limit greatest(1, least(coalesce(p_limit, 50), 500));
end
$$;

comment on function public.owner_analytics_export_log(integer) is
  'Migrations 0182 and 0286: the newest owner analytics exports (at most 500). Platform owner only, and with 0107''s second-factor gate on only a fresh second factor (NS401 otherwise); read-only.';

revoke all on function public.owner_analytics_export_log(integer) from public, anon, authenticated, service_role;
grant execute on function public.owner_analytics_export_log(integer) to authenticated;

-- 12. End state (inside the transaction: the file fails rather than leave another body, owner, setting or grant).
do $$
declare
  pair text[];
  fn   oid;
  got  text;
begin
  foreach pair slice 1 in array array[
    ['public.owner_analytics_money(timestamp with time zone, timestamp with time zone)', 'fb746360b009cb268d1c21c6f1cafd81'],
    ['public.owner_analytics_people()', '9c827a21d69674cd151f9930f42a2c25'],
    ['public.owner_analytics_activity(timestamp with time zone, timestamp with time zone)', 'd1aa77de08911be8de2b39bcccbdd61e'],
    ['public.owner_analytics_jobs(timestamp with time zone, timestamp with time zone)', 'c9cfde92b42c8631055eb1e75529e4b4'],
    ['public.owner_analytics_provider_spend(timestamp with time zone, timestamp with time zone)', '7b80321989b44156fbf3f14d0c03952f'],
    ['public.owner_analytics_balances()', 'ab57e481f1152b7ceea6284b8d5740e2'],
    ['public.owner_analytics_costs(date, date)', '04857eb1dffa422180a28dc31ae50fed'],
    ['public.owner_analytics_model_activity(timestamp with time zone, timestamp with time zone)', '3373846051d429d5acbe8ed8841403d1'],
    ['public.owner_analytics_fx_rates(date, date)', '3461dfda5ae8116b15c13ddb044556f1'],
    ['public.owner_analytics_internal_list()', '2cd77faa71acacf437276b8f3c8c78ba'],
    ['public.owner_analytics_export_log(integer)', 'c16a8953e52362f86df9e3a672697e8f']
  ] loop
    fn := to_regprocedure(pair[1]);
    if fn is null then
      raise exception '0286 end state: % does not exist', pair[1];
    end if;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p where p.oid = fn;
    if got <> pair[2] then
      raise exception '0286 end state: % does not hold this file''s body (md5 %)', pair[1], got;
    end if;
    if not exists (select 1 from pg_proc p
                    where p.oid = fn
                      and pg_get_userbyid(p.proowner) = 'postgres'
                      and p.prosecdef
                      and p.proconfig @> array['search_path=public, pg_temp']) then
      raise exception '0286 end state: % is not owned by postgres as SECURITY DEFINER with search_path public, pg_temp', pair[1];
    end if;
    if not has_function_privilege('authenticated', fn, 'EXECUTE')
       or has_function_privilege('anon', fn, 'EXECUTE')
       or has_function_privilege('service_role', fn, 'EXECUTE')
       or exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = fn and a.grantee = 0) then
      raise exception '0286 end state: % has the wrong grants (authenticated only)', pair[1];
    end if;
  end loop;
end $$;

-- Read-only check after applying (the SQL editor). Expected: eleven rows, each is_0286s true.
--   select v.fn, md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) = v.want as is_0286s
--     from (values
--       ('public.owner_analytics_money(timestamptz, timestamptz)', 'fb746360b009cb268d1c21c6f1cafd81'),
--       ('public.owner_analytics_people()', '9c827a21d69674cd151f9930f42a2c25'),
--       ('public.owner_analytics_activity(timestamptz, timestamptz)', 'd1aa77de08911be8de2b39bcccbdd61e'),
--       ('public.owner_analytics_jobs(timestamptz, timestamptz)', 'c9cfde92b42c8631055eb1e75529e4b4'),
--       ('public.owner_analytics_provider_spend(timestamptz, timestamptz)', '7b80321989b44156fbf3f14d0c03952f'),
--       ('public.owner_analytics_balances()', 'ab57e481f1152b7ceea6284b8d5740e2'),
--       ('public.owner_analytics_costs(date, date)', '04857eb1dffa422180a28dc31ae50fed'),
--       ('public.owner_analytics_model_activity(timestamptz, timestamptz)', '3373846051d429d5acbe8ed8841403d1'),
--       ('public.owner_analytics_fx_rates(date, date)', '3461dfda5ae8116b15c13ddb044556f1'),
--       ('public.owner_analytics_internal_list()', '2cd77faa71acacf437276b8f3c8c78ba'),
--       ('public.owner_analytics_export_log(integer)', 'c16a8953e52362f86df9e3a672697e8f')
--     ) v(fn, want)
--     join pg_proc p on p.oid = to_regprocedure(v.fn);
