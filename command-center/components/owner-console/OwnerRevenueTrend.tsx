import { ArrowUpRight, ChartNoAxesCombined } from "lucide-react";
import Link from "next/link";
import { DrillChart } from "@/components/owner-analytics/DrillChart";
import type { Dictionary } from "@/lib/i18n";
import type { MoneyPoint } from "@/lib/owner-analytics/money";
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";

export function OwnerRevenueTrend({ trend, t }: { trend: MoneyPoint[]; t: Dictionary }) {
  const d = t.ownerAnalytics;
  const series = [
    { key: "gross", label: d.gross, points: trend.map(({ x, gross }) => ({ x, y: gross })) },
    { key: "net", label: d.net, points: trend.map(({ x, net }) => ({ x, y: net })) },
  ];
  return (
    <section className="oc-card oc-revenue-chart">
      <div className="oc-chart-head">
        <h2 className="oc-h2"><ChartNoAxesCombined size={17} aria-hidden />{d.revenueOverTime}</h2>
        <Link href="/owner-analytics/revenue?period=30d" className="oc-tool" aria-label={t.ownerConsole.tools.analyticsRevenue}>{d.preset30d}<ArrowUpRight size={14} aria-hidden /></Link>
      </div>
      <DrillChart title={d.revenueOverTime} unit="usd" area series={series} />
    </section>
  );
}
