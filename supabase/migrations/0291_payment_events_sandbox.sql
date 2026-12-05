-- 0291_payment_events_sandbox.sql — a Paddle sandbox (test card) payment is recorded as sandbox, and nothing that treats a payment
-- as money counts it: not the referral programme, not the owner's analytics, not the margin report, not the customer totals.
--
-- *** LIVE ON APPLY, and changes nothing a live payment sees. *** Every existing row reads NULL ("not recorded") and every reader
--   skips only 'sandbox', so no figure, referral or report changes on apply. What changes is what a Paddle webhook deployed with
--   PADDLE_WEBHOOK_ENV=sandbox (PR #787) writes from then on, and that those rows are left out.
--
-- EVIDENCE (Breach, PR #787, BR-787-01).
--   * In sandbox, paddle-webhook credits only the workspaces in PADDLE_TEST_ORG_IDS, and books their test-card payment exactly as a
--     live one: add_purchased_credits, then a 'processed' transaction.completed payment_events row with the test card's amount and no
--     discount mark (command-center/tests/security-breach-787-sandbox.test.ts).
--   * 0165's referral_payment_paid(text) (md5 0a53c4290c5046ccc3a6accdd46d9e9c) reads only that row, so in the security lab a listed
--     test workspace whose owner had joined a real person's referral link qualified with a test-card payment, and after the hold the
--     real referrer was paid 200 production credits (tests/security/test_sec_breach_787_sandbox.py). The same row uses up the
--     workspace's "first payment ever" (referral_settle_locked picks the first payment by referral_payment_paid).
--   * The same unmarked row is revenue to 0182's owner_analytics_sales_all() (and so owner_analytics_money and owner_analytics_people,
--     which read it), to 0182's owner_analytics_money "uncredited" and refund rows, to 0063's operator_margin_report (what a credit was
--     bought for), and to 0138's operator_customer_totals and operator_customer_accounts (paid USD).
-- DIAGNOSIS. Nothing in a Paddle event says which Paddle sent it; only the function's own PADDLE_WEBHOOK_ENV does, and it was not
--   written anywhere the database could read.
-- CHANGE.
--   1. payment_events.environment (production | sandbox | NULL = not recorded), with a check. No default: a row written by anything
--      that does not say is "not recorded", never assumed production or sandbox.
--   2. record_payment_event_env(environment, …record_payment_event's twelve arguments…), service role only: records the event by
--      record_payment_event's own rules, then sets the environment once. The webhook calls it whenever PADDLE_WEBHOOK_ENV is set; in
--      production it falls back to record_payment_event while this file is not applied, so a live payment never waits for it.
--   3. Six readers skip environment = 'sandbox', each on its live body with only that predicate added: referral_payment_paid (0165),
--      owner_analytics_sales_all (0182), owner_analytics_money (0286's body: 0182's with the second-factor gate), operator_margin_report
--      (0063), operator_customer_totals and
--      operator_customer_accounts (0138). referral_settle_locked, referral_settle_all and owner_analytics_people need no change: they
--      read payments only through referral_payment_paid and owner_analytics_sales_all. friend_invite_pay_locked (the sign-up
--      milestone) reads no payment. dodo_purchase_history is a customer's own Dodo receipts, not money counted by the platform.
--   Not changed: record_payment_event itself, any grant, any credit already booked (a sandbox grant to a listed test workspace stays;
--   that workspace was listed to be credited).
-- NUMBER. 0291, assigned. Needs 0021, 0063, 0138, 0165, 0182 and 0286 (owner_analytics_money must already carry 0286's second-factor
--   gate: on 0182's body this file refuses, so it can never put half of 0286 in place), and refuses to apply on a replaced body that
--   is neither the one it was written against nor its own.
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1); the file has no BEGIN or
--   COMMIT of its own. Idempotent: a replay finds this file's bodies and writes them again. Rollback:
--   docs/sql/rollback_0291_payment_events_sandbox.sql.
-- No backslash anywhere in this file.

set local lock_timeout = '5s';

-- Drift guard, before anything is written: every object this file builds on exists, and every body it replaces is the one it
-- was written against (or this file's own, on a replay).
do $$
declare
  h text;
  r record;
begin
  if to_regclass('public.payment_events') is null
     or to_regprocedure('public.record_payment_event(text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)') is null
     or to_regprocedure('public.credits_trusted_caller()') is null then
    raise exception '0291 needs 0021_credit_refunds.sql (payment_events, record_payment_event) and 0020: apply them first';
  end if;
  for r in select * from (values
      ('public.referral_payment_paid(text)', '0165', '0a53c4290c5046ccc3a6accdd46d9e9c', 'b5e0d6815396908b1809f04edd9571b1'),
      ('public.owner_analytics_sales_all()', '0182', '498de95c82c0eb5f5a2ab67f2ea4e1e4', 'ed3a1b219615aa26cc2308df0d8f2a16'),
      ('public.owner_analytics_money(timestamptz, timestamptz)', '0286', 'fb746360b009cb268d1c21c6f1cafd81', 'a2b89a61073f9b1d3aa59993148c50b8'),
      ('public.operator_margin_report(date, date)', '0063', 'db5d0b3ad08cda48610230ce3ef74880', '5eaa26b672a04a41da88ffa8359fbb8a'),
      ('public.operator_customer_totals()', '0138', '938bff459e8a932a7ffc9d078f0d6137', '5e47b220305ffc65f3b1f600d8cca3ff'),
      ('public.operator_customer_accounts(text, text, integer, integer)', '0138', 'ed07a54a29c3110fcf03531c79c47984', '3b4d958b2ad74160b9cd8ed476ff7ab7')
    ) v(sig, src, base, mine)
  loop
    if to_regprocedure(r.sig) is null then
      raise exception '0291 needs migration % (%): apply it first', r.src, r.sig;
    end if;
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h <> all (array[r.base, r.mine]) then
      raise exception '0291 found a % that is neither %''s body nor 0291''s (md5 %): read the live body first (an earlier body means % is not applied yet)', r.sig, r.src, h, r.src;
    end if;
  end loop;
end $$;

-- 1. Where a payment event came from. NULL is "not recorded" (every row before 0291, Dodo, a Paddle delivery while
--    PADDLE_WEBHOOK_ENV is unset): never read as sandbox, so no live payment is ever dropped by this file.
alter table public.payment_events add column if not exists environment text;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.payment_events'::regclass and conname = 'payment_events_environment_check') then
    alter table public.payment_events
      add constraint payment_events_environment_check check (environment is null or environment in ('production', 'sandbox'));
  end if;
end $$;
comment on column public.payment_events.environment is
  'Migration 0291: which Paddle environment the webhook that recorded this event was deployed for (PADDLE_WEBHOOK_ENV), as it said so: production or sandbox. NULL = not recorded (before 0291, Dodo, or the environment unset). Every reader that treats a payment as money skips sandbox.';

-- 2. The webhook records an event together with its environment, in one call (record_payment_event's own rules, then the
--    environment, set once: a row keeps the first environment it was written under).
create or replace function public.record_payment_event_env(
  p_environment text, p_provider text, p_event_id text, p_event_type text, p_occurred_at timestamptz, p_status text,
  p_detail text default null, p_org uuid default null, p_transaction_id text default null, p_adjustment_id text default null,
  p_credits numeric default null, p_currency text default null, p_amount_minor bigint default null
) returns text
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  st text;
begin
  if not public.credits_trusted_caller() then
    raise exception 'payment events are recorded by the platform only' using errcode = '42501';
  end if;
  if p_environment is null or p_environment not in ('production', 'sandbox') then
    raise exception 'environment must be production or sandbox' using errcode = '22023';
  end if;
  st := public.record_payment_event(p_provider, p_event_id, p_event_type, p_occurred_at, p_status, p_detail, p_org,
                                    p_transaction_id, p_adjustment_id, p_credits, p_currency, p_amount_minor);
  update public.payment_events
     set environment = p_environment
   where provider = p_provider and event_id = p_event_id and environment is null;
  return st;
end
$$;
revoke all on function public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)
  from public, anon, authenticated;
grant execute on function public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)
  to service_role;
comment on function public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint) is
  'Migration 0291: record_payment_event plus the environment the Paddle webhook was deployed for (production or sandbox). Service role only.';

