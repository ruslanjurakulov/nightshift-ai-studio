/**
 * The Models hub's loader (lib/server/models-hub.ts) with the REAL provider runway reader over a counting fake database.
 *
 * What would break: the page asking the database for the registry or the probe log twice (once for itself, once for the runway:
 * Sentinel M5); a hung owner_security_get() holding the whole page until the platform's own timeout, or a failed one read as
 * "needs migration 0107" (M1); a capped probe read passed off as the whole log (M4); a swallowed failure leaving no trace in
 * the server log, or a trace that carries the database's message (L6). Synthetic rows only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Answer = { data: unknown; error: { code?: string; message?: string } | null; count?: number | null };
const s = vi.hoisted(() => ({
  calls: [] as string[],
  answers: {} as Record<string, Answer>,
  security: "ok" as "ok" | "hang" | "throw" | "failed" | "unsupported",
}));

function builder(key: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "eq", "gte", "range", "like", "in"]) b[m] = () => b;
  b.then = (ok: (v: Answer) => unknown, ko?: (e: unknown) => unknown) => {
    s.calls.push(key);
    return Promise.resolve(s.answers[key] ?? { data: [], error: null }).then(ok, ko);
  };
  return b;
}
const fake = { from: (t: string) => builder(`from:${t}`), rpc: (fn: string) => builder(`rpc:${fn}`) };

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake, getUser: async () => ({ id: "owner" }) }));
vi.mock("@/lib/server/owner-analytics", () => ({
  readBalances: async () => {
    s.calls.push("readBalances");
    return { ok: true, truncated: false, data: [] };
  },
}));
vi.mock("@/lib/server/owner-reads", () => ({
  readOwnerSecurity: () => {
    s.calls.push("readOwnerSecurity");
    if (s.security === "hang") return new Promise(() => {});
    if (s.security === "throw") return Promise.reject(Object.assign(new Error("secret message with a token abc.def"), { code: "XX000" }));
    if (s.security === "failed") return Promise.resolve({ state: "failed" });
    if (s.security === "unsupported") return Promise.resolve({ state: "unsupported" });
    return Promise.resolve({ state: "ok", value: { priceMaxRatio: 3 } });
  },
  readPriceHistory: () => {
    s.calls.push("readPriceHistory");
    return Promise.resolve({ state: "ok", value: [] });
  },
}));

import { loadModelsHub } from "../lib/server/models-hub";
import { READ_TIMEOUT_MS } from "../lib/server/read-timeout";

const REGISTRY = [
  { id: "kling-a", provider: "kling", display_name: "Lab A", capabilities: ["t2v"], availability: "ga", verified_at: "2026-11-01T00:00:00Z", credit_unit: "u_a", spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05 } } },
];

beforeEach(() => {
  s.calls = [];
  s.security = "ok";
  s.answers = {
    "rpc:model_registry_admin": { data: REGISTRY, error: null },
    "from:model_probe_runs": { data: [{ id: 1, model_id: "kling-a", ok: true, error_code: null, capability: "t2v", created_at: "2026-12-01T00:00:00Z" }], error: null, count: 1 },
  };
  vi.stubEnv("NIGHTSHIFT_OWNER_RPC", "on");
  vi.stubEnv("NIGHTSHIFT_MODEL_SWITCH", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const count = (key: string) => s.calls.filter((c) => c === key).length;

describe("the reads are made once (M5)", () => {
  it("the registry and the probe log are asked once, for the hub and the runway together", async () => {
    const load = await loadModelsHub(Date.parse("2026-12-04T00:00:00Z"));
    expect(load.state).toBe("ok");
    expect(count("rpc:model_registry_admin")).toBe(1);
    expect(count("from:model_probe_runs")).toBe(1);
  });

  it("stays under a ceiling of database calls for one page", async () => {
    await loadModelsHub(Date.parse("2026-12-04T00:00:00Z"));
    // registry 1, probes 1, prices 1, terms 1, activity (30 days) 1, the runway's own (balances, settings, top-ups, two
    // ledgers, three activity windows) 8, owner security and history 2, balances 1: 16. A duplicate read would cross it.
    expect(s.calls.length).toBeLessThanOrEqual(16);
  });
});

describe("price editing's own reads (M1)", () => {
  it("a hung owner_security_get() gives up after READ_TIMEOUT_MS and leaves the price read-only as 'failed'", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    s.security = "hang";
    const pending = loadModelsHub(Date.parse("2026-12-04T00:00:00Z"));
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 1);
    const load = await pending;
    expect(load.state === "ok" && load.doc.priceEdit).toEqual({ state: "failed" });
  });

  it("a thrown security read is 'failed', never 'unsupported' (which would blame migration 0107)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.security = "throw";
    const load = await loadModelsHub();
    expect(load.state === "ok" && load.doc.priceEdit).toEqual({ state: "failed" });
  });

  it("a security read that failed is 'failed' too; only a missing 0107 is 'unsupported'", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.security = "failed";
    const failed = await loadModelsHub();
    expect(failed.state === "ok" && failed.doc.priceEdit).toEqual({ state: "failed" });
    s.security = "unsupported";
    const missing = await loadModelsHub();
    expect(missing.state === "ok" && missing.doc.priceEdit).toEqual({ state: "unsupported" });
  });

  it("asks the security settings and the history side by side", async () => {
    await loadModelsHub();
    expect(count("readOwnerSecurity")).toBe(1);
    expect(count("readPriceHistory")).toBe(1);
  });
});

describe("a capped probe read (M4)", () => {
  it("says how many rows it holds when it stopped at its ceiling, and nothing when it read everything", async () => {
    const full = await loadModelsHub();
    expect(full.state === "ok" && full.doc.limits).toEqual({ probes: null });
    // The count says 50,000 and every page hands back the same row: the read stops at its page ceiling.
    s.answers["from:model_probe_runs"] = { ...s.answers["from:model_probe_runs"], count: 50_000 };
    const cut = await loadModelsHub();
    expect(cut.state === "ok" && cut.doc.limits?.probes).toBe(1);
  });
});

describe("a swallowed failure leaves a trace (L6)", () => {
  it("logs the section and the code only: never the database's message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    s.answers["rpc:owner_analytics_model_activity"] = { data: null, error: { code: "57014", message: "canceling statement: user secret@example.com" } };
    s.security = "throw";
    await loadModelsHub();
    expect(spy).toHaveBeenCalledWith("[models-hub]", "activity", "57014");
    expect(spy).toHaveBeenCalledWith("[models-hub]", "price_edit", "XX000");
    for (const call of spy.mock.calls) {
      const text = call.map(String).join(" ");
      expect(text).not.toMatch(/secret|token|canceling|abc\.def/);
      expect(call).toHaveLength(3);
    }
  });
});

describe("what reaches the browser (13)", () => {
  it("never the raw registry spec: no vendor model id, notes, evidence or probe recipe, only the fields the screen draws", async () => {
    s.answers["rpc:model_registry_admin"] = {
      data: [{ ...REGISTRY[0], spec: { ...REGISTRY[0].spec, vendor_model: "vendor/secret-model-v9", terms_notes: ["internal note"], api_documented: { note: "evidence" }, probe: { capability: "t2v", prompt: "a probe prompt" } } }],
      error: null,
    };
    const load = await loadModelsHub();
    const json = JSON.stringify(load.state === "ok" ? load.doc : null);
    expect(json).not.toMatch(/secret-model-v9|internal note|evidence|a probe prompt|"spec"/);
  });
});
