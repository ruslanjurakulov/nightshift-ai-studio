import { ChartNoAxesColumnIncreasing, ChevronDown } from "lucide-react";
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
      <ol className="oc-audit-bars" aria-hidden>
        {points.map(({ day, count }) => (
          <li key={day} title={`${day} · ${int(count, locale)}`}>
            <span className="oc-audit-bar" style={{ blockSize: `${count / max * 100}%` }} />
          </li>
        ))}
      </ol>
      <div className="oc-audit-dates" aria-hidden><span>{points[0]?.day}</span><span>{points.at(-1)?.day}</span></div>
      <details className="oc-advanced oc-audit-count-disclosure">
        <summary>{d.dailyEventCounts}<ChevronDown size={16} aria-hidden /></summary>
        <dl className="oc-audit-counts">
          {points.map(({ day, count }) => (
            <div key={day}>
              <dt><time dateTime={day}>{day}</time></dt>
              <dd>{int(count, locale)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}
