/**
 * The Models hub's join (lib/models-hub.ts): one row per registry model from reads that each may have failed.
 *
 * What would break: a failed read turning into a 0 (a price list that did not answer read as "free", a runway that did not
 * answer read as "balance fine", an unread job log read as "no failures"); a price-list row shared by several models edited as
 * if it were one model's; a model the owner must look at not flagged, or a deliberately disabled one nagging; two activity rows of
 * one model counted as two models. Synthetic rows only: made-up ids, made-up figures.
 */
import { describe, expect, it } from "vitest";
import { accountOf, buildHubModels, failuresByModel, hubPrice, unitsOf, type HubInput } from "../lib/models-hub";
import { filterHubModels, hubFacets, modelsHubHref, NO_HUB_FILTERS } from "../lib/models-hub-view";
import type { ProviderRunway } from "../lib/owner-analytics/runway";
import type { ModelActivity } from "../lib/owner-analytics/runway";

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
  model,
  unit: "second",
  jobs: 4,
  completed: 3,
  failed: 1,
  quotaFailed: 0,
  units: 20,
  unitsCounted: 4,
  firstAt: "2026-11-10T00:00:00Z",
  lastAt: "2026-12-01T00:00:00Z",
  lastStatus: "failed",
  lastErrorCode: "unavailable",
  lastOkAt: "2026-11-30T00:00:00Z",
  lastQuotaAt: null,
  ...over,
});

