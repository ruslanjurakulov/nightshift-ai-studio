import Link from "next/link";
import type { Dictionary } from "@/lib/i18n";
import type { Period } from "@/lib/owner-analytics/period";

export function OwnerPeriodLinks({ route, period, d, query }: { route: string; period: Period; d: Dictionary["ownerAnalytics"]; query?: Record<string, string> }) {
  return (
    <nav aria-label={d.period} className="oc-chart-periods">
      {([["7d", d.preset7d], ["30d", d.preset30d]] as const).map(([value, label]) => (
        <Link key={value} href={`${route}?${new URLSearchParams({ period: value, ...query })}`}
          className="oc-tool" aria-current={value === period.preset ? "page" : undefined}
          scroll={false}
        >{label}</Link>
      ))}
    </nav>
  );
}
