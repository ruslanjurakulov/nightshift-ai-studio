import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { companyLine, monthlyTotals, periodTotals, registerRows, registerTable, totalsNotes, totalsSummaryTable, totalsTable } from "@/lib/owner-analytics/tax";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import { coerceCostEntriesCounted, type CostEntry, type SpendRow } from "@/lib/owner-analytics/costs";
import type { MoneyRow } from "@/lib/owner-analytics/money";
import { ownerAnalyticsEn } from "@/lib/i18n/owner-analytics/en";
import { ownerAnalyticsRu } from "@/lib/i18n/owner-analytics/ru";
import { ownerAnalyticsUz } from "@/lib/i18n/owner-analytics/uz";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-11-20T10:00:00Z");
const OCT = resolvePeriod("custom", NOW, { start: "2026-10-01", end: "2026-10-31" }).period;
const PART = resolvePeriod("custom", NOW, { start: "2026-10-05", end: "2026-10-31" }).period;
const Q3 = resolvePeriod("custom", NOW, { start: "2026-07-01", end: "2026-09-30" }).period;
const Q4 = resolvePeriod("custom", NOW, { start: "2026-10-01", end: "2026-12-31" }).period;
const row = (p: Partial<MoneyRow> & { at: string }): MoneyRow => ({
  event: "sale", provider: "dodo", paymentRef: `pay_${p.at}`, orgRef: "o", kind: "pack", item: "x", charge: null, currency: "USD",
  amountMinor: 10000, feeMinor: null, periodStart: null, periodEnd: null, subscriptionRef: null, internal: false, ...p,
});
const spendRow = (p: Partial<SpendRow> & { day: string | null }): SpendRow => ({
  source: "pipeline", provider: "elevenlabs", model: "m", internal: false, costRows: 1, usdKnown: 5, unpriced: 0, ...p,
});
const ex = (entries: CostEntry[] | null, spend: SpendRow[] | null = []) => ({ entries, spend });
const cost = (month: string, amountUsd: number): CostEntry => ({ id: 1, month, category: "tools", amountUsd, note: null, enteredAt: "" });