function input(over: Partial<HubInput> = {}): HubInput {
  return {
    nowMs: NOW,
    registry: [row("kling-a")],
    probes: [{ model_id: "kling-a", ok: true, error_code: null, capability: "t2v", created_at: "2026-11-01T00:00:00Z" }],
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

describe("unknowns stay unknown", () => {
  // Pixel H1: fromAdminRow says "unpriced" only from a list it read, so with the list down a model that may have no price read
  // "On sale". The sale state is unknown then, the reason says why, and the to-do says the price is unknown.
  it("an unread price list makes an otherwise on-sale model's sale state unknown, never 'on sale'", () => {
    const m = one({ prices: null });
    expect(m.state).toBe("price_unknown");
    expect(m.reasons).toContainEqual({ kind: "price_unread" });
    expect(m.attention).toContain("price_unknown");
    // The same model with a read, priced list is on sale: the unknown comes from the read, not from the model.
    expect(one().state).toBe("available");
    expect(one().attention).not.toContain("price_unknown");
  });

  it("an unread price list leaves a verdict price does not decide (needs a probe, disabled, no unit) as it was", () => {
    expect(one({ prices: null, registry: [row("kling-a", { verified_at: null })] }).state).toBe("needs_probe");
    const off = one({ prices: null, registry: [row("kling-a", { availability: "disabled" })] });
    expect(off.state).toBe("unavailable");
    expect(off.attention).toEqual([]);
    const noUnit = one({ prices: null, registry: [row("kling-a", { credit_unit: null })] });
    expect(noUnit.state).toBe("unavailable");
    expect(noUnit.reasons).not.toContainEqual({ kind: "price_unread" });
    expect(noUnit.attention).toContain("unpriced");
    expect(noUnit.attention).not.toContain("price_unknown");
  });

  it("the 'On sale' filter does not match a model whose sale state is unknown; its own filter does", () => {
    const models = buildHubModels(input({ prices: null }));
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, state: "available" })).toEqual([]);
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, state: "price_unknown" }).map((m) => m.id)).toEqual(["kling-a"]);
  });

  // Pixel M2: the runway's `unknown` beside a balance with an amount read "Balance: Unknown". It is the runway that is unknown.
  it("a runway 'unknown' with a known amount flags the runway, not the balance", () => {
    const withAmount = one({ runway: [runwayLine({ status: "unknown", leftUsd: 40, runsOut: null })] });
    expect(withAmount.attention).toContain("runway_unknown");
    expect(withAmount.attention).not.toContain("balance_unknown");
    const typedIn = one({
      runway: [],
      balances: [{ provider: "kling", metric: "credits", remaining: 120, total: null, unit: "credits", source: "manual", checkedAt: "2026-12-01T00:00:00Z" }],
    });
    expect(typedIn.account.status).toBe("unknown");
    expect(typedIn.attention).toContain("runway_unknown");
    // A reading with no figure is not an amount.
    const blank = one({
      runway: [],
      balances: [{ provider: "kling", metric: "credits", remaining: null, total: null, unit: "credits", source: "api", checkedAt: "2026-12-01T00:00:00Z" }],
    });
    expect(blank.attention).toContain("balance_unknown");
    expect(blank.attention).not.toContain("runway_unknown");
  });

  it("an unread price list is an unknown price, never 'not priced' and never 0", () => {
    const m = one({ prices: null });
    expect(m.price).toEqual({ kind: "unread" });
    expect(m.attention).not.toContain("unpriced");
  });

  it("an unread runway leaves the balance verdict null (not ok, not unknown-as-measured)", () => {
    const m = one({ runway: null });
    expect(m.account.status).toBeNull();
    expect(m.account.runwayRead).toBe(false);
    expect(m.account.left).toBeNull();
    expect(m.attention).not.toContain("balance_low");
  });

  it("unread balance readings say so; a read with none for this provider is a measured none", () => {
    expect(one({ balances: null }).account).toMatchObject({ balancesRead: false, api: null, manual: null });
    expect(one({ balances: [] }).account).toMatchObject({ balancesRead: true, api: null, manual: null });
  });

  it("an unread job log is null failures; a read log without this model is zero jobs", () => {
    expect(one({ activity: null }).failures).toBeNull();
    expect(one({ activity: [] }).failures).toMatchObject({ jobs: 0, failed: 0, quotaFailed: 0, lastErrorCode: null });
  });

  it("an unread probe log is null, a model never probed is an empty list", () => {
    expect(one({ probes: null }).probes).toBeNull();
    expect(one({ probes: [] }).probes).toEqual([]);
  });

  it("a zero or missing price-list row is 'not priced' (from null), never a free model", () => {
    const zero = one({ prices: [price("unit_kling_a", 0)] });
    expect(zero.price).toMatchObject({ kind: "priced", from: null });
    expect(zero.price.kind === "priced" && zero.price.rows[0]).toMatchObject({ rate: null, charged: null });
    expect(zero.attention).toContain("unpriced");
    expect(one({ prices: [] }).price).toMatchObject({ kind: "priced", from: null });
  });

  it("the charged price folds the margin in, as the quote does", () => {
    const m = one({ prices: [price("unit_kling_a", 10, 0.5)] });
    expect(m.price).toMatchObject({ kind: "priced", from: 15 });
  });

  it("no credit unit is its own state, flagged", () => {
    const m = one({ registry: [row("kling-a", { credit_unit: null })] });
    expect(m.price).toEqual({ kind: "no_unit" });
    expect(m.units).toEqual([]);
    expect(m.attention).toContain("unpriced");
  });

  it("a vendor price the registry has not confirmed is an estimate; no price at all is no option, not $0", () => {
    expect(one({ registry: [row("kling-a", {}, { pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: false } })] }).vendor).toMatchObject({ estimate: true, options: [{ key: "base", usd: 0.05 }] });
    expect(one({ registry: [row("kling-a", {}, { pricing: { unit: "second", provider_usd_per_unit: 0 } })] }).vendor.options).toEqual([]);
  });
});

