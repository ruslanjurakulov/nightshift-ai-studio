/**
 * The Models hub page (/owner/models) with its real loader over a fake database.
 *
 * What would break: a non-owner reaching the page or triggering a single read; one failed read blanking the whole page, or
 * a failed read drawn as an empty list or a zero instead of "could not be read"; the price editor offered while
 * NIGHTSHIFT_OWNER_RPC is off (the hub must never fall back to the Credits page's direct table write); the owner switch read
 * while NIGHTSHIFT_MODEL_SWITCH is off. Synthetic rows only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { en } from "../lib/i18n/en";
import { fmt } from "../lib/i18n";
import { configHints } from "../lib/server/config-hints";
import { I18nContext } from "../lib/i18n/public-context";

type Answer = { data: unknown; error: { code?: string; message?: string } | null };

const s = vi.hoisted(() => ({
  owner: true,
  model: null as string | null,
  calls: [] as string[],
  answers: {} as Record<string, unknown>,
  throws: new Set<string>(),
  runway: "ok" as "ok" | "throw",
  balances: "ok" as "ok" | "failed" | "second_factor",
  runwayCoded: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/owner/models",
  useSearchParams: () => new URLSearchParams(s.model ? { model: s.model } : {}),
}));
vi.mock("@/lib/server/owner-console", () => ({
  requireOwnerConsole: async () => {
    s.calls.push("requireOwnerConsole");
    if (!s.owner) throw new Error("NEXT_NOT_FOUND");
  },
}));

function answer(key: string): Promise<Answer> {
  s.calls.push(key);
  if (s.throws.has(key)) return Promise.reject(new Error("network"));
  const a = s.answers[key];
  return Promise.resolve((a ?? { data: [], error: null }) as Answer);
}
/** A PostgREST-ish builder: every chain method returns itself, awaiting it answers the table's canned reply. */
function builder(key: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "eq", "gte", "range", "like"]) b[m] = () => b;
  b.then = (ok: (v: Answer) => unknown, ko?: (e: unknown) => unknown) => answer(key).then(ok, ko);
  return b;
}
const fake = {
  from: (table: string) => builder(`from:${table}`),
  rpc: (fn: string) => builder(`rpc:${fn}`),
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake, getUser: async () => ({ id: "owner" }) }));
vi.mock("@/lib/server/owner-analytics", () => ({
  readBalances: async () => {
    s.calls.push("readBalances");
    return s.balances === "ok"
      ? { ok: true, truncated: false, data: [{ provider: "kling", metric: "credits", remaining: 120, total: null, unit: "credits", source: "manual", checkedAt: "2026-12-01T00:00:00Z" }] }
      : { ok: false, reason: s.balances === "second_factor" ? "second_factor" : "error" };
  },
}));
vi.mock("@/lib/server/owner-runway", () => ({
  readRunway: async () => {
    s.calls.push("readRunway");
    if (s.runway === "throw") throw new Error("runway down");
    return {
      now: Date.now(), sinceMs: Date.now() - 90 * 86_400_000, horizonCapped: false, topups: [], topupsUnread: false, balances: [], balancesUnread: false,
      settings: [], pipelineRows: [], pipelineUnread: false, lastSyncMs: null, pipelineFromMs: null, studioRows: [], studioUnread: false, studioFromMs: null,
      probeRows: [], probesUnread: false, probesFromMs: null, activityUnread: s.runwayCoded, activitySecondFactor: s.runwayCoded, registry: [], activity: { all: [], d7: [], d1: [], missing: false },
    };
  },
}));

const REGISTRY = [
  {
    id: "kling-a", provider: "kling", display_name: "Lab Clip A", capabilities: ["t2v"], availability: "ga", verified_at: "2026-11-01T00:00:00Z",
    verified_by: "probe", credit_unit: "clip_lab", entitlement: null, updated_at: "2026-11-01T00:00:00Z",
    spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" } },
  },
  {
    id: "kling-b", provider: "kling", display_name: "Lab Clip B", capabilities: ["t2v"], availability: "beta", verified_at: "2026-11-01T00:00:00Z",
    verified_by: "probe", credit_unit: "clip_lab", entitlement: null, updated_at: "2026-11-01T00:00:00Z",
    spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: false } },
  },
];

