import { summarizeSpend, type SpendRow, type SpendTotal } from "@/lib/owner-analytics/costs";
import { bucketKey, bucketKeys } from "@/lib/owner-analytics/money";
import { bucketFor, type Period } from "@/lib/owner-analytics/period";
import { jobsByModel, rate, type JobRow } from "@/lib/owner-analytics/people";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";

const MIX_LIMIT = 5;

export function modelActivity(jobs: JobRow[], period: Period) {
  const rows = jobsByModel(jobs.filter(({ day }) => day >= period.startDay && day <= period.endDay));
  const counts = new Map<string, number>();
  let succeeded = 0;
  let finished = 0;
  let unrouted = 0;
  for (const row of rows) {
    finished += row.succeeded + row.failed;
    succeeded += row.succeeded;
    if (row.model === "unknown") unrouted += row.jobs;
    else counts.set(row.model, (counts.get(row.model) ?? 0) + row.jobs);
  }
  const ranked = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const other = ranked.slice(MIX_LIMIT).reduce((n, [, count]) => n + count, 0);
  return { rows, models: counts.size, success: rate(succeeded, finished), finished, mix: ranked.slice(0, MIX_LIMIT), other, unrouted };
}

export type ModelActivity = ReturnType<typeof modelActivity>;

function pricedSpend(total: SpendTotal): number | null {
  return total.rows > 0 && total.unpriced >= total.rows ? null : total.usd;
}

export function providerSpendActivity(rows: SpendRow[], period: Period) {
  const customerRows = rows.filter(({ internal }) => !internal);
  const summary = summarizeSpend(customerRows, period);
  const totals = new Map<string, { provider: string; total: SpendTotal }>();
  for (const { provider, total } of summary.byProvider) {
    const key = provider.toLowerCase();
    const entry = totals.get(key) ?? { provider, total: { rows: 0, unpriced: 0, usd: 0 } };
    entry.total.rows += total.rows;
    entry.total.unpriced += total.unpriced;
    entry.total.usd += total.usd;
    totals.set(key, entry);
  }
  const ranked = [...totals.values()]
    .map(({ provider, total }) => ({ provider, usd: pricedSpend(total) }))
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1) || a.provider.localeCompare(b.provider));
  const incomplete = summary.customer.unpriced > 0 || summary.undated > 0;
  const dailySpend = incomplete ? null : new Map(bucketKeys(period).map((day) => [day, 0]));
  if (dailySpend) {
    const bucket = bucketFor(period.days);
    for (const row of customerRows) {
      if (row.day === null || row.day < period.startDay || row.day > period.endDay) continue;
      const day = bucketKey(row.day, bucket);
      dailySpend.set(day, (dailySpend.get(day) ?? 0) + row.usdKnown);
    }
  }
  return {
    usd: summary.undated > 0 && summary.customer.rows === 0 ? null : pricedSpend(summary.customer),
    incomplete,
    trend: dailySpend ? [...dailySpend.values()] : null,
    top: ranked.slice(0, MIX_LIMIT),
    byProvider: ranked,
  };
}

export type ProviderSpendActivity = ReturnType<typeof providerSpendActivity>;

/** A whole-day estimate in the provider's own unit. A zero or unknown pace gives no finite estimate. */
export function providerRunwayDays(line: PlanLine): number | null {
  if (line.reason === "empty") return 0;
  if (line.reason === "unknown" || line.left === null || line.perDay === null || line.perDay <= 0) return null;
  const days = line.left / line.perDay;
  return Number.isFinite(days) ? Math.max(0, Math.floor(days)) : null;
}

export function providerOverviewTotals(lines: readonly PlanLine[]) {
  const usdBalances = lines.filter((line) => line.unit === "usd" && line.left !== null && line.basis !== "unknown");
  const manualRunways = lines.filter((line) => !line.autoRecharge).map(providerRunwayDays).filter((days) => days !== null);
  return {
    usd: usdBalances.length ? usdBalances.reduce((sum, line) => sum + (line.left ?? 0), 0) : null,
    usdCount: usdBalances.length,
    usdEstimated: usdBalances.some((line) => line.basis === "estimated"),
    shortestRunway: manualRunways.length ? Math.min(...manualRunways) : null,
  };
}
