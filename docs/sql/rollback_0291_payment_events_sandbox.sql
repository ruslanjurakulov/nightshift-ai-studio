-- rollback_0291_payment_events_sandbox.sql — takes migration 0291 (Paddle sandbox payments are recorded and left out of money) out again.
-- OWNER-APPLY: paste into the Supabase SQL editor, as one transaction. Nothing in the app runs it. Idempotent.
--
-- BEFORE YOU RUN IT. A paddle-webhook deployed with PADDLE_WEBHOOK_ENV=sandbox records every event through
--   record_payment_event_env, which this drops: its deliveries then fail (500) and Paddle retries them until 0291 is back. In production
--   the webhook falls back to record_payment_event by itself. Sandbox payments already recorded count as money again once this runs.
-- WHAT COMES BACK, byte for byte (md5 of prosrc with white space folded): referral_payment_paid (0165), owner_analytics_sales_all
--   (0182), owner_analytics_money (0286's body, second-factor gate kept), operator_margin_report (0063), operator_customer_totals and operator_customer_accounts (0138), each
--   with the owner and grants it has (create or replace keeps them).
-- WHAT IT DOES: 0. REFUSES (changes nothing) if a body is neither 0291's nor the one 0291 replaced. 1. Puts those bodies back.
--   2. Drops record_payment_event_env. 3. Asserts it. payment_events.environment and its check STAY: dropping them would throw away
--   which rows were sandbox, and nothing reads the column once the bodies are back.

begin;
set local lock_timeout = '5s';

do $rb$
declare
  h text;
  r record;
begin
  for r in select * from (values
      ('public.referral_payment_paid(text)', '0165', '0a53c4290c5046ccc3a6accdd46d9e9c', 'b5e0d6815396908b1809f04edd9571b1'),
      ('public.owner_analytics_sales_all()', '0182', '498de95c82c0eb5f5a2ab67f2ea4e1e4', 'ed3a1b219615aa26cc2308df0d8f2a16'),
      ('public.owner_analytics_money(timestamptz, timestamptz)', '0286', 'fb746360b009cb268d1c21c6f1cafd81', 'a2b89a61073f9b1d3aa59993148c50b8'),
      ('public.operator_margin_report(date, date)', '0063', 'db5d0b3ad08cda48610230ce3ef74880', '5eaa26b672a04a41da88ffa8359fbb8a'),
      ('public.operator_customer_totals()', '0138', '938bff459e8a932a7ffc9d078f0d6137', '5e47b220305ffc65f3b1f600d8cca3ff'),
      ('public.operator_customer_accounts(text, text, integer, integer)', '0138', 'ed07a54a29c3110fcf03531c79c47984', '3b4d958b2ad74160b9cd8ed476ff7ab7')
    ) v(sig, src, base, mine)
  loop
    select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = to_regprocedure(r.sig);
    if h is null or h <> all (array[r.mine, r.base]) then
      raise exception 'rollback 0291: % is neither 0291''s body nor %''s (md5 %): read it first', r.sig, r.src, h;
    end if;
  end loop;
end $rb$;

-- public.referral_payment_paid(text): 0165's body.
CREATE OR REPLACE FUNCTION public.referral_payment_paid(p_ext text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists (
    select 1 from public.payment_events e
     where e.transaction_id = p_ext
       and ((e.provider = 'paddle' and e.event_type = 'transaction.completed')
            or (e.provider = 'dodo' and e.event_type = 'payment.succeeded'))
       and e.status in ('processed', 'duplicate')
       and e.amount_minor > 0
       and position(' · discounted' in coalesce(e.detail, '')) = 0)
$function$;

-- public.owner_analytics_sales_all(): 0182's body.
CREATE OR REPLACE FUNCTION public.owner_analytics_sales_all()
 RETURNS TABLE(provider text, payment_ref text, at timestamp with time zone, org_ref uuid, kind text, item text, charge text, currency text, amount_minor bigint, period_start timestamp with time zone, period_end timestamp with time zone, subscription_ref bigint, internal boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  with paid as (
    -- One row per payment: a webhook delivered twice is recorded 'duplicate' the second time; the 'processed' row wins.
    select distinct on (e.provider, e.transaction_id)
           e.provider, e.transaction_id, coalesce(e.occurred_at, e.received_at) as at, e.org_id, e.currency, e.amount_minor
      from public.payment_events e
     where ((e.provider = 'dodo' and e.event_type = 'payment.succeeded')
            or (e.provider = 'paddle' and e.event_type = 'transaction.completed'))
       and e.status in ('processed', 'duplicate')
       and e.transaction_id is not null
       -- A fully discounted checkout is not a sale; an amount the provider did not report stays in, as unknown.
       and (e.amount_minor is null or e.amount_minor > 0)
     order by e.provider, e.transaction_id, (e.status = 'processed') desc, e.received_at, e.event_id
  )
  select p.provider,
         p.transaction_id,
         p.at,
         p.org_id,
         case when lot.id is not null or sub_txn.note is not null then 'plan'
              when exists (select 1 from public.api_ledger a where a.external_id = p.transaction_id and a.kind = 'topup') then 'api_topup'
              when nonce.item like 'pack:%' or exists (select 1 from public.credit_transactions t
                                                      where t.external_id = p.transaction_id and t.kind = 'purchase') then 'pack'
              else 'unknown' end,
         case when lot.id is not null then lot.plan_id
              when sub_txn.note is not null then substring(sub_txn.note from '^(?:Dodo|Paddle) \S+: ([a-z0-9_-]+) plan')
              when nonce.item like 'pack:amount\_%' then 'amount'
              when nonce.item like 'pack:%' then substring(nonce.item from 6)
              else null end,
         case when sub_txn.note ~ '\((renewal|subscription_recurring)\)' then 'renewal'
              when sub_txn.note ~ '\((new|web|api)\)' then 'initial'
              when lot.id is not null then
                -- An earlier billed period proves a renewal. No earlier one proves nothing (a fully discounted first period leaves
                -- no lot), so it is null — not "initial".
                case when exists (select 1 from public.credit_lots l2
                                   where l2.subscription_id = lot.subscription_id and l2.source = 'subscription'
                                     and l2.period_start < lot.period_start) then 'renewal' else null end
              else null end,
         p.currency,
         p.amount_minor,
         lot.period_start,
         lot.period_end,
         lot.subscription_id,
         coalesce(p.org_id = any (io.ids), false)
    from paid p
    cross join (select array(select public.owner_analytics_internal_org_ids()) as ids) io
    left join lateral (
      select l.id, l.plan_id, l.period_start, l.period_end, l.subscription_id
        from public.credit_lots l
       where l.external_id = p.transaction_id and l.source = 'subscription'
       order by l.period_start limit 1
    ) lot on true
    left join lateral (
      select t.note from public.credit_transactions t
       where t.external_id = p.transaction_id and t.kind = 'subscription'
       order by t.id limit 1
    ) sub_txn on true
    left join lateral (
      select n.item from public.dodo_checkout_nonces n
       where p.provider = 'dodo' and n.consumed_by = p.transaction_id
       order by n.consumed_at limit 1
    ) nonce on true
$function$;

-- public.owner_analytics_money(timestamptz, timestamptz): 0286's body.
CREATE OR REPLACE FUNCTION public.owner_analytics_money(p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(event text, at timestamp with time zone, provider text, payment_ref text, org_ref uuid, kind text, item text, charge text, currency text, amount_minor bigint, fee_minor bigint, period_start timestamp with time zone, period_end timestamp with time zone, subscription_ref bigint, internal boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$;

-- public.operator_margin_report(date, date): 0063's body.
CREATE OR REPLACE FUNCTION public.operator_margin_report(p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date)
 RETURNS TABLE(day date, model text, capability text, jobs_completed bigint, jobs_released bigint, jobs_internal bigint, credits_sold numeric, credits_released numeric, credits_paid numeric, credits_free numeric, credits_unvalued numeric, revenue_usd numeric, provider_usd numeric, provider_usd_released numeric, jobs_uncosted bigint, jobs_released_uncosted bigint, margin_usd numeric, margin_pct numeric, flags text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
declare
  d_to   date := coalesce(p_to, (now() at time zone 'utc')::date);
  d_from date := coalesce(p_from, coalesce(p_to, (now() at time zone 'utc')::date) - 29);
begin
  -- First, before any read: this function sees every organization's money.
  if not public.is_platform_admin() then
    raise exception 'platform admin only' using errcode = '42501';
  end if;
  if d_from > d_to or d_to - d_from > 365 then
    raise exception 'the report covers at most 366 days, from before to' using errcode = '22023';
  end if;

  return query
  with jobs as (
    select j.id, j.org_id, j.capability as cap,
           coalesce(j.routed_model, j.requested_model) as mdl,
           (coalesce(j.finished_at, j.created_at) at time zone 'utc')::date as dy,
           j.status, j.payer, j.credit_ref, j.quoted_credits,
           coalesce(j.charged_credits, 0) as charged,
           j.submit_started_at,
           (j.org_id = public.default_org_id()) as internal
      from public.creative_jobs j
     where j.status in ('completed', 'failed', 'cancelled', 'expired')
       and (coalesce(j.finished_at, j.created_at) at time zone 'utc')::date between d_from and d_to
  ),
  cost as (
    select c.job_id,
           count(*) as n,
           count(*) filter (where c.usd_estimate is null) as unpriced,
           sum(c.usd_estimate) as usd
      from public.creative_job_costs c
      join jobs on jobs.id = c.job_id
     group by c.job_id
  ),
  -- One USD payment per Paddle transaction: the processed event when a retry
  -- left a duplicate beside it.
  paid as (
    select distinct on (e.transaction_id) e.transaction_id, e.credits, e.amount_minor
      from public.payment_events e
     where e.provider = 'paddle' and e.event_type = 'transaction.completed'
       and e.status in ('processed', 'duplicate')
       and e.transaction_id is not null
       and e.credits > 0 and e.amount_minor > 0 and e.currency = 'USD'
     order by e.transaction_id, (e.status = 'processed') desc, e.received_at
  ),
  -- What one credit of a lot was bought for. NULL = not knowable.
  lot_value as (
    select l.id as lot_id, l.source,
           case when l.source in ('pack', 'subscription')
                     and p.transaction_id is not null
                     and abs(l.amount - p.credits) < 0.005
                     and not exists (select 1 from public.credit_refunds r
                                      where r.purchase_external_id = l.external_id)
                then p.amount_minor / 100.0 / p.credits end as usd_per_credit
      from public.credit_lots l
      left join paid p on p.transaction_id = l.external_id
  ),
  spend as (
    select m.job_id as credit_ref,
           sum(-m.remaining_delta) as spent,
           sum(-m.remaining_delta) filter (where v.usd_per_credit is not null) as paid_credits,
           sum(-m.remaining_delta * v.usd_per_credit) as paid_usd,
           sum(-m.remaining_delta) filter (where v.source = 'grant') as free_credits
      from public.credit_lot_moves m
      join lot_value v on v.lot_id = m.lot_id
     where m.kind = 'spend'
       and m.job_id in (select jobs.credit_ref from jobs where jobs.credit_ref is not null)
     group by m.job_id
  ),
  per_job as (
    select jobs.*,
           (jobs.status = 'completed' and not jobs.internal) as is_sold,
           (jobs.status <> 'completed' and not jobs.internal) as is_released,
           (jobs.status = 'completed' and not jobs.internal and jobs.payer = 'api_balance') as is_api,
           (coalesce(cost.unpriced, 0) = 0
            and (coalesce(cost.n, 0) > 0 or jobs.submit_started_at is null)) as costed,
           coalesce(cost.usd, 0) as cost_usd,
           case when jobs.status = 'completed' and not jobs.internal and jobs.payer = 'credits'
                then jobs.charged else 0 end as sold,
           coalesce(spend.paid_credits, 0) as paid_credits,
           coalesce(spend.paid_usd, 0) as paid_usd,
           coalesce(spend.free_credits, 0) as free_credits,
           greatest(case when jobs.status = 'completed' and not jobs.internal and jobs.payer = 'credits'
                         then jobs.charged else 0 end
                    - coalesce(spend.paid_credits, 0) - coalesce(spend.free_credits, 0), 0) as unvalued
      from jobs
      left join cost on cost.job_id = jobs.id
      left join spend on spend.credit_ref = jobs.credit_ref
  ),
  agg as (
    select pj.dy, pj.mdl, pj.cap,
           count(*) filter (where pj.is_sold) as jobs_completed,
           count(*) filter (where pj.is_released) as jobs_released,
           count(*) filter (where pj.internal) as jobs_internal,
           count(*) filter (where pj.is_api) as jobs_api,
           coalesce(sum(pj.sold), 0) as credits_sold,
           coalesce(sum(pj.quoted_credits) filter (where pj.is_released and pj.payer = 'credits'), 0) as credits_released,
           coalesce(sum(pj.paid_credits) filter (where pj.is_sold), 0) as credits_paid,
           coalesce(sum(pj.free_credits) filter (where pj.is_sold), 0) as credits_free,
           coalesce(sum(pj.unvalued) filter (where pj.is_sold), 0) as credits_unvalued,
           coalesce(sum(pj.paid_usd) filter (where pj.is_sold), 0) as paid_usd,
           coalesce(sum(pj.cost_usd) filter (where pj.is_sold), 0) as cost_sold,
           coalesce(sum(pj.cost_usd) filter (where pj.is_released), 0) as cost_released,
           count(*) filter (where pj.is_sold and not pj.costed) as uncosted,
           count(*) filter (where pj.is_released and not pj.costed) as released_uncosted
      from per_job pj
     group by pj.dy, pj.mdl, pj.cap
  ),
  calc as (
    select a.*,
           case when a.jobs_api > 0 or a.credits_unvalued > 0.005 then null else a.paid_usd end as rev,
           case when a.uncosted > 0 then null else a.cost_sold end as prov,
           case when a.released_uncosted > 0 then null else a.cost_released end as prov_rel
      from agg a
  )
  select c.dy, c.mdl, c.cap,
         c.jobs_completed, c.jobs_released, c.jobs_internal,
         c.credits_sold, c.credits_released, c.credits_paid, c.credits_free, c.credits_unvalued,
         c.rev, c.prov, c.prov_rel,
         c.uncosted, c.released_uncosted,
         case when c.rev is null or c.prov is null then null else c.rev - c.prov end,
         case when c.rev is null or c.prov is null or c.rev <= 0 then null
              else round((c.rev - c.prov) / c.rev * 100, 2) end,
         array_remove(array[
           case when c.jobs_released > 0 then 'released_jobs' end,
           case when c.uncosted > 0 or c.released_uncosted > 0 then 'unpriced_cost' end,
           case when c.credits_unvalued > 0.005 then 'unvalued_credits' end,
           case when c.jobs_api > 0 then 'api_balance_jobs' end,
           case when c.credits_free > 0 then 'free_credits' end,
           case when c.jobs_internal > 0 then 'internal_jobs' end
         ], null)
    from calc c
   order by c.dy desc, c.mdl, c.cap;
end
$function$;

-- public.operator_customer_totals(): 0138's body.
CREATE OR REPLACE FUNCTION public.operator_customer_totals()
 RETURNS TABLE(users_total bigint, users_new_7d bigint, users_new_30d bigint, workspaces_total bigint, workspaces_new_7d bigint, workspaces_new_30d bigint, active_7d bigint, active_30d bigint, credits_spent_total numeric, credits_spent_30d numeric, credits_purchased_total numeric, credits_granted_total numeric, paid_usd_total numeric, payments_other_currency bigint, balance_total numeric, reserved_total numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
declare
  v_internal uuid;
begin
  -- First, before any read: these numbers are every workspace's.
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'not available' using errcode = '42501';
  end if;
  v_internal := public.default_org_id();

  return query
  with ledger as (
    select t.org_id,
           t.created_at,
           case when t.kind = 'capture' then -t.amount
                when t.kind = 'refund' and t.amount > 0 then -t.amount
                else 0 end as spent,
           case when t.kind in ('purchase', 'subscription') then t.amount else 0 end as bought,
           case when t.kind = 'grant' then t.amount else 0 end as granted,
           (t.kind = 'capture' and t.amount < 0) as is_capture
      from public.credit_transactions t
     where t.org_id is distinct from v_internal
       and t.kind in ('capture', 'refund', 'purchase', 'subscription', 'grant')
  ),
  paid as (
    select distinct on (e.transaction_id) e.transaction_id, e.currency, e.amount_minor
      from public.payment_events e
     where e.provider = 'paddle' and e.event_type = 'transaction.completed'
       and e.status in ('processed', 'duplicate')
       and e.transaction_id is not null and e.amount_minor > 0
       and e.org_id is not null and e.org_id is distinct from v_internal
     order by e.transaction_id, (e.status = 'processed') desc, e.received_at
  )
  select
    (select count(*) from auth.users u),
    (select count(*) from auth.users u where u.created_at >= now() - interval '7 days'),
    (select count(*) from auth.users u where u.created_at >= now() - interval '30 days'),
    (select count(*) from public.organizations o where o.id is distinct from v_internal),
    (select count(*) from public.organizations o where o.id is distinct from v_internal and o.created_at >= now() - interval '7 days'),
    (select count(*) from public.organizations o where o.id is distinct from v_internal and o.created_at >= now() - interval '30 days'),
    (select count(distinct l.org_id) from ledger l where l.is_capture and l.created_at >= now() - interval '7 days'),
    (select count(distinct l.org_id) from ledger l where l.is_capture and l.created_at >= now() - interval '30 days'),
    (select coalesce(sum(l.spent), 0) from ledger l),
    (select coalesce(sum(l.spent), 0) from ledger l where l.created_at >= now() - interval '30 days'),
    (select coalesce(sum(l.bought), 0) from ledger l),
    (select coalesce(sum(l.granted), 0) from ledger l),
    (select coalesce(sum(p.amount_minor), 0) / 100.0 from paid p where p.currency = 'USD'),
    (select count(*) from paid p where p.currency is distinct from 'USD'),
    (select coalesce(sum(a.balance), 0) from public.credit_accounts a where a.org_id is distinct from v_internal),
    (select coalesce(sum(a.reserved), 0) from public.credit_accounts a where a.org_id is distinct from v_internal);
end
$function$;

-- public.operator_customer_accounts(text, text, integer, integer): 0138's body.
CREATE OR REPLACE FUNCTION public.operator_customer_accounts(p_search text DEFAULT NULL::text, p_sort text DEFAULT 'spent_total'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(org_id uuid, name text, owner_email text, created_at timestamp with time zone, last_sign_in_at timestamp with time zone, last_activity_at timestamp with time zone, credits_spent_30d numeric, credits_spent numeric, balance numeric, reserved numeric, credits_purchased numeric, credits_granted numeric, paid_usd numeric, payments_other_currency bigint, plan_id text, plan_name text, jobs_total bigint, jobs_failed bigint, total_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
declare
  v_internal uuid;
  v_q    text;
  v_sort text;
begin
  -- First, before any read or any look at the arguments.
  if auth.uid() is null or not public.is_platform_admin() then
    raise exception 'not available' using errcode = '42501';
  end if;
  v_sort := coalesce(p_sort, 'spent_total');
  if v_sort not in ('spent_total', 'spent_30d', 'balance', 'paid', 'signup', 'activity') then
    raise exception 'unknown sort' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 100 or p_offset is null or p_offset < 0 or p_offset > 1000000 then
    raise exception 'p_limit is 1 to 100 and p_offset 0 to 1000000' using errcode = '22023';
  end if;
  if p_search is not null and char_length(p_search) > 200 then
    raise exception 'the search is at most 200 characters' using errcode = '22023';
  end if;
  -- Matched as plain text (strpos), never as a pattern: a % or _ typed into the box is that character.
  v_q := nullif(lower(btrim(coalesce(p_search, ''))), '');
  v_internal := public.default_org_id();

  return query
  with person as (
    select distinct on (m.org_id) m.org_id,
           lower(coalesce(nullif(u.email, ''), nullif(m.email, ''))) as email,
           u.last_sign_in_at
      from public.org_members m
      left join auth.users u on u.id = m.user_id
     where m.org_id is distinct from v_internal
     order by m.org_id, (m.role = 'owner') desc, m.created_at, m.id
  ),
  orgs as (
    select o.id, o.name, o.created_at, p.email, p.last_sign_in_at
      from public.organizations o
      left join person p on p.org_id = o.id
     where o.id is distinct from v_internal
       and (v_q is null
            or strpos(lower(o.name), v_q) > 0
            or strpos(o.slug, v_q) > 0
            or strpos(coalesce(p.email, ''), v_q) > 0
            or o.id::text = v_q)
  ),
  ledger as (
    select t.org_id,
           coalesce(sum(case when t.kind = 'capture' then -t.amount
                             when t.kind = 'refund' and t.amount > 0 then -t.amount end), 0) as spent,
           coalesce(sum(case when t.kind = 'capture' then -t.amount
                             when t.kind = 'refund' and t.amount > 0 then -t.amount end)
                      filter (where t.created_at >= now() - interval '30 days'), 0) as spent_30d,
           coalesce(sum(t.amount) filter (where t.kind in ('purchase', 'subscription')), 0) as bought,
           coalesce(sum(t.amount) filter (where t.kind = 'grant'), 0) as granted,
           max(t.created_at) filter (where t.kind = 'capture') as last_capture
      from public.credit_transactions t
     where t.org_id in (select orgs.id from orgs)
       and t.kind in ('capture', 'refund', 'purchase', 'subscription', 'grant')
     group by t.org_id
  ),
  paid as (
    select x.org_id,
           coalesce(sum(x.amount_minor) filter (where x.currency = 'USD'), 0) / 100.0 as usd,
           count(*) filter (where x.currency is distinct from 'USD') as other
      from (select distinct on (e.transaction_id) e.transaction_id, e.org_id, e.currency, e.amount_minor
              from public.payment_events e
             where e.provider = 'paddle' and e.event_type = 'transaction.completed'
               and e.status in ('processed', 'duplicate')
               and e.transaction_id is not null and e.amount_minor > 0
               and e.org_id in (select orgs.id from orgs)
             order by e.transaction_id, (e.status = 'processed') desc, e.received_at) x
     group by x.org_id
  ),
  jobs as (
    select j.org_id, count(*) as n,
           count(*) filter (where j.status in ('failed', 'expired')) as failed,
           max(j.created_at) as last_job
      from public.creative_jobs j
     where j.org_id in (select orgs.id from orgs)
     group by j.org_id
  ),
  default_plan as (
    select pl.id, pl.name from public.plans pl where pl.is_default limit 1
  ),
  rows_ as (
    select o.id, o.name, o.email, o.created_at, o.last_sign_in_at,
           greatest(l.last_capture, jb.last_job) as last_activity,
           coalesce(l.spent_30d, 0) as spent_30d,
           coalesce(l.spent, 0) as spent,
           a.balance, a.reserved,
           coalesce(l.bought, 0) as bought,
           coalesce(l.granted, 0) as granted,
           coalesce(pd.usd, 0) as usd,
           coalesce(pd.other, 0) as other,
           coalesce(sp.id, dp.id) as plan_id,
           coalesce(sp.name, dp.name) as plan_name,
           coalesce(jb.n, 0) as n_jobs,
           coalesce(jb.failed, 0) as n_failed
      from orgs o
      left join ledger l on l.org_id = o.id
      left join paid pd on pd.org_id = o.id
      left join jobs jb on jb.org_id = o.id
      left join public.credit_accounts a on a.org_id = o.id
      left join lateral (
        select pl.id, pl.name
          from public.subscriptions s join public.plans pl on pl.id = s.plan_id
         where s.org_id = o.id and s.status in ('active', 'trialing', 'past_due')
         order by pl.sort_order desc, s.id desc
         limit 1) sp on true
      left join default_plan dp on true
  )
  select r.id, r.name, r.email, r.created_at, r.last_sign_in_at, r.last_activity,
         r.spent_30d, r.spent, r.balance, r.reserved, r.bought, r.granted, r.usd, r.other,
         r.plan_id, r.plan_name, r.n_jobs, r.n_failed,
         count(*) over ()
    from rows_ r
   order by (case v_sort when 'spent_total' then r.spent
                         when 'spent_30d' then r.spent_30d
                         when 'balance' then r.balance
                         when 'paid' then r.usd end) desc nulls last,
            (case v_sort when 'signup' then r.created_at
                         when 'activity' then r.last_activity end) desc nulls last,
            r.created_at desc, r.id
   limit p_limit offset p_offset;
end
$function$;

drop function if exists public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint);

do $rb$
declare
  h text;
  r record;
begin
  for r in select * from (values
      ('public.referral_payment_paid(text)', '0a53c4290c5046ccc3a6accdd46d9e9c'),
      ('public.owner_analytics_sales_all()', '498de95c82c0eb5f5a2ab67f2ea4e1e4'),
      ('public.owner_analytics_money(timestamptz, timestamptz)', 'fb746360b009cb268d1c21c6f1cafd81'),
      ('public.operator_margin_report(date, date)', 'db5d0b3ad08cda48610230ce3ef74880'),
      ('public.operator_customer_totals()', '938bff459e8a932a7ffc9d078f0d6137'),
      ('public.operator_customer_accounts(text, text, integer, integer)', 'ed07a54a29c3110fcf03531c79c47984')
    ) v(sig, base)
  loop
    select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x where x.oid = to_regprocedure(r.sig);
    if h is distinct from r.base then
      raise exception 'rollback 0291 end state: % does not hold its earlier body (md5 %)', r.sig, h;
    end if;
  end loop;
  if to_regprocedure('public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)') is not null then
    raise exception 'rollback 0291 end state: record_payment_event_env is still there';
  end if;
end $rb$;

commit;
