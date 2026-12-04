/**
 * Migration 0286 (Breach B882-5): with 0107's second-factor gate on, owner_analytics_money / _people / _activity / _jobs refuse a
 * password-only or stale owner session with NS401 'mfa_required'.
 *
 * What would break: a hub page that turns that refusal into "the database did not answer" (a retry that can never succeed), into
 * "not available" (the owner told they are not the owner), into an empty chart, or into a crash; or a verify link that loses the
 * page and the period the owner was on. Synthetic answers only: the database is the mocked client below.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";

const s = vi.hoisted(() => ({
  path: "/owner/revenue/tools/owner-analytics/revenue",
  search: "?period=30d",
  refusal: { code: "NS401", message: "mfa_required" } as { code: string; message: string },
  calls: [] as string[],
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
  // The owner check passes (the caller IS the owner); every analytics read is refused the way 0286 refuses it.
  const rpc = (name: string) => {
    s.calls.push(name);
    const answer = name === "owner_analytics_is_owner" ? { data: true, error: null } : { data: null, error: s.refusal };
    return Object.assign(Promise.resolve(answer), { range: async () => answer });
  };
  return {
    getUser: async () => ({ id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test" }),
    createClient: async () => ({
      rpc,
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
];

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
  return renderToStaticMarkup(await resolveAsync(await Page({ searchParams: Promise.resolve({ period: "30d" }) })));
}

const d = en.ownerAnalytics;
const html = (text: string) => renderToStaticMarkup(<>{text}</>);

describe("owner analytics with the second-factor gate refusing the session (0286)", () => {
  beforeEach(() => {
    s.path = "/owner/revenue/tools/owner-analytics/revenue";
    s.search = "?period=30d";
    s.refusal = { code: "NS401", message: "mfa_required" };
    s.calls = [];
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
    expect(s.calls.some((n) => /owner_analytics_(money|people|activity|jobs)$/.test(n))).toBe(true);
  });

  it("keeps the channel URL when the hub is opened there", async () => {
    s.path = "/all-channels/owner-analytics/usage";
    s.search = "";
    const out = await render(PAGES[3][1]);
    expect(out).toContain(`href="/login/verify?next=${encodeURIComponent("/all-channels/owner-analytics/usage")}"`);
  });

  it("still says 'not available', not 'enter your code', when the database refuses the caller as a non-owner", async () => {
    s.refusal = { code: "42501", message: "not available" };
    const out = await render(PAGES[1][1]);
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