describe("a credit unit several models share", () => {
  it("is named on each of them, so an edit is known to touch all", () => {
    const models = buildHubModels(
      input({ registry: [row("kling-a", { credit_unit: "clip_std" }), row("kling-b", { credit_unit: "clip_std" }), row("kling-c")] }),
    );
    const [a, b, c] = ["kling-a", "kling-b", "kling-c"].map((id) => models.find((m) => m.id === id)!);
    expect(a.shared).toEqual([{ unit: "clip_std", models: [{ id: "kling-b", name: "Model kling-b" }] }]);
    expect(b.shared[0].models.map((m) => m.id)).toEqual(["kling-a"]);
    expect(c.shared).toEqual([]);
  });

  it("covers variant rows too: the keys the quote reads", () => {
    const spec = { resolutions: ["720p", "1080p"], default_resolution: "720p", pricing: { unit: "second", provider_usd_per_unit: 0.05, variants: { by: "resolution", prices: { "720p": 0.05, "1080p": 0.08 } } } };
    // The base row first: the database sells a variant-priced model only with a positive base price.
    expect(unitsOf("clip", spec).map((u) => [u.unit, u.base])).toEqual([["clip", true], ["clip_720p", false], ["clip_1080p", false]]);
    const p = hubPrice(unitsOf("clip", spec), "clip", [price("clip", 99, 0), price("clip_720p", 4, 0)]);
    // "From" is what a job is charged: a variant row, never the base row.
    expect(p).toMatchObject({ kind: "priced", from: 4 });
    expect(p.kind === "priced" && p.rows.map((r) => r.rate)).toEqual([99, 4, null]);
  });

  it("flags a variant-priced model whose base row is missing, as the catalog does", () => {
    const spec = { resolutions: ["720p"], default_resolution: "720p", pricing: { unit: "second", provider_usd_per_unit: 0.05, variants: { by: "resolution", prices: { "720p": 0.05 } } } };
    const m = one({ registry: [row("kling-a", { credit_unit: "clip" }, spec)], prices: [price("clip_720p", 4, 0)] });
    expect(m.price).toMatchObject({ kind: "priced", from: 4 });
    expect(m.state).toBe("unavailable");
    expect(m.attention).toContain("unpriced");
  });
});

describe("needs attention", () => {
  it("flags what keeps a model from selling or from working", () => {
    const m = one({
      registry: [row("kling-a", { verified_at: null }, { terms_gate: "terms_review_required", shutdown: { on: "2026-12-20", source_url: "https://x.example", as_of: "2026-11-01" } })],
      probes: [{ model_id: "kling-a", ok: false, error_code: "auth", capability: "t2v", created_at: "2026-12-01T00:00:00Z" }],
      prices: [],
      runway: [runwayLine({ status: "low" })],
      activity: [activity("kling-a", { quotaFailed: 2 })],
    });
    expect(m.attention).toEqual(expect.arrayContaining(["not_verified", "probe_failed", "terms_open", "unpriced", "balance_low", "quota_failures", "shutdown_soon"]));
  });

  it("an empty vendor balance is flagged with the low ones; a provider the runway does not list is unknown", () => {
    expect(one({ runway: [runwayLine({ status: "empty" })] }).attention).toContain("balance_low");
    const unlisted = one({ runway: [] });
    expect(unlisted.account.status).toBe("unknown");
    expect(unlisted.attention).toContain("balance_unknown");
  });

  it("a healthy model carries no flag, and a shutdown far away is not one", () => {
    const m = one({ registry: [row("kling-a", {}, { shutdown: { on: "2027-06-01", source_url: "https://x.example", as_of: "2026-11-01" } })] });
    expect(m.attention).toEqual([]);
    expect(m.shutdown).toEqual({ on: "2027-06-01", past: false, soon: false });
  });

  it("a disabled or removed model is off on purpose and nags no one", () => {
    expect(one({ registry: [row("kling-a", { availability: "disabled", verified_at: null })], prices: [] }).attention).toEqual([]);
    expect(one({ registry: [row("kling-a", { verified_at: null }, { removed_from_file: true })] }).attention).toEqual([]);
  });

  it("only the newest probe decides 'probe failed'", () => {
    const m = one({
      probes: [
        { model_id: "kling-a", ok: false, error_code: "auth", capability: "t2v", created_at: "2026-11-01T00:00:00Z" },
        { model_id: "kling-a", ok: true, error_code: null, capability: "t2v", created_at: "2026-12-01T00:00:00Z" },
      ],
    });
    expect(m.probes?.[0].ok).toBe(true);
    expect(m.attention).not.toContain("probe_failed");
  });
});

