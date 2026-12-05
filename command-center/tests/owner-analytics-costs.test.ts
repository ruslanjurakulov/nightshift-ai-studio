import { describe, expect, it } from "vitest";
import { coerceBalanceRows, coerceSpendRows, costReadNotice, grossProfit, monthlyResults, summarizeSpend, type SpendRow } from "@/lib/owner-analytics/costs";
import { resolvePeriod, tashkentDayStartUtc } from "@/lib/owner-analytics/period";
import { moneySeries, summarize, type MoneyRow } from "@/lib/owner-analytics/money";
import { executiveTable, financeSeriesTable } from "@/lib/owner-analytics/kpis";
import { executiveMetrics, financeSeries } from "@/lib/owner-console/finance";
import { providerSpendActivity } from "@/lib/owner-console/models";
import { en } from "@/lib/i18n/en";

const NOW = new Date("2026-11-20T10:00:00Z");
const OCT = resolvePeriod("custom", NOW, { start: "2026-10-01", end: "2026-10-31" }).period;
const MID = resolvePeriod("custom", NOW, { start: "2026-10-15", end: "2026-11-10" }).period;

const spend = (p: Partial<SpendRow>): SpendRow => ({
  day: "2026-10-02", source: "creative", provider: "v", model: "m", internal: false, costRows: 1, usdKnown: 2, unpriced: 0, ...p,
});
const sale = (at: string, minor: number): MoneyRow => ({
  event: "sale", at, provider: "dodo", paymentRef: `pay_${at}`, orgRef: "o", kind: "pack", item: "x", charge: null, currency: "USD",
  amountMinor: minor, feeMinor: null, periodStart: null, periodEnd: null, subscriptionRef: null, internal: false,
});

