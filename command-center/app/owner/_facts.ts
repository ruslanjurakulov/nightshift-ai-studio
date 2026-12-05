import "server-only";
import { notFound } from "next/navigation";
import { grossProfit, summarizeSpend, type Profit } from "@/lib/owner-analytics/costs";
import { HISTORY_FROM, jobsSeries } from "@/lib/owner-analytics/kpis";
import { moneySeries, summarize, type MoneyPoint, type RevenueSummary } from "@/lib/owner-analytics/money";
import { resolvePeriod, type Period } from "@/lib/owner-analytics/period";
import type { TrendRange } from "@/lib/owner-console/trend";
import { customerGrowth, customerPurchases } from "@/lib/owner-console/customers";
import { modelActivity, providerSpendActivity, type ModelActivity, type ProviderSpendActivity } from "@/lib/owner-console/models";
import { paymentActivity, recurringRevenueSeries, type PaymentActivityData } from "@/lib/owner-console/payments";
import { presentMode, readJobs, readMoney, readPeople, readSpend, secondFactorAsked } from "@/lib/server/owner-analytics";
import { buildOwnerFacts, OwnerOnlyError, SecondFactorRequiredError, type OwnerFacts } from "@/lib/server/owner-brain-facts";
import { readProviderProbeLatencies, type ProviderProbeLatency } from "@/lib/server/owner-infrastructure";

/**
 * The Owner Console pages' one read of the owner's facts. Lives inside the owner's zone (app/owner/), the only place outside
 * the facts module itself allowed to name it (tests/owner-brain-facts.test.ts). buildOwnerFacts() is React-cached, so the
 * pages and the layout share one build per request.
 *
 * A page has already passed requireOwnerConsole(); an OwnerOnlyError here would mean the two checks disagree, and the page
 * answers the 404 rather than drawing "failed" — never a frame around nothing.
 */
export type FactsLoad =
  | {
      ok: true;
      facts: OwnerFacts;
      revenueTrend?: MoneyPoint[];
      customerGrowth?: ReturnType<typeof customerGrowth>;
      customerPurchases?: ReturnType<typeof customerPurchases>;
      paymentActivity?: PaymentActivityData;
      recurringRevenueTrend?: ReturnType<typeof recurringRevenueSeries>;
      providerSpend?: ProviderSpendActivity;
      finance?: Profit;
      financeRevenue?: RevenueSummary;
      jobsTrend?: { series: ReturnType<typeof jobsSeries> | null; period: Period; truncated: boolean };
      providerProbeLatencies?: ProviderProbeLatency[] | null;
      modelAnalytics?: {
        period: Period;
        models: ModelActivity | null;
        spend: ProviderSpendActivity | null;
        truncated: { jobs: boolean; spend: boolean };
      };
      period?: Period;
    }
  | { ok: false; kind: "second_factor" | "failed" };

/**
 * buildOwnerFacts() asked admin_aal_ok() first, but the database's window can close between that and a chart's read (0286 gates
 * the reads themselves): a refused read is the second-factor page, never a chart quietly left out.
 */
const SECOND_FACTOR: FactsLoad = { ok: false, kind: "second_factor" };

