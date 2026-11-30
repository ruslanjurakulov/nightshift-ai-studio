import "server-only";
import { notFound } from "next/navigation";
import { HISTORY_FROM } from "@/lib/owner-analytics/kpis";
import { moneySeries, type MoneyPoint } from "@/lib/owner-analytics/money";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import { readMoney } from "@/lib/server/owner-analytics";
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
  | { ok: true; facts: OwnerFacts; revenueTrend?: MoneyPoint[] }
  | { ok: false; kind: "second_factor" | "failed" };

export async function loadOwnerFacts({ withRevenueTrend = false } = {}): Promise<FactsLoad> {
  try {
    const facts = await buildOwnerFacts();
    if (!withRevenueTrend || facts.revenue.state === "unknown" || facts.revenue.value.truncated) return { ok: true, facts };

    const asOf = new Date(facts.as_of);
    // Same cached owner-only read and cutoff used by buildOwnerFacts after it checked the second factor.
    const money = await readMoney(HISTORY_FROM, new Date(asOf.getTime() + 86_400_000).toISOString());
    if (!money.ok || money.truncated) return { ok: true, facts };
    const { period } = resolvePeriod("30d", asOf);
    return { ok: true, facts, revenueTrend: moneySeries(money.data, { ...period, to: facts.as_of }) };
  } catch (e) {
    if (e instanceof OwnerOnlyError) notFound();
    if (e instanceof SecondFactorRequiredError) return { ok: false, kind: "second_factor" };
    // Logged by name only: the facts hold owner-only figures and an error object could carry part of one.
    console.error("owner console: facts failed", e instanceof Error ? e.name : "unknown");
    return { ok: false, kind: "failed" };
  }
}
