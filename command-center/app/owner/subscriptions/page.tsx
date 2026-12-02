import { Banknote, CircleAlert, CreditCard, ShieldCheck, Wallet } from "lucide-react";
import { ExportButtons } from "@/components/owner-analytics/Controls";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, when } from "@/components/owner-console/OwnerFacts";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { OwnerPaymentsTable } from "@/components/owner-console/OwnerPaymentsTable";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { getDictionary } from "@/lib/i18n/server";
import { selectionQuery } from "@/lib/owner-analytics/period";
import { fill, int, pct, usd } from "@/lib/owner-analytics/format";
import { block, peopleView } from "@/lib/owner-console/facts-view";
import { PAYMENT_EVENTS, paymentAmountLabel } from "@/lib/owner-console/payments";
import { ownerTrendHref, readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { ownerSection } from "@/lib/owner-console/nav";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { EXPORT_REAUTH_MINUTES } from "@/lib/server/owner-analytics";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

export default async function OwnerSubscriptions({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const p = c.paymentActivity;
  const { users, revenue } = f;
  const head = c.sections.subscriptions;
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "payments", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f}
          verifyHref={mfaVerifyUrl("/owner/subscriptions")} retryHref="/owner/subscriptions"
        />
      </OwnerPage>
    );
  }

  const b = block(load.facts.people);
  const people = b.ok ? peopleView(b.doc) : null;
  const payments = load.facts.revenue;
  const mrr = payments.state === "unknown" ? payments : payments.value.mrr;
  const n = (value: number) => int(value, locale);
  const percent = (value: number) => pct(value, locale);
  const money = (value: number) => usd(value, locale);
  const activity = load.paymentActivity;
  const recentExceptions = activity?.exceptions;
  const d = t.ownerAnalytics;
  const events = { sale: d.eventSale, refund: d.eventRefund, dispute: d.eventDispute, uncredited: d.eventUncredited };
  const tones = { sale: "ok", refund: "warn", dispute: "fail", uncredited: "warn" } as const;
  const exportQuery = load.period ? selectionQuery({ current: { ...load.period, preset: "custom" }, compare: false }) : undefined;
  const mrrTrend = load.recurringRevenueTrend;
  const mrrSeries = mrrTrend?.some(({ y }) => y !== null) ? [{ key: "mrr", label: d.mrr, points: mrrTrend }] : null;
  const paying = new Map(people?.paying.map(({ plan, count }) => [plan, count]));
  const trialing = new Map(people?.trialing.map(({ plan, count }) => [plan, count]));
  const planNames = [...new Set([...paying.keys(), ...trialing.keys()])];
  const trialingKnown = b.ok && b.doc.trialing_by_plan !== null
    && typeof b.doc.trialing_by_plan === "object" && !Array.isArray(b.doc.trialing_by_plan);

  return (
    <OwnerPage {...head} actions={<AsOf iso={load.facts.as_of} f={f} />}>
      <div className="oc-stack">
        <Kpis>
          <Kpi label={users.paying} icon={<CreditCard size={16} />}><Count n={people?.payingTotal ?? null} f={f} format={n} /></Kpi>
          <Kpi label={p.initialSales} icon={<Wallet size={16} />}><Count n={activity?.initialPlanSales ?? null} f={f} format={n} /></Kpi>
          <Kpi label={p.creditRate} icon={<ShieldCheck size={16} />}><Count n={activity?.creditRate ?? null} f={f} format={percent} /></Kpi>
          <Kpi label={d.eventUncredited} tone="warn" icon={<CircleAlert size={16} />}><Count n={activity?.counts.uncredited ?? null} f={f} format={n} /></Kpi>
        </Kpis>
        {!b.ok && <Gap why={b.why} f={f} />}
        <div className="oc-dashboard-grid oc-dashboard-grid-three oc-subscription-grid">
          <OwnerReadout layout="ring" title={c.dashboard.planMix} f={f} format={n} formatShare={percent}
            items={people?.paying.map(({ plan, count }) => ({ label: plan, count })) ?? []}
            empty={!people || people.payingTotal === null ? f.tag.unknown : users.noPlans}
            link={{ href: ownerTrendHref("/owner/users", range), label: c.sections.users.title }}
          >
            <p className="oc-note">{users.paying}</p>
          </OwnerReadout>
          <div className="oc-subscription-mrr">
            <OwnerTrendCard title={p.recurringRevenue} description={p.mrrScope} series={mrrSeries} unit="usd" t={t}
              unavailable={p.mrrUnavailable}
              detail={{ href: `/owner-analytics/revenue?period=${range}`, label: c.tools.analyticsRevenue }}
              toolbar={load.period ? { route: "/owner/subscriptions", period: load.period, what: "revenue.mrr" } : undefined}
            />
          </div>
          <section className="oc-card oc-billing-health">
            <div className="oc-chart-head"><h2 className="oc-h2"><ShieldCheck size={16} aria-hidden />{p.billingHealth}</h2></div>
            <p className="oc-note">{p.creditScope}</p>
            <dl className="oc-billing-outcomes">
              {PAYMENT_EVENTS.map((event) => (
                <div key={event} data-tone={tones[event]}>
                  <dt>{events[event]}</dt><dd><Count n={activity?.counts[event] ?? null} f={f} format={n} /></dd>
                </div>
              ))}
            </dl>
          </section>
        </div>

        <div className="oc-dashboard-grid oc-subscription-activity">
          <section className="oc-card oc-subscription-plans">
            <div className="oc-chart-head"><h2 className="oc-h2"><Banknote size={16} aria-hidden />{p.planSummary}</h2></div>
            {planNames.length > 0 ? (
              <ul className="oc-subscription-plan-list">
                {planNames.slice(0, 4).map((plan) => (
                  <li key={plan}>
                    <h3><bdi>{plan}</bdi></h3>
                    <dl>
                      <div><dt>{p.payingShort}</dt><dd><Count n={paying.has(plan) ? paying.get(plan) ?? null : people?.payingTotal == null ? null : 0} f={f} format={n} /></dd></div>
                      <div><dt>{p.trialShort}</dt><dd><Count n={trialing.has(plan) ? trialing.get(plan) ?? null : trialingKnown ? 0 : null} f={f} format={n} /></dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            ) : <p className="oc-note">{people?.payingTotal == null || !trialingKnown ? f.tag.unknown : users.noPlans}</p>}
            {planNames.length > 4 && <p className="oc-note">{fill(p.planLimit, { total: n(planNames.length) })}</p>}
          </section>
          <section className="oc-card oc-subscription-exceptions">
            <div className="oc-chart-head"><h2 className="oc-h2"><CircleAlert size={15} aria-hidden />{p.recentExceptions}</h2></div>
            {recentExceptions?.length ? (
              <ul className="oc-record-list">
                {recentExceptions.map((row, index) => (
                  <li key={`${row.at}:${index}`}>
                    <div>
                      <span className="oc-payment-event" data-event={row.event}>{events[row.event]}</span>
                      <span className="oc-note"><bdi>{row.provider === "unknown" ? d.unknown : row.provider}</bdi> · {when(row.at, f)}</span>
                    </div>
                    <span className="oc-payment-amount">{paymentAmountLabel(row, locale) ?? d.unknown}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="oc-note">{activity ? p.noExceptions : d.readFailed}</p>}
          </section>
        </div>

        <section className="oc-card oc-payment-card oc-revenue-chart">
          <div className="oc-chart-head">
            <h2 className="oc-h2"><CreditCard size={17} aria-hidden />{p.title}</h2>
            {activity && exportQuery !== undefined && (
              <div className="oc-chart-controls">
                <ExportButtons what="revenue.events" query={exportQuery} reauthMinutes={EXPORT_REAUTH_MINUTES}
                  title={p.title} formats={["csv"]} key={exportQuery}
                />
              </div>
            )}
          </div>
          {activity
            ? <OwnerPaymentsTable activity={activity} key={`${exportQuery}:${activity.present}`} />
            : <p className="oc-note">{payments.state === "unknown" ? f.why.readFailed : payments.value.truncated ? revenue.truncated : d.readFailed}</p>}
        </section>

        <OwnerDetails label={c.dashboard.details}>
          <Kpis>
            <Kpi label={f.kpi.mrr}><FactValue fact={mrr} f={f} format={money} /></Kpi>
            <Kpi label={users.pastDue} tone="warn"><Count n={people?.pastDue ?? null} f={f} format={n} /></Kpi>
            <Kpi label={users.canceled30} tone="fail"><Count n={people?.canceledD30 ?? null} f={f} format={n} /></Kpi>
          </Kpis>
          {people && (
            <div className="oc-dashboard-grid">
              <OwnerReadout title={users.paying} layout="rows" items={people.paying.map(({ plan, count }) => ({ label: plan, count }))}
                format={n} f={f} empty={people.payingTotal === null ? f.tag.unknown : users.noPlans}
              />
              <OwnerReadout title={users.trialing} layout="rows" items={people.trialing.map(({ plan, count }) => ({ label: plan, count }))}
                format={n} f={f} empty={trialingKnown ? users.noPlans : f.tag.unknown}
              />
            </div>
          )}
          {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} period={load.period} t={t} route="/owner/subscriptions" />}
        </OwnerDetails>
        <OwnerTools section={ownerSection("subscriptions")} c={c} nav={t.nav} />
      </div>
    </OwnerPage>
  );
}
