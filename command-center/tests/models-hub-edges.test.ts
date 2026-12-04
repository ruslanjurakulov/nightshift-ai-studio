/**
 * The Models hub's join (lib/models-hub.ts) at its edges: the rows a real database hands it on a bad day.
 *
 * What would break: a shutdown on the 30th day not flagged, or a shutdown today read as "soon" instead of "past"; the owner's
 * timezone moving the boundary away from the database's own UTC day; a provider with models on two billing rows (Google: Veo
 * and Gemini) showing one balance for both; an activity row for a model that is not in the registry landing on another model;
 * two probes at the same instant giving the hub one verdict and the catalog another; a balance that is not a number turning
 * into one. Synthetic rows only: made-up ids, made-up figures.
 */
import { describe, expect, it } from "vitest";
import { accountOf, attentionOf, buildHubModels, failuresByModel, hubPrice, probesByModel, sortHubModels, unitsOf, type HubInput, type ProbeRow } from "../lib/models-hub";
import { filterHubModels, hubFacets, NO_HUB_FILTERS } from "../lib/models-hub-view";
import { latestProbes } from "../lib/models-admin";
import { coerceBalanceRows } from "../lib/owner-analytics/costs";
import type { ModelActivity, ProviderRunway } from "../lib/owner-analytics/runway";

const NOW = Date.parse("2026-12-04T12:00:00Z");

