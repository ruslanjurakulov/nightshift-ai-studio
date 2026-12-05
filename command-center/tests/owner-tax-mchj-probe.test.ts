import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { periodTotals, registerRows, totalsNotes, totalsSummaryTable } from "@/lib/owner-analytics/tax";
import { resolvePeriod } from "@/lib/owner-analytics/period";
import { coerceCostEntriesCounted, type CostEntry, type SpendRow } from "@/lib/owner-analytics/costs";
import { toCsv, toXlsx } from "@/lib/owner-analytics/export";
import type { MoneyRow } from "@/lib/owner-analytics/money";
import { ownerAnalyticsEn as en } from "@/lib/i18n/owner-analytics/en";
import { ownerAnalyticsRu as ru } from "@/lib/i18n/owner-analytics/ru";
import { ownerAnalyticsUz as uz } from "@/lib/i18n/owner-analytics/uz";

vi.mock("server-only", () => ({}));

// ── shared fixtures ─────────────────────────────────────────────────────────

const NOW = new Date("2026-11-20T10:00:00Z");
const per = (start: string, end: string) => resolvePeriod("custom", NOW, { start, end }).period;
const OCT = per("2026-10-01", "2026-10-31");
const row = (p: Partial<MoneyRow> & { at: string }): MoneyRow => ({
  event: "sale", provider: "dodo", paymentRef: `pay_${p.at}`, orgRef: "o", kind: "pack", item: "x", charge: null, currency: "USD",
  amountMinor: 10000, feeMinor: null, periodStart: null, periodEnd: null, subscriptionRef: null, internal: false, ...p,
});
const spendRow = (p: Partial<SpendRow> & { day: string | null }): SpendRow => ({
  source: "pipeline", provider: "elevenlabs", model: "m", internal: false, costRows: 1, usdKnown: 5, unpriced: 0, ...p,
});
const cost = (month: string, amountUsd: number, id = 1): CostEntry => ({ id, month, category: "tools", amountUsd, note: null, enteredAt: "" });
const ex = (entries: CostEntry[] | null, spend: SpendRow[] | null = []) => ({ entries, spend });

// ── 1. legal name in the tax.totals files (pure: CSV, XLSX, PDF) ────────────

