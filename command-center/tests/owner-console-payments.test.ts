import { describe, expect, it } from "vitest";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import type { MoneyRow } from "@/lib/owner-analytics/money";
import { paymentActivity, recurringRevenueSeries } from "@/lib/owner-console/payments";
import { recurringRevenueTable } from "@/lib/owner-analytics/kpis";
import { en } from "@/lib/i18n/en";

const now = new Date("2026-11-30T16:00:00Z");
const { period } = resolvePeriod("7d", now);
const cutoff = { ...period, to: now.toISOString() };

function payment(overrides: Partial<MoneyRow> = {}): MoneyRow {
  return {
    at: "2026-11-29T00:00:00Z",
    event: "sale",
    provider: "FixturePay",
    paymentRef: "receipt-123",
    orgRef: "private-workspace",
    kind: "plan",
    item: "Creator",
    charge: "renewal",
    currency: "USD",
    amountMinor: 2900,
    feeMinor: null,
    periodStart: null,
    periodEnd: null,
    subscriptionRef: "private-subscription",
    internal: false,
    ...overrides,
  };
}

describe("Owner payment activity", () => {
  it("uses only recorded external events before the selected cutoff, and keeps unknown amounts", () => {
    const data = paymentActivity([
      payment(),
      payment({ event: "refund", at: "2026-11-29T08:00:00Z", amountMinor: null }),
      payment({ event: "dispute", internal: true }),
      payment({ at: cutoff.to }),
      payment({ at: "2026-11-18T15:00:00Z" }),
    ], cutoff, false);
    expect(data.total).toBe(2);
    expect(data.counts).toEqual({ sale: 1, refund: 1, dispute: 0, uncredited: 0 });
    expect(data.rows.map(({ event, amountMinor }) => [event, amountMinor])).toEqual([["refund", null], ["sale", 2900]]);
  });

  it("keeps totals for the entire selection and strips references in presentation mode", () => {
    const data = paymentActivity([
      ...Array.from({ length: 100 }, (_, index) => payment({ paymentRef: `receipt-${index}` })),
      payment({ event: "dispute", at: "2026-11-28T23:00:00Z" }),
    ], cutoff, true);
    expect(data.rows).toHaveLength(80);
    expect(data.total).toBe(101);
    expect(data.counts.sale).toBe(100);
    expect(data.exceptions.map(({ event }) => event)).toEqual(["dispute"]);
    expect(data.rows.every((row) => row.reference === null)).toBe(true);
    expect(JSON.stringify(data)).not.toMatch(/receipt-|private-workspace|private-subscription/);
  });

  it("distinguishes initial plan sales and the recorded credit share from refunds and disputes", () => {
    const data = paymentActivity([
      payment({ charge: "initial" }), payment({ kind: "pack", charge: "initial" }),
      payment({ event: "uncredited" }), payment({ event: "refund" }), payment({ event: "dispute" }),
    ], cutoff, false);
    expect(data.initialPlanSales).toBe(1);
    expect(data.creditRate).toBe(2 / 3);
    expect(paymentActivity([payment({ event: "refund" })], cutoff, false).creditRate).toBeNull();
  });

  it("samples each day's MRR from records then available and exports the same values", () => {
    const billing = { periodStart: "2026-11-01T00:00:00Z", periodEnd: "2026-12-01T00:00:00Z" };
    const rows = [
      payment({ ...billing, at: "2026-11-27T10:00:00Z" }),
      payment({ event: "refund", at: "2026-11-29T08:00:00Z" }),
      payment({ ...billing, at: "2026-11-30T07:00:00Z", paymentRef: "non-usd", currency: "EUR" }),
    ];
    const series = recurringRevenueSeries(rows, cutoff);
    expect(series.map(({ y }) => y)).toEqual([null, null, null, 29, 29, 0, null]);
    expect(recurringRevenueTable(en, rows, cutoff, true).rows).toEqual(series.map(({ x, y }) => [x, y]));
  });
});