function healthy() {
  s.answers = {
    "rpc:model_registry_admin": { data: REGISTRY, error: null },
    "from:model_probe_runs": { data: [{ model_id: "kling-a", ok: true, error_code: null, capability: "t2v", created_at: "2026-11-01T00:00:00Z" }], error: null },
    "from:credit_prices": { data: [{ unit: "clip_lab", credits_per_unit: 10, margin: 0.5, note: null, updated_at: "2026-11-20T00:00:00Z" }], error: null },
    "rpc:model_terms_acceptance_admin": { data: [], error: null },
    "rpc:owner_analytics_model_activity": {
      data: [{ model: "kling-a", unit: "second", jobs: 6, completed: 4, failed: 2, quota_failed: 1, last_status: "failed", last_error_code: "quota", last_at: "2026-12-01T00:00:00Z" }],
      error: null,
    },
    // The shape coerceOwnerSecurity accepts (0107): ok, and the settings with the second-factor switch.
    "rpc:owner_security_get": { data: { ok: true, settings: { admin_aal2_required: false, price_max_change_ratio: 3 } }, error: null },
    "from:credit_price_history": { data: [], error: null },
  };
}

beforeEach(() => {
  s.owner = true;
  s.model = null;
  s.calls = [];
  s.throws = new Set();
  s.runway = "ok";
  s.balances = "ok";
  s.runwayCoded = false;
  healthy();
  vi.stubEnv("NIGHTSHIFT_OWNER_RPC", "");
  vi.stubEnv("NIGHTSHIFT_MODEL_SWITCH", "");
});
afterEach(() => vi.unstubAllEnvs());

