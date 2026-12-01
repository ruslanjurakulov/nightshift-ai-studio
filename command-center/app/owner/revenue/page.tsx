import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import Link from "next/link";
import { ArrowUpRight, ChartNoAxesCombined, CircleDollarSign, FileText, Layers3, Receipt, Wallet } from "lucide-react";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, OwnerTrendDrawing, Table } from "@/components/owner-console/OwnerFacts";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { getDictionary } from "@/lib/i18n/server";
import { int, pct, usd } from "@/lib/owner-analytics/format";
import type { Amount } from "@/lib/owner-analytics/money";
import { financeSeries } from "@/lib/owner-console/finance";
import { ownerSection } from "@/lib/owner-console/nav";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

const total = (amount?: Amount) => amount?.unknownCount === 0 ? amount.usd : null;
const deduct = (amount: number | null) => amount === null || amount === 0 ? amount : -amount;

export default async function OwnerConsoleRevenue({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const r = f.revenue;
  const head = c.sections.revenue;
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
  const copy = c.finance;
  const finance = load.finance;
  const revenue = load.financeRevenue;
  const spend = load.providerSpend;
  const trend = load.revenueTrend;
  const gross = total(revenue?.gross);
  const net = total(revenue?.netBeforeFees);
  const providerSpend = spend && !spend.incomplete ? spend.usd : null;
  const profit = providerSpend === null ? null : finance?.grossProfit ?? null;
  const margin = profit === null ? null : finance?.margin ?? null;
  const profitTone = profit === null ? undefined : profit < 0 ? "fail" : "ok";
  const money = (v: number) => usd(v, locale);
  const percent = (v: number) => pct(v, locale);
  const n = (v: number) => int(v, locale);
  const dailyCost = spend?.trend ?? null;
  const dailyProfit = trend && dailyCost && trend.length === dailyCost.length && profit !== null
    ? trend.map(({ net }, index) => net === null ? null : net - dailyCost[index])
    : undefined;
  const points = trend ? financeSeries(trend, dailyCost) : null;
  const series = points ? [
    { key: "gross", label: d.gross, points: points.map(({ x, gross }) => ({ x, y: gross })) },
    { key: "cost", label: d.providerSpend, points: points.map(({ x, cost }) => ({ x, y: cost })) },
  ] : null;
  const statement = [
    { label: d.gross, value: gross },
    { label: d.refunds, value: deduct(total(revenue?.refunds)), tone: "warn" },
    { label: d.disputes, value: deduct(total(revenue?.disputes)), tone: "warn" },
    { label: d.net, value: net, emphasis: true },
    { label: d.providerSpend, value: deduct(providerSpend) },
    { label: d.grossProfit, value: profit, tone: profitTone, emphasis: true },
  ];
  const spendLabel = (value: number) => providerSpend && providerSpend > 0
    ? `${money(value)} · ${percent(value / providerSpend)}`
    : money(value);

  return (
    <OwnerPage {...head} actions={<AsOf iso={load.facts.as_of} f={f} />}>
      <div className="oc-stack">
        {rev.state === "unknown" && <Gap why={rev.why} f={f} />}
        {rev.state !== "unknown" && rev.value.truncated && <p className="oc-note" data-tone="warn" role="status">{r.truncated}</p>}
        <Kpis>
          <Kpi label={d.gross} icon={<Wallet size={16} />} tone="ok" trend={trend?.map(({ gross }) => gross)}>
            <Count n={gross} f={f} format={money} />
          </Kpi>
          <Kpi label={d.net} icon={<Receipt size={16} />} tone={net !== null && net < 0 ? "fail" : "ok"} trend={trend?.map(({ net }) => net)}>
            <Count n={net} f={f} format={money} />
          </Kpi>
          <Kpi label={d.grossProfit} icon={<ChartNoAxesCombined size={16} />} tone={profitTone === "fail" ? "fail" : undefined} trend={dailyProfit}>
            <Count n={profit} f={f} format={money} />
          </Kpi>
          <Kpi label={d.providerSpend} icon={<CircleDollarSign size={16} />} trend={dailyCost ?? undefined}>
            <Count n={providerSpend} f={f} format={money} />
          </Kpi>
        </Kpis>

        <div className="oc-dashboard-grid oc-dashboard-grid-three oc-finance-summary">
          <OwnerTrendCard title={copy.trend} series={series} description={copy.trendScope} unit="usd" t={t}
            detail={{ href: `/owner-analytics/costs?period=${range}`, label: c.tools.costs }}
            toolbar={load.period ? { route: "/owner/revenue", period: load.period, what: "finance.series" } : undefined}
          />
          <section className="oc-card oc-margin-card" data-tone={margin !== null && margin < 0 ? "fail" : undefined}>
            <div className="oc-chart-head"><h2 className="oc-h2"><ChartNoAxesCombined size={15} aria-hidden />{d.grossMargin}</h2></div>
            <p className="oc-note">{copy.marginScope}</p>
            {margin !== null && (
              <div className="oc-margin-meter" aria-hidden
                style={{ backgroundImage: `conic-gradient(from -90deg at 50% 100%, var(--oc-margin-ink) ${Math.max(0, Math.min(1, margin)) * 180}deg, var(--oc-surface-raised) 0)` }}
              />
            )}
            <span className="oc-margin-value"><Count n={margin} f={f} format={percent} /></span>
            {margin !== null && <span className="oc-margin-scale" aria-hidden><span>{percent(0)}</span><span>{percent(1)}</span></span>}
          </section>
          <OwnerReadout title={d.spendByProvider} f={f} format={spendLabel}
            items={spend?.top.map(({ provider, usd }) => ({ label: provider, count: usd })) ?? []}
            empty={spend ? d.noData : d.readFailed}
            link={{ href: `/owner-analytics/costs?period=${range}`, label: c.tools.costs }}
          >
            {spend?.incomplete && <p className="oc-note">{c.modelAnalytics.spendPartial}</p>}
          </OwnerReadout>
        </div>

        <div className="oc-dashboard-grid oc-finance-strip">
          <section className="oc-card oc-finance-mrr">
            <div className="oc-chart-head"><h2 className="oc-h2"><Layers3 size={16} aria-hidden />{copy.mrrTitle}</h2></div>
            <div className="oc-finance-mrr-reading">
              {rev.state !== "unknown" ? <FactValue fact={rev.value.mrr} f={f} format={money} /> : <Count n={null} f={f} format={money} />}
              <OwnerTrendDrawing trend={load.recurringRevenueTrend?.map(({ y }) => y)} className="oc-finance-mrr-trend" />
            </div>
          </section>
          <div className="oc-finance-metrics">
            <Kpis>
              <Kpi label={r.payingWorkspaces} icon={<Wallet size={15} />}><Count n={revenue?.payingOrgs ?? null} f={f} format={n} /></Kpi>
              <Kpi label={r.refunds} tone="warn"><Count n={revenue?.refundCount ?? null} f={f} format={n} /></Kpi>
              <Kpi label={r.disputes} tone="fail"><Count n={revenue?.disputeCount ?? null} f={f} format={n} /></Kpi>
            </Kpis>
          </div>
        </div>

        <div className="oc-dashboard-grid oc-finance-grid">
          <section className="oc-card oc-finance-statement">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><FileText size={16} aria-hidden />{c.dashboard.financeSnapshot}</h2>
              <Link href={ownerToolHref(`/owner-analytics/costs?period=${range}`)} className="oc-tool" aria-label={d.tabCosts} title={d.tabCosts}>
                <ArrowUpRight size={15} aria-hidden />
              </Link>
            </div>
            <Table caption={c.dashboard.financeSnapshot} head={[d.category, d.amount, copy.shareOfRevenue]}>
              {statement.map(({ label, value, tone, emphasis }) => (
                <tr key={label} data-tone={tone} data-total={emphasis || undefined}>
                  <th scope="row">{label}</th>
                  <td><Count n={value} f={f} format={money} /></td>
                  <td>{gross !== null && gross > 0 && value !== null ? percent(value / gross) : "—"}</td>
                </tr>
              ))}
            </Table>
          </section>
          <section className="oc-card oc-profit-hero" data-tone={profitTone}>
            <div className="oc-chart-head">
              <h2 className="oc-h2"><CircleDollarSign size={17} aria-hidden />{d.grossProfit}</h2>
            </div>
            <strong><Count n={profit} f={f} format={money} /></strong>
            <OwnerTrendDrawing trend={dailyProfit} className="oc-profit-trend" />
          </section>
        </div>

        <OwnerDetails label={c.dashboard.details}>
          {trend && <OwnerRevenueTrend trend={trend} t={t} period={load.period} />}
          {rev.state !== "unknown" && (
            <>
              <OwnerReadout title={r.title} layout="rows" f={f} format={n}
                items={[{ label: r.sales, count: rev.value.sales_30d, tone: "ok" }]}
                link={{ href: "/owner-analytics/revenue", label: c.tools.analyticsRevenue }}
              />
              <Kpis label={r.title}>
                <Kpi label={r.net7}><FactValue fact={rev.value.net_before_fees_7d} f={f} format={money} /></Kpi>
                <Kpi label={r.net30}><FactValue fact={rev.value.net_before_fees_30d} f={f} format={money} /></Kpi>
                <Kpi label={f.kpi.churn}><FactValue fact={rev.value.monthly_churn_30d} f={f} format={percent} /></Kpi>
                <Kpi label={r.otherCurrency}><span className="oc-val">{n(rev.value.other_currency_payments_30d)}</span></Kpi>
              </Kpis>
            </>
          )}
          <p className="oc-note">{r.note}</p>
        </OwnerDetails>
        <p className="oc-note">{copy.profitScope}</p>
        <OwnerTools section={ownerSection("revenue")} c={c} nav={t.nav} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
