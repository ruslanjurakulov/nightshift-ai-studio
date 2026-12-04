import { ChartNoAxesColumnIncreasing } from "lucide-react";
import { int } from "@/lib/owner-analytics/format";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import type { securityDailyCounts } from "@/lib/owner-console/security";

export function OwnerAuditTrend({ points, d, locale }: {
  points: ReturnType<typeof securityDailyCounts>;
  d: OwnerConsoleDictionary["securityDashboard"];
  locale: string;
}) {
  const max = Math.max(1, ...points.map(({ count }) => count));
  return (
    <section className="oc-card oc-audit-trend">
      <div className="oc-chart-head"><h2 className="oc-h2"><ChartNoAxesColumnIncreasing size={16} aria-hidden />{d.trend}</h2></div>
      <p className="oc-note">{d.trendScope}</p>
      <ol className="oc-audit-bars" aria-label={d.trend}>
        {points.map(({ day, count }) => (
          <li key={day} title={`${day} · ${int(count, locale)}`}>
            <span className="sr-only">{day} · {int(count, locale)}</span>
            <span className="oc-audit-bar" aria-hidden style={{ blockSize: `${count / max * 100}%` }} />
          </li>
        ))}
      </ol>
      <div className="oc-audit-dates" aria-hidden><span>{points[0]?.day}</span><span>{points.at(-1)?.day}</span></div>
    </section>
  );
}
