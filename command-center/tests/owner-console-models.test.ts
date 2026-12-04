import { describe, expect, it } from "vitest";
import { coerceSpendRows } from "@/lib/owner-analytics/costs";
import { coerceJobRows } from "@/lib/owner-analytics/people";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import { modelActivity, providerOverviewTotals, providerRunwayDays, providerSpendActivity } from "@/lib/owner-console/models";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";

const { period } = resolvePeriod("7d", new Date("2026-11-21T06:00:00Z"));

describe("owner model analytics", () => {
  it("counts models once across job types, ignores internal and out-of-period rows, and rates finished work only", () => {
    const state = modelActivity(coerceJobRows([
      { day: "2026-11-21", model: "aurora", kind: "image", status: "completed", jobs: 4 },
      { day: "2026-11-21", model: "aurora", kind: "video", status: "running", jobs: 1 },
      { day: "2026-11-21", model: "sequoia", status: "failed", jobs: 1 },
      { day: "2026-11-21", status: "running", jobs: 2 },
      { day: "2026-11-21", model: "sandbox", jobs: 10, internal: true },
      { day: "2026-11-14", model: "older", jobs: 7 },
    ]), period);
    expect(state.rows).toHaveLength(4);
    expect(state.models).toBe(2);
    expect(state.finished).toBe(5);
    expect(state.success).toBe(0.8);
    expect(state.unrouted).toBe(2);
    expect(state.mix).toEqual([["aurora", 5], ["sequoia", 1]]);
  });

  it("keeps the full count in the usage mix when more than five models ran", () => {
    const jobs = coerceJobRows(Array.from({ length: 7 }, (_, i) => ({
      day: "2026-11-21", model: `model-${i}`, status: "completed", jobs: i + 1,
    })));
    const state = modelActivity(jobs, period);
    expect(state.models).toBe(7);
    expect(state.mix.map(([, count]) => count)).toEqual([7, 6, 5, 4, 3]);
    expect(state.other).toBe(3);
  });

  it("ranks recorded spend across sources and keeps unpriced and undated amounts distinguishable from zero", () => {
    const spend = coerceSpendRows([
      { day: "2026-11-21", provider: "one", cost_rows: 1, usd_known: 2, unpriced_count: 0 },
      { day: "2026-11-21", provider: "ONE", source: "pipeline", cost_rows: 1, usd_known: 1, unpriced_count: 0 },
      { day: "2026-11-21", provider: "two", cost_rows: 2, usd_known: 0, unpriced_count: 2 },
      { day: "2026-11-21", provider: "internal", cost_rows: 1, usd_known: 500, unpriced_count: 0, internal: true },
      { day: "2026-11-14", provider: "older", cost_rows: 1, usd_known: 8, unpriced_count: 0 },
      { day: null, provider: "undated", cost_rows: 1, usd_known: 4, unpriced_count: 0 },
    ]);
    expect(providerSpendActivity(spend, period)).toEqual({
      usd: 3, incomplete: true, trend: null, top: [{ provider: "one", usd: 3 }, { provider: "two", usd: null }],
      byProvider: [{ provider: "one", usd: 3 }, { provider: "two", usd: null }],
    });
    expect(providerSpendActivity(spend.filter((row) => row.day === null), period)).toEqual({ usd: null, incomplete: true, trend: null, top: [], byProvider: [] });
    expect(providerSpendActivity(spend.filter((row) => row.internal).map((row) => ({ ...row, day: null })), period))
      .toMatchObject({ usd: 0, incomplete: false, top: [] });
  });

  it("puts priced customer costs in the matching day and withholds incomplete trends", () => {
    const period = resolvePeriod("7d", new Date("2026-11-30T09:00:00Z")).period;
    const single = { day: period.endDay, source: "creative" as const, provider: "aurora", model: "a",
      internal: false, costRows: 1, usdKnown: 8, unpriced: 0 };
    expect(providerSpendActivity([single, { ...single, internal: true, usdKnown: 50 }], period).trend)
      .toEqual([0, 0, 0, 0, 0, 0, 8]);
    expect(providerSpendActivity([{ ...single, unpriced: 1 }], period).trend).toBeNull();
  });

  it("keeps native balances out of the USD subtotal and only ranks known manual funding estimates", () => {
    const line: PlanLine = {
      provider: "sample", name: "Sample", topUpUrl: null, basis: "measured", left: 54, perDay: 5,
      unit: "usd", runsOutOn: "2026-12-01", payBy: null, amount: null, minimumTopUp: null, reason: "ok",
      asOf: "2026-11-21T06:00:00Z", autoRecharge: false,
    };
    const native = { ...line, provider: "native", unit: "credits", left: 3400, perDay: 1000 };
    const automatic = { ...line, provider: "auto", basis: "estimated", left: 2, autoRecharge: true } as const;
    const unknown = { ...line, provider: "unknown", reason: "unknown", left: null, basis: "unknown" } as const;
    expect(providerOverviewTotals([line, native, automatic, unknown])).toEqual({
      usd: 56, usdCount: 2, usdEstimated: true, shortestRunway: 3,
    });
    expect(providerRunwayDays({ ...line, reason: "empty", perDay: null })).toBe(0);
    expect(providerRunwayDays({ ...line, perDay: 0 })).toBeNull();
    expect(providerOverviewTotals([native, unknown]).usd).toBeNull();
  });
});
