/**
 * Credits page under Paddle's SANDBOX, in all three languages: a workspace on
 * PADDLE_TEST_ORG_IDS is offered the checkout, any other workspace is told why
 * nothing is on sale (never a silent empty page, never the generic "not
 * configured" text that would send the owner hunting for a missing key), and
 * production offers everyone the checkout with no sandbox notice at all.
 * The org id here is a real uuid (the shared credits-page fixture uses
 * "org-1", which can never be allow-listed, so it cannot show the positive case).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { EMPTY, esc, supabaseStub } from "./helpers/supabaseStub";
import { configHints } from "../lib/server/config-hints";

vi.mock("server-only", () => ({}));

const ORG = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const DICTS = { en, ru, uz } as const;
type Locale = keyof typeof DICTS;
const adminNotice = (l: Locale) => configHints(l)?.credits.testOnlyPaddle ?? DICTS[l].credits.buy.testOnlyPaddle;

const state = vi.hoisted(() => ({ client: null as unknown, locale: "en" as "en" | "ru" | "uz" }));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "x" }));
vi.mock("@/lib/i18n/server", async () => {
  const d = { en: (await import("../lib/i18n/en")).en, ru: (await import("../lib/i18n/ru")).ru, uz: (await import("../lib/i18n/uz")).uz };
  return { getDictionary: async () => ({ locale: state.locale, t: d[state.locale] }), getLocale: async () => state.locale };
});
vi.mock("@/lib/i18n/context", async () => {
  const d = { en: (await import("../lib/i18n/en")).en, ru: (await import("../lib/i18n/ru")).ru, uz: (await import("../lib/i18n/uz")).uz };
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: d[state.locale], locale: state.locale, fmt, setLocale: () => {} }) };
});
vi.mock("@/lib/i18n/public-context", async () => {
  const d = { en: (await import("../lib/i18n/en")).en, ru: (await import("../lib/i18n/ru")).ru, uz: (await import("../lib/i18n/uz")).uz };
  const { fmt } = await import("../lib/i18n");
  return { usePublicI18n: () => ({ t: d[state.locale], locale: state.locale, fmt, setLocale: () => {} }) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), usePathname: () => "/x/credits" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }), headers: async () => new Headers() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => state.client,
  getUser: async () => ({ id: "u1", email: "me@example.com" }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => null }));
vi.mock("@/lib/orgs-server", () => ({
  getOrgContext: async () => ({
    supported: true,
    orgs: [],
    current: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "Org", is_default: false, role: "owner" },
  }),
}));

const TABLES: Record<string, unknown> = {
  credit_accounts: { balance: 75, reserved: 5 },
  billing_summary: {
    exempt: false,
    plan: { id: "free", name: "Free", monthly_credits: 0, is_default: true },
    subscription: null,
    credits: { subscription: 0, pack: 20, other: 0, held: 5 },
    next_expiry: null,
    run_slots: null,
  },
  is_platform_admin: false,
  sellable_models: [],
  plans: [
    { id: "free", name: "Free", sort_order: 0, monthly_credits: 0, is_default: true, is_public: true },
    { id: "pro", name: "Pro", sort_order: 2, monthly_credits: 4000, is_default: false, is_public: true },
  ],
  entitlement_keys: [],
  plan_entitlements: [],
  credit_lot_policies: [{ source: "pack", valid_months: 12 }],
  credit_lots: [],
  credit_transactions: [],
};

const render = async (platformAdmin = false) => {
  const tables: Record<string, unknown> = { ...TABLES, is_platform_admin: platformAdmin };
  state.client = supabaseStub((name) => (name in tables ? { data: tables[name], error: null } : EMPTY));
  const page = (await import("../app/(app)/[channel]/credits/page")).default;
  return renderToStaticMarkup((await page()) as ReactElement);
};
const sandbox = (list: string) => {
  vi.stubEnv("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN", "test_abcdefghijkl");
  vi.stubEnv("NEXT_PUBLIC_PADDLE_ENV", "sandbox");
  vi.stubEnv("PADDLE_TEST_ORG_IDS", list);
};

beforeEach(() => {
  vi.stubEnv("PAYMENTS_PROVIDER", "");
  vi.stubEnv("NEXT_PUBLIC_PADDLE_PLAN_PRO", "pri_abcdefghij12");
  vi.stubEnv("NEXT_PUBLIC_PADDLE_PRICE_STARTER", "pri_starter00001");
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each(["en", "ru", "uz"] as Locale[])("credits page, Paddle gating, %s", (locale) => {
  const t = DICTS[locale];
  beforeEach(() => {
    state.locale = locale;
  });

  it("sandbox, workspace not listed: no buy or subscribe button; the customer is shown no env-var name", async () => {
    sandbox(OTHER);
    const html = await render();
    expect(html).not.toContain(`>${esc(t.creditsPage.buy)}<`);
    expect(html).not.toContain(`>${esc(t.plans.subscribe)}<`);
    expect(html).not.toContain("PADDLE_TEST_ORG_IDS");
    // Still a page: the balance is there.
    expect(html).toMatch(/data-balance-available[^>]*>(<[^>]+>)*70</);
  });

  it("sandbox, workspace not listed, platform admin: told it is sandbox-only, in this language, not the misleading 'not configured'", async () => {
    sandbox(OTHER);
    const html = await render(true);
    expect(html).toContain(esc(adminNotice(locale)));
    expect(html).not.toContain(esc(t.credits.buy.notConfigured));
    for (const other of Object.keys(DICTS) as Locale[]) {
      if (other !== locale) expect(html).not.toContain(esc(adminNotice(other)));
    }
  });

  it("sandbox, workspace listed with odd spacing, case, duplicates and a trailing comma: the checkout is offered, no sandbox notice", async () => {
    sandbox(`  ${OTHER} ,\t${ORG.toUpperCase()},, ${ORG},\n`);
    const html = await render(true);
    expect(html).toContain(`>${esc(t.creditsPage.buy)}<`);
    expect(html).not.toContain(esc(t.credits.buy.testOnlyPaddle));
  });

  it("production: every workspace is offered the checkout, list or no list, and no sandbox notice", async () => {
    vi.stubEnv("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN", "live_abcdefghijkl");
    vi.stubEnv("NEXT_PUBLIC_PADDLE_ENV", "production");
    vi.stubEnv("PADDLE_TEST_ORG_IDS", "");
    const html = await render(true);
    expect(html).toContain(`>${esc(t.creditsPage.buy)}<`);
    expect(html).not.toContain(esc(t.credits.buy.testOnlyPaddle));
  });

  it("sandbox, workspace not listed, customer: a neutral notice in this language instead of a dead end", async () => {
    sandbox(OTHER);
    const html = await render();
    expect(html).toContain(esc(t.credits.buy.testEnvironment));
    expect(html).not.toContain(esc(t.credits.buy.testOnlyPaddle));
  });

  it("the neutral notice is not shown to a listed workspace, in production, or twice to a platform admin", async () => {
    sandbox(ORG);
    expect(await render()).not.toContain(esc(t.credits.buy.testEnvironment));
    vi.resetModules();
    sandbox(OTHER);
    expect(await render(true)).not.toContain(esc(t.credits.buy.testEnvironment));
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_PADDLE_CLIENT_TOKEN", "live_abcdefghijkl");
    vi.stubEnv("NEXT_PUBLIC_PADDLE_ENV", "production");
    expect(await render()).not.toContain(esc(t.credits.buy.testEnvironment));
  });

  it("Dodo test mode, workspace not in DODO_TEST_ORG_IDS, customer: the same neutral notice (no dead end there either)", async () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "dodo");
    vi.stubEnv("DODO_PAYMENTS_API_KEY", "dodo_test_" + "k".repeat(32));
    vi.stubEnv("DODO_PRODUCT_STARTER", "pdt_0NVbdIG3JNg9Yc8ey5JHW");
    vi.stubEnv("DODO_METADATA_SECRET", "cc-metadata-secret-0123456789abcdef-xyz");
    vi.stubEnv("DODO_TEST_ORG_IDS", OTHER);
    const html = await render();
    expect(html).toContain(esc(t.credits.buy.testEnvironment));
    expect(html).not.toContain("DODO_TEST_ORG_IDS");
  });

  it("sandbox with a malformed list entry for this very workspace (a typo) sells nothing: fail closed", async () => {
    sandbox(ORG.slice(0, -1) + "g");
    const html = await render(true);
    expect(html).not.toContain(`>${esc(t.creditsPage.buy)}<`);
    expect(html).toContain(esc(adminNotice(locale)));
  });
});

describe("testEnvironment copy (what a customer sees)", () => {
  it("exists in all three languages, is distinct, and names no variable, list or document", () => {
    const copies = [en, ru, uz].map((d) => d.credits.buy.testEnvironment);
    for (const c of copies) {
      expect(c.length).toBeGreaterThan(0);
      expect(c).not.toMatch(/PADDLE|DODO|_IDS|docs\//);
    }
    expect(new Set(copies).size).toBe(3);
  });
});

describe("testOnlyPaddle copy", () => {
  it("the dictionary's sentence exists and is distinct in all three languages, and names no configuration (vendor sweep 4)", () => {
    const copies = [en, ru, uz].map((d) => d.credits.buy.testOnlyPaddle);
    for (const c of copies) {
      expect(c.length).toBeGreaterThan(0);
      expect(c).not.toMatch(/PADDLE_|DODO_|_IDS|docs\//);
    }
    expect(new Set(copies).size).toBe(3);
  });

  it("the operator's sentence names the variable and the setup guide, where the language has operator sentences", () => {
    for (const l of ["en", "ru"] as Locale[]) {
      const c = configHints(l)?.credits.testOnlyPaddle ?? "";
      expect(c).toContain("PADDLE_TEST_ORG_IDS");
      expect(c).toContain("docs/PADDLE_SETUP.md");
    }
  });
});
