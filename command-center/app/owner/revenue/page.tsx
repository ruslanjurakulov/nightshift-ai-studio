import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { ChartNoAxesCombined, CircleDollarSign, TrendingDown, Wallet } from "lucide-react";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, FactValue, FactsUnavailable, Gap, Kpi, Kpis } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { int, pct, usd } from "@/lib/owner-analytics/format";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

/** Owner Console — Revenue, from the owner's facts (0182's money rows: the same figures as Owner Analytics). Read-only. */
export default async function OwnerConsoleRevenue({ searchParams }: { searchParams?: TrendSearch } = {}) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const r = f.revenue;
  const head = { title: c.sections.revenue.title, subtitle: c.sections.revenue.subtitle };
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "revenue", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/revenue")} retryHref="/owner/revenue" />
      </OwnerPage>
    );
  }
  const rev = load.facts.revenue;
  const money = (v: number) => usd(v, locale);
  const n = (v: number) => int(v, locale);

  return (
    <OwnerPage {...head}>
      <div className="oc-stack">
        {rev.state === "unknown" ? (
          <Gap why={rev.why} f={f} />
        ) : (
          <>
            <AsOf iso={rev.as_of} f={f} />
            {rev.value.truncated && (
              <p className="oc-note" data-tone="warn" role="status">
                {r.truncated}
              </p>
            )}
            <Kpis>
              <Kpi label={r.net7} icon={<Wallet size={16} />}><FactValue fact={rev.value.net_before_fees_7d} f={f} format={money} /></Kpi>
              <Kpi label={r.net30} icon={<CircleDollarSign size={16} />}><FactValue fact={rev.value.net_before_fees_30d} f={f} format={money} /></Kpi>
              <Kpi label={f.kpi.mrr} icon={<ChartNoAxesCombined size={16} />}><FactValue fact={rev.value.mrr} f={f} format={money} /></Kpi>
              <Kpi label={f.kpi.churn} icon={<TrendingDown size={16} />}><FactValue fact={rev.value.monthly_churn_30d} f={f} format={(v) => pct(v, locale)} /></Kpi>
            </Kpis>
            <div className="oc-dashboard-grid oc-dashboard-grid-primary">
              {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} t={t} period={load.period} />}
              <OwnerReadout title={r.title} f={f} format={n}
                items={[
                  { label: r.sales, count: rev.value.sales_30d, tone: "ok" },
                  { label: r.refunds, count: rev.value.refunds_30d, tone: "warn" },
                  { label: r.disputes, count: rev.value.disputes_30d, tone: "fail" },
                ]}
                link={{ href: "/owner-analytics/revenue", label: c.tools.analyticsRevenue }}
              />
            </div>
            <Kpis label={r.title}>
              <Kpi label={r.payingWorkspaces}><span className="oc-val">{n(rev.value.paying_workspaces_30d)}</span></Kpi>
              <Kpi label={r.otherCurrency}><span className="oc-val">{n(rev.value.other_currency_payments_30d)}</span></Kpi>
            </Kpis>
            <p className="oc-note">{r.note}</p>
          </>
        )}
        <OwnerTools section={ownerSection("revenue")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
