/**
 * The owner's income register: inputs for an accountant, never a declaration (migration 0185 for the frozen rates). Pure.
 *
 * One row per money event in the period — a sale, a refund, a dispute — in the payment's own currency, with its UZS equivalent
 * ONLY where the owner froze a rate for that day and currency. A row without a rate says "no rate stored"; a monthly or
 * quarterly UZS total that depends on one is null (incomplete), never a total of the rows that happened to have a rate.
 * Provider fees are not stored by either webhook: "unknown". Customer country is not stored: "not recorded".
 */

import type { Dictionary } from "@/lib/i18n";
import type { Table } from "./export";
import { fill, tashkentDateTime } from "./format";
import { known, inWindow, summarize, type MoneyRow } from "./money";
import { lastDay, monthsOf, summarizeSpend, type CostEntry, type SpendRow } from "./costs";
import { TIMEZONE, tashkentDay, type Period } from "./period";
import { LEGAL } from "@/lib/legal";
import { pluralText } from "@/lib/plural";

type D = Dictionary["ownerAnalytics"];

export interface FxRate {
  day: string;
  currency: string;
  uzsPerUnit: number;
  source: string;
  /** When the owner froze it; a file exported before a later correction carries the earlier rate. */
  enteredAt: string | null;
}

export function coerceFxRates(data: unknown): FxRate[] {
  if (!Array.isArray(data)) return [];
  const out: FxRate[] = [];
  for (const r of data) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const day = typeof o.rate_date === "string" ? o.rate_date.slice(0, 10) : "";
    const rate = known(o.uzs_per_unit);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof o.currency !== "string" || rate === null || rate <= 0) continue;
    out.push({
      day,
      currency: o.currency,
      uzsPerUnit: rate,
      source: typeof o.source === "string" ? o.source : "",
      enteredAt: typeof o.entered_at === "string" ? o.entered_at : null,
    });
  }
  return out;
}

/**
 * How many decimal places a currency's minor unit has (ISO 4217). The providers send amounts in the minor unit — cents for USD,
 * whole yen for JPY, fils (a thousandth) for KWD — so dividing everything by 100 would put a yen payment in the register at a
 * hundredth of itself. A currency not listed here is not guessed at: its amounts are unknown.
 */
const EXPONENT: Record<string, number> = {
  // two decimals
  USD: 2, EUR: 2, GBP: 2, CHF: 2, CAD: 2, AUD: 2, NZD: 2, SGD: 2, HKD: 2, CNY: 2, INR: 2, RUB: 2, KZT: 2, UZS: 2, TRY: 2,
  AED: 2, SAR: 2, QAR: 2, ILS: 2, EGP: 2, ZAR: 2, BRL: 2, MXN: 2, ARS: 2, COP: 2, PLN: 2, CZK: 2, HUF: 2, RON: 2, SEK: 2,
  NOK: 2, DKK: 2, UAH: 2, GEL: 2, AZN: 2, AMD: 2, KGS: 2, TJS: 2, PHP: 2, THB: 2, MYR: 2, IDR: 2, PKR: 2, BDT: 2, NGN: 2,
  KES: 2, TWD: 2, MAD: 2,
  // no decimals
  JPY: 0, KRW: 0, VND: 0, CLP: 0, ISK: 0, PYG: 0, UGX: 0, XAF: 0, XOF: 0, RWF: 0, KMF: 0, GNF: 0, DJF: 0, VUV: 0, XPF: 0,
  // three decimals
  BHD: 3, KWD: 3, OMR: 3, JOD: 3, TND: 3, LYD: 3, IQD: 3,
};

/** Minor units to major units, or null when the amount or its currency's exponent is unknown. */
export function majorUnits(amountMinor: number | null, currency: string | null): number | null {
  if (amountMinor === null || !currency) return null;
  const e = EXPONENT[currency.toUpperCase()];
  return e === undefined ? null : amountMinor / 10 ** e;
}

export interface RegisterRow {
  at: string;
  day: string;
  event: MoneyRow["event"];
  paymentRef: string;
  provider: string;
  currency: string | null;
  /** In the payment's currency, major units. A sale fills gross (refund 0); a refund or dispute fills refund (gross 0), and
   *  net is gross − refund, so a refund's net is negative and the net column adds up. */
  gross: number | null;
  refund: number | null;
  net: number | null;
  rate: FxRate | null;
  uzs: number | null;
}

