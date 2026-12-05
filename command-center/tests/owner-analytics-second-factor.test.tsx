/**
 * Migration 0286 (Breach B882-5, Lens M1): with 0107's second-factor gate on, every owner analytics read (0182's money, people,
 * activity, jobs, internal list and export log; 0184's provider spend, balances, cost entries and model activity; 0185's rates)
 * refuses a password-only or stale owner session with NS401 'mfa_required'.
 *
 * What would break: a hub page that turns that refusal into "the database did not answer" (a retry that can never succeed), into
 * "not available" (the owner told they are not the owner), into an empty chart, a zero balance or a thinner report, or into a
 * crash; a page that refuses only when the headline read does, and draws the rest around a side read's refusal; a verify link
 * that loses the page and the period; or a card with no way out but a verify page that sends a stale aal2 session back. Synthetic answers only: the database is the mocked client below.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { fmt } from "../lib/i18n";
import { I18nContext } from "../lib/i18n/public-context";

const s = vi.hoisted(() => ({
  path: "/owner/revenue/tools/owner-analytics/revenue",
  search: "?period=30d",
  refusal: { code: "NS401", message: "mfa_required" } as { code: string; message: string },
  calls: [] as string[],
  /** Which reads the database refuses; null = every one but the owner check. */
  refused: null as RegExp | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-nightshift-path": s.path, "x-nightshift-search": s.search }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
  redirect: () => { throw new Error("NEXT_REDIRECT"); },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => s.path,
  useSearchParams: () => new URLSearchParams(s.search),
}));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<Record<string, unknown>>()), isSupabaseConfigured: true }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/channels-path-server", () => ({
  getChannelPath: async () => (section: string) => `/owner/revenue/tools/${section.replace(/^\//, "")}`,
  getChannelSlug: async () => "all-channels",
}));
vi.mock("@/lib/supabase/server", () => {
  // The owner check passes (the caller IS the owner); the reads named by s.refused (all, by default) are refused the way 0286
  // refuses them, and every other read answers with no rows.
  const rpc = (name: string) => {
    s.calls.push(name);
    const refused = name !== "owner_analytics_is_owner" && (s.refused === null || s.refused.test(name));
    const answer = name === "owner_analytics_is_owner" ? { data: true, error: null } : refused ? { data: null, error: s.refusal } : { data: [], error: null };
    return Object.assign(Promise.resolve(answer), { range: async () => answer });
  };
  /** A table read (the runway's own reads): every chain method returns itself; awaiting it answers no rows. */
  const from = () => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "eq", "gte", "range"]) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok);
    return b;
  };
  return {
    getUser: async () => ({ id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test" }),
    createClient: async () => ({
      rpc,
      from,
      auth: { mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1" }, error: null }) } },
    }),
  };
});

type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement>;
const PAGES: Array<[string, () => Promise<{ default: Page }>]> = [
  ["overview", () => import("@/app/(app)/[channel]/owner-analytics/page") as unknown as Promise<{ default: Page }>],
  ["revenue", () => import("@/app/(app)/[channel]/owner-analytics/revenue/page") as unknown as Promise<{ default: Page }>],
  ["users", () => import("@/app/(app)/[channel]/owner-analytics/users/page") as unknown as Promise<{ default: Page }>],
  ["usage", () => import("@/app/(app)/[channel]/owner-analytics/usage/page") as unknown as Promise<{ default: Page }>],
  ["costs", () => import("@/app/(app)/[channel]/owner-analytics/costs/page") as unknown as Promise<{ default: Page }>],
  ["forecast", () => import("@/app/(app)/[channel]/owner-analytics/forecast/page") as unknown as Promise<{ default: Page }>],
  ["tax", () => import("@/app/(app)/[channel]/owner-analytics/tax/page") as unknown as Promise<{ default: Page }>],
  ["runway", () => import("@/app/(app)/[channel]/owner-analytics/runway/page") as unknown as Promise<{ default: Page }>],
];
const page = (name: string) => PAGES.find(([n]) => n === name)![1];

/** The page answers with <HubState/>, itself an async server component: resolve those, then render what is left. */
async function resolveAsync(el: ReactElement): Promise<ReactElement> {
  let cur = el;
  while (typeof cur?.type === "function" && (cur.type as { constructor?: { name?: string } }).constructor?.name === "AsyncFunction") {
    cur = await (cur.type as (p: unknown) => Promise<ReactElement>)(cur.props);
  }
  return cur;
}

async function render(load: () => Promise<{ default: Page }>): Promise<string> {
  const { default: Page } = await load();
  const el = await resolveAsync(await Page({ searchParams: Promise.resolve({ period: "30d" }) }));
  // The card's sign-out is the app's client button: it needs the app's dictionary, as under the (app) and owner layouts.
  return renderToStaticMarkup(<I18nContext.Provider value={{ locale: "en", t: en, fmt, setLocale: () => {}, full: true }}>{el}</I18nContext.Provider>);
}

const d = en.ownerAnalytics;
const html = (text: string) => renderToStaticMarkup(<>{text}</>);

describe("owner analytics with the second-factor gate refusing the session (0286)", () => {
  beforeEach(() => {
    s.path = "/owner/revenue/tools/owner-analytics/revenue";
    s.search = "?period=30d";
    s.refusal = { code: "NS401", message: "mfa_required" };
    s.calls = [];
    s.refused = null;
  });

  it.each(PAGES)("the %s page asks for the code, links back to itself, and draws no figure", async (_name, load) => {
    const out = await render(load);
    expect(out).toContain(html(d.needsSecondFactor));
    expect(out).toContain(`href="/login/verify?next=${encodeURIComponent("/owner/revenue/tools/owner-analytics/revenue?period=30d").replace(/&/g, "&amp;")}"`);
    expect(out).toContain(html(d.verifySecondFactor));
    expect(out).not.toContain(html(d.readFailed));
    expect(out).not.toContain(html(d.forbidden));
    expect(out).toContain('role="alert"');
    // No chart and no table: nothing was measured.
    expect(out).not.toMatch(/<svg|<table/);
    expect(s.calls.some((n) => /^owner_analytics_(?!is_owner)/.test(n))).toBe(true);
    // A way out that does not depend on /login/verify: the app's own sign-out, beside the link.
    expect(out).toMatch(new RegExp(`<button[^>]*>${en.common.signOut}</button>`));
  });

  // The headline read answers; only a side read is refused. The gate refuses the session, so the page must too: a balance, a
  // cost entry, a rate or the internal list missing for this reason is never drawn as empty or "could not be read".
  it.each([
    ["costs", /owner_analytics_balances$/],
    ["costs", /owner_analytics_costs$/],
    ["costs", /owner_analytics_provider_spend$/],
    ["forecast", /owner_analytics_costs$/],
    ["forecast", /owner_analytics_provider_spend$/],
    ["tax", /owner_analytics_fx_rates$/],
    ["overview", /owner_analytics_internal_list$/],
    ["runway", /owner_analytics_model_activity$/],
  ] as const)("the %s page refuses as a whole when only %s asks for the code", async (name, only) => {
    s.refused = only;
    const out = await render(page(name));
    expect(out).toContain(html(d.needsSecondFactor));
    expect(out).not.toContain(html(d.readFailed));
    expect(out).not.toMatch(/<svg|<table/);
    expect(s.calls.some((n) => only.test(n))).toBe(true);
  });

  it("keeps the channel URL when the hub is opened there", async () => {
    s.path = "/all-channels/owner-analytics/usage";
    s.search = "";
    const out = await render(page("usage"));
    expect(out).toContain(`href="/login/verify?next=${encodeURIComponent("/all-channels/owner-analytics/usage")}"`);
  });

  it("still says 'not available', not 'enter your code', when the database refuses the caller as a non-owner", async () => {
    s.refusal = { code: "42501", message: "not available" };
    const out = await render(page("revenue"));
    expect(out).toContain(html(d.forbidden));
    expect(out).not.toContain(html(d.needsSecondFactor));
    expect(out).not.toContain("/login/verify");
  });

  it("says the refusal in every language", () => {
    for (const t of [ru, uz]) {
      expect(t.ownerAnalytics.needsSecondFactor.length).toBeGreaterThan(20);
      expect(t.ownerAnalytics.needsSecondFactor).not.toBe(d.needsSecondFactor);
      expect(t.ownerAnalytics.verifySecondFactor).not.toBe(d.verifySecondFactor);
    }
  });
});

describe("the export and the Owner Console card with a read refused for the code (0286)", () => {
  beforeEach(() => {
    s.refusal = { code: "NS401", message: "mfa_required" };
    s.calls = [];
    s.refused = null;
  });

  it("a full report refuses for the second factor rather than leaving the refused part out", async () => {
    // Only 0184's cost entries refuse: the headline part reads, costs.monthly does not. Before, that part was listed as
    // "missing" and the owner got a thinner report with no word of why.
    s.refused = /owner_analytics_costs$/;
    const { buildReport } = await import("@/lib/server/owner-analytics-export");
    const { parseSelection } = await import("@/lib/owner-analytics/period");
    const r = await buildReport(parseSelection({ period: "30d" }, new Date("2026-12-04T12:00:00Z")), en, false);
    expect(r).toEqual({ ok: false, reason: "second_factor" });
  });

  it("today's revenue card reads unknown for the second factor, not an error to retry", async () => {
    const { revenueTodayCard } = await import("@/lib/owner-console/ai-kpis");
    const card = revenueTodayCard({ ok: false, reason: "second_factor" }, Date.parse("2026-12-04T12:00:00Z"));
    expect(card.state).toBe("unknown");
    expect(card.state === "unknown" && card.why).toMatch(/second factor/);
  });
});
