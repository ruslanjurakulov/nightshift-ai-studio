import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { LOCALE_HEADER } from "@/lib/i18n/locale-path";
import { CHANNEL_HEADER, PATH_HEADER, SEARCH_HEADER } from "@/lib/channels";
import { CSP_HEADER } from "@/lib/security/csp";

// Breach, PR #910 (S7 language URLs, docs/studio/S7_LOCALE_URLS.md §4): attacks on the language prefix in the auth gate.
// Every case here was tried and held; each test names what would break if it stopped holding. Supabase is faked as in
// tests/middleware-locale.test.ts. The 307/308 cache headers and the repeated-slash case were also measured on
// `next build && next start` (placeholder env, localhost only).

const auth = vi.hoisted(() => ({ user: null as { id: string } | null, mfa: false }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: auth.user } }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: { currentLevel: "aal1", nextLevel: auth.mfa ? "aal2" : "aal1" },
        }),
        listFactors: async () => ({ data: { totp: [], all: [] } }),
      },
    },
    rpc: async () => ({ data: false, error: null }),
  }),
}));
vi.mock("@/lib/config", () => ({
  SUPABASE_URL: "https://project.supabase.test",
  SUPABASE_ANON_KEY: "anon",
  isSupabaseConfigured: true,
}));
const { middleware } = await import("@/middleware");

const ORIGIN = "https://nightshift.test";
const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };

async function get(path: string, headers: Record<string, string> = {}): Promise<NextResponse> {
  return middleware(new NextRequest(new URL(path, ORIGIN), { headers }));
}
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name.toLowerCase()}`);
const rewrite = (res: Response) => {
  const r = res.headers.get("x-middleware-rewrite");
  return r === null ? null : new URL(r).pathname;
};
/** A redirect may only ever land on this origin. */
function expectSameOrigin(res: Response) {
  const l = res.headers.get("location");
  if (l !== null) expect(new URL(l, ORIGIN).origin).toBe(ORIGIN);
}

const env = { ...process.env };
beforeEach(() => {
  auth.user = null;
  auth.mfa = false;
  process.env.CSP_MODE = "enforce";
  delete process.env.DEV_CLI_PAGE;
  delete process.env.ATELIER_CONCEPTS;
});
afterEach(() => {
  process.env = { ...env };
});

describe("open redirect through the language prefix", () => {
  it.each([
    "/ru//evil.com",
    "/en//evil.com",
    "/uz//evil.com/pricing",
    "/en/%2F%2Fevil.com",
    "/en/%5C%5Cevil.com",
    "/en/..%2f",
    "/en/..%2f..%2fevil.com",
  ])("%s never redirects off-site (the page under the prefix is not a localized one: the 404)", async (path) => {
    const res = await get(path, NAV);
    expectSameOrigin(res);
    expect(res.status).toBe(404);
    expect(rewrite(res)).toBe("/_not-found");
  });

  it("a `next` on an /en 308 rides along as a query, never as the target", async () => {
    const res = await get("/en/pricing?next=//evil.com", NAV);
    expect(res.status).toBe(308);
    expectSameOrigin(res);
    expect(new URL(res.headers.get("location") ?? "", ORIGIN).pathname).toBe("/pricing");
  });

  it("a `next` on the cookie/Accept-Language 307 stays a query on our own page", async () => {
    const res = await get("/pricing?next=https://evil.com", { ...NAV, cookie: "chronos_locale=ru" });
    expect(res.status).toBe(307);
    expectSameOrigin(res);
    expect(new URL(res.headers.get("location") ?? "", ORIGIN).pathname).toBe("/ru/pricing");
  });

  it("an all-slash path (`///`, which normalizes to the localized `/`) is never answered with a protocol-relative Location", async () => {
    // localeHref() returns any href starting with `//` unchanged, so `///` with a ru cookie builds the Location `///`.
    // On `next start` Next answers repeated slashes with its own 308 to `/` before middleware runs (measured), so this
    // never reaches a browser; here it must at least not come back as an off-site redirect.
    let res: Response | null = null;
    try {
      res = await get("///", { ...NAV, cookie: "chronos_locale=ru" });
    } catch {
      res = null; // new URL("///", origin) throws: a 500, not a redirect.
    }
    if (res) expectSameOrigin(res);
  });
});

