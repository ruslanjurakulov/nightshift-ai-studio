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
-- CHANGE. Each of the four gets the same three lines 0182's gated functions carry, right after the owner check and before any
--   read or any look at the arguments: if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'.
--   A non-owner is refused exactly as before (42501 'not available', asked first, so a non-owner learns nothing about the gate).
--   Nothing else in the bodies changes; the comments name 0286; owner, SECURITY DEFINER, search_path and grants stay as 0182 set
--   them, and the end state asserts all four.
-- THE GATE OFF. admin_aal_ok() answers true to everyone while admin_aal2_required is false (the default, and the break-glass), and
--   to an owner with no verified factor: turning the gate off, or never turning it on, keeps every read working.
--
-- LIVE BODY. In the migration chain only 0182 defines these four functions (no later file replaces them). Their 0182 md5s (prosrc,
--   white space folded), from a replay of every file: money bdfaa4744c8ac591314a48f4f343b52f, people
--   65601b04ab14a5cc8f4ad022639ebc60, activity e1c1d3054c6324d66e9f2b66155d2934, jobs 72019f1f345661acc1416e1f500b9ac0. The guard
--   below accepts those or this file's own, and refuses anything else by name, so a live body that drifted stops the file here.
--
-- THE APP. lib/server/owner-analytics.ts reads NS401 as "second_factor" and the hub's pages show the owner the existing
--   second-factor refusal with a link to the code page (/login/verify?next=<this page>), never an empty chart. The export route
--   already answers mfa_required (record_export refuses first).
--
-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1). Idempotent.

set local lock_timeout = '5s';

-- 0. The bodies this file may replace: 0182's (the earlier one) or its own (a replay). Anything else is refused by name.
do $$
declare
  h text;
begin
  if to_regprocedure('public.admin_aal_ok()') is null or to_regprocedure('public.owner_analytics_is_owner()') is null then
    raise exception '0286 needs 0107_owner_safety.sql (admin_aal_ok) and 0182_owner_analytics.sql: apply them first';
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

-- 5. End state (inside the transaction: the file fails rather than leave another body, owner, setting or grant).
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
    ['public.owner_analytics_jobs(timestamp with time zone, timestamp with time zone)', 'c9cfde92b42c8631055eb1e75529e4b4']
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

-- Read-only checks after applying (the SQL editor). Expected: one row, all true.
--   select (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.owner_analytics_money(timestamptz, timestamptz)'::regprocedure) = 'fb746360b009cb268d1c21c6f1cafd81' as money_is_0286s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.owner_analytics_people()'::regprocedure) = '9c827a21d69674cd151f9930f42a2c25' as people_is_0286s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.owner_analytics_activity(timestamptz, timestamptz)'::regprocedure) = 'd1aa77de08911be8de2b39bcccbdd61e' as activity_is_0286s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.owner_analytics_jobs(timestamptz, timestamptz)'::regprocedure) = 'c9cfde92b42c8631055eb1e75529e4b4' as jobs_is_0286s;