-- 3. Every reader that treats a payment as money skips a sandbox one. Each body is the live one, with only the marked
--    predicate added (and, in owner_analytics_sales_all, its four backslash patterns written as the equivalent bracket and
--    escape forms, so this file has no backslash). create or replace keeps each function's owner and grants.

-- public.referral_payment_paid(text): 0165's body (md5 0a53c4290c5046ccc3a6accdd46d9e9c) + the sandbox predicate.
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
       -- 0291: a Paddle sandbox (test card) payment is never money, so it neither qualifies nor uses up the first payment.
       and e.environment is distinct from 'sandbox'
       and position(' · discounted' in coalesce(e.detail, '')) = 0)
$function$;

-- public.owner_analytics_sales_all(): 0182's body (md5 498de95c82c0eb5f5a2ab67f2ea4e1e4) + the sandbox predicate.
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
       -- 0291: a Paddle sandbox (test card) payment is not a sale.
       and e.environment is distinct from 'sandbox'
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
              when sub_txn.note is not null then substring(sub_txn.note from '^(?:Dodo|Paddle) [^[:space:]]+: ([a-z0-9_-]+) plan')
              when nonce.item like 'pack:amount!_%' escape '!' then 'amount'
              when nonce.item like 'pack:%' then substring(nonce.item from 6)
              else null end,
         case when sub_txn.note ~ '[(](renewal|subscription_recurring)[)]' then 'renewal'
              when sub_txn.note ~ '[(](new|web|api)[)]' then 'initial'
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