const row = (id: string, over: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => ({
  id,
  provider: "kling",
  display_name: `Model ${id}`,
  capabilities: ["t2v"],
  availability: "ga",
  verified_at: "2026-11-01T00:00:00Z",
  verified_by: "probe",
  credit_unit: `unit_${id.replace(/[^a-z0-9]/g, "_")}`,
  entitlement: null,
  updated_at: "2026-11-01T00:00:00Z",
  spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" }, ...spec },
  ...over,
});
const price = (unit: string, creditsPerUnit: number, margin = 0.5) => ({ unit, creditsPerUnit, margin, note: null, updatedAt: "2026-11-20T00:00:00Z" });
const runwayLine = (over: Partial<ProviderRunway>): ProviderRunway =>
  ({ id: "kling", name: "Kling", status: "ok", leftUsd: 40, leftNative: null, runsOut: 12, autoRecharge: false, quotaAt: null, ...over }) as ProviderRunway;
const activity = (model: string, over: Partial<ModelActivity> = {}): ModelActivity => ({
  model, unit: "second", jobs: 4, completed: 3, failed: 1, quotaFailed: 0, units: 20, unitsCounted: 4,
  firstAt: "2026-11-10T00:00:00Z", lastAt: "2026-12-01T00:00:00Z", lastStatus: "failed", lastErrorCode: "unavailable",
  lastOkAt: "2026-11-30T00:00:00Z", lastQuotaAt: null, ...over,
});
const probe = (model_id: string, ok: boolean, created_at: string, error_code: string | null = ok ? null : "auth"): ProbeRow => ({ model_id, ok, error_code, capability: "t2v", created_at });

function input(over: Partial<HubInput> = {}): HubInput {
  return {
    nowMs: NOW,
    registry: [row("kling-a")],
    probes: [probe("kling-a", true, "2026-11-01T00:00:00Z")],
    prices: [price("unit_kling_a", 10)],
    terms: {},
    switches: { state: "off" },
    balances: [],
    runway: [runwayLine({})],
    activity: [],
    providerNames: { kling: "Kling" },
    ...over,
  };
}
const one = (over: Partial<HubInput> = {}) => buildHubModels(input(over))[0];
const shutdownOn = (on: string, nowMs = NOW) =>
  one({ nowMs, registry: [row("kling-a", {}, { shutdown: { on, source_url: "https://x.example", as_of: "2026-11-01" } })] });

describe("a vendor shutdown date, against the database's UTC day", () => {
  it("exactly 30 days out is 'soon' and flagged; 31 days out is not", () => {
    // 2026-12-04 + 30 days = 2027-01-03.
    expect(shutdownOn("2027-01-03").shutdown).toEqual({ on: "2027-01-03", past: false, soon: true });
    expect(shutdownOn("2027-01-03").attention).toContain("shutdown_soon");
    expect(shutdownOn("2027-01-04").shutdown).toEqual({ on: "2027-01-04", past: false, soon: false });
    expect(shutdownOn("2027-01-04").attention).not.toContain("shutdown_soon");
  });

  it("today is already past (the database refuses the model from that day on), and so is yesterday", () => {
    expect(shutdownOn("2026-12-04").shutdown).toEqual({ on: "2026-12-04", past: true, soon: false });
    expect(shutdownOn("2026-12-03").shutdown).toMatchObject({ past: true, soon: false });
    expect(shutdownOn("2026-12-04").attention).toContain("shutdown_soon");
    // Tomorrow is soon, not past.
    expect(shutdownOn("2026-12-05").shutdown).toMatchObject({ past: false, soon: true });
  });

  it("the day turns over at UTC midnight, not at the owner's (a Tashkent evening is still the UTC day before)", () => {
    // 2026-12-04T23:59:59Z: still the 4th in UTC, although it is the 5th in Tashkent (UTC+5).
    const lateUtc = Date.parse("2026-12-04T23:59:59Z");
    expect(shutdownOn("2026-12-05", lateUtc).shutdown).toMatchObject({ past: false, soon: true });
    // One second later the UTC day is the 5th: the same date is now past.
    expect(shutdownOn("2026-12-05", lateUtc + 1000).shutdown).toMatchObject({ past: true, soon: false });
  });

  it("a removed or disabled model past its shutdown carries no flag (it is off on purpose)", () => {
    const m = one({ registry: [row("kling-a", { availability: "disabled" }, { shutdown: { on: "2026-01-01", source_url: "https://x.example", as_of: "2026-01-01" } })] });
    expect(m.shutdown).toMatchObject({ past: true });
    expect(m.attention).toEqual([]);
  });
});

describe("availability disabled, or removed from the file, with every flag a live model would carry", () => {
  const everything = (over: Record<string, unknown>, spec: Record<string, unknown> = {}) =>
    one({
      registry: [row("kling-a", { verified_at: null, ...over }, { terms_gate: "terms_review_required", ...spec })],
      probes: [probe("kling-a", false, "2026-12-01T00:00:00Z")],
      prices: [],
      runway: [runwayLine({ status: "empty" })],
      activity: [activity("kling-a", { quotaFailed: 5 })],
    });

  it("disabled: no attention flag at all, the state is 'unavailable' and the reason says disabled", () => {
    const m = everything({ availability: "disabled" });
    expect(m.attention).toEqual([]);
    expect(m.state).toBe("unavailable");
    expect(m.reasons[0]).toEqual({ kind: "disabled" });
    // The facts are still all there for the detail: nothing is hidden, only the to-do flag.
    expect(m.failures?.quotaFailed).toBe(5);
    expect(m.account.status).toBe("empty");
    expect(m.probes?.[0].ok).toBe(false);
  });

  it("removed from the file: no flag, the reason says removed (before disabled), sorted after the models that need attention", () => {
    const m = everything({}, { removed_from_file: true });
    expect(m.attention).toEqual([]);
    expect(m.reasons[0]).toEqual({ kind: "removed" });
    expect(m.state).toBe("unavailable");
    const models = buildHubModels(
      input({
        registry: [row("aaa-removed", { verified_at: null }, { removed_from_file: true }), row("zzz-unverified", { verified_at: null })],
        prices: [price("unit_aaa_removed", 1), price("unit_zzz_unverified", 1)],
      }),
    );
    expect(sortHubModels(models).map((x) => x.id)).toEqual(["zzz-unverified", "aaa-removed"]);
  });

  it("the attention filter leaves a disabled model out, whatever is wrong with it", () => {
    const m = everything({ availability: "disabled" });
    expect(filterHubModels([m], { ...NO_HUB_FILTERS, attention: true })).toEqual([]);
    expect(filterHubModels([m], { ...NO_HUB_FILTERS, state: "unavailable" })).toHaveLength(1);
  });
});

describe("a provider with several models", () => {
  const google = (id: string, vendorModel: string, caps: string[]) =>
    row(id, { provider: "google", capabilities: caps }, { vendor_model: vendorModel });

  it("Google's Veo and Gemini models land on two different billing rows and runway lines", () => {
    const models = buildHubModels(
      input({
        registry: [google("veo-x", "veo-3.1-generate-preview", ["t2v"]), google("gem-x", "gemini-2.5-flash-image", ["t2i"])],
        prices: [price("unit_veo_x", 1), price("unit_gem_x", 1)],
        runway: [runwayLine({ id: "veo", name: "Google Veo", status: "low" }), runwayLine({ id: "gemini", name: "Gemini", status: "ok" })],
        providerNames: { google: "Google" },
      }),
    );
    const veo = models.find((m) => m.id === "veo-x")!;
    const gem = models.find((m) => m.id === "gem-x")!;
    expect(veo.account).toMatchObject({ billingId: "veo", status: "low" });
    expect(gem.account).toMatchObject({ billingId: "gemini", status: "ok" });
    expect(veo.attention).toContain("balance_low");
    expect(gem.attention).not.toContain("balance_low");
    // One provider in the filter, not two.
    expect(hubFacets(models).providers).toEqual([{ id: "google", name: "Google" }]);
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, provider: "google" })).toHaveLength(2);
  });

  it("a reading typed under the provider's own slug shows on each of its models; one under a billing id only on that one", () => {
    const balances = coerceBalanceRows([
      { provider: "google", metric: "credits", remaining: 7, total: null, unit: "usd", source: "manual", checked_at: "2026-12-01T00:00:00Z" },
      { provider: "veo", metric: "credits", remaining: 3, total: null, unit: "usd", source: "manual", checked_at: "2026-11-01T00:00:00Z" },
    ]);
    const veo = accountOf("veo", "google", [], balances);
    const gem = accountOf("gemini", "google", [], balances);
    // The newer of the two keys wins for Veo; Gemini sees only the provider-wide reading.
    expect(veo.manual?.remaining).toBe(7);
    expect(gem.manual?.remaining).toBe(7);
    const veoOnly = accountOf("veo", "google", [], balances.filter((b) => b.provider === "veo"));
    const gemNone = accountOf("gemini", "google", [], balances.filter((b) => b.provider === "veo"));
    expect(veoOnly.manual?.remaining).toBe(3);
    expect(gemNone.manual).toBeNull();
  });

  it("several models of one provider each get the provider's runway verdict, once each", () => {
    const models = buildHubModels(input({ registry: [row("kling-a"), row("kling-b"), row("kling-c")], prices: [] , runway: [runwayLine({ status: "empty" })] }));
    expect(models.map((m) => m.account.status)).toEqual(["empty", "empty", "empty"]);
    expect(models.every((m) => m.account.topUpUrl === "https://kling.ai/dev")).toBe(true);
  });
});