const ctx = { locale: "en" as const, t: en, fmt, setLocale: () => {}, full: true as const };
async function page(): Promise<string> {
  const Page = (await import("../app/owner/models/page")).default as () => Promise<ReactElement>;
  const el = await Page();
  return renderToStaticMarkup(<I18nContext.Provider value={ctx}>{el}</I18nContext.Provider>).replace(/&#x27;/g, "'").replace(/&quot;/g, '"');
}
/** The body of one detail section, by its data-section. */
const section = (html: string, id: string) => {
  const start = html.indexOf(`data-section="${id}"`);
  expect(start, id).toBeGreaterThan(-1);
  const next = html.indexOf('data-section="', start + 20);
  return html.slice(start, next === -1 ? undefined : next);
};
const h = en.modelsHub;

describe("the gate", () => {
  it("answers the 404 to anyone but the owner, and reads nothing first", async () => {
    s.owner = false;
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(s.calls).toEqual(["requireOwnerConsole"]);
  });

  it("asks the owner gate before any read", async () => {
    await page();
    expect(s.calls[0]).toBe("requireOwnerConsole");
  });
});

describe("the whole page", () => {
  it("lists every model, with the shared price named on each", async () => {
    s.model = "kling-a";
    const html = await page();
    expect(html).toContain("Lab Clip A");
    expect(html).toContain("Lab Clip B");
    expect(html).toContain(fmt(h.priceSec.shared, { n: 1, names: "Lab Clip B" }));
    expect(html).not.toContain('data-testid="hub-partial"');
    expect(html).not.toContain('data-unread="true"');
  });

  it("says the registry could not be read instead of drawing an empty list", async () => {
    s.answers["rpc:model_registry_admin"] = { data: null, error: { code: "500" } };
    const html = await page();
    expect(html).toContain(h.page.failed);
    expect(html).not.toContain('data-testid="models-hub"');
  });

  it("an empty registry is its own state", async () => {
    s.answers["rpc:model_registry_admin"] = { data: [], error: null };
    expect(await page()).toContain(h.page.empty);
  });
});

describe("one failed read leaves its own section saying so, and the others render", () => {
  const cases: [string, () => void, string, string][] = [
    ["probes", () => s.throws.add("from:model_probe_runs"), "verify", h.verify.unread],
    ["prices", () => (s.answers["from:credit_prices"] = { data: null, error: { code: "500" } }), "price", h.priceSec.unread],
    ["activity", () => (s.answers["rpc:owner_analytics_model_activity"] = { data: null, error: { code: "500" } }), "failures", h.failures.unread],
    ["runway", () => (s.runway = "throw"), "account", h.account.runwayUnread],
    ["balances", () => (s.balances = "failed"), "account", h.account.readingsUnread],
  ];
  it.each(cases)("%s", async (name, fail, id, words) => {
    fail();
    s.model = "kling-a";
    const html = await page();
    const mine = section(html, id);
    expect(mine).toContain('data-unread="true"');
    expect(mine).toContain(words);
    // The partial banner names what is missing, and every other section still draws.
    expect(html).toContain('data-testid="hub-partial"');
    expect(html).toContain(h.readNames[name as keyof typeof h.readNames]);
    for (const other of ["status", "price", "vendor", "account", "verify", "terms", "failures"].filter((x) => x !== id)) {
      expect(section(html, other)).not.toContain('data-unread="true"');
    }
  });

  it("an unread runway reads 'Balance not read' in the list, never 'OK'", async () => {
    s.runway = "throw";
    const html = await page();
    expect(html).toContain(h.balance.unread);
    expect(html).not.toContain(h.balance.ok);
  });

  it("recent failures show the counts, the last error code and its plain cause", async () => {
    s.model = "kling-a";
    const f = section(await page(), "failures");
    expect(f).toContain(">quota<");
    expect(f).toContain(h.failures.cause.quota);
  });
});

describe("the price edit", () => {
  it("is off, with the reason and the way to Credits, while NIGHTSHIFT_OWNER_RPC is off", async () => {
    s.model = "kling-a";
    const p = section(await page(), "price");
    expect(p).toContain('data-price-edit="flag_off"');
    // The owner's page names the switch (lib/server/config-hints.ts); the shared dictionary's plain sentence does not.
    const hint = configHints("en")!.modelsHub.editOff;
    expect(hint).toContain("NIGHTSHIFT_OWNER_RPC");
    expect(h.priceSec.editOff).not.toContain("NIGHTSHIFT_OWNER_RPC");
    expect(p).toContain(hint);
    expect(p).toContain('href="/credits#credit-prices"');
    // No editor at all: nothing to save, nothing to delete.
    expect(p).not.toContain(en.credits.savePrice);
    expect(p).not.toContain(en.credits.removePrice);
    expect(s.calls).not.toContain("rpc:owner_security_get");
    expect(s.calls).not.toContain("from:credit_price_history");
  });

  it("is the owner-RPC editor (its reason field) and the history while the switch is on", async () => {
    vi.stubEnv("NIGHTSHIFT_OWNER_RPC", "on");
    s.model = "kling-a";
    const p = section(await page(), "price");
    expect(p).toContain('data-price-edit="on"');
    expect(p).toContain(en.ownerRpc.prices.reasonLabel);
    expect(p).toContain(en.ownerRpc.prices.historyTitle);
  });

  it("with the switch on but the price list unread, offers no editor and does not blame the switch", async () => {
    vi.stubEnv("NIGHTSHIFT_OWNER_RPC", "on");
    s.answers["from:credit_prices"] = { data: null, error: { code: "500" } };
    s.model = "kling-a";
    const p = section(await page(), "price");
    expect(p).toContain(h.priceSec.unread);
    expect(p).not.toContain(configHints("en")!.modelsHub.editOff);
    expect(p).not.toContain(en.credits.savePrice);
  });

  it("stays read-only when migration 0107 is missing", async () => {
    vi.stubEnv("NIGHTSHIFT_OWNER_RPC", "on");
    s.answers["rpc:owner_security_get"] = { data: null, error: { code: "PGRST202" } };
    s.model = "kling-a";
    const p = section(await page(), "price");
    expect(p).toContain(h.priceSec.editUnsupported);
    expect(p).not.toContain(en.credits.savePrice);
  });
});

describe("the owner switch", () => {
  it("is not read while NIGHTSHIFT_MODEL_SWITCH is off, and says why", async () => {
    s.model = "kling-a";
    const html = await page();
    // The owner's page names the variable (lib/server/config-hints.ts); the shared dictionary's plain sentence does not.
    const hint = configHints("en")!.modelsHub.switchOff;
    expect(hint).toContain("NIGHTSHIFT_MODEL_SWITCH");
    expect(h.status.switchOff).not.toContain("NIGHTSHIFT_MODEL_SWITCH");
    expect(section(html, "status")).toContain(hint);
    expect(s.calls).not.toContain("rpc:owner_model_switches");
  });
});

// The visual-QA fake's "pricefail" mode, through the real loader: the price list answers 500. A model that passes every other
// check used to read "On sale" in the row, the detail head and the Status section, because the catalog's verdict says
// "unpriced" only from a list it read.
describe("the price list fails (pricefail)", () => {
  it("the sale state reads unknown in the list row, the detail head and Status, and never 'On sale'", async () => {
    s.answers["from:credit_prices"] = { data: null, error: { code: "500" } };
    s.model = "kling-a";
    const html = await page();
    const row = html.slice(html.indexOf('data-model="kling-a"'), html.indexOf("</a>", html.indexOf('data-model="kling-a"')));
    expect(row).toContain(h.state.price_unknown);
    const head = html.slice(html.indexOf('class="mh-model-head"'), html.indexOf("</header>", html.indexOf('class="mh-model-head"')));
    expect(head).toContain(h.state.price_unknown);
    const status = section(html, "status");
    expect(status).toContain(h.state.price_unknown);
    expect(status).toContain(h.status.reason.price_unread);
    // "On sale" is left only as the filter's own option.
    expect(html.replace(/<option[^>]*>[^<]*<\/option>/g, "")).not.toContain(`>${h.state.available}<`);
    // The to-do says the price is unknown; it neither claims "no customer price" nor drops the question.
    expect(html).toContain(h.attention.price_unknown);
    expect(html).not.toContain(h.attention.unpriced);
    // The status filter offers the unknown as its own choice, apart from "On sale".
    expect(html).toContain(`<option value="price_unknown">${h.stateOption.price_unknown}</option>`);
  });
});

// Pixel H2: the balance form (CostForms) draws with owner-analytics.css's classes; Next loads a route's CSS only from what
// the route imports, so opened directly the form was unstyled. The providers page imports the same sheet for the same form.
describe("the page's stylesheets", () => {
  it("imports owner-analytics.css, which styles the balance form's oa-picker, oa-slider and oa-chip", () => {
    const src = readFileSync(path.join(__dirname, "..", "app", "owner", "models", "page.tsx"), "utf8");
    expect(src).toMatch(/^import "@\/app\/\(app\)\/\[channel\]\/owner-analytics\/owner-analytics\.css";$/m);
    const form = readFileSync(path.join(__dirname, "..", "components", "owner-analytics", "CostForms.tsx"), "utf8");
    const sheet = readFileSync(path.join(__dirname, "..", "app", "(app)", "[channel]", "owner-analytics", "owner-analytics.css"), "utf8");
    for (const cls of ["oa-picker", "oa-slider", "oa-chip"]) {
      expect(form, cls).toContain(cls);
      expect(sheet, cls).toContain(`.${cls}`);
    }
  });
});

describe("the Models hub when the database asks for the second factor (0286)", () => {
  it("says so above the page, names the sections, and offers the code and a sign-out; never a zero balance or no jobs", async () => {
    s.balances = "second_factor";
    s.runwayCoded = true;
    s.answers["rpc:owner_analytics_model_activity"] = { data: null, error: { code: "NS401", message: "mfa_required" } };
    const html = await page();
    const banner = html.slice(html.indexOf('data-testid="hub-second-factor"'));
    expect(html).toContain('data-testid="hub-second-factor"');
    expect(banner).toContain(en.ownerAnalytics.needsSecondFactor);
    for (const k of ["balances", "runway", "activity"] as const) expect(banner).toContain(en.modelsHub.readNames[k]);
    expect(banner).toContain(`href="/login/verify?next=${encodeURIComponent("/owner/models")}"`);
    expect(banner).toContain(en.ownerAnalytics.verifySecondFactor);
    expect(banner).toMatch(new RegExp(`<button[^>]*>${en.common.signOut}</button>`));
    // A refusal is not a fault: the "could not be read" banner is for reads that failed.
    expect(html).not.toContain('data-testid="hub-partial"');
    // The figure the refusal hid is not drawn.
    expect(html).not.toContain(">120<");
  });

  it("an ordinary failed balance read is still 'could not be read', not 'enter your code'", async () => {
    s.balances = "failed";
    const html = await page();
    expect(html).toContain('data-testid="hub-partial"');
    expect(html).not.toContain('data-testid="hub-second-factor"');
  });
});
