import type { MoneyPoint } from "@/lib/owner-analytics/money";

/** Accumulate the selected period. Once a series has a gap, subsequent totals are also unknown. */
export function financeSeries(revenue: MoneyPoint[], spend: number[] | null) {
  let gross: number | null = 0;
  let cost: number | null = spend?.length === revenue.length ? 0 : null;
  return revenue.map(({ x, gross: sale }, index) => {
    gross = gross === null || sale === null ? null : gross + sale;
    cost = cost === null || !spend ? null : cost + spend[index];
    return { x, gross, cost };
  });
}