describe("owner analytics costs", () => {
  it("counts an undated pipeline row and makes the internal side incomplete", () => {
    const s = summarizeSpend([spend({ day: null, source: "pipeline", internal: true })], OCT);
    expect(s.undated).toBe(1);
    const m = monthlyResults([], [spend({ day: null, internal: true })], [{ id: 1, month: "2026-10-01", category: "tools", amountUsd: 1, note: null, enteredAt: "" }], OCT, tashkentDayStartUtc);
    expect(m[0].internalSpend).toBeNull();
    expect(m[0].operating).toBeNull();
  });

  it("gives a whole month with everything known an operating result", () => {
    const m = monthlyResults([sale("2026-10-05T10:00:00Z", 1000)], [spend({})], [{ id: 1, month: "2026-10-01", category: "tools", amountUsd: 3, note: null, enteredAt: "" }], OCT, tashkentDayStartUtc);
    expect(m[0]).toMatchObject({ partial: false, net: 10, spend: 2, internalSpend: 0, entered: 3, operating: 5 });
  });

  it("keeps an unpriced cost row out of the sum and counts it, and splits customer from internal spend", () => {
    const s = summarizeSpend([spend({}), spend({ usdKnown: 0, unpriced: 1 }), spend({ internal: true, usdKnown: 5 })], OCT);
    expect(s.customer).toEqual({ usd: 2, unpriced: 1, rows: 2 });
    expect(s.internal).toEqual({ usd: 5, unpriced: 0, rows: 1 });
  });

  it("has no gross profit while a cost is unpriced or revenue is incomplete", () => {
    const money = [sale("2026-10-05T10:00:00Z", 1000)];
    expect(grossProfit(money, summarizeSpend([spend({ unpriced: 1 })], OCT), OCT).grossProfit).toBeNull();
    const gp = grossProfit(money, summarizeSpend([spend({})], OCT), OCT);
    expect(gp).toEqual({ net: 10, spend: 2, grossProfit: 8, margin: 0.8 });
    expect(grossProfit([{ ...money[0], amountMinor: null }], summarizeSpend([spend({})], OCT), OCT).net).toBeNull();
  });

  it("exports the cumulative finance trend and carries missing amounts forward", () => {
    const period = resolvePeriod("custom", NOW, { start: "2026-10-01", end: "2026-10-03" }).period;
    const rows = [
      sale("2026-10-01T10:00:00Z", 1250),
      { ...sale("2026-10-02T10:00:00Z", 0), amountMinor: null },
      sale("2026-10-03T10:00:00Z", 500),
    ];
    const revenue = moneySeries(rows, period);
    const costs = [spend({ day: "2026-10-01", usdKnown: 2.5 }), spend({ day: "2026-10-03" }), spend({ internal: true })];
    const points = financeSeries(revenue, providerSpendActivity(costs, period).trend);
    expect(financeSeriesTable(en, points, period, true).rows).toEqual([
      ["2026-10-01", 12.5, 2.5], ["2026-10-02", null, 2.5], ["2026-10-03", null, 4.5],
    ]);
    expect(financeSeries(revenue, providerSpendActivity([...costs, spend({ unpriced: 1 })], period).trend).map(({ cost }) => cost))
      .toEqual([null, null, null]);
  });

  it("exports the four executive tiles from the same period and leaves incomplete profit blank", () => {
    const rows = [sale("2026-10-05T10:00:00Z", 1000), sale("2026-09-30T10:00:00Z", 3500)];
    const summary = summarize(rows, OCT);
    const clean = executiveMetrics(summary, providerSpendActivity([spend({})], OCT));
    expect(executiveTable(en, clean, OCT, false).rows.map((row) => row[1])).toEqual([10, 8, 2, 1]);
    expect(executiveMetrics(summary, providerSpendActivity([spend({ unpriced: 1 })], OCT))).toEqual({
      net: 10, spend: null, profit: null, paying: 1,
    });
  });

  it("gives a month without entered costs no operating result, and flags a partial month", () => {
    const months = monthlyResults(
      [sale("2026-10-20T10:00:00Z", 1000), sale("2026-11-05T10:00:00Z", 500)],
      [spend({ day: "2026-10-20" }), spend({ day: "2026-11-05", usdKnown: 1 })],
      [{ id: 1, month: "2026-10-01", category: "tools", amountUsd: 3, note: null, enteredAt: "" }],
      MID,
      tashkentDayStartUtc,
    );
    expect(months.map((m) => [m.month, m.partial, m.net, m.spend, m.entered, m.operating])).toEqual([
      // Partial months have no operating result: a whole month's costs against part of a month's revenue is not a number.
      ["2026-10", true, 10, 2, 3, null],
      ["2026-11", true, 5, 1, null, null],
    ]);
  });

  it("drops malformed rows instead of reading them as zero", () => {
    expect(coerceSpendRows([{ day: "x", provider: "v", cost_rows: 1 }, { day: "2026-10-01", provider: "v", cost_rows: 2, usd_known: "1.5", unpriced_count: 0 }])).toHaveLength(1);
    expect(coerceSpendRows([{ day: "2026-10-01", provider: "v", cost_rows: 2, usd_known: "garbage", unpriced_count: 0 }])[0]).toMatchObject({ usdKnown: 0, unpriced: 2 });
    const b = coerceBalanceRows([{ provider: "v", metric: "credits", remaining: null, unit: "credits", source: "manual", checked_at: "2026-10-01T00:00:00Z" }]);
    expect(b[0]).toMatchObject({ remaining: null, source: "manual" });
  });
});

describe("costReadNotice", () => {
  it("names the migration, without a retry, when 0184 is not applied", () => {
    expect(costReadNotice(["missing"])).toEqual({ kind: "not_enabled" });
    expect(costReadNotice(["missing", "missing"])).toEqual({ kind: "not_enabled" });
  });
  it("keeps a real failure a read failure with retry", () => {
    expect(costReadNotice(["error"])).toEqual({ kind: "failed", retryable: true });
    expect(costReadNotice(["missing", "error"])).toEqual({ kind: "failed", retryable: true });
    expect(costReadNotice(["forbidden"])).toEqual({ kind: "failed", retryable: false });
  });
  it("says nothing when every read succeeded", () => {
    expect(costReadNotice([])).toBeNull();
  });
});
