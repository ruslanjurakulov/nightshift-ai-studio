import "server-only";
import { notFound } from "next/navigation";
import { HISTORY_FROM, signupSeries } from "@/lib/owner-analytics/kpis";
import { moneySeries, type MoneyPoint } from "@/lib/owner-analytics/money";
import { resolvePeriod, type Period } from "@/lib/owner-analytics/period";
import type { TrendRange } from "@/lib/owner-console/trend";
import { readMoney, readPeople } from "@/lib/server/owner-analytics";
import { buildOwnerFacts, OwnerOnlyError, SecondFactorRequiredError, type OwnerFacts } from "@/lib/server/owner-brain-facts";

/**
 * The Owner Console pages' one read of the owner's facts. Lives inside the owner's zone (app/owner/), the only place outside
 * the facts module itself allowed to name it (tests/owner-brain-facts.test.ts). buildOwnerFacts() is React-cached, so the
 * pages and the layout share one build per request.
 *
 * A page has already passed requireOwnerConsole(); an OwnerOnlyError here would mean the two checks disagree, and the page
 * answers the 404 rather than drawing "failed" — never a frame around nothing.
 */
export type FactsLoad =
  | { ok: true; facts: OwnerFacts; revenueTrend?: MoneyPoint[]; signupTrend?: ReturnType<typeof signupSeries>; period?: Period }
  | { ok: false; kind: "second_factor" | "failed" };

export async function loadOwnerFacts({
  trend,
  range = "30d",
}: { trend?: "revenue" | "signups"; range?: TrendRange } = {}): Promise<FactsLoad> {
  try {
    const facts = await buildOwnerFacts();
    if (!trend) return { ok: true, facts };

    const asOf = new Date(facts.as_of);
    const { period: calendar } = resolvePeriod(range, asOf);
    const period = { ...calendar, to: facts.as_of };
    if (trend === "signups") {
      if (facts.people.state === "unknown") return { ok: true, facts };
      const people = await readPeople();
      return people.ok && !people.truncated
        ? { ok: true, facts, period, signupTrend: signupSeries(people.data, period) }
        : { ok: true, facts };
    }
    if (facts.revenue.state === "unknown" || facts.revenue.value.truncated) return { ok: true, facts };
    // The KPI calculation and the chart share the same cached read after the second-factor check.
    const money = await readMoney(HISTORY_FROM, new Date(asOf.getTime() + 86_400_000).toISOString());
    return money.ok && !money.truncated
      ? { ok: true, facts, period, revenueTrend: moneySeries(money.data, period) }
      : { ok: true, facts };
  } catch (e) {
    if (e instanceof OwnerOnlyError) notFound();
    if (e instanceof SecondFactorRequiredError) return { ok: false, kind: "second_factor" };
    // Logged by name only: the facts hold owner-only figures and an error object could carry part of one.
    console.error("owner console: facts failed", e instanceof Error ? e.name : "unknown");
    return { ok: false, kind: "failed" };
  }
}