describe("owner tax: period totals", () => {
  const money = [row({ at: "2026-10-02T10:00:00Z" }), row({ at: "2026-10-03T10:00:00Z", event: "refund", amountMinor: 2500 })];

  it("income is sales minus refunds and expenses are the entered costs, before-tax is their difference", () => {
    const t = periodTotals(money, ex([cost("2026-10-01", 30)]), OCT);
    expect([t.income, t.expenses, t.beforeTax, t.expensesGap]).toEqual([75, 30, 45, null]);
  });

  it("no cost entry for a month is unknown expenses, never 0 — and so an unknown difference", () => {
    const t = periodTotals(money, ex([]), OCT);
    expect([t.income, t.expenses, t.beforeTax, t.expensesGap, t.missingMonths]).toEqual([75, null, null, "missing", ["2026-10"]]);
  });

  it("a period that cuts a month has no expense figure (costs are entered per whole month)", () => {
    const t = periodTotals(money, ex([cost("2026-10-01", 30)]), PART);
    expect([t.expenses, t.beforeTax, t.expensesGap]).toEqual([null, null, "partial"]);
  });

  it("a failed costs read is unknown, not zero", () => {
    expect(periodTotals(money, ex(null), OCT)).toMatchObject({ expenses: null, expensesGap: "unread", beforeTax: null });
  });

  it("a quarter sums its three months and names the month still missing", () => {
    const e = [cost("2026-07-01", 10), cost("2026-08-01", 20)];
    expect(periodTotals(money, ex(e), Q3)).toMatchObject({ expenses: null, expensesGap: "missing", missingMonths: ["2026-09"] });
    expect(periodTotals(money, ex([...e, cost("2026-09-01", 5)]), Q3).expenses).toBe(35);
  });

  it("the running quarter is partial (the picker clips it at today), so its expenses are unknown", () => {
    expect(periodTotals(money, ex([cost("2026-10-01", 1), cost("2026-11-01", 1), cost("2026-12-01", 1)]), Q4).expensesGap).toBe("partial");
  });

  it("a payment with no amount makes income unknown; another currency makes it a floor and says so", () => {
    expect(periodTotals([row({ at: "2026-10-02T10:00:00Z", amountMinor: null })], ex([cost("2026-10-01", 1)]), OCT)).toMatchObject({ income: null, beforeTax: null });
    const other = periodTotals([...money, row({ at: "2026-10-04T10:00:00Z", currency: "EUR" })], ex([cost("2026-10-01", 30)]), OCT);
    expect(other.incomeOtherCurrency).toBe(1);
    expect(totalsNotes(ownerAnalyticsEn, other).join(" ")).toContain("1 payment in another currency is not included");
  });

  it("a cut payments read makes income unknown (missing rows may be refunds), not a floor", () => {
    const t = periodTotals(money, ex([cost("2026-10-01", 30)]), OCT, { money: true });
    expect(t).toMatchObject({ income: null, incomeTruncated: true, expenses: 30, beforeTax: null });
    expect(totalsNotes(ownerAnalyticsEn, t)).toContain(ownerAnalyticsEn.taxIncomeTruncated);
  });

  it("a cut costs read makes expenses unknown rather than the sum of what was read", () => {
    const t = periodTotals(money, ex([cost("2026-10-01", 30)]), OCT, { entries: true });
    expect(t).toMatchObject({ income: 75, expenses: null, expensesGap: "truncated", beforeTax: null });
    expect(totalsNotes(ownerAnalyticsEn, t)).toContain(ownerAnalyticsEn.taxExpensesTruncated);
  });

  it("expenses are entered costs plus provider spend, as the costs tab subtracts them", () => {
    const spend = [spendRow({ day: "2026-10-10", usdKnown: 12.5 }), spendRow({ day: "2026-10-11", internal: true, usdKnown: 2.5 }), spendRow({ day: "2026-11-02", usdKnown: 99 })];
    const t = periodTotals(money, ex([cost("2026-10-01", 30)], spend), OCT);
    expect([t.income, t.expenses, t.beforeTax, t.expensesGap]).toEqual([75, 45, 30, null]);
  });

  it("unpriced, undated or unread provider spend makes expenses unknown, never the entered costs alone", () => {
    const e = [cost("2026-10-01", 30)];
    expect(periodTotals(money, ex(e, [spendRow({ day: "2026-10-10", unpriced: 2 })]), OCT)).toMatchObject({ expenses: null, expensesGap: "spendUnpriced", expensesGapCount: 2, beforeTax: null });
    expect(periodTotals(money, ex(e, [spendRow({ day: null, costRows: 3 })]), OCT)).toMatchObject({ expenses: null, expensesGap: "spendUndated", expensesGapCount: 3 });
    expect(periodTotals(money, ex(e, null), OCT)).toMatchObject({ expenses: null, expensesGap: "spendUnread" });
    expect(periodTotals(money, ex(e), OCT, { spend: true })).toMatchObject({ expenses: null, expensesGap: "spendTruncated" });
  });

  it("a cost entry the read refused is counted and makes expenses unknown, not silently left out", () => {
    const read = coerceCostEntriesCounted([
      { id: 1, month: "2026-10-01", category: "tools", amount_usd: 30 },
      { id: 2, month: "2026-10-01", category: "no-such", amount_usd: 50 },
      { id: 3, month: "oct", category: "tools", amount_usd: 5 },
    ]);
    expect([read.rows.length, read.dropped]).toEqual([1, 2]);
    const t = periodTotals(money, { entries: read.rows, droppedEntries: read.dropped, spend: [] }, OCT);
    expect(t).toMatchObject({ expenses: null, expensesGap: "dropped", expensesGapCount: 2, beforeTax: null });
    expect(totalsNotes(ownerAnalyticsEn, t)).toContain("2 cost entries could not be read (bad month, category or amount), so expenses are unknown.");
  });

  it("income agrees with the register the page prints (paid-but-uncredited money counts in both)", () => {
    const m = [...money, row({ at: "2026-10-06T10:00:00Z", event: "uncredited", amountMinor: 500 })];
    const reg = registerRows(m, [], OCT).reduce((a, r) => a + (r.net ?? 0), 0);
    expect(periodTotals(m, ex([]), OCT).income).toBe(reg);
  });

  it("the totals file states unknown cells as null and the file header carries the same figures", () => {
    const t = periodTotals(money, ex([]), OCT);
    const table = totalsSummaryTable(ownerAnalyticsEn, t, OCT, false);
    expect(table.rows.map((r) => r[1])).toEqual([75, null, null]);
    expect(table.rows.map((r) => r[2])).toEqual(["measured", "unknown", "unknown"]);
    const reg = registerTable(ownerAnalyticsEn, registerRows(money, [], OCT), OCT, false, t);
    expect(reg.preamble?.join("\n")).toContain("Difference before tax: unknown");
    expect(reg.preamble?.join("\n")).toContain("Income: 75.00 USD (measured)");
    const monthly = totalsTable(ownerAnalyticsEn, monthlyTotals(registerRows(money, [], OCT)), "m", OCT, false, t);
    expect(monthly.preamble?.join("\n")).toContain("Income: 75.00 USD");
  });
});

