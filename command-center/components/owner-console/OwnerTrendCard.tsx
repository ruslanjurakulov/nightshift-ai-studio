import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ArrowUpRight, ChartNoAxesCombined } from "lucide-react";
import Link from "next/link";
import { ExportButtons } from "@/components/owner-analytics/Controls";
import { DrillChart } from "@/components/owner-analytics/DrillChart";
import type { Series } from "@/components/owner-analytics/Charts";
import type { Dictionary } from "@/lib/i18n";
import { selectionQuery, type Period } from "@/lib/owner-analytics/period";
import { EXPORT_REAUTH_MINUTES } from "@/lib/server/owner-analytics";
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";
import { OwnerPeriodLinks } from "./OwnerPeriodLinks";

export function OwnerTrendCard({
  title, series, unit, t, detail, toolbar, description, unavailable, height = 121,
}: {
  title: string;
  series: Series[] | null;
  description?: string;
  unavailable?: string;
  height?: number;
  unit: "usd" | "count";
  t: Dictionary;
  detail: { href: string; label: string };
  toolbar?: { route: string; period: Period; what: "revenue.series" | "revenue.mrr" | "finance.series" | "users.growth" | "usage.series" };
}) {
  const d = t.ownerAnalytics;
  // Keep the exported calendar days stable even when the page stays open across midnight.
  const query = toolbar ? selectionQuery({
    current: { ...toolbar.period, preset: "custom" },
    compare: false,
  }) : undefined;
  return (
    <section className="oc-card oc-revenue-chart oc-trend-card">
      <div className="oc-chart-head">
        <h2 className="oc-h2"><ChartNoAxesCombined size={17} aria-hidden />{title}</h2>
        {toolbar && query !== undefined ? (
          <div className="oc-chart-controls">
            <OwnerPeriodLinks route={toolbar.route} period={toolbar.period} d={d} />
            {series && <ExportButtons key={query} query={query} what={toolbar.what} formats={["csv"]} title={title} reauthMinutes={EXPORT_REAUTH_MINUTES} />}
            <Link href={ownerToolHref(detail.href)} className="oc-tool oc-trend-detail" aria-label={detail.label} title={detail.label}>
              <span className="oc-panel-detail-label">{detail.label}</span>
              <ArrowUpRight size={15} aria-hidden />
            </Link>
          </div>
        ) : (
          <Link href={ownerToolHref(detail.href)} className="oc-tool" aria-label={detail.label}>{d.preset30d}<ArrowUpRight size={14} aria-hidden /></Link>
        )}
      </div>
      {description && <p className="oc-note">{description}</p>}
      {series
        ? <DrillChart title={title} unit={unit} area gradientArea series={series} height={height} />
        : <p className="oc-note" role="status">{unavailable ?? d.readFailed}</p>}
    </section>
  );
}
