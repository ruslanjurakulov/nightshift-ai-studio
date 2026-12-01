import { inWindow, type MoneyEvent, type MoneyRow } from "@/lib/owner-analytics/money";
import type { Period } from "@/lib/owner-analytics/period";

export const PAYMENT_EVENTS = ["sale", "refund", "dispute", "uncredited"] as const;
const RECENT_LIMIT = 80;
export const PAYMENT_PAGE_SIZE = 8;

export type PaymentActivityRow = Pick<MoneyRow, "at" | "event" | "provider" | "kind" | "item" | "charge" | "currency" | "amountMinor"> & {
  reference: string | null;
};

export function paymentActivity(money: MoneyRow[], period: Period, present: boolean) {
  const events = money.filter((row) => !row.internal && inWindow(row, period)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const counts: Record<MoneyEvent, number> = { sale: 0, refund: 0, dispute: 0, uncredited: 0 };
  for (const row of events) counts[row.event]++;
  const rows: PaymentActivityRow[] = events.slice(0, RECENT_LIMIT).map((row) => ({
    at: row.at, event: row.event, provider: row.provider, kind: row.kind, item: row.item, charge: row.charge,
    currency: row.currency, amountMinor: row.amountMinor, reference: present ? null : row.paymentRef,
  }));
  return { rows, counts, total: events.length, present };
}

export type PaymentActivityData = ReturnType<typeof paymentActivity>;
