/**
 * Probe: edge cases of the failed-call rows (PR #978) in Billing and the runway that the PR's own tests leave open.
 *
 * What would break without these:
 * - one provider's failed call turning another provider's measured day unknown (a day that mixes both);
 * - a failed call three days old turning the last 24 hours unknown, or one older than 7 days counted in the 7-day column;
 * - a failed call written before the first top-up's day making "used since the top-up" unknown;
 * - the failed-call count printed as dollars, or a null printed as 0, in ru or uz (the page's own formatters);
 * - an empty runway or a model with zero cost rows printing an empty table or a guessed count.
 * Synthetic fixtures only: no real price, top-up or balance.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BILLED_PROVIDERS, providerLedger, registryPrices, type LedgerInputs, type StudioCostRow } from "@/lib/billing";
import { providerRunways, type ModelActivity, type RunwayData } from "@/lib/owner-analytics/runway";
import { RUNWAY_MODEL_FORMATS, type RunwayColumnFormat, runwayModelsTable } from "@/lib/owner-analytics/runway-tables";
import { int, num, usd } from "@/lib/owner-analytics/format";
import { DataTable } from "@/components/owner-analytics/DataTable";
import { ownerAnalyticsEn } from "@/lib/i18n/owner-analytics/en";
import { ownerAnalyticsRu } from "@/lib/i18n/owner-analytics/ru";
import { ownerAnalyticsUz } from "@/lib/i18n/owner-analytics/uz";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";
import type { SourceUse } from "@/lib/billing";

const { sourceText } = await import("@/components/billing/BillingBoard");

const NOW = Date.parse("2026-11-20T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const registry = registryPrices([
  { id: "lab-video", provider: "minimax", spec: { vendor_model: "lab-v1", pricing: { unit: "second", provider_usd_per_unit: 1 } } },
  { id: "lab-kling", provider: "kling", spec: { vendor_model: "kl-1", pricing: { unit: "second", provider_usd_per_unit: 0.1 } } },
]);
const studio = (daysAgo: number, usdEst: number | null, over: Partial<StudioCostRow> = {}): StudioCostRow => ({
  provider: "minimax", vendor_model: "lab-v1", unit: "second", quantity: 5, usd_estimate: usdEst, recorded_at: iso(NOW - daysAgo * DAY), ...over,
});
const failed = (daysAgo: number, over: Partial<StudioCostRow> = {}) => studio(daysAgo, null, { price_source: "failed_call", ...over });
const act = (over: Partial<ModelActivity> = {}): ModelActivity => ({
  model: "lab-video", unit: "second", jobs: 7, completed: 7, failed: 0, quotaFailed: 0, units: 35, unitsCounted: 7,
  firstAt: iso(NOW - 7 * DAY), lastAt: iso(NOW - 3600_000), lastStatus: "completed", lastErrorCode: null,
  lastOkAt: iso(NOW - 3600_000), lastQuotaAt: null, ...over,
});
function data(over: Partial<RunwayData> = {}): RunwayData {
  return {
    now: NOW, sinceMs: NOW - 90 * DAY, horizonCapped: false,
    topups: [{ provider: "minimax", amount_usd: 100, paid_at: iso(NOW - 10 * DAY) }], topupsUnread: false,
    balances: [], balancesUnread: false, settings: [],
    pipelineRows: [{ unit: "tts_characters", quantity: 10, stage: "tts", recorded_at: iso(NOW - DAY) }], pipelineUnread: false, pipelineFromMs: NOW - 90 * DAY,
    lastSyncMs: NOW - 3600_000,
    studioRows: [1, 2, 3, 4, 5, 6, 6.5].map((n) => studio(n - 0.5, 5)), studioUnread: false, studioFromMs: NOW - 90 * DAY,
    probeRows: [], probesUnread: false, probesFromMs: NOW - 90 * DAY,
    registry,
    activityUnread: false,
    activitySecondFactor: false,
    activity: { all: [act()], d7: [act()], d1: [act({ jobs: 1 })], missing: false },
    ...over,
  };
}
const runway = (x: RunwayData, id: string) => providerRunways(x).find((r) => r.id === id)!;

describe("runway: windows and providers around a failed call", () => {
  it("a failed call three days old leaves the last 24 hours measured and only the 7 days unknown", () => {
    const x = data();
    x.studioRows = [...x.studioRows, failed(3)];
    const r = runway(x, "minimax");
    expect(r.usd24h).toBeCloseTo(5); // the 0.5-day-old row only
    expect(r.usd7d).toBeNull();
    expect(r.models[0]).toMatchObject({ failedCalls7d: 1, usd7d: null });
  });

  it("a failed call older than 7 days is not in the 7-day column, which stays measured", () => {
    const x = data();
    x.studioRows = [...x.studioRows, failed(8)];
    const r = runway(x, "minimax");
    expect(r.models[0].failedCalls7d).toBe(0);
    expect(r.models[0].usd7d).toBeCloseTo(35);
    expect(r.usd7d).toBeCloseTo(35);
  });

  it("a day that mixes one provider's failed call and another's priced rows keeps the other provider measured", () => {
    const x = data({
      topups: [
        { provider: "minimax", amount_usd: 100, paid_at: iso(NOW - 10 * DAY) },
        { provider: "kling", amount_usd: 50, paid_at: iso(NOW - 10 * DAY) },
      ],
    });
    x.activity = { all: [act(), act({ model: "lab-kling" })], d7: [act(), act({ model: "lab-kling" })], d1: [act({ jobs: 1 })], missing: false };
    x.studioRows = [
      ...x.studioRows,
      failed(0.25),
      studio(0.25, null, { provider: "kling", vendor_model: "kl-1", quantity: 10 }),
      studio(0.3, null, { provider: "kling", vendor_model: "kl-1", quantity: 20 }),
    ];
    const mm = runway(x, "minimax");
    const kl = runway(x, "kling");
    expect(mm.usd24h).toBeNull();
    expect(mm.models[0].failedCalls7d).toBe(1);
    expect(kl.usd24h).toBeCloseTo(3); // 30 s at 0.10: the minimax failure never reaches kling
    expect(kl.usd7d).toBeCloseTo(3);
    expect(kl.models.find((m) => m.model === "lab-kling")).toMatchObject({ failedCalls7d: 0 });
    expect(kl.ledger.sources.studio.failedCalls).toBe(0);
  });

  it("a model with jobs but no cost rows at all counts 0 failed calls, not unknown, when the cost table was read", () => {
    const r = runway(data({ studioRows: [] }), "minimax");
    expect(r.models[0]).toMatchObject({ model: "lab-video", failedCalls7d: 0 });
  });
});

describe("billing ledger: failed calls and the window", () => {
  const by = (id: string) => BILLED_PROVIDERS.find((p) => p.id === id)!;
  const inputs = (over: Partial<LedgerInputs>): LedgerInputs => ({
    provider: by("minimax"), now: NOW, topups: [{ provider: "minimax", amount_usd: 20, paid_at: iso(NOW - 5 * DAY) }], topupsUnread: false,
    pipelineRows: [], pipelineUnread: false, pipelineFromMs: null, usdPerUnit: null, studioRows: [], studioUnread: false, studioFromMs: null,
    probeRows: [], probesUnread: false, probesFromMs: null, registry, balances: [], balancesUnread: false, pipelineNoRows: false, ...over,
  });

  it("a failed call before the first top-up's day leaves 'used since the top-up' measured", () => {
    const l = providerLedger(inputs({ studioRows: [failed(9), studio(1, 2)] }));
    expect(l.sources.studio).toMatchObject({ failedCalls: 0, rows: 1 });
    expect(l.sources.studio.usd).toBeCloseTo(2);
    expect(l.remaining).toMatchObject({ kind: "estimate" });
  });

  it("another provider's failed call on the same day never makes this provider's use unknown", () => {
    const l = providerLedger(inputs({ studioRows: [studio(1, 2), failed(1, { provider: "kling", vendor_model: "kl-1" })] }));
    expect(l.sources.studio).toMatchObject({ failedCalls: 0, rows: 1 });
    expect(l.used.usd).toBeCloseTo(2);
  });

  it("failed calls only: no dollar is priced, the count is the rows, and 'left' names the failed calls", () => {
    const l = providerLedger(inputs({ studioRows: [failed(1), failed(2, { quantity: null })] }));
    expect(l.sources.studio).toMatchObject({ usd: null, pricedUsd: 0, failedCalls: 2, rows: 2, unpriced: [] });
    expect(l.remaining).toEqual({ kind: "unknown", why: "used_failed_calls" });
  });
});

const src = (over: Partial<SourceUse> = {}): SourceUse => ({
  state: "ok", rows: 0, usd: 0, pricedUsd: 0, estimate: false, unpriced: [], billingUnknown: 0, failedCalls: 0, ...over,
});

describe("sourceText: failed calls in every language", () => {
  it.each([["en", en], ["ru", ru], ["uz", uz]] as const)("%s: a source of failed calls only says the count, never a dollar figure", (loc, dict) => {
    const tl = dict.billingLedger;
    const text = sourceText(src({ rows: 2, usd: null, failedCalls: 2 }), null, tl, loc);
    expect(text).toContain(tl.failedCalls.replace("{n}", "2"));
    expect(text).not.toMatch(/\$|US\$|USD 0/);
    expect(text).not.toContain("{n}");
  });
  it("with no failed call the line has no failed-call words, in every language", () => {
    for (const [loc, dict] of [["en", en], ["ru", ru], ["uz", uz]] as const) {
      const tl = dict.billingLedger;
      const head = tl.failedCalls.split("{n}")[0].trim();
      expect(sourceText(src({ rows: 1, usd: 2, pricedUsd: 2 }), null, tl, loc)).not.toContain(head);
    }
  });
});

describe("runway models table rendered with the page's formatters, ru and uz", () => {
  const dicts = { en: ownerAnalyticsEn, ru: ownerAnalyticsRu, uz: ownerAnalyticsUz } as const;
  // As app/(app)/[channel]/owner-analytics/runway/page.tsx maps a column kind to a locale formatter.
  const formats = (locale: string) => {
    const kinds: Record<Exclude<RunwayColumnFormat, undefined>, (n: number) => string> = {
      usd: (n) => usd(n, locale), count: (n) => int(n, locale), units: (n) => num(n, locale, 2), days: (n) => num(n, locale, 1),
    };
    return RUNWAY_MODEL_FORMATS.map((k) => (k ? kinds[k] : undefined));
  };
  const cells = (html: string) => [...html.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));

  it.each(["ru", "uz"] as const)("%s: 1234 failed calls read as a grouped count and the unknown spend as the word", (loc) => {
    const d = dicts[loc];
    const x = data();
    x.studioRows = [...x.studioRows, ...Array.from({ length: 1234 }, () => failed(1))];
    const table = runwayModelsTable(d, [runway(x, "minimax")], NOW);
    const html = renderToStaticMarkup(<DataTable table={table} id="t" label="t" unknownText={d.unknown} emptyText={d.runwayNoModels} format={formats(loc)} />);
    const all = cells(html);
    const width = table.columns.length;
    const row = all.slice(width, 2 * width);
    expect(all.slice(0, width)).toContain(d.runwayFailedCalls7d);
    const failedCell = row[table.columns.indexOf(d.runwayFailedCalls7d)];
    expect(failedCell).toBe(int(1234, loc));
    expect(failedCell).not.toMatch(/\$|USD/);
    expect(failedCell).toMatch(/^1\D234$/); // grouped, never "1234,00" or "1 234 $"
    expect(row[table.columns.indexOf(`${d.runwaySpent7d}, ${d.usd}`)]).toBe(d.unknown);
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("undefined");
  });

  it.each(["en", "ru", "uz"] as const)("%s: an unread Studio table prints the unknown word in the failed-call cell, never 0", (loc) => {
    const d = dicts[loc];
    const table = runwayModelsTable(d, [runway(data({ studioRows: [], studioUnread: true }), "minimax")], NOW);
    const html = renderToStaticMarkup(<DataTable table={table} id="t" label="t" unknownText={d.unknown} format={formats(loc)} />);
    const row = cells(html).slice(table.columns.length, 2 * table.columns.length);
    expect(row[table.columns.indexOf(d.runwayFailedCalls7d)]).toBe(d.unknown);
  });

  it.each(["en", "ru", "uz"] as const)("%s: an empty runway says so instead of an empty table", (loc) => {
    const d = dicts[loc];
    const rows = providerRunways(data({ topups: [], studioRows: [], activity: { all: [], d7: [], d1: [], missing: false } }));
    expect(rows.filter((r) => r.id === "minimax")).toEqual([]);
    const table = runwayModelsTable(d, rows.filter((r) => r.id === "minimax"), NOW);
    expect(table.rows).toEqual([]);
    const html = renderToStaticMarkup(<DataTable table={table} id="t" label="t" unknownText={d.unknown} emptyText={d.runwayNoModels} format={formats(loc)} />);
    expect(html).toContain(d.runwayNoModels.replace(/'/g, "&#x27;").replace(/&(?!#)/g, "&amp;"));
    expect(html).not.toContain("<table");
  });
});