-- public.owner_analytics_money(timestamptz, timestamptz): 0286's body (md5 fb746360b009cb268d1c21c6f1cafd81) + the sandbox predicate.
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
       -- 0291: nothing a Paddle sandbox (test card) delivery recorded is cash in or out.
       and e.environment is distinct from 'sandbox'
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
       -- 0291: nothing a Paddle sandbox (test card) delivery recorded is cash in or out.
       and e.environment is distinct from 'sandbox'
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

-- public.operator_margin_report(date, date): 0063's body (md5 db5d0b3ad08cda48610230ce3ef74880) + the sandbox predicate.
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
       -- 0291: a Paddle sandbox (test card) payment priced no credit.
       and e.environment is distinct from 'sandbox'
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

-- public.operator_customer_totals(): 0138's body (md5 938bff459e8a932a7ffc9d078f0d6137) + the sandbox predicate.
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
       and e.environment is distinct from 'sandbox'  -- 0291: a Paddle sandbox (test card) payment is not revenue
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

-- public.operator_customer_accounts(text, text, integer, integer): 0138's body (md5 ed07a54a29c3110fcf03531c79c47984) + the sandbox predicate.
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
               and e.environment is distinct from 'sandbox'  -- 0291: a Paddle sandbox (test card) payment is not revenue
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

-- Verify: the end state this file promises.
do $$
declare
  h text;
  r record;
  fn oid := 'public.record_payment_event_env(text, text, text, text, timestamptz, text, text, uuid, text, text, numeric, text, bigint)'::regprocedure;
begin
  for r in select * from (values
      ('public.referral_payment_paid(text)', 'b5e0d6815396908b1809f04edd9571b1'),
      ('public.owner_analytics_sales_all()', 'ed3a1b219615aa26cc2308df0d8f2a16'),
      ('public.owner_analytics_money(timestamptz, timestamptz)', 'a2b89a61073f9b1d3aa59993148c50b8'),
      ('public.operator_margin_report(date, date)', '5eaa26b672a04a41da88ffa8359fbb8a'),
      ('public.operator_customer_totals()', '5e47b220305ffc65f3b1f600d8cca3ff'),
      ('public.operator_customer_accounts(text, text, integer, integer)', '3b4d958b2ad74160b9cd8ed476ff7ab7')
    ) v(sig, mine)
  loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h is distinct from r.mine then
      raise exception '0291 end state: % does not hold this file''s body (md5 %)', r.sig, h;
    end if;
    if position('sandbox' in (select p.prosrc from pg_proc p where p.oid = to_regprocedure(r.sig))) = 0 then
      raise exception '0291 end state: % does not skip sandbox payments', r.sig;
    end if;
  end loop;
  if not exists (select 1 from pg_attribute where attrelid = 'public.payment_events'::regclass and attname = 'environment' and not attisdropped)
     or not exists (select 1 from pg_constraint where conrelid = 'public.payment_events'::regclass and conname = 'payment_events_environment_check') then
    raise exception '0291 end state: payment_events.environment or its check is missing';
  end if;
  if not exists (select 1 from pg_proc p where p.oid = fn and p.prosecdef and p.proconfig @> array['search_path=public, pg_temp'])
     or (select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = fn) is distinct from 'postgres' then
    raise exception '0291 end state: record_payment_event_env is not a postgres-owned security definer with a pinned search_path';
  end if;
  if has_function_privilege('anon', fn, 'EXECUTE') or has_function_privilege('authenticated', fn, 'EXECUTE')
     or not has_function_privilege('service_role', fn, 'EXECUTE') then
    raise exception '0291 end state: record_payment_event_env must be executable by service_role only';
  end if;
  if has_function_privilege('anon', 'public.referral_payment_paid(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.referral_payment_paid(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.owner_analytics_sales_all()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.owner_analytics_sales_all()', 'EXECUTE') then
    raise exception '0291 end state: an internal reader became executable by an API role';
  end if;
end $$;