describe("a model with no billing mapping", () => {
  it("has no account, no top-up link, an unknown balance (flagged), and is not 'read automatically'", () => {
    const m = one({ registry: [row("ghost-a", { provider: "ghostvendor" })], providerNames: {}, prices: [price("unit_ghost_a", 2)] });
    expect(m.account).toMatchObject({ billingId: null, name: null, topUpUrl: null, automatic: false, status: "unknown", left: null, runsOut: null });
    expect(m.attention).toEqual(["balance_unknown"]);
  });

  it("still finds a balance the owner typed in under the provider's own slug, whatever its case", () => {
    const balances = coerceBalanceRows([{ provider: "GhostVendor", metric: "credits", remaining: 12, total: 50, unit: "credits", source: "manual", checked_at: "2026-12-01T00:00:00Z" }]);
    const m = one({ registry: [row("ghost-a", { provider: "GhostVendor" })], providerNames: {}, balances });
    expect(m.account.manual).toMatchObject({ remaining: 12, total: 50 });
  });

  it("an unread runway leaves even an unmapped provider's verdict null, not 'unknown'", () => {
    const m = one({ registry: [row("ghost-a", { provider: "ghostvendor" })], providerNames: {}, runway: null });
    expect(m.account.status).toBeNull();
    expect(m.attention).not.toContain("balance_unknown");
  });
});