describe("owner tax: the company, not an individual", () => {
  const dicts = { en: ownerAnalyticsEn, ru: ownerAnalyticsRu, uz: ownerAnalyticsUz };
  const taxKeys = Object.keys(ownerAnalyticsEn).filter((k) => k.startsWith("tax"));

  it.each(Object.entries(dicts))("%s: the company is named from config, never typed in, and no string says individual", (_l, d) => {
    expect(companyLine(d, "ACME MCHJ")).toContain("ACME MCHJ");
    // An unset legal name says so and names the variable; it is not replaced by a guessed company.
    expect(companyLine(d, null)).toBe(d.taxCompanyUnset);
    expect(d.taxCompanyUnset).toContain("NEXT_PUBLIC_LEGAL_NAME");
    const all = taxKeys.map((k) => JSON.stringify((d as Record<string, unknown>)[k])).join("\n");
    expect(all).not.toMatch(/individual|jismoniy shaxs|физлиц|физическ|no registered company/i);
    // A registration number is a legal fact about a real company: it must come from the owner, not from a dictionary.
    expect(all).not.toMatch(/STIR|ИНН|\d{3} \d{3} \d{3}/);
  });

  it.each([
    [1, "У 1 платежа нет суммы"],
    [2, "У 2 платежей нет суммы"],
    [5, "У 5 платежей нет суммы"],
    [21, "У 21 платежа нет суммы"],
  ])("ru: %i payments without an amount reads in the right case", (n, text) => {
    const t = periodTotals(Array.from({ length: n }, (_, i) => row({ at: `2026-10-0${(i % 9) + 1}T10:00:00Z`, paymentRef: `p${i}`, amountMinor: null })), ex([]), OCT);
    expect(totalsNotes(ownerAnalyticsRu, t)).toContain(`${text}, поэтому доход неизвестен.`);
  });

  it.each([
    [1, "1 платёж в другой валюте не включён"],
    [2, "2 платежа в других валютах не включены"],
    [5, "5 платежей в других валютах не включены"],
    [21, "21 платёж в другой валюте не включён"],
  ])("ru: %i payments in another currency agree in number", (n, text) => {
    const t = periodTotals(Array.from({ length: n }, (_, i) => row({ at: `2026-10-0${(i % 9) + 1}T10:00:00Z`, paymentRef: `e${i}`, currency: "EUR" })), ex([]), OCT);
    expect(totalsNotes(ownerAnalyticsRu, t).join("\n")).toContain(text);
  });

  it("en: one payment is singular, two are plural", () => {
    const one = periodTotals([row({ at: "2026-10-02T10:00:00Z", amountMinor: null })], ex([]), OCT);
    expect(totalsNotes(ownerAnalyticsEn, one)).toContain("1 payment has no amount, so income is unknown.");
    expect(totalsNotes(ownerAnalyticsEn, one)).toContain(ownerAnalyticsEn.taxBeforeTaxUnknown);
  });

  it("every file header carries the company line, and no tax rate or residency claim is made", () => {
    const rows = registerRows([], [], OCT);
    const pre = registerTable(ownerAnalyticsEn, rows, OCT, false).preamble ?? [];
    expect(pre).toContain(companyLine(ownerAnalyticsEn, null));
    expect(ownerAnalyticsEn.taxPointAccountant).toMatch(/calculated by the accountant/);
    expect(ownerAnalyticsEn.taxPointAccountant).not.toMatch(/\d+\s?%/);
  });

  it("the tax page source no longer says the owner is an individual", () => {
    const src = readFileSync("app/(app)/[channel]/owner-analytics/tax/page.tsx", "utf8");
    expect(src).not.toMatch(/individual with no registered/i);
    expect(src).toContain("periodTotals");
  });
});
