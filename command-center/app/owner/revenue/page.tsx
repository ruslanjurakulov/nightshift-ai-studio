import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { ChartNoAxesCombined, CircleDollarSign, TrendingDown, Wallet } from "lucide-react";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, OwnerTrendDrawing } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { int, pct, usd } from "@/lib/owner-analytics/format";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

/** Owner Console — Revenue, from the owner's facts (0182's money rows: the same figures as Owner Analytics). Read-only. */
export default async function OwnerConsoleRevenue({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const r = f.revenue;
  const head = { title: c.sections.revenue.title, subtitle: c.sections.revenue.subtitle };
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "finance", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/revenue")} retryHref="/owner/revenue" />
      </OwnerPage>
    );
  }
  const rev = load.facts.revenue;
  const d = t.ownerAnalytics;
  const finance = load.finance;
  const spend = load.providerSpend;
  const money = (v: number) => usd(v, locale);
  const n = (v: number) => int(v, locale);
  const net = load.revenueTrend;
  const cost = spend?.trend;
  // The existing money and spend reads share the calendar buckets and cutoff.
  const dailyProfit = net && cost && net.length === cost.length && finance?.grossProfit != null
    ? net.map(({ net }, i) => net === null ? null : net - cost[i])
    : undefined;

  return (
    <OwnerPage {...head} actions={rev.state !== "unknown" && <AsOf iso={rev.as_of} f={f} />}>
      <div className="oc-stack">
        {rev.state === "unknown" ? (
          <Gap why={rev.why} f={f} />
        ) : (
          <>
            {rev.value.truncated && (
              <p className="oc-note" data-tone="warn" role="status">
                {r.truncated}
              </p>
            )}
            <Kpis>
              <Kpi label={range === "7d" ? r.net7 : r.net30} icon={<Wallet size={16} />} trend={load.revenueTrend?.map(({ net }) => net)}>
                <FactValue fact={range === "7d" ? rev.value.net_before_fees_7d : rev.value.net_before_fees_30d} f={f} format={money} />
              </Kpi>
              <Kpi label={d.providerSpend} icon={<CircleDollarSign size={16} />} trend={spend?.trend ?? undefined}><Count n={finance?.spend ?? null} f={f} format={money} /></Kpi>
              <Kpi label={d.grossProfit} icon={<ChartNoAxesCombined size={16} />} trend={dailyProfit}><Count n={finance?.grossProfit ?? null} f={f} format={money} /></Kpi>
              <Kpi label={d.grossMargin} tone={finance?.margin == null ? undefined : finance.margin >= 0 ? "ok" : "fail"} icon={<TrendingDown size={16} />}><Count n={finance?.margin ?? null} f={f} format={(v) => pct(v, locale)} /></Kpi>
            </Kpis>
            <div className="oc-dashboard-grid oc-dashboard-grid-three oc-finance-summary">
              {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} t={t} period={load.period} />}
              <section className="oc-card oc-margin-card" data-tone={(finance?.margin ?? 0) < 0 ? "fail" : undefined}>
                <div className="oc-chart-head"><h2 className="oc-h2"><ChartNoAxesCombined size={15} aria-hidden />{d.grossMargin}</h2></div>
                {finance?.margin != null && (
                  <div className="oc-margin-meter" aria-hidden
                    style={{ backgroundImage: `conic-gradient(from -90deg at 50% 100%, var(--oc-margin-ink) ${Math.min(1, Math.abs(finance.margin)) * 180}deg, var(--oc-surface-raised) 0)` }}
                  />
                )}
                <span className="oc-margin-value"><Count n={finance?.margin ?? null} f={f} format={(v) => pct(v, locale)} /></span>
              </section>
              <OwnerReadout title={d.spendByProvider} f={f} format={money}
                items={spend?.top.map(({ provider, usd }) => ({ label: provider, count: usd })) ?? []}
                empty={spend ? d.noData : d.readFailed}
                link={{ href: "/owner-analytics/costs", label: c.tools.costs }}
              />
            </div>
            <div className="oc-finance-metrics">
              <Kpis>
                <Kpi label={f.kpi.mrr} icon={<Wallet size={15} />}><FactValue fact={rev.value.mrr} f={f} format={money} /></Kpi>
                <Kpi label={r.payingWorkspaces} icon={<CircleDollarSign size={15} />}><Count n={rev.value.paying_workspaces_30d} f={f} format={n} /></Kpi>
                <Kpi label={r.refunds} tone="warn"><Count n={rev.value.refunds_30d} f={f} format={n} /></Kpi>
                <Kpi label={r.disputes} tone="fail"><Count n={rev.value.disputes_30d} f={f} format={n} /></Kpi>
              </Kpis>
            </div>
            <div className="oc-dashboard-grid oc-finance-grid">
              <OwnerReadout title={c.dashboard.financeSnapshot} layout="rows" f={f} format={money}
                items={[
                  { label: d.net, count: finance?.net ?? null },
                  { label: d.providerSpend, count: finance?.spend ?? null },
                ]}
                featured={{ label: d.grossProfit, count: finance?.grossProfit ?? null, tone: (finance?.grossProfit ?? 0) < 0 ? "fail" : "ok" }}
                link={{ href: "/owner-analytics/costs", label: d.tabCosts }}
              />
              <section className="oc-card oc-profit-hero" data-tone={finance?.grossProfit == null ? undefined : finance.grossProfit < 0 ? "fail" : "ok"}>
                <div className="oc-chart-head">
                  <h2 className="oc-h2"><CircleDollarSign size={17} aria-hidden />{d.grossProfit}</h2>
                </div>
                <strong><Count n={finance?.grossProfit ?? null} f={f} format={money} /></strong>
                <OwnerTrendDrawing trend={dailyProfit} className="oc-profit-trend" />
              </section>
            </div>
            {spend?.incomplete && <p className="oc-note">{c.modelAnalytics.spendPartial}</p>}
            <OwnerDetails label={c.dashboard.details}>
              <OwnerReadout title={r.title} layout="rows" f={f} format={n}
                items={[
                  { label: r.sales, count: rev.value.sales_30d, tone: "ok" },
                ]}
                link={{ href: "/owner-analytics/revenue", label: c.tools.analyticsRevenue }}
              />
              <Kpis label={r.title}>
                <Kpi label={r.net7}><FactValue fact={rev.value.net_before_fees_7d} f={f} format={money} /></Kpi>
                <Kpi label={r.net30}><FactValue fact={rev.value.net_before_fees_30d} f={f} format={money} /></Kpi>
                <Kpi label={f.kpi.churn}><FactValue fact={rev.value.monthly_churn_30d} f={f} format={(v) => pct(v, locale)} /></Kpi>
                <Kpi label={r.otherCurrency}><span className="oc-val">{n(rev.value.other_currency_payments_30d)}</span></Kpi>
              </Kpis>
            </OwnerDetails>
            <p className="oc-note">{r.note}</p>
          </>
        )}
        <OwnerTools section={ownerSection("revenue")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