/** The tax module reads LEGAL at import, so each env value needs a fresh module graph. */
async function taxWith(name: string | undefined) {
  vi.resetModules();
  if (name === undefined) vi.stubEnv("NEXT_PUBLIC_LEGAL_NAME", "");
  else vi.stubEnv("NEXT_PUBLIC_LEGAL_NAME", name);
  return import("@/lib/owner-analytics/tax");
}
const xlsxText = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8"); // stored (uncompressed) zip: XML is readable
const csvCells = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("utf8").replace(/^﻿/, "").split("\r\n").flatMap((l) => l.split(",")).map((c) => c.replace(/^"/, ""));
const FORMULA = /^[=+\-@\t\r]/;

describe("tax.totals files: the company legal name", () => {
  afterEach(() => vi.unstubAllEnvs());
  const money = [row({ at: "2026-10-02T10:00:00Z" })];

  it.each([
    ["en", en],
    ["ru", ru],
    ["uz", uz],
  ] as const)("%s: unset (or whitespace) says explicitly that it is not set, in CSV and XLSX", async (_l, d) => {
    for (const v of [undefined, "   "]) {
      const tax = await taxWith(v);
      const t = tax.totalsSummaryTable(d, tax.periodTotals(money, ex([cost("2026-10-01", 10)]), OCT), OCT, false);
      expect(t.preamble).toContain(d.taxCompanyUnset);
      expect(Buffer.from(toCsv(t)).toString("utf8")).toContain("NEXT_PUBLIC_LEGAL_NAME");
      expect(xlsxText(toXlsx([t]))).toContain("NEXT_PUBLIC_LEGAL_NAME");
    }
  });

  it("set: the configured name is printed verbatim (Unicode, quotes and commas survive the CSV)", async () => {
    const name = "«Tong Yulduzi» MCHJ, \"Ўзбек\"";
    const tax = await taxWith(name);
    const t = tax.totalsSummaryTable(en, tax.periodTotals(money, ex([cost("2026-10-01", 10)]), OCT), OCT, false);
    expect(t.preamble).toContain(`Company: ${name}`);
    expect(t.preamble).not.toContain(en.taxCompanyUnset);
    const csv = Buffer.from(toCsv(t)).toString("utf8");
    expect(csv).toContain(`"Company: «Tong Yulduzi» MCHJ, ""Ўзбек"""`);
    expect(xlsxText(toXlsx([t]))).toContain("Company: «Tong Yulduzi» MCHJ, &quot;Ўзбек&quot;");
  });

  it.each(["=HYPERLINK(\"http://x\")", "+SUM(1,2)", "-2+3", "@cmd|' /C calc'!A0"])(
    "a name starting with a formula character (%s) never becomes a formula cell in CSV or XLSX, in any language",
    async (name) => {
      const tax = await taxWith(name);
      for (const d of [en, ru, uz]) {
        const t = tax.totalsSummaryTable(d, tax.periodTotals(money, ex([cost("2026-10-01", 10)]), OCT), OCT, false);
        // Whatever the template puts first, the cell that carries the name must not start with a formula character.
        const line = tax.companyLine(d, name);
        expect(line).toContain(name);
        for (const c of csvCells(toCsv(t))) expect(c).not.toMatch(FORMULA);
        const cells = [...xlsxText(toXlsx([t])).matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((m) => m[1]);
        expect(cells.some((c) => c.includes(name.replace(/"/g, "&quot;")))).toBe(true);
        for (const c of cells) expect(c).not.toMatch(FORMULA);
      }
      // The bare name as a cell (a template that starts with {name}) is neutralised too.
      const bare = { name: "x", columns: [name], rows: [[name]], preamble: [name] };
      for (const c of csvCells(toCsv(bare))) expect(c).not.toMatch(FORMULA);
      expect(xlsxText(toXlsx([bare]))).not.toMatch(/<t xml:space="preserve">[=+\-@]/);
    },
  );

  it("PDF: builds with a formula-looking and a Cyrillic legal name in its notes", async () => {
    const tax = await taxWith("=ООО «Тест»");
    const t = tax.totalsSummaryTable(ru, tax.periodTotals(money, ex([cost("2026-10-01", 10)]), OCT), OCT, false);
    expect(t.preamble).toContain("Компания: =ООО «Тест»");
    // The route block below stubs the PDF writer; this test needs the real one.
    const { tablesToPdf } = await vi.importActual<typeof import("@/lib/server/owner-analytics-pdf")>("@/lib/server/owner-analytics-pdf");
    const bytes = await tablesToPdf([t], {
      title: t.name, periodLine: "p", notes: (t.preamble ?? []).slice(1), generatedLine: "g", pageTemplate: "{n}/{total}", unknownText: ru.unknown,
    });
    const { PDFDocument } = await import("pdf-lib");
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(1);
  }, 30_000);
});

// ── 2. period boundaries ────────────────────────────────────────────────────

describe("tax totals: period boundaries (half-open, Tashkent)", () => {
  it("a payment exactly at the month start counts; exactly at the month end belongs to the next month", () => {
    const atStart = row({ at: OCT.from, amountMinor: 1000 });
    const atEnd = row({ at: OCT.to, amountMinor: 99900 });
    const lastMs = row({ at: new Date(Date.parse(OCT.to) - 1).toISOString(), amountMinor: 500 });
    const t = periodTotals([atStart, atEnd, lastMs], ex([cost("2026-10-01", 0)]), OCT);
    expect(t.income).toBe(15);
    // The register the page prints agrees with the total row for row.
    expect(registerRows([atStart, atEnd, lastMs], [], OCT).map((r) => r.net)).toEqual([10, 5]);
    const nov = per("2026-11-01", "2026-11-30");
    expect(periodTotals([atEnd], ex([cost("2026-11-01", 0)]), nov).income).toBe(999);
  });

  it("the Tashkent month starts at 19:00 UTC the day before: 18:59:59 UTC on Sep 30 is September", () => {
    expect(OCT.from).toBe("2026-09-30T19:00:00.000Z");
    const t = periodTotals([row({ at: "2026-09-30T18:59:59.999Z" })], ex([cost("2026-10-01", 1)]), OCT);
    expect(t.income).toBe(0);
  });

  it("spend on the period's first and last day counts; the day after does not", () => {
    const spend = [spendRow({ day: "2026-10-01", usdKnown: 1 }), spendRow({ day: "2026-10-31", usdKnown: 2 }), spendRow({ day: "2026-11-01", usdKnown: 100 }), spendRow({ day: "2026-09-30", usdKnown: 100 })];
    expect(periodTotals([], ex([cost("2026-10-01", 10)], spend), OCT).expenses).toBe(13);
  });

  it.each([
    ["starts after the 1st", "2026-10-02", "2026-10-31"],
    ["ends before the last day", "2026-10-01", "2026-10-30"],
    ["spans two cut months", "2026-09-15", "2026-10-15"],
  ])("a partial month (%s) reads null expenses and null difference, never 0", (_n, s, e) => {
    const t = periodTotals([row({ at: "2026-10-10T10:00:00Z" })], ex([cost("2026-09-01", 1), cost("2026-10-01", 1)]), per(s, e));
    expect([t.expenses, t.beforeTax, t.expensesGap]).toEqual([null, null, "partial"]);
    expect(totalsSummaryTable(en, t, per(s, e), false).rows.map((r) => r[1]).slice(1)).toEqual([null, null]);
  });

  it("a month with no costs reads null (and is named), whereas an entered 0 is a real 0", () => {
    const two = per("2026-09-01", "2026-10-31");
    const missing = periodTotals([], ex([cost("2026-10-01", 5)]), two);
    expect(missing).toMatchObject({ expenses: null, beforeTax: null, expensesGap: "missing", missingMonths: ["2026-09"] });
    expect(totalsNotes(en, missing).join(" ")).toContain("2026-09");
    const zero = periodTotals([], ex([cost("2026-09-01", 0), cost("2026-10-01", 5)]), two);
    expect([zero.expenses, zero.beforeTax]).toEqual([5, -5]);
    // No sales at all is a measured 0 income, not unknown.
    expect(zero.income).toBe(0);
  });

  it("a month with no costs is a null cell in the CSV and XLSX, never a 0", () => {
    const t = totalsSummaryTable(en, periodTotals([row({ at: "2026-10-02T10:00:00Z" })], ex([]), OCT), OCT, false);
    const csv = Buffer.from(toCsv(t)).toString("utf8").split("\r\n");
    const exp = csv.find((l) => l.startsWith(`${en.taxExpenses},`));
    expect(exp?.split(",")[1]).toBe("");
    expect(exp?.split(",")[2]).toBe(en.taxStateUnknown);
  });
});

// ── 3. expenses unknown, totals = sum of rows, mixed currencies ─────────────

describe("tax totals: expenses and income add up honestly", () => {
  const money = [row({ at: "2026-10-02T10:00:00Z" })];

  it("expenses equal every entry of the month plus customer and internal spend, to the cent", () => {
    const entries = [cost("2026-10-01", 10.1, 1), cost("2026-10-01", 20.2, 2), cost("2026-10-01", 0.03, 3)];
    const spend = [spendRow({ day: "2026-10-03", usdKnown: 0.1 }), spendRow({ day: "2026-10-04", usdKnown: 0.2, internal: true })];
    const t = periodTotals(money, ex(entries, spend), OCT);
    expect(t.expenses).toBe(30.63);
    expect(t.beforeTax).toBe(69.37);
  });

  it.each([
    ["unpriced", [spendRow({ day: "2026-10-03", unpriced: 1 })], {}, "spendUnpriced", 1],
    ["unpriced internal", [spendRow({ day: "2026-10-03", internal: true, unpriced: 4 })], {}, "spendUnpriced", 4],
    ["undated", [spendRow({ day: null, costRows: 2, usdKnown: 0 })], {}, "spendUndated", 2],
    ["unreadable", null, {}, "spendUnread", 0],
    ["truncated", [spendRow({ day: "2026-10-03" })], { spend: true }, "spendTruncated", 0],
  ] as const)("provider spend %s: expenses unknown, and the note says why", (_n, spend, cut, gap, count) => {
    const t = periodTotals(money, ex([cost("2026-10-01", 30)], spend as SpendRow[] | null), OCT, cut);
    expect(t).toMatchObject({ expenses: null, beforeTax: null, expensesGap: gap, expensesGapCount: count });
    expect(totalsNotes(en, t).length).toBeGreaterThanOrEqual(2);
    expect(totalsSummaryTable(en, t, OCT, false).rows[1][1]).toBeNull();
  });

  it("a single refused cost entry — even a non-object row — makes expenses unknown", () => {
    const read = coerceCostEntriesCounted([{ id: 1, month: "2026-10-01", category: "tools", amount_usd: 30 }, null]);
    expect(read.dropped).toBe(1);
    const t = periodTotals(money, { entries: read.rows, droppedEntries: read.dropped, spend: [] }, OCT);
    expect(t).toMatchObject({ expenses: null, expensesGap: "dropped", expensesGapCount: 1 });
  });

  it("refused entries with a non-numeric amount or missing id are counted, not summed as 0", () => {
    const read = coerceCostEntriesCounted([
      { id: 1, month: "2026-10-01", category: "tools", amount_usd: "abc" },
      { month: "2026-10-01", category: "tools", amount_usd: 5 },
    ]);
    expect([read.rows.length, read.dropped]).toEqual([0, 2]);
  });

  it("mixed currencies are counted but never added to the USD income (sales, refunds and uncredited)", () => {
    const m = [
      ...money,
      row({ at: "2026-10-03T10:00:00Z", currency: "EUR", amountMinor: 50000 }),
      row({ at: "2026-10-04T10:00:00Z", currency: "EUR", event: "refund", amountMinor: 70000 }),
      row({ at: "2026-10-05T10:00:00Z", currency: "UZS", event: "uncredited", amountMinor: 10_000_000 }),
    ];
    const t = periodTotals(m, ex([cost("2026-10-01", 10)]), OCT);
    expect(t.income).toBe(100);
    expect(t.incomeOtherCurrency).toBe(3);
    const table = totalsSummaryTable(en, t, OCT, false);
    expect(table.rows[0][2]).toBe(en.taxStateIncomplete);
    expect(table.rows[2][2]).toBe(en.taxStateIncomplete);
    expect(table.preamble).toContain(en.taxIncomeOtherCurrency.other.replace("{n}", "3"));
  });

  it("USD income equals the sum of the register's USD rows", () => {
    const m = [row({ at: "2026-10-02T10:00:00Z", amountMinor: 12345 }), row({ at: "2026-10-03T10:00:00Z", event: "refund", amountMinor: 345 }), row({ at: "2026-10-04T10:00:00Z", event: "dispute", amountMinor: 1000 })];
    const sum = registerRows(m, [], OCT).reduce((a, r) => a + (r.net ?? 0), 0);
    expect(periodTotals(m, ex([]), OCT).income).toBeCloseTo(sum, 10);
    expect(periodTotals(m, ex([]), OCT).income).toBe(110);
  });
});

// ── 4. the export route ─────────────────────────────────────────────────────

const h = vi.hoisted(() => ({
  access: "owner" as string,
  lastAuth: 0 as number | null,
  fx: null as unknown,
  money: null as unknown,
  entries: null as unknown,
  spend: null as unknown,
  audit: vi.fn(async () => ({ error: null as null | { code: string } })),
  ownerAccess: vi.fn(),
  pdfOpts: null as null | { notes: string[] },
}));

vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => ({ id: "u1" }),
  createClient: async () => ({ rpc: h.audit }),
}));
vi.mock("@/lib/i18n/server", async () => {
  const { getDictionaryFor } = await import("@/lib/i18n");
  return { getDictionary: async () => ({ locale: "en", t: getDictionaryFor("en") }) };
});
vi.mock("@/lib/server/owner-analytics", async (orig) => ({
  ...(await orig<object>()),
  ownerAccess: h.ownerAccess,
  lastAuthenticatedAt: async () => h.lastAuth,
  presentMode: async () => false,
  readFxRates: async () => h.fx,
  readCostEntriesCounted: async () => h.entries,
  readSpend: async () => h.spend,
}));
vi.mock("@/lib/server/owner-analytics-data", async (orig) => ({
  ...(await orig<object>()),
  readMoneyFor: async () => h.money,
}));
vi.mock("@/lib/server/owner-analytics-pdf", async (orig) => ({
  ...(await orig<object>()),
  tablesToPdf: async (_t: unknown, opts: { notes: string[] }) => {
    h.pdfOpts = opts;
    return new TextEncoder().encode("%PDF-stub");
  },
}));

const ORIGIN = "http://localhost:3000";
const req = (body: unknown, headers: Record<string, string> = { origin: ORIGIN, "sec-fetch-site": "same-origin" }) =>
  new Request(`${ORIGIN}/api/owner-analytics/export`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const QUERY = "period=custom&start=2026-10-01&end=2026-10-31";
const body = (what: string, format: string) => ({ what, format, query: QUERY });

async function route(name?: string) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_LEGAL_NAME", name ?? "");
  vi.stubEnv("APP_ORIGIN", "");
  return (await import("@/app/api/owner-analytics/export/route")).POST;
}

describe("POST /api/owner-analytics/export (tax)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    h.access = "owner";
    h.lastAuth = NOW.getTime() - 60_000;
    h.ownerAccess.mockReset().mockImplementation(async () => h.access);
    h.audit.mockClear();
    h.fx = { ok: true, data: [], truncated: false };
    h.money = { ok: true, data: [row({ at: "2026-10-02T10:00:00Z" })], truncated: false };
    h.entries = { ok: true, data: { rows: [cost("2026-10-01", 30)], dropped: 0 }, truncated: false };
    h.spend = { ok: true, data: [spendRow({ day: "2026-10-03", usdKnown: 5 })], truncated: false };
    h.pdfOpts = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("happy path: tax.totals CSV carries the figures and an explicit 'not set' company line", async () => {
    const POST = await route();
    const res = await POST(req(body("tax.totals", "csv")));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const text = await res.text();
    expect(text).toContain(en.taxCompanyUnset);
    expect(text).toContain(`${en.taxExpenses},35,`);
    expect(text).toContain(`${en.taxBeforeTax},65,`);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("set name with a formula start: CSV and XLSX from the route carry it, no cell starts with a formula character", async () => {
    const POST = await route("=cmd|'/C calc'!A0");
    const csv = new Uint8Array(await (await POST(req(body("tax.totals", "csv")))).arrayBuffer());
    expect(Buffer.from(csv).toString("utf8")).toContain("Company: =cmd|'/C calc'!A0");
    for (const c of csvCells(csv)) expect(c).not.toMatch(FORMULA);
    const xlsx = await POST(req(body("tax.totals", "xlsx")));
    expect(xlsx.status).toBe(200);
    expect(xlsxText(new Uint8Array(await xlsx.arrayBuffer()))).not.toMatch(/<t xml:space="preserve">[=+\-@]/);
  });

  it("PDF: the company line (unset or set) reaches the PDF header notes", async () => {
    let POST = await route();
    expect((await POST(req(body("tax.totals", "pdf")))).status).toBe(200);
    expect(h.pdfOpts?.notes).toContain(en.taxCompanyUnset);
    POST = await route("ACME MCHJ");
    await POST(req(body("tax.totals", "pdf")));
    expect(h.pdfOpts?.notes).toContain("Company: ACME MCHJ");
  });

  it.each(["denied", "signed_out", "missing", "error"])("refused when the caller is not the owner (%s), before any audit row", async (a) => {
    h.access = a;
    const POST = await route();
    const res = await POST(req(body("tax.totals", "csv")));
    expect(res.status).not.toBe(200);
    expect([401, 403, 503]).toContain(res.status);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["an hour ago", NOW.getTime() - 3_600_000],
    ["never recorded", null],
    ["in the future", NOW.getTime() + 3_600_000],
  ])("refused with reauth_required when the sign-in is stale (%s), before any audit row", async (_n, at) => {
    h.lastAuth = at;
    const POST = await route();
    const res = await POST(req(body("tax.totals", "xlsx")));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "reauth_required" });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["a foreign Origin", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }],
    ["Origin: null", { origin: "null" }],
    ["no Origin", {} as Record<string, string>],
    ["our Origin but Sec-Fetch-Site cross-site", { origin: ORIGIN, "sec-fetch-site": "cross-site" }],
  ])("refused when the request is cross-origin (%s), before the owner is even asked", async (_n, headers) => {
    const POST = await route();
    const res = await POST(req(body("tax.totals", "csv"), headers));
    expect(res.status).toBe(403);
    expect(h.ownerAccess).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("tax.totals still exports when the FX read fails; the register does not", async () => {
    h.fx = { ok: false, reason: "error" };
    const POST = await route();
    for (const f of ["csv", "xlsx", "pdf"]) expect((await POST(req(body("tax.totals", f)))).status).toBe(200);
    const csv = await (await POST(req(body("tax.totals", "csv")))).text();
    expect(csv).toContain(`${en.taxExpenses},35,`);
    expect(csv).not.toContain(en.fxNotEnabled);
    const reg = await POST(req(body("tax.register", "csv")));
    expect(reg.status).toBe(503);
    expect(await reg.json()).toEqual({ error: "read_failed" });
  });

  it("a failed costs read and a refused entry reach the file as unknown, never 0", async () => {
    h.entries = { ok: false, reason: "error" };
    let POST = await route();
    let text = await (await POST(req(body("tax.totals", "csv")))).text();
    expect(text).toContain(`${en.taxExpenses},,${en.taxStateUnknown}`);
    expect(text).toContain(en.taxExpensesUnread);
    h.entries = { ok: true, data: { rows: [cost("2026-10-01", 30)], dropped: 1 }, truncated: false };
    POST = await route();
    text = await (await POST(req(body("tax.totals", "csv")))).text();
    expect(text).toContain(`${en.taxExpenses},,${en.taxStateUnknown}`);
    h.entries = { ok: true, data: { rows: [cost("2026-10-01", 30)], dropped: 0 }, truncated: true };
    h.spend = { ok: true, data: [], truncated: true };
    POST = await route();
    text = await (await POST(req(body("tax.totals", "csv")))).text();
    expect(text).toContain(en.taxExpensesTruncated);
  });

  it("malformed or oversized requests are refused before the audit row", async () => {
    const POST = await route();
    expect((await POST(req({ what: "tax.totals", format: "docx", query: QUERY }))).status).toBe(400);
    expect((await POST(req({ what: "tax.nope", format: "csv", query: QUERY }))).status).toBe(400);
    expect((await POST(req({ what: "tax.totals", format: "csv", query: "x".repeat(301) }))).status).toBe(400);
    expect((await POST(req(["tax.totals"]))).status).toBe(400);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("no file is built when the audit row cannot be written", async () => {
    h.audit.mockImplementationOnce(async () => ({ error: { code: "XX000" } }));
    const POST = await route();
    const res = await POST(req(body("tax.totals", "csv")));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_recorded" });
  });
});