/** The register's rows: sales, refunds and disputes in the period. Paid-but-uncredited money is listed too — it is income. */
export function registerRows(money: MoneyRow[], rates: FxRate[], p: Pick<Period, "from" | "to">): RegisterRow[] {
  const byKey = new Map(rates.map((r) => [`${r.day}|${r.currency}`, r]));
  return money
    .filter((r) => !r.internal && inWindow(r, p))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((r) => {
      const day = tashkentDay(new Date(r.at));
      const amount = majorUnits(r.amountMinor, r.currency);
      const isIncome = r.event === "sale" || r.event === "uncredited";
      const gross = isIncome ? amount : 0;
      const refund = isIncome ? 0 : amount === null ? null : amount;
      const net = gross === null || refund === null ? null : gross - refund;
      const rate = r.currency ? (byKey.get(`${day}|${r.currency}`) ?? null) : null;
      return {
        at: r.at,
        day,
        event: r.event,
        paymentRef: r.paymentRef,
        provider: r.provider,
        currency: r.currency,
        gross,
        refund,
        net,
        rate,
        uzs: net !== null && rate ? Math.round(net * rate.uzsPerUnit * 100) / 100 : null,
      };
    });
}

export interface RegisterTotal {
  key: string;
  /** Net per currency in the payment's own currency; null when an amount behind it is unknown. */
  byCurrency: Array<{ currency: string; net: number | null; rows: number }>;
  /** Net in UZS; null unless every row of the group has an amount and a frozen rate. */
  uzs: number | null;
  rowsWithoutRate: number;
}

function groupTotals(rows: RegisterRow[], keyOf: (r: RegisterRow) => string): RegisterTotal[] {
  const groups = new Map<string, RegisterRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = groups.get(k) ?? [];
    g.push(r);
    groups.set(k, g);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const cur = new Map<string, { net: number | null; rows: number }>();
    let uzs: number | null = 0;
    let rowsWithoutRate = 0;
    for (const r of rs) {
      const c = r.currency ?? "?";
      const t = cur.get(c) ?? { net: 0, rows: 0 };
      t.net = t.net === null || r.net === null ? null : t.net + r.net;
      t.rows++;
      cur.set(c, t);
      if (r.uzs === null) {
        uzs = null;
        if (!r.rate) rowsWithoutRate++;
      } else if (uzs !== null) uzs += r.uzs;
    }
    return {
      key,
      byCurrency: [...cur.entries()].map(([currency, t]) => ({ currency, ...t })),
      uzs: uzs === null ? null : Math.round(uzs * 100) / 100,
      rowsWithoutRate,
    };
  });
}

export const monthlyTotals = (rows: RegisterRow[]) => groupTotals(rows, (r) => r.day.slice(0, 7));
export const quarterlyTotals = (rows: RegisterRow[]) =>
  groupTotals(rows, (r) => `${r.day.slice(0, 4)}-Q${Math.floor((Number(r.day.slice(5, 7)) - 1) / 3) + 1}`);

/** Why expenses are not a number: each is a different fix for the owner, so none is folded into "unknown". */
export type ExpensesGap =
  | "partial"
  | "missing"
  | "unread"
  | "truncated"
  | "dropped"
  | "spendUnread"
  | "spendTruncated"
  | "spendUnpriced"
  | "spendUndated";

