import { describe, expect, it } from "vitest";
import { customerGrowth, customerPurchases } from "@/lib/owner-console/customers";
import { customerGrowthTable } from "@/lib/owner-analytics/kpis";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import { coercePeopleRows } from "@/lib/owner-analytics/people";
import { coerceMoneyRows } from "@/lib/owner-analytics/money";
import { en } from "@/lib/i18n/en";

const { period } = resolvePeriod("custom", new Date("2026-11-21T12:00:00Z"), { start: "2026-11-19", end: "2026-11-21" });

describe("Owner Console customer activity", () => {
  it("counts confirmed accounts and recorded first payments across Tashkent day boundaries", () => {
    const people = coercePeopleRows([
      { user_ref: "qa-before", signed_up_at: "2026-11-18T10:00:00Z", confirmed: true, first_payment_at: "2026-11-19T20:00:00Z" },
      { user_ref: "qa-new", signed_up_at: "2026-11-19T18:55:00Z", confirmed: true, first_payment_at: "2026-11-19T19:10:00Z" },
      { user_ref: "qa-invalid-payment", signed_up_at: "2026-11-20T08:00:00Z", confirmed: true, first_payment_at: "2026-11-19T08:00:00Z" },
      { user_ref: "qa-staff", signed_up_at: "2026-11-18T12:00:00Z", confirmed: true, internal: true },
      { user_ref: "qa-unconfirmed", signed_up_at: "2026-11-19T08:00:00Z", confirmed: false },
      { user_ref: "qa-future", signed_up_at: "2026-11-22T09:00:00Z", confirmed: true },
    ]);
    const growth = customerGrowth(people, period);
    expect(growth).toEqual([
      { x: "2026-11-19", accounts: 2, firstPaid: 0, newAccounts: 1 },
      { x: "2026-11-20", accounts: 3, firstPaid: 2, newAccounts: 2 },
      { x: "2026-11-21", accounts: 3, firstPaid: 2, newAccounts: 2 },
    ]);
    const exported = customerGrowthTable(en, people, period, true);
    expect(exported.rows).toEqual(growth.map(({ x, accounts, firstPaid, newAccounts }) => [x, accounts, firstPaid, newAccounts]));
    expect(JSON.stringify(exported)).not.toContain("qa-before");
  });

  it("uses distinct recorded sales for repeat purchases and shows only subscription sales in the recent card", () => {
    const sale = { event: "sale", at: "2026-11-21T08:00:00Z", provider: "Paddle", kind: "plan", item: "Pro", currency: "USD", amount_minor: 1200 };
    const payments = coerceMoneyRows([
      ...Array.from({ length: 5 }, (_, index) => ({ ...sale, org_ref: "workspace-" + index, payment_ref: "payment-" + index })),
      { ...sale, org_ref: "workspace-0", payment_ref: "payment-0" },
      { ...sale, provider: "Dodo", org_ref: "workspace-0", payment_ref: "payment-0", kind: "pack" },
      { ...sale, event: "refund", org_ref: "workspace-1", payment_ref: "refund" },
      { ...sale, org_ref: "staff", payment_ref: "staff-payment", internal: true },
    ]);
    const result = customerPurchases(payments, period);
    expect(result).toMatchObject({ buyers: 5, repeat: 1, repeatRate: .2 });
    expect(result.subscriptions).toHaveLength(3);
    expect(result.subscriptions.every(({ item, amountMinor }) => item === "Pro" && amountMinor === 1200)).toBe(true);
    expect(customerPurchases(payments.slice(0, 3), period).repeatRate).toBeNull();
    expect(JSON.stringify(result)).not.toContain("workspace-0");
  });
});
