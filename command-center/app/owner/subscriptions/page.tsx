import { ExportButtons } from "@/components/owner-analytics/Controls";
import { OwnerPaymentsTable } from "@/components/owner-console/OwnerPaymentsTable";
import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { Banknote, CircleAlert, CreditCard, UserMinus } from "lucide-react";
import { OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis } from "@/components/owner-console/OwnerFacts";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { selectionQuery } from "@/lib/owner-analytics/period";
import { int, usd } from "@/lib/owner-analytics/format";
import { block, peopleView } from "@/lib/owner-console/facts-view";
import { PAYMENT_EVENTS } from "@/lib/owner-console/payments";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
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
  const n = (value: number) => int(value, locale);
  const activity = load.paymentActivity;
  const d = t.ownerAnalytics;
  const events = { sale: d.eventSale, refund: d.eventRefund, dispute: d.eventDispute, uncredited: d.eventUncredited };
  const tones = { sale: "ok", refund: "warn", dispute: "fail", uncredited: "warn" } as const;
  const exportQuery = load.period ? selectionQuery({ current: { ...load.period, preset: "custom" }, compare: false }) : undefined;

  return (
    <OwnerPage {...head}>
      <div className="oc-stack">
        <AsOf iso={load.facts.as_of} f={f} />
        <Kpis>
          <Kpi label={users.paying} icon={<CreditCard size={16} />}><Count n={people?.payingTotal ?? null} f={f} format={n} /></Kpi>
          <Kpi label={users.pastDue} icon={<CircleAlert size={16} />}><Count n={people?.pastDue ?? null} f={f} format={n} /></Kpi>
          <Kpi label={users.canceled30} icon={<UserMinus size={16} />}><Count n={people?.canceledD30 ?? null} f={f} format={n} /></Kpi>
          <Kpi label={f.kpi.mrr} icon={<Banknote size={16} />}>
            {payments.state === "unknown"
              ? <Gap why={payments.why} f={f} inline />
              : <FactValue fact={payments.value.mrr} f={f} format={(value) => usd(value, locale)} />}
          </Kpi>
        </Kpis>
        {!b.ok && <Gap why={b.why} f={f} />}
        {(load.revenueTrend || people || activity) && (
          <div className={load.revenueTrend ? "oc-dashboard-grid oc-dashboard-grid-primary" : "oc-stack"}>
            {load.revenueTrend && (
              <OwnerRevenueTrend trend={load.revenueTrend} period={load.period} t={t} route="/owner/subscriptions" />
            )}
            <div className="oc-stack">
              {people && (
                <OwnerReadout layout="ring" title={c.dashboard.planMix} f={f} format={n}
                  items={people.paying.map(({ plan, count }) => ({ label: plan, count }))}
                  empty={people.payingTotal === null ? f.tag.unknown : users.noPlans}
                  link={{ href: "/owner/users", label: c.sections.users.title }}
                />
              )}
              {activity && (
                <OwnerReadout title={d.event} f={f} format={n}
                  items={PAYMENT_EVENTS.map((event) => ({ label: events[event], count: activity.counts[event], tone: tones[event] }))}
                />
              )}
            </div>
          </div>
        )}
        <section className="oc-card oc-payment-card oc-revenue-chart">
          <div className="oc-chart-head">
            <h2 className="oc-h2"><CreditCard size={17} aria-hidden />{c.paymentActivity.title}</h2>
            {activity && exportQuery !== undefined && (
              <div className="oc-chart-controls">
                <ExportButtons what="revenue.events" query={exportQuery} reauthMinutes={EXPORT_REAUTH_MINUTES}
                  title={c.paymentActivity.title} formats={["csv"]} key={exportQuery}
                />
              </div>
            )}
          </div>
          {activity
            ? <OwnerPaymentsTable activity={activity} key={`${exportQuery}:${activity.present}`} />
            : <p className="oc-note">{payments.state === "unknown" ? f.why.readFailed : payments.value.truncated ? revenue.truncated : d.readFailed}</p>}
        </section>
        <OwnerTools section={ownerSection("subscriptions")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