export async function loadOwnerFacts({
  trend,
  range = "30d",
}: { trend?: "revenue" | "signups" | "payments" | "jobs" | "models" | "finance" | "overview"; range?: TrendRange } = {}): Promise<FactsLoad> {
  try {
    const facts = await buildOwnerFacts();
    if (!trend) return { ok: true, facts };

    const asOf = new Date(facts.as_of);
    const { period: calendar } = resolvePeriod(range, asOf);
    const period = { ...calendar, to: facts.as_of };
    if (trend === "signups") {
      if (facts.people.state === "unknown") return { ok: true, facts };
      const [people, money] = await Promise.all([
        readPeople(),
        readMoney(HISTORY_FROM, new Date(asOf.getTime() + 86_400_000).toISOString()),
      ]);
      if (secondFactorAsked(people, money)) return SECOND_FACTOR;
      return {
        ok: true,
        facts,
        period,
        customerGrowth: people.ok && !people.truncated ? customerGrowth(people.data, period) : undefined,
        customerPurchases: money.ok && !money.truncated ? customerPurchases(money.data, period) : undefined,
      };
    }
    if (trend === "jobs") {
      if (facts.health.state === "unknown") return { ok: true, facts };
      const [jobs, providerProbeLatencies] = await Promise.all([
        readJobs(calendar.from, calendar.to),
        readProviderProbeLatencies(),
      ]);
      if (secondFactorAsked(jobs)) return SECOND_FACTOR;
      return {
        ok: true,
        facts,
        providerProbeLatencies,
        jobsTrend: {
          period: calendar,
          series: jobs.ok && !jobs.truncated ? jobsSeries(jobs.data, calendar) : null,
          truncated: jobs.ok && jobs.truncated,
        },
      };
    }
    if (trend === "models") {
      const [jobs, spend] = await Promise.all([
        readJobs(calendar.from, calendar.to),
        readSpend(calendar.from, calendar.to),
      ]);
      if (secondFactorAsked(jobs, spend)) return SECOND_FACTOR;
      return {
        ok: true,
        facts,
        modelAnalytics: {
          period: calendar,
          models: jobs.ok && !jobs.truncated ? modelActivity(jobs.data, calendar) : null,
          spend: spend.ok && !spend.truncated ? providerSpendActivity(spend.data, calendar) : null,
          truncated: { jobs: jobs.ok && jobs.truncated, spend: spend.ok && spend.truncated },
        },
      };
    }
    if (trend === "finance" || trend === "overview") {
      const [money, spend] = await Promise.all([
        facts.revenue.state === "unknown" || facts.revenue.value.truncated
          ? null
          : readMoney(HISTORY_FROM, new Date(asOf.getTime() + 86_400_000).toISOString()),
        readSpend(calendar.from, period.to),
      ]);
      if (secondFactorAsked(money, spend)) return SECOND_FACTOR;
      const moneyRows = money?.ok && !money.truncated ? money.data : null;
      const spendRows = spend.ok && !spend.truncated ? spend.data : null;
      return {
        ok: true,
        facts,
        period,
        revenueTrend: moneyRows ? moneySeries(moneyRows, period) : undefined,
        providerSpend: spendRows ? providerSpendActivity(spendRows, calendar) : undefined,
        finance: trend === "finance" && moneyRows && spendRows ? grossProfit(moneyRows, summarizeSpend(spendRows, calendar), period) : undefined,
        financeRevenue: moneyRows ? summarize(moneyRows, period) : undefined,
        recurringRevenueTrend: trend === "finance" && moneyRows ? recurringRevenueSeries(moneyRows, period) : undefined,
        customerPurchases: trend === "overview" && moneyRows ? customerPurchases(moneyRows, period) : undefined,
      };
    }
    if (facts.revenue.state === "unknown" || facts.revenue.value.truncated) return { ok: true, facts, period: trend === "payments" ? period : undefined };
    // The KPI calculation and the chart share the same cached read after the second-factor check.
    const money = await readMoney(HISTORY_FROM, new Date(asOf.getTime() + 86_400_000).toISOString());
    if (secondFactorAsked(money)) return SECOND_FACTOR;
    if (!money.ok || money.truncated) return { ok: true, facts, period: trend === "payments" ? period : undefined };
    const revenueTrend = moneySeries(money.data, period);
    if (trend === "payments") {
      return {
        ok: true, facts, period, revenueTrend,
        paymentActivity: paymentActivity(money.data, period, await presentMode()),
        recurringRevenueTrend: recurringRevenueSeries(money.data, period),
      };
    }
    return { ok: true, facts, period, revenueTrend };
  } catch (e) {
    if (e instanceof OwnerOnlyError) notFound();
    if (e instanceof SecondFactorRequiredError) return { ok: false, kind: "second_factor" };
    // Logged by name only: the facts hold owner-only figures and an error object could carry part of one.
    console.error("owner console: facts failed", e instanceof Error ? e.name : "unknown");
    return { ok: false, kind: "failed" };
  }
}
