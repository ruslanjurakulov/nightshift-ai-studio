import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { ExportButtons } from "@/components/owner-analytics/Controls";
import { Activity, ChartNoAxesCombined, Coins, CreditCard, Users, Wallet } from "lucide-react";
import { OwnerPlanChangeRows } from "@/components/owner-console/OwnerPlanChangeRows";
import { OwnerPeriodLinks } from "@/components/owner-console/OwnerPeriodLinks";
import { OwnerProviderPicker } from "@/components/owner-console/OwnerProviderPicker";
import { OwnerRunwaySummary } from "@/components/owner-console/OwnerRunwaySummary";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { Suspense } from "react";
import { getDictionary } from "@/lib/i18n/server";
import { AiKpiSkeleton } from "@/components/owner-console/AiKpiCards";
import { KpiRetry } from "@/components/owner-console/KpiRetry";
import { OwnerProviderBalance } from "@/components/owner-console/OwnerProviderBalance";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, Tag } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { block, healthView, peopleView } from "@/lib/owner-console/facts-view";
import { fill, int, pct, usd } from "@/lib/owner-analytics/format";
import type { Amount } from "@/lib/owner-analytics/money";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";
import { selectionQuery } from "@/lib/owner-analytics/period";
import { executiveMetrics } from "@/lib/owner-console/finance";
import { ownerTrendHref, readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { EXPORT_REAUTH_MINUTES } from "@/lib/server/owner-analytics";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "./_facts";
import { OwnerAiKpis } from "./_kpis";

export const dynamic = "force-dynamic";

type OverviewSearch = Promise<Awaited<TrendSearch> & { provider?: string | string[] }>;
const amount = (value?: Amount, sign = 1) => value?.unknownCount === 0 ? (value.usd === 0 ? 0 : value.usd * sign) : null;

/**
 * Owner Console — Overview: the platform at a glance, from the owner's facts. It checks the platform owner itself first (the
 * layout's 404 is not a lock on a page). Read-only: every tile links on to the page that holds its detail.
 */
export default async function OwnerConsoleOverview({ searchParams }: { searchParams?: OverviewSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "overview", range });
  if (!load.ok) {
    return (
      <OwnerPage title={c.sections.overview.title} subtitle={c.sections.overview.subtitle}>
        <FactsUnavailable kind={load.kind} f={f} route="/owner" range={range} />
      </OwnerPage>
    );
  }
  const { facts } = load;
  const people = block(facts.people);
  const health = block(facts.health);
  const p = people.ok ? peopleView(people.doc) : null;
  const h = health.ok ? healthView(health.doc) : null;
  const rev = facts.revenue.state === "unknown" ? null : facts.revenue.value;
  const plan = facts.providers.state === "unknown" ? null : facts.providers.value.plan;
  const money = (v: number) => usd(v, locale);
  const n = (v: number) => int(v, locale);
  const percent = (v: number) => pct(v, locale);
  const spend = load.providerSpend;
  const revenue = load.financeRevenue;
  const metrics = executiveMetrics(revenue, spend);
  const profitTone = metrics.profit === null ? undefined : metrics.profit >= 0 ? "ok" : "fail";
  const trend = load.revenueTrend;
  const cost = spend?.trend;
  const profitTrend = metrics.profit !== null && trend && cost && trend.length === cost.length
    ? trend.map(({ net }, i) => net === null ? null : net - cost[i])
    : undefined;
  const d = t.ownerAnalytics;
  const m = c.modelAnalytics;
  const a = c.customerAnalytics;
  const head = c.sections.overview;
  const lines = plan ? [...plan.due, ...plan.unknown, ...plan.fine] : [];
  const providerParam = (await searchParams)?.provider;
  const requestedIndex = lines.findIndex(({ provider }) => provider === providerParam);
  const defaultIndex = plan?.due.length ? 0 : Math.max(0, lines.findIndex(({ left }) => left !== null));
  const selectedIndex = requestedIndex < 0 ? defaultIndex : requestedIndex;
  const selected = lines[selectedIndex];
  const providerHref = (line: PlanLine) => `/owner?${new URLSearchParams({ period: range, provider: line.provider })}`;
  const exportQuery = load.period ? selectionQuery({ current: { ...load.period, preset: "custom" }, compare: false }) : undefined;

  return (
    <OwnerPage {...head} actions={
      <div className="oc-chart-controls oc-overview-actions">
        <AsOf iso={facts.as_of} f={f} />
        {load.period && <OwnerPeriodLinks route="/owner" period={load.period} d={d} query={requestedIndex >= 0 ? { provider: selected.provider } : undefined} />}
        <KpiRetry label={f.health.refresh} busy={c.assistant.kpi.loading} compact />
        {revenue && exportQuery !== undefined && <ExportButtons key={exportQuery} what="overview.executive" query={exportQuery} title={head.title}
          reauthMinutes={EXPORT_REAUTH_MINUTES} formats={["csv"]} />}
      </div>
    }>
      <div className="oc-stack">
        <div className="oc-overview-kpis">
          <Kpis label={head.title}>
            <Kpi label={d.net} icon={<Wallet size={16} />} tone={metrics.net === null ? undefined : metrics.net < 0 ? "fail" : "ok"} trend={trend?.map(({ net }) => net)}>
              <Count n={metrics.net} f={f} format={money} />
            </Kpi>
            <Kpi label={d.grossProfit} icon={<ChartNoAxesCombined size={16} />} tone={profitTone} trend={profitTrend}><Count n={metrics.profit} f={f} format={money} /></Kpi>
            <Kpi label={d.providerSpend} icon={<Coins size={16} />} trend={cost ?? undefined}><Count n={metrics.spend} f={f} format={money} /></Kpi>
            <Kpi label={f.revenue.payingWorkspaces} icon={<CreditCard size={16} />}><Count n={metrics.paying} f={f} format={n} /></Kpi>
          </Kpis>
        </div>
        <div className="oc-dashboard-grid oc-dashboard-grid-three oc-overview-main">
          <OwnerProviderBalance providers={facts.providers} c={c} locale={locale} selected={selected} title={m.providerMonitor}
            controls={<OwnerProviderPicker lines={lines} selectedIndex={selectedIndex} href={providerHref} m={m} />} />
          <OwnerReadout title={m.topSpend} f={f} format={money}
            items={spend?.top.map(({ provider, usd }) => ({ label: provider, count: usd })) ?? []}
            empty={spend ? d.noData : d.readFailed} link={{ href: `/owner/providers?period=${range}`, label: c.sections.providers.title }}
          >
            {spend?.incomplete && <p className="oc-note">{m.spendPartial}</p>}
          </OwnerReadout>
          <OwnerRunwaySummary plan={plan} c={c} locale={locale} selected={selected} />
        </div>
        <div className="oc-dashboard-grid oc-finance-grid oc-overview-lower">
          <OwnerReadout layout="tiles" title={c.dashboard.customerIntelligence} f={f} format={n}
            items={[
              { label: a.confirmedAccounts, count: p?.signups.total ?? null },
              // No tone: a count of paying workspaces is a figure, not a good or bad state (mono keeps green for states).
              { label: f.kpi.paying, count: p?.payingTotal ?? null },
              { label: f.kpi.mrr, count: rev && !rev.truncated && rev.mrr.state === "measured" ? rev.mrr.value : null, format: money },
              { label: a.repeats, count: load.customerPurchases?.repeatRate ?? null, format: percent },
            ]}
            link={{ href: `/owner/users?period=${range}`, label: c.tools.customers }}
          >
            {p && (p.recent.length > 0 ? <OwnerPlanChangeRows rows={p.recent.slice(0, 3)} f={f} /> : <p className="oc-note">{f.users.noRecent}</p>)}
          </OwnerReadout>
          <OwnerReadout layout="rows" title={c.dashboard.financeSnapshot} f={f} format={money}
            items={[
              { label: d.gross, count: amount(revenue?.gross) },
              { label: d.refunds, count: amount(revenue?.refunds, -1), tone: "warn" },
              { label: d.disputes, count: amount(revenue?.disputes, -1), tone: "warn" },
              { label: d.net, count: metrics.net },
              { label: d.providerSpend, count: metrics.spend === null || metrics.spend === 0 ? metrics.spend : -metrics.spend },
            ]}
            featured={{
              label: d.grossProfit,
              count: metrics.profit,
              tone: profitTone,
              // A narrow card can move the currency to the next line without splitting the amount.
              format: (value) => money(value).replace(/\u00a0(USD|\$)$/, " $1"),
            }}
            link={{ href: `/owner/revenue?period=${range}`, label: c.sections.revenue.title }}
          />
        </div>
        <OwnerDetails label={c.dashboard.details}>
          <Suspense fallback={<AiKpiSkeleton a={c.assistant} />}>
            <OwnerAiKpis c={c} locale={locale} verifyHref={mfaVerifyUrl(ownerTrendHref("/owner", range))} />
          </Suspense>
          {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} t={t} />}
          {(p || h) && <div className="oc-dashboard-grid">
            {p && <OwnerReadout layout="ring" title={c.dashboard.planMix} f={f} format={n}
              items={p.paying.map(({ plan, count }) => ({ label: plan, count }))}
              empty={p.payingTotal === null ? f.tag.unknown : f.users.noPlans}
              link={{ href: "/owner/subscriptions", label: c.sections.subscriptions.title }}
            />}
            {h && <OwnerReadout title={c.dashboard.serviceStatus} f={f} format={n}
              items={[
                { label: f.health.creative, count: h.creative.queued },
                { label: f.health.render, count: h.render.queued },
                { label: f.health.critical, count: h.alerts.critical, tone: "fail" },
              ]}
              link={{ href: "/owner/health", label: c.sections.health.title }}
            />}
          </div>}
          <Kpis label={c.sections.overview.title}>
            <Kpi label={f.kpi.net30d}>{rev ? <FactValue fact={rev.net_before_fees_30d} f={f} format={money} /> : <Count n={null} f={f} format={money} />}</Kpi>
            <Kpi label={f.kpi.signups7d} icon={<Users size={16} />}>{p ? <Count n={p.signups.d7} f={f} format={n} /> : <Gap why={people.ok ? "" : people.why} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.mrr}>{rev ? <FactValue fact={rev.mrr} f={f} format={money} /> : <Gap why={facts.revenue.state === "unknown" ? facts.revenue.why : ""} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.churn}>{rev ? <FactValue fact={rev.monthly_churn_30d} f={f} format={(v) => pct(v, locale)} /> : <Gap why={facts.revenue.state === "unknown" ? facts.revenue.why : ""} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.due} hint={plan && plan.unknown.length > 0 ? `${f.providers.unknown}: ${plan.unknown.length}` : undefined}>
              {plan ? (
                plan.due.length + plan.unknown.length + plan.fine.length === 0 ? (
                  <span className="oc-why">{f.providers.none}</span>
                ) : (
                  <span className="oc-fact">
                    <span className="oc-val">{fill(f.dueOf, { n: plan.due.length, total: plan.due.length + plan.unknown.length + plan.fine.length })}</span>{" "}
                    <Tag state="estimated" f={f} />
                  </span>
                )
              ) : (
                <Gap why={facts.providers.state === "unknown" ? facts.providers.why : ""} f={f} inline />
              )}
            </Kpi>
            <Kpi label={f.kpi.critical} icon={<Activity size={16} />}>{h ? <Count n={h.alerts.critical} f={f} format={n} /> : <Gap why={health.ok ? "" : health.why} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.doctor}>
              {h ? <span className={h.doctor.verdict === "fail" ? "oc-flag-fail" : undefined}>{f.doctor[h.doctor.verdict]}</span> : <Gap why={health.ok ? "" : health.why} f={f} inline />}
            </Kpi>
          </Kpis>
        </OwnerDetails>
        <OwnerTools section={ownerSection("overview")} c={c} nav={t.nav} />
      </div>
    </OwnerPage>
  );
}
