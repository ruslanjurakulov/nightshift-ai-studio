import { fmt, type Dictionary } from "@/lib/i18n";
import { formatNumber, formatSignificant, formatUsdAmount, roundSignificant } from "@/lib/number-format";
import { balanceKnown, type HubModel, type HubSaleState } from "@/lib/models-hub-view";
import type { LampTone } from "@/components/ui/StatusLamp";
import { creditUnit, type CreditUnitForms } from "@/lib/credits";

type H = Dictionary["modelsHub"];

/** The sale state as a lamp: the words always beside it, colour never alone. Unknown is unlit, as a reading not taken. */
export const STATE_TONE: Record<HubSaleState, LampTone> = {
  available: "ok",
  plan_gated: "info",
  needs_probe: "warn",
  not_on_sale: "warn",
  unavailable: "off",
  price_unknown: "idle",
};

/*
 * Every figure on the hub is laid out by lib/number-format's table, never by Intl.NumberFormat: the page is rendered on the
 * server (Node, full ICU) and hydrated in a browser whose ICU may carry no Uzbek data, and "3,9" on one side against "3.9" on
 * the other made React discard the server HTML (#418). These keep the significant-digit rounding the Intl calls had.
 */

/** A credit rate: three significant digits below one credit (0.004 must not print as "0", a real price shown as free), else two decimals. */
export function rateFigure(v: number, locale: string): string {
  if (!Number.isFinite(v)) return "—";
  return Math.abs(v) < 1 ? formatSignificant(v, locale, 3) : formatNumber(v, locale, 2);
}

/** US dollars to four significant digits (a vendor's $0.0035 per second stays visible), the dollar sign placed by table. */
export function usdFigure(v: number, locale: string): string {
  if (!Number.isFinite(v)) return "—";
  const { value, decimals } = roundSignificant(v, 4);
  return formatUsdAmount(value, locale, 0, decimals);
}

/**
 * A vendor's unit as words: "credits" in the reader's language and plural form ("18 000 кредитов", not "18 000 credits"), from
 * the app's own credit forms; any other unit is the vendor's own label, printed as stored rather than guessed at.
 */
export function unitWord(unit: string, amount: number, locale: string, creditForms: CreditUnitForms): string {
  return unit === "credits" || unit === "credit" ? creditUnit(amount, locale, creditForms) : unit;
}

/** An amount in the vendor's own unit, or dollars. */
export function amountFigure(amount: number, unit: string, locale: string, creditForms: CreditUnitForms): string {
  return unit === "usd" ? usdFigure(amount, locale) : `${formatNumber(amount, locale, 2)} ${unitWord(unit, amount, locale, creditForms)}`;
}

/** The list's price cell: the lowest charged rate, or why there is none (never a 0). */
export function priceShort(m: HubModel, h: H, locale: string): { text: string; warn: boolean } {
  if (m.price.kind === "no_unit") return { text: h.price.noUnit, warn: true };
  if (m.price.kind === "unread") return { text: h.price.unknown, warn: true };
  if (m.price.from === null) return { text: h.price.notPriced, warn: true };
  return { text: fmt(h.price.from, { rate: rateFigure(m.price.from, locale) }), warn: false };
}

/** The list's balance cell: the runway verdict, or "not read" when the runway could not be read. */
export function balanceShort(m: HubModel, h: H): { text: string; tone: LampTone } {
  const s = m.account.status;
  if (s === null) return { text: h.balance.unread, tone: "idle" };
  if (s === "ok") return { text: h.balance.ok, tone: "ok" };
  if (s === "low") return { text: h.balance.low, tone: "warn" };
  if (s === "empty") return { text: h.balance.empty, tone: "fail" };
  // `unknown` is the runway's verdict: beside a known amount it is how long the balance lasts that is unknown.
  return { text: balanceKnown(m.account) ? h.balance.runwayUnknown : h.balance.unknown, tone: "idle" };
}