export interface PeriodTotals {
  /** Sales less refunds and disputes (USD, before provider fees); null when a payment behind it has no amount. */
  income: number | null;
  /** Payments in another currency: not added, so a non-zero count makes `income` a floor. */
  incomeOtherCurrency: number;
  incomeUnknownRows: number;
  /** The payments read was cut short: rows that were not read may be sales or refunds, so income is unknown, not a floor. */
  incomeTruncated: boolean;
  /**
   * Entered monthly costs plus provider/API spend (customer and internal), the same parts the costs tab subtracts for its
   * operating result; null unless every month is whole and has an entry and every spend row in the period is priced and dated.
   */
  expenses: number | null;
  expensesGap: ExpensesGap | null;
  /** Rows behind the gap (refused entries, unpriced or undated spend rows); 0 for a gap that is not a count. */
  expensesGapCount: number;
  /** Months (YYYY-MM) with no entry, when that is the gap. */
  missingMonths: string[];
  /** Income less expenses: null unless both are known. */
  beforeTax: number | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** What the expenses total is read from. A null read failed (or its migration is missing); `dropped` entries were refused. */
export interface ExpenseInputs {
  entries: CostEntry[] | null;
  droppedEntries?: number;
  /** Provider spend rows, already scoped like the money rows. */
  spend: SpendRow[] | null;
}

/**
 * The three period totals. `money` is already scoped (internal rows out). Costs are entered per whole month, so a period that
 * cuts a month has no honest expense figure (the costs tab says the same).
 */
export function periodTotals(
  money: MoneyRow[],
  inputs: ExpenseInputs,
  p: Period,
  cut: { money?: boolean; entries?: boolean; spend?: boolean } = {},
): PeriodTotals {
  const s = summarize(money, p);
  // The register lists paid-but-uncredited money as income, so the total does too: both must add up to the same rows.
  const unknownRows = s.netBeforeFees.unknownCount + s.uncredited.usd.unknownCount;
  const incomeTruncated = Boolean(cut.money);
  const income = unknownRows === 0 && !incomeTruncated ? r2(s.netBeforeFees.usd + s.uncredited.usd.usd) : null;
  const incomeOtherCurrency = s.otherCurrency.reduce((a, c) => a + c.count, 0) + s.uncredited.otherCurrency;

  const { expenses, gap, count, missingMonths } = expensesOf(inputs, p, cut);
  return {
    income,
    incomeOtherCurrency,
    incomeUnknownRows: unknownRows,
    incomeTruncated,
    expenses,
    expensesGap: gap,
    expensesGapCount: count,
    missingMonths,
    beforeTax: income !== null && expenses !== null ? r2(income - expenses) : null,
  };
}

function expensesOf(
  { entries, droppedEntries = 0, spend }: ExpenseInputs,
  p: Period,
  cut: { entries?: boolean; spend?: boolean },
): { expenses: number | null; gap: ExpensesGap | null; count: number; missingMonths: string[] } {
  const none = (gap: ExpensesGap, count = 0, missingMonths: string[] = []) => ({ expenses: null, gap, count, missingMonths });
  if (entries === null) return none("unread");
  // A cut read of entries would sum some of a month's costs and call it the month: unknown, and said as a cut read.
  if (cut.entries) return none("truncated");
  if (droppedEntries > 0) return none("dropped", droppedEntries);
  const months = monthsOf(p);
  if (months.some((m) => p.startDay > `${m}-01` || p.endDay < lastDay(m))) return none("partial");
  let entered = 0;
  const missing: string[] = [];
  for (const m of months) {
    const mine = entries.filter((e) => e.month.slice(0, 7) === m);
    if (mine.length === 0) missing.push(m);
    else entered += mine.reduce((a, e) => a + e.amountUsd, 0);
  }
  if (missing.length > 0) return none("missing", 0, missing);
  // Provider/API spend is part of the company's costs and the costs tab subtracts it; leaving it out would make this
  // difference larger than the operating result for the same months.
  if (spend === null) return none("spendUnread");
  if (cut.spend) return none("spendTruncated");
  const sp = summarizeSpend(spend, p);
  // An undated row may belong to this period, so it is as unknown as an unpriced one.
  if (sp.undated > 0) return none("spendUndated", sp.undated);
  const unpriced = sp.customer.unpriced + sp.internal.unpriced;
  if (unpriced > 0) return none("spendUnpriced", unpriced);
  return { expenses: r2(entered + sp.customer.usd + sp.internal.usd), gap: null, count: 0, missingMonths: [] };
}

const states = (d: D, t: PeriodTotals) => ({
  income: t.income === null ? d.taxStateUnknown : t.incomeOtherCurrency > 0 ? d.taxStateIncomplete : d.taxStateMeasured,
  expenses: t.expenses === null ? d.taxStateUnknown : d.taxStateEstimated,
  beforeTax: t.beforeTax === null ? d.taxStateUnknown : t.incomeOtherCurrency > 0 ? d.taxStateIncomplete : d.taxStateEstimated,
});

/** The totals as a table (page cards and the "tax.totals" file): a null cell is unknown, never 0. */
export function totalsSummaryTable(d: D, t: PeriodTotals, p: Period, present: boolean): Table {
  const st = states(d, t);
  return {
    name: d.taxTotalsTitle,
    preamble: [...preamble(d, d.taxTotalsTitle, p, present), ...totalsNotes(d, t)],
    columns: [d.taxTotalsTitle, `${d.amount}, ${d.usd}`, d.taxState, d.source],
    rows: [
      [d.taxIncome, t.income, st.income, d.taxIncomeSource],
      [d.taxExpenses, t.expenses, st.expenses, d.taxExpensesSource],
      [d.taxBeforeTax, t.beforeTax, st.beforeTax, d.taxBeforeTaxSource],
    ],
  };
}

/** Why a total is unknown or partial, as sentences (page and files say the same things). */
export function totalsNotes(d: D, t: PeriodTotals): string[] {
  const out: string[] = [];
  if (t.incomeTruncated) out.push(d.taxIncomeTruncated);
  if (t.incomeUnknownRows > 0) out.push(pluralText(d.taxIncomeUnknownRows, t.incomeUnknownRows, d.pluralLocale));
  if (t.incomeOtherCurrency > 0) out.push(pluralText(d.taxIncomeOtherCurrency, t.incomeOtherCurrency, d.pluralLocale));
  if (t.expensesGap === "partial") out.push(d.taxExpensesPartial);
  if (t.expensesGap === "missing") out.push(fill(d.taxExpensesMissing, { months: t.missingMonths.join(", ") }));
  if (t.expensesGap === "unread") out.push(d.taxExpensesUnread);
  if (t.expensesGap === "truncated") out.push(d.taxExpensesTruncated);
  if (t.expensesGap === "dropped") out.push(pluralText(d.taxExpensesDropped, t.expensesGapCount, d.pluralLocale));
  if (t.expensesGap === "spendUnread") out.push(d.taxSpendUnread);
  if (t.expensesGap === "spendTruncated") out.push(d.taxSpendTruncated);
  if (t.expensesGap === "spendUndated") out.push(pluralText(d.taxSpendUndated, t.expensesGapCount, d.pluralLocale));
  if (t.expensesGap === "spendUnpriced") out.push(pluralText(d.taxSpendUnpriced, t.expensesGapCount, d.pluralLocale));
  if (t.beforeTax === null) out.push(d.taxBeforeTaxUnknown);
  return out;
}

/** One line per total for a file's header: a file read without the page must still say what the figures are and are not. */
function totalsLines(d: D, t: PeriodTotals): string[] {
  const st = states(d, t);
  const v = (n: number | null, s: string) => (n === null ? s : `${n.toFixed(2)} ${d.usd} (${s})`);
  return [
    `${d.taxIncome}: ${v(t.income, st.income)}`,
    `${d.taxExpenses}: ${v(t.expenses, st.expenses)}`,
    `${d.taxBeforeTax}: ${v(t.beforeTax, st.beforeTax)}`,
    ...totalsNotes(d, t),
  ];
}

/**
 * The company the register is for, by its configured legal name (NEXT_PUBLIC_LEGAL_NAME, the one the Terms print). Nobody in
 * this repository can know it, so it is never typed in here: an unset name says it is unset, it is not guessed.
 */
export const companyLine = (d: D, legalName: string | null) =>
  legalName ? fill(d.taxCompanyLine, { name: legalName }) : d.taxCompanyUnset;

function preamble(d: D, title: string, p: Period, present: boolean, totals?: PeriodTotals): string[] {
  return [
    fill(d.reportTitle, { title }),
    `${d.period}: ${p.startDay} — ${p.endDay} (${TIMEZONE})`,
    companyLine(d, LEGAL.legalName),
    d.taxNotADeclaration,
    d.taxFxNote,
    ...(totals ? totalsLines(d, totals) : []),
    ...(present ? [d.presentOn] : []),
  ];
}

export function registerTable(d: D, rows: RegisterRow[], p: Period, present: boolean, totals?: PeriodTotals): Table {
  const ev = (e: RegisterRow["event"]) =>
    e === "sale" ? d.eventSale : e === "refund" ? d.eventRefund : e === "dispute" ? d.eventDispute : d.eventUncredited;
  return {
    name: d.taxRegister,
    preamble: preamble(d, d.taxRegister, p, present, totals),
    columns: [
      d.date,
      d.event,
      ...(present ? [] : [d.payment]),
      d.provider,
      d.customerCountry,
      d.currency,
      d.gross,
      d.refunds,
      d.fees,
      d.netTax,
      d.fxRate,
      d.fxSource,
      d.uzsAmount,
    ],
    rows: rows.map((r) => [
      tashkentDateTime(r.at),
      ev(r.event),
      ...(present ? [] : [r.paymentRef]),
      r.provider,
      d.notRecorded,
      r.currency ?? d.unknown,
      r.gross,
      r.refund,
      null,
      r.net,
      r.rate ? r.rate.uzsPerUnit : null,
      r.rate ? `${r.rate.source} (${r.rate.day})` : d.noRateStored,
      r.uzs,
    ]),
  };
}

export function totalsTable(d: D, totals: RegisterTotal[], name: string, p: Period, present: boolean, summary?: PeriodTotals): Table {
  const rows: Table["rows"] = [];
  for (const t of totals) {
    for (const c of t.byCurrency) {
      // The UZS total and the count of rows without a rate belong to the period, not to a currency: they are written on its
      // first line and the other lines say "see above" rather than leaving a blank the page would read as unknown.
      const first = t.byCurrency[0] === c;
      rows.push([t.key, c.currency, c.rows, c.net, first ? t.uzs : d.includedAbove, first ? t.rowsWithoutRate : d.includedAbove]);
    }
  }
  return {
    name,
    preamble: preamble(d, name, p, present, summary),
    columns: [d.taxPeriodKey, d.currency, d.count, d.netTax, d.uzsAmount, d.rowsWithoutRate],
    rows,
  };
}