describe("middleware-owned headers on the language branches", () => {
  const SPOOF = {
    [LOCALE_HEADER]: "uz",
    [CHANNEL_HEADER]: "victim-channel",
    [PATH_HEADER]: "/victim-channel/videos",
    [SEARCH_HEADER]: "?x=1",
  };

  it.each([
    ["the rewrite (/ru/pricing)", "/ru/pricing", "ru"],
    ["the unprefixed serve (/pricing)", "/pricing", "en"],
    ["the prefixed 404 (/ru/chronos/videos)", "/ru/chronos/videos", "ru"],
    ["the /en 404 (/en/owner)", "/en/owner", "en"],
  ])("a client-sent locale, channel, path or search header does not survive %s", async (_label, path, locale) => {
    const res = await get(path, { ...NAV, ...SPOOF });
    expect(forwarded(res, LOCALE_HEADER)).toBe(locale);
    expect(forwarded(res, CHANNEL_HEADER)).toBeNull();
    expect(forwarded(res, PATH_HEADER)).toBeNull();
    expect(forwarded(res, SEARCH_HEADER)).toBeNull();
  });

  it("a client-sent locale header does not reach an early return (public API, review link)", async () => {
    for (const path of ["/api/v1/videos", "/r/sometoken"]) {
      const res = await get(path, { [LOCALE_HEADER]: "uz" });
      // An early return forwards the stripped request: the override list must not carry the client's value through.
      expect(forwarded(res, LOCALE_HEADER)).toBeNull();
    }
  });

  it("a hostile chronos_locale or Accept-Language is never echoed into Location or Set-Cookie", async () => {
    const junk = `ru;Path=/;Domain=evil.com${"a".repeat(8000)}`;
    for (const headers of [
      { ...NAV, cookie: `chronos_locale=${junk}` },
      { ...NAV, "accept-language": `ru-RU;q=0.9, ${"x".repeat(4000)}` },
      { ...NAV, cookie: "chronos_locale=RU", "accept-language": "uz" },
    ]) {
      const res = await get("/pricing", headers);
      const location = res.headers.get("location") ?? "";
      const cookies = (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie().join("\n");
      expect(location).not.toMatch(/evil|aaaa|xxxx/);
      expect(cookies).not.toMatch(/evil|aaaa|xxxx/);
      expectSameOrigin(res);
    }
  });

  it("the CSP nonce is on the rewritten request and on the response, and they agree", async () => {
    const res = await get("/uz/terms", NAV);
    const policy = forwarded(res, CSP_HEADER);
    expect(policy).toMatch(/'nonce-[^']+'/);
    expect(res.headers.get(CSP_HEADER)).toBe(policy);
  });
});

describe("no redirect loop, and the language 307s are never shared", () => {
  it("cookie ru: /pricing -> /ru/pricing, which is served, not redirected again", async () => {
    const first = await get("/pricing", { ...NAV, cookie: "chronos_locale=ru" });
    expect(first.status).toBe(307);
    const second = await get(new URL(first.headers.get("location") ?? "", ORIGIN).pathname, {
      ...NAV,
      cookie: "chronos_locale=ru",
    });
    expect(second.headers.get("location")).toBeNull();
    expect(rewrite(second)).toBe("/pricing");
  });

  it("every personal 307 is private, no-store and varies on Cookie and Accept-Language", async () => {
    for (const headers of [{ ...NAV, cookie: "chronos_locale=uz" }, { ...NAV, "accept-language": "ru" }]) {
      const res = await get("/", headers);
      expect(res.status).toBe(307);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("vary")).toMatch(/Cookie/);
      expect(res.headers.get("vary")).toMatch(/Accept-Language/);
    }
  });

  // Changed with the soft-navigation fix: a router fetch keeps the root layout, so it is answered in the cookie's
  // language (never redirected, never rewritten, no cookie written). Only a real cookie value counts; no cookie is English.
  it("a router fetch (prefetch, RSC) of an unprefixed page is never redirected and follows the cookie, not a header", async () => {
    const res = await get("/pricing", { RSC: "1", "Next-Router-Prefetch": "1", cookie: "chronos_locale=ru" });
    expect(res.headers.get("location")).toBeNull();
    expect(forwarded(res, LOCALE_HEADER)).toBe("ru");
    const junk = await get("/pricing", { RSC: "1", cookie: "chronos_locale=RU-ru", "x-nightshift-locale": "uz" });
    expect(forwarded(junk, LOCALE_HEADER)).toBe("en");
    const none = await get("/pricing", { RSC: "1", "accept-language": "ru", "x-nightshift-locale": "ru" });
    expect(forwarded(none, LOCALE_HEADER)).toBe("en");
  });
});

describe("the auth gate through a prefix", () => {
  it.each([
    "/ru/chronos/videos",
    "/ru/all-channels/analytics",
    "/ru/owner",
    "/ru/welcome",
    "/ru/r/sometoken",
    "/uz/atelier",
    "/ru/docs/cli",
    "/ru/login/verify",
    "/ru/ru/pricing",
    "/ru/en",
    "/ru/pricing.rsc",
    "/ru/pricing/anything",
  ])("signed out, %s is the public 404 and never reaches an app page", async (path) => {
    const res = await get(path, NAV);
    expect(res.status).toBe(404);
    expect(rewrite(res)).toBe("/_not-found");
    expect(forwarded(res, CHANNEL_HEADER)).toBeNull();
  });

  it("/ru/api/x as a call is the 404, never the API route", async () => {
    const res = await get("/ru/api/x");
    expect(res.status).toBe(404);
    expect(rewrite(res)).toBe("/_not-found");
  });

  it("/RU/pricing is not a language URL: the gate decides (sign-in), nothing is served", async () => {
    const res = await get("/RU/pricing", NAV);
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(forwarded(res, LOCALE_HEADER)).toBeNull();
    expect(new URL(res.headers.get("location") ?? "", ORIGIN).pathname).toBe("/login");
  });

  it("signed in with a second factor owed, /ru/studio and /ru go back through the gate rather than being served", async () => {
    auth.user = { id: "u1" };
    auth.mfa = true;
    for (const [path, target] of [
      ["/ru/studio", "/studio"],
      ["/ru", "/"],
    ]) {
      const res = await get(path, NAV);
      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location") ?? "", ORIGIN).pathname).toBe(target);
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  it("signed in, a channel screen under a prefix is the 404, not the screen without the second factor", async () => {
    auth.user = { id: "u1" };
    auth.mfa = true;
    const res = await get("/ru/chronos/videos", NAV);
    expect(res.status).toBe(404);
    expect(forwarded(res, CHANNEL_HEADER)).toBeNull();
  });
});