describe("failures, per model", () => {
  it("folds a model's unit rows into one, keeping the newest job's own status and error", () => {
    const f = failuresByModel([
      activity("m1", { unit: "second", jobs: 2, failed: 1, lastAt: "2026-12-01T00:00:00Z", lastErrorCode: "quota", lastStatus: "failed" }),
      activity("m1", { unit: "image", jobs: 3, failed: 0, lastAt: "2026-11-01T00:00:00Z", lastErrorCode: null, lastStatus: "completed", lastOkAt: "2026-12-02T00:00:00Z" }),
      activity("m2", { jobs: 5, failed: 2 }),
    ]);
    expect(f.get("m1")).toMatchObject({ jobs: 5, failed: 1, lastErrorCode: "quota", lastStatus: "failed", lastOkAt: "2026-12-02T00:00:00Z" });
    expect(f.get("m2")).toMatchObject({ jobs: 5, failed: 2 });
  });

  it("lands on the right model in the hub rows", () => {
    const models = buildHubModels(input({ registry: [row("kling-a"), row("kling-b")], activity: [activity("kling-b", { failed: 3 })] }));
    expect(models.find((m) => m.id === "kling-a")!.failures?.failed).toBe(0);
    expect(models.find((m) => m.id === "kling-b")!.failures?.failed).toBe(3);
  });
});

describe("the vendor account", () => {
  it("knows the three providers read automatically, and nothing else is", () => {
    expect(accountOf("elevenlabs", "elevenlabs", [], []).automatic).toBe(true);
    expect(accountOf("kling", "kling", [], []).automatic).toBe(false);
  });

  it("keeps the API and the owner-entered readings apart, newest of each", () => {
    const a = accountOf("kling", "kling", [], [
      { provider: "kling", metric: "credits", remaining: 5, total: null, unit: "credits", source: "manual", checkedAt: "2026-11-01T00:00:00Z" },
      { provider: "kling", metric: "credits", remaining: 9, total: null, unit: "credits", source: "manual", checkedAt: "2026-12-01T00:00:00Z" },
    ]);
    expect(a.manual?.remaining).toBe(9);
    expect(a.api).toBeNull();
  });

  it("a provider this build maps to no billing row has no account and an unknown balance", () => {
    const m = one({ registry: [row("mystery-a", { provider: "nobodyknows" })], providerNames: {} });
    expect(m.account.billingId).toBeNull();
    expect(m.account.status).toBe("unknown");
    expect(m.providerName).toBe("nobodyknows");
  });
});

describe("the list's search and filters", () => {
  const models = buildHubModels(
    input({
      registry: [row("kling-a"), row("voice-b", { provider: "elevenlabs", capabilities: ["tts"], verified_at: null })],
      providerNames: { kling: "Kling", elevenlabs: "ElevenLabs" },
    }),
  );
  it("finds by name, id or provider name, and filters by provider, capability and attention", () => {
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, q: "eleven" }).map((m) => m.id)).toEqual(["voice-b"]);
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, capability: "t2v" }).map((m) => m.id)).toEqual(["kling-a"]);
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, provider: "kling" }).map((m) => m.id)).toEqual(["kling-a"]);
    expect(filterHubModels(models, { ...NO_HUB_FILTERS, attention: true }).map((m) => m.id)).toContain("voice-b");
    expect(hubFacets(models).capabilities).toEqual(["t2v", "tts"]);
  });

  it("links at a model with its id encoded", () => {
    expect(modelsHubHref()).toBe("/owner/models");
    expect(modelsHubHref("kling-a")).toBe("/owner/models?model=kling-a");
  });
});
