import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import type { Dictionary } from "@/lib/i18n";
import type { MoneyPoint } from "@/lib/owner-analytics/money";
import type { Period } from "@/lib/owner-analytics/period";

export function OwnerRevenueTrend({ trend, t, period, route = "/owner/revenue" }: {
  trend: MoneyPoint[];
  t: Dictionary;
  period?: Period;
  route?: "/owner/revenue" | "/owner/subscriptions";
}) {
  const d = t.ownerAnalytics;
  const series = [
    { key: "gross", label: d.gross, points: trend.map(({ x, gross }) => ({ x, y: gross })) },
    { key: "net", label: d.net, points: trend.map(({ x, net }) => ({ x, y: net })) },
  ];
  const range = period?.preset ?? "30d";
  return (
    <OwnerTrendCard title={d.revenueOverTime} series={series} unit="usd" t={t}
      detail={{ href: `/owner-analytics/revenue?period=${range}`, label: t.ownerConsole.tools.analyticsRevenue }}
      toolbar={period ? { route, period, what: "revenue.series" } : undefined}
    />
  );
}