describe("a balance that is not a plain positive number", () => {
  it("NaN, Infinity or text from the database become null (shown as unknown), never 0", () => {
    const rows = coerceBalanceRows([
      { provider: "kling", metric: "credits", remaining: "NaN", total: "abc", unit: "credits", source: "manual", checked_at: "2026-12-01T00:00:00Z" },
      { provider: "kling", metric: "credits", remaining: Infinity, total: null, unit: "credits", source: "api", checked_at: "2026-12-01T00:00:00Z" },
    ]);
    const a = accountOf("kling", "kling", [], rows);
    expect(a.manual).toMatchObject({ remaining: null, total: null });
    expect(a.api).toMatchObject({ remaining: null });
  });

  it("a negative balance (an overdrawn account) is kept as measured, not clamped to 0 and not dropped", () => {
    const rows = coerceBalanceRows([{ provider: "kling", metric: "usd", remaining: -4.5, total: null, unit: "usd", source: "manual", checked_at: "2026-12-01T00:00:00Z" }]);
    expect(accountOf("kling", "kling", [], rows).manual?.remaining).toBe(-4.5);
  });

  it("a reading with an unparseable time never enters (it could otherwise beat every newer one)", () => {
    const rows = coerceBalanceRows([
      { provider: "kling", metric: "credits", remaining: 1, total: null, unit: "credits", source: "manual", checked_at: "not-a-time" },
      { provider: "kling", metric: "credits", remaining: 2, total: null, unit: "credits", source: "manual", checked_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(accountOf("kling", "kling", [], rows).manual?.remaining).toBe(2);
  });

  it("an estimate from the runway (USD, no native figure) is marked as one", () => {
    const m = one({ runway: [runwayLine({ leftUsd: 12.5, leftNative: null })] });
    expect(m.account).toMatchObject({ left: { amount: 12.5, unit: "usd" }, leftEstimate: true });
    const n = one({ runway: [runwayLine({ leftUsd: null, leftNative: { amount: 900, unit: "credits" } })] });
    expect(n.account).toMatchObject({ left: { amount: 900, unit: "credits" }, leftEstimate: false });
    const none = one({ runway: [runwayLine({ leftUsd: null, leftNative: null, runsOut: null })] });
    expect(none.account).toMatchObject({ left: null, leftEstimate: false, runsOut: null });
  });
});

describe("a variant-priced credit unit", () => {
  const spec = {
    resolutions: ["720p", "1080p"],
    default_resolution: "720p",
    pricing: { unit: "second", provider_usd_per_unit: 0.05, variants: { by: "resolution", prices: { "720p": 0.05, "1080p": 0.08 } } },
  };

  it("with variants but no base row: priced 'from' the variant, yet unpriced and off sale, as the catalog says", () => {
    const m = one({ registry: [row("kling-a", { credit_unit: "clip" }, spec)], prices: [price("clip_720p", 4, 0), price("clip_1080p", 6, 0)] });
    expect(m.price.kind === "priced" && m.price.rows.map((r) => [r.unit, r.base, r.rate])).toEqual([
      ["clip", true, null],
      ["clip_720p", false, 4],
      ["clip_1080p", false, 6],
    ]);
    expect(m.price).toMatchObject({ from: 4 });
    expect(m.reasons.map((r) => r.kind)).toContain("unpriced");
    expect(m.attention).toContain("unpriced");
    expect(m.state).toBe("unavailable");
  });

  it("with the base row but no variant row: 'from' is null (a job is charged a variant), never the base rate", () => {
    const m = one({ registry: [row("kling-a", { credit_unit: "clip" }, spec)], prices: [price("clip", 9, 0)] });
    expect(m.price).toMatchObject({ kind: "priced", from: null });
  });

  it("an unread list stays unread even for a variant-priced model (no row drawn as missing)", () => {
    expect(hubPrice(unitsOf("clip", spec), "clip", null)).toEqual({ kind: "unread" });
  });

  it("every variant key is listed in the model's units, so the shared-unit warning and the price filter see them", () => {
    const models = buildHubModels(input({ registry: [row("kling-a", { credit_unit: "clip" }, spec), row("kling-b", { credit_unit: "clip_1080p" })], prices: [] }));
    const a = models.find((m) => m.id === "kling-a")!;
    expect(a.units).toEqual(["clip", "clip_720p", "clip_1080p"]);
    expect(a.shared).toEqual([{ unit: "clip_1080p", models: [{ id: "kling-b", name: "Model kling-b" }] }]);
  });
});

describe("activity for a model the registry does not have", () => {
  it("is not attributed to any listed model and does not crash the join", () => {
    const models = buildHubModels(
      input({ registry: [row("kling-a"), row("kling-b")], activity: [activity("retired-model", { failed: 9, quotaFailed: 4 }), activity("kling-b", { failed: 1 })] }),
    );
    expect(models.map((m) => m.id).sort()).toEqual(["kling-a", "kling-b"]);
    expect(models.find((m) => m.id === "kling-a")!.failures).toMatchObject({ jobs: 0, failed: 0, quotaFailed: 0 });
    expect(models.find((m) => m.id === "kling-b")!.failures).toMatchObject({ failed: 1, quotaFailed: 0 });
    expect(models.some((m) => m.attention.includes("quota_failures"))).toBe(false);
  });

  it("a model id that differs only by case is a different model (ids are exact)", () => {
    const models = buildHubModels(input({ activity: [activity("KLING-A", { failed: 9 })] }));
    expect(models[0].failures?.failed).toBe(0);
  });
});

describe("probes at the same instant", () => {
  const T = "2026-12-01T00:00:00Z";

  it("the hub's newest probe is the catalog's newest probe (lib/models-admin latestProbes), whichever came first", () => {
    for (const rows of [
      [probe("kling-a", true, T), probe("kling-a", false, T)],
      [probe("kling-a", false, T), probe("kling-a", true, T)],
    ]) {
      const hub = probesByModel(rows).get("kling-a")![0];
      const catalog = latestProbes(rows)["kling-a"];
      expect(hub.ok).toBe(catalog.ok);
      const m = one({ probes: rows });
      expect(m.attention.includes("probe_failed")).toBe(!catalog.ok);
      expect(m.reasons.some((r) => r.kind === "probe_failed")).toBe(!catalog.ok);
    }
  });

  it("keeps both duplicates in the detail list (bounded to five), newest first", () => {
    const rows = [
      probe("kling-a", true, T),
      probe("kling-a", true, T),
      ...Array.from({ length: 6 }, (_, i) => probe("kling-a", false, `2026-11-${String(10 + i).padStart(2, "0")}T00:00:00Z`)),
    ];
    const list = probesByModel(rows).get("kling-a")!;
    expect(list).toHaveLength(5);
    expect(list.slice(0, 2).map((p) => p.at)).toEqual([T, T]);
    expect(list[2].at).toBe("2026-11-15T00:00:00Z");
  });

  it("re-sorts rows that arrive out of order: the newest decides, not the first", () => {
    const m = one({ probes: [probe("kling-a", true, "2026-11-01T00:00:00Z"), probe("kling-a", false, "2026-12-02T00:00:00Z")] });
    expect(m.probes?.[0].ok).toBe(false);
    expect(m.attention).toContain("probe_failed");
  });

  it("the same instant written with a different offset is the same instant", () => {
    const rows = [probe("kling-a", false, "2026-12-01T05:00:00+05:00"), probe("kling-a", true, "2026-11-30T23:00:00Z")];
    // 05:00+05:00 is 00:00Z on the 1st: newer than 23:00Z on the 30th.
    expect(probesByModel(rows).get("kling-a")![0].ok).toBe(false);
  });
});

describe("activity folding at its edges", () => {
  it("a newest job without a time never overrides one with a time", () => {
    const f = failuresByModel([
      activity("m", { lastAt: "2026-12-01T00:00:00Z", lastStatus: "failed", lastErrorCode: "quota" }),
      activity("m", { lastAt: null, lastStatus: "completed", lastErrorCode: null }),
    ]);
    expect(f.get("m")).toMatchObject({ lastAt: "2026-12-01T00:00:00Z", lastStatus: "failed", lastErrorCode: "quota", jobs: 8 });
  });

  it("quota failures on any unit row flag the model", () => {
    const m = one({ activity: [activity("kling-a", { unit: "second", quotaFailed: 0 }), activity("kling-a", { unit: "image", quotaFailed: 1 })] });
    expect(m.failures?.quotaFailed).toBe(1);
    expect(m.attention).toContain("quota_failures");
  });

  // M3: 0184 records a refusal for want of balance met while ROUTING (a failover that never ran a job on this model): the row
  // can say jobs 0 and quota_failed 0 with last_quota_at set. That is still the vendor's empty balance and must be flagged.
  it("a refusal met only while routing (no job, no quota_failed, last_quota_at set) still flags the model", () => {
    const m = one({
      activity: [activity("kling-a", { jobs: 0, completed: 0, failed: 0, quotaFailed: 0, lastAt: null, lastStatus: null, lastErrorCode: null, lastOkAt: null, lastQuotaAt: "2026-12-03T00:00:00Z" })],
    });
    expect(m.failures).toMatchObject({ jobs: 0, quotaFailed: 0, lastQuotaAt: "2026-12-03T00:00:00Z" });
    expect(m.attention).toContain("quota_failures");
  });
});

describe("the list's search, at its edges", () => {
  const models = buildHubModels(
    input({
      registry: [
        row("kling-a", { display_name: "Oʻzbekcha Ovoz" }),
        row("ru-model", { display_name: "Модель Йода" }),
        row("x".repeat(64), { display_name: "A".repeat(300) }),
      ],
      prices: [],
    }),
  );
  const q = (s: string) => filterHubModels(models, { ...NO_HUB_FILTERS, q: s }).map((m) => m.id);

  it("finds an Uzbek name typed without the okina, and a Russian one in another case", () => {
    expect(q("ozbekcha")).toEqual(["kling-a"]);
    expect(q("o'zbekcha")).toEqual(["kling-a"]);
    expect(q("МОДЕЛЬ")).toEqual(["ru-model"]);
  });

  it("treats regex characters as text and whitespace-only as no search", () => {
    expect(q(".*")).toEqual([]);
    expect(q("(")).toEqual([]);
    expect(q("   ")).toHaveLength(3);
  });

  it("every word must match (AND), in any order", () => {
    expect(q("ovoz kling")).toEqual(["kling-a"]);
    expect(q("ovoz voice")).toEqual([]);
  });

  it("a very long query does not throw", () => {
    expect(q("a".repeat(10_000))).toEqual([]);
  });
});

describe("attentionOf on its own", () => {
  it("an unread probe log, runway or job log raises no flag (unknown is not a to-do)", () => {
    const m = one({ probes: null, runway: null, activity: null, registry: [row("kling-a")] });
    expect(attentionOf(m)).toEqual([]);
  });

  // The one exception: an unread price list hides whether the model is priced at all, which is exactly the "No customer price"
  // to-do. Dropping the flag let a model with no price look settled for as long as the list was down.
  it("an unread price list raises 'price unknown', never 'unpriced' and never nothing", () => {
    const m = one({ probes: null, prices: null, runway: null, activity: null, registry: [row("kling-a")] });
    expect(attentionOf(m)).toEqual(["price_unknown"]);
  });
});
