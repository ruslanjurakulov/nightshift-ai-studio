/** Number formatting for the owner analytics hub. Pure. A null is never formatted: the caller says "unknown" in words. */

const LOCALE_TAG: Record<string, string> = { en: "en-US", ru: "ru-RU", uz: "uz-Latn-UZ" };
const UZ_COMPACT: Record<string, string> = { K: "ming", M: "mln", B: "mlrd", T: "trln" };

function formatNumber(n: number, locale: string, options: Intl.NumberFormatOptions): string {
  if (locale !== "uz") return new Intl.NumberFormat(LOCALE_TAG[locale] ?? "en-US", options).format(n);

  // Uzbek ICU data varies across Node and browsers. Keep the numeric parts and currency
  // placement deterministic so server-rendered tables and chart labels hydrate as written.
  const { currency, style, ...numbers } = options;
  const parts = new Intl.NumberFormat("en-US", {
    ...numbers,
    style: style === "currency" ? "decimal" : style,
  }).formatToParts(n);
  const value = parts.map(({ type, value }) => {
    if (type === "group") return "\u00a0";
    if (type === "decimal") return ",";
    if (type === "compact") return UZ_COMPACT[value] ? `\u00a0${UZ_COMPACT[value]}` : value;
    return value;
  }).join("");
  return currency ? `${value}\u00a0${currency}` : value;
}

export function usd(n: number, locale: string, compact = false): string {
  return formatNumber(n, locale, {
    style: "currency",
    currency: "USD",
    notation: compact && Math.abs(n) >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: compact && Math.abs(n) >= 10_000 ? 1 : 2,
    minimumFractionDigits: compact ? 0 : 2,
  });
}

export function currencyCode(n: number, currency: string, locale: string): string {
  const options = { style: "currency", currency, currencyDisplay: "code" } as const;
  if (locale !== "uz") return formatNumber(n, locale, options);
  // Currency exponents stay with the shared Intl implementation before we select the number pattern.
  const { minimumFractionDigits, maximumFractionDigits } = new Intl.NumberFormat("en-US", options).resolvedOptions();
  return formatNumber(n, locale, { ...options, minimumFractionDigits, maximumFractionDigits });
}

export function int(n: number, locale: string): string {
  return formatNumber(n, locale, { maximumFractionDigits: 0 });
}

export function num(n: number, locale: string, digits = 1): string {
  return formatNumber(n, locale, { maximumFractionDigits: digits });
}

export function pct(n: number, locale: string, signed = false): string {
  return formatNumber(n, locale, {
    style: "percent",
    maximumFractionDigits: 1,
    signDisplay: signed ? "exceptZero" : "auto",
  });
}

/** "{a} {b}" templating for the dictionary's placeholders. */
export function fill(s: string, vars: Record<string, string | number>): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** A Tashkent wall-clock date and time for a table row. */
export function tashkentDateTime(iso: string): string {
  return new Date(Date.parse(iso) + 5 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
}
