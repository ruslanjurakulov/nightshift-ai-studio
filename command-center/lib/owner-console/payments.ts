import { currencyCode, usd } from "@/lib/owner-analytics/format";
import { bucketKeys, inWindow, mrrAt, type MoneyEvent, type MoneyRow } from "@/lib/owner-analytics/money";
import { tashkentDayStartUtc, type Period } from "@/lib/owner-analytics/period";
import { majorUnits } from "@/lib/owner-analytics/tax";

export const PAYMENT_EVENTS = ["sale", "refund", "dispute", "uncredited"] as const;
const RECENT_LIMIT = 80;
const EXCEPTION_LIMIT = 3;
export const PAYMENT_PAGE_SIZE = 8;

export type PaymentActivityRow = Pick<MoneyRow, "at" | "event" | "provider" | "kind" | "item" | "charge" | "currency" | "amountMinor"> & {
  reference: string | null;
};

export function paymentActivity(money: MoneyRow[], period: Period, present: boolean) {
  const events = money.filter((row) => !row.internal && inWindow(row, period)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const counts: Record<MoneyEvent, number> = { sale: 0, refund: 0, dispute: 0, uncredited: 0 };
  const exceptions: Pick<PaymentActivityRow, "at" | "event" | "provider" | "currency" | "amountMinor">[] = [];
  let initialPlanSales = 0;
  for (const { at, event, provider, currency, amountMinor, kind, charge } of events) {
    counts[event]++;
    if (event === "sale" && kind === "plan" && charge === "initial") initialPlanSales++;
    if (event !== "sale" && exceptions.length < EXCEPTION_LIMIT) exceptions.push({ at, event, provider, currency, amountMinor });
  }
  const rows: PaymentActivityRow[] = events.slice(0, RECENT_LIMIT).map((row) => ({
    at: row.at, event: row.event, provider: row.provider, kind: row.kind, item: row.item, charge: row.charge,
    currency: row.currency, amountMinor: row.amountMinor, reference: present ? null : row.paymentRef,
  }));
  const creditOutcomes = counts.sale + counts.uncredited;
  return { rows, counts, exceptions, total: events.length, present, initialPlanSales, creditRate: creditOutcomes ? counts.sale / creditOutcomes : null };
}

export type PaymentActivityData = ReturnType<typeof paymentActivity>;

export function paymentAmountLabel(row: Pick<MoneyRow, "amountMinor" | "currency">, locale: string) {
  const value = majorUnits(row.amountMinor, row.currency);
  if (value === null || row.currency === null) return null;
  return row.currency === "USD" ? usd(value, locale) : currencyCode(value, row.currency, locale);
}

/** Use only payment events recorded by each bucket's end, so later refunds do not change earlier points. */
export function recurringRevenueSeries(money: MoneyRow[], period: Period) {
  const ordered = money.filter(({ internal }) => !internal).map((row) => ({ row, at: Date.parse(row.at) })).sort((a, b) => a.at - b.at);
  const keys = bucketKeys(period);
  const available: MoneyRow[] = [];
  let index = 0;
  return keys.map((x, i) => {
    const next = keys[i + 1];
    const end = Date.parse(next ? tashkentDayStartUtc(next) : period.to) - 1;
    while (index < ordered.length && ordered[index].at <= end) available.push(ordered[index++].row);
    const mrr = mrrAt(available, new Date(end).toISOString());
    return { x, y: mrr.incomplete ? null : mrr.usd };
  });
}
