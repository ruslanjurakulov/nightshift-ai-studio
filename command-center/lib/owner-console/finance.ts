import type { MoneyPoint, RevenueSummary } from "@/lib/owner-analytics/money";
import type { ProviderSpendActivity } from "@/lib/owner-console/models";

export function executiveMetrics(revenue?: RevenueSummary, providerSpend?: Pick<ProviderSpendActivity, "usd" | "incomplete">) {
  const net = revenue?.netBeforeFees.unknownCount === 0 ? revenue.netBeforeFees.usd : null;
  const spend = providerSpend && !providerSpend.incomplete ? providerSpend.usd : null;
  return {
    net, spend,
    profit: net === null || spend === null ? null : net - spend,
    paying: revenue?.payingOrgs ?? null,
  };
}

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
