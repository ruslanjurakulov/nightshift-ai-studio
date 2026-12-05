import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import { LOCALE_HEADER } from "@/lib/i18n/locale-path";
import { LOCALE_COOKIE } from "@/lib/i18n/core";
import { CSP_HEADER } from "@/lib/security/csp";

// The language URLs as the middleware applies them (docs/studio/S7_LOCALE_URLS.md §4), and, below, the behaviour
// §5 says must not change, one test each. The middleware is run as Next runs it, with Supabase faked.

const auth = vi.hoisted(() => ({
  user: null as { id: string; factors?: { status: string; factor_type: string }[] } | null,
  refresh: false,
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: { setAll: (c: unknown[]) => void } }) => ({
    auth: {
      getUser: async () => {
        if (auth.refresh) opts.cookies.setAll([{ name: "sb-p-auth-token", value: "fresh", options: { path: "/" } }]);
        return { data: { user: auth.user } };
      },
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1" } }) },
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

const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
const SIGNED_IN = { id: "u1", factors: [] };

async function get(path: string, headers: Record<string, string> = {}): Promise<NextResponse> {
  return middleware(new NextRequest(new URL(path, "https://nightshift.test"), { headers }));
}
const location = (res: Response) => {
  const l = res.headers.get("location");
  return l === null ? null : new URL(l).pathname + new URL(l).search;
};
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name.toLowerCase()}`);
const setCookies = (res: Response) => (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
const vary = (res: Response) => (res.headers.get("vary") ?? "").split(",").map((v) => v.trim().toLowerCase());

const env = { ...process.env };
beforeEach(() => {
  auth.user = null;
  auth.refresh = false;
  process.env.CSP_MODE = "enforce";
  delete process.env.DEV_CLI_PAGE;
  delete process.env.ATELIER_CONCEPTS;
});
afterEach(() => {
  process.env = { ...env };
});

describe("language URLs", () => {
  it("/ru/pricing is served by rewrite to /pricing, in Russian, and the visit remembers the language", async () => {
    const res = await get("/ru/pricing?plan=pro", NAV);
    expect(res.status).toBe(200);
    expect(new URL(res.headers.get("x-middleware-rewrite") ?? "https://x/").pathname).toBe("/pricing");
    expect(new URL(res.headers.get("x-middleware-rewrite") ?? "https://x/").search).toBe("?plan=pro");
    expect(forwarded(res, LOCALE_HEADER)).toBe("ru");
    const cookie = setCookies(res).find((c) => c.startsWith(`${LOCALE_COOKIE}=`));
    expect(cookie).toMatch(/^chronos_locale=ru;/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Max-Age=31536000/);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(vary(res)).toEqual(expect.arrayContaining(["cookie", "accept-language"]));
  });

  it("keeps the CSP nonce on the rewritten request (Next stamps it on the page's scripts)", async () => {
    const res = await get("/ru/pricing", NAV);
    const policy = forwarded(res, CSP_HEADER);
    expect(policy).toMatch(/'nonce-[^']+'/);
    expect(res.headers.get(CSP_HEADER)).toBe(policy);
  });

  it("does not rewrite the cookie when it already says the URL's language, nor on a router fetch", async () => {
    expect(setCookies(await get("/ru/pricing", { ...NAV, cookie: `${LOCALE_COOKIE}=ru` })).some((c) => c.startsWith(LOCALE_COOKIE))).toBe(false);
    expect(setCookies(await get("/ru/pricing", { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" })).some((c) => c.startsWith(LOCALE_COOKIE))).toBe(
      false,
    );
  });

  it("/pricing with the cookie on ru is a 307 to /ru/pricing, uncached and varying", async () => {
    const res = await get("/pricing?plan=pro", { ...NAV, cookie: `${LOCALE_COOKIE}=ru` });
    expect(res.status).toBe(307);
    expect(location(res)).toBe("/ru/pricing?plan=pro");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(vary(res)).toEqual(expect.arrayContaining(["cookie", "accept-language"]));
  });

  it("/pricing with Accept-Language uz,en;q=0.5 and no cookie is a 307 to /uz/pricing", async () => {
    const res = await get("/pricing", { ...NAV, "accept-language": "uz,en;q=0.5" });
    expect(res.status).toBe(307);
    expect(location(res)).toBe("/uz/pricing");
  });

  it("/pricing with Accept-Language en-US,ru;q=0.9 is not redirected: English is preferred", async () => {
    const res = await get("/pricing", { ...NAV, "accept-language": "en-US,ru;q=0.9" });
    expect(res.headers.get("location")).toBeNull();
    expect(forwarded(res, LOCALE_HEADER)).toBe("en");
  });

  it("a crawler (no cookie, no Accept-Language) gets the English page, marked en, varying", async () => {
    const res = await get("/pricing", NAV);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(forwarded(res, LOCALE_HEADER)).toBe("en");
    expect(vary(res)).toEqual(expect.arrayContaining(["cookie", "accept-language"]));
  });

  it("a router fetch or prefetch (Sec-Fetch-Mode: cors) is never redirected, and is answered in the cookie's language", async () => {
    // A soft navigation keeps the root layout (lang, dictionary): an English body under a Russian layout mixed the two.
    const fetchHeaders = { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", rsc: "1" };
    const res = await get("/pricing", { ...fetchHeaders, cookie: `${LOCALE_COOKIE}=ru` });
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(forwarded(res, LOCALE_HEADER)).toBe("ru");
    expect(setCookies(res).some((c) => c.startsWith(`${LOCALE_COOKIE}=`))).toBe(false);
    // Without a cookie (a crawler's fetch) it stays English, whatever Accept-Language says.
    const bare = await get("/pricing", { ...fetchHeaders, "accept-language": "ru" });
    expect(forwarded(bare, LOCALE_HEADER)).toBe("en");
  });

  it("// and /// are not language URLs: no redirect to a protocol-relative Location", async () => {
    for (const p of ["//", "///"]) {
      // Absolute, so the request's pathname is the doubled slash itself (a relative "//" would read as a host).
      const res = await get(`https://nightshift.test${p}`, { ...NAV, cookie: `${LOCALE_COOKIE}=ru` });
      expect(res.headers.get("location") ?? "", p).not.toMatch(/^(https:\/\/nightshift\.test)?\/\//);
      expect(forwarded(res, LOCALE_HEADER), p).toBeNull();
    }
  });

  it("/en/pricing is a 308 to /pricing", async () => {
    const res = await get("/en/pricing?a=1", NAV);
    expect(res.status).toBe(308);
    expect(location(res)).toBe("/pricing?a=1");
  });

  it("/ru/chronos/videos is the public 404, signed out and signed in", async () => {
    for (const user of [null, SIGNED_IN]) {
      auth.user = user;
      const res = await get("/ru/chronos/videos", NAV);
      expect(res.status).toBe(404);
      expect(new URL(res.headers.get("x-middleware-rewrite") ?? "https://x/").pathname).toBe("/_not-found");
    }
  });

  it("signed in, /ru is a 307 to /, which the gate then sends to the app", async () => {
    auth.user = SIGNED_IN;
    const res = await get("/ru", NAV);
    expect(res.status).toBe(307);
    expect(location(res)).toBe("/");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("a client-sent x-nightshift-locale is stripped: the URL decides", async () => {
    expect(forwarded(await get("/pricing", { ...NAV, [LOCALE_HEADER]: "ru" }), LOCALE_HEADER)).toBe("en");
    expect(forwarded(await get("/ru/pricing", { ...NAV, [LOCALE_HEADER]: "uz" }), LOCALE_HEADER)).toBe("ru");
    // A page without a language URL carries none, whatever the client sent.
    const login = await get("/login", { ...NAV, [LOCALE_HEADER]: "ru" });
    const override = login.headers.get("x-middleware-override-headers");
    expect(override === null || !override.split(",").includes(LOCALE_HEADER)).toBe(true);
  });

  it("refreshed auth cookies reach the browser on a language rewrite and a language redirect", async () => {
    auth.refresh = true;
    expect(setCookies(await get("/ru/pricing", NAV)).some((c) => c.startsWith("sb-p-auth-token=fresh"))).toBe(true);
    expect(setCookies(await get("/pricing", { ...NAV, cookie: `${LOCALE_COOKIE}=uz` })).some((c) => c.startsWith("sb-p-auth-token=fresh"))).toBe(true);
  });

  it("the phone frame shows the prefixed URL itself", async () => {
    const res = await get("/ru/pricing", { ...NAV, cookie: "ns_view=mobile" });
    expect(forwarded(res, "x-ns-frame-src")).toBe("/ru/pricing");
  });
});

describe("unchanged by the language routing (§5)", () => {
  it("signed in, / goes to the channel, whatever the language cookie", async () => {
    auth.user = SIGNED_IN;
    const res = await get("/", { ...NAV, cookie: `${LOCALE_COOKIE}=ru` });
    expect(location(res)).toBe("/all-channels");
  });

  it("signed in, /login goes home", async () => {
    auth.user = SIGNED_IN;
    expect(location(await get("/login", NAV))).toBe("/");
  });

  it("/login/verify is served to a signed-in session, and an app URL with a pending code goes there", async () => {
    auth.user = { id: "u2", factors: [{ status: "verified", factor_type: "totp" }] };
    const verify = await get("/login/verify", NAV);
    expect(verify.headers.get("location")).toBeNull();
    const app = await get("/chronos/videos", NAV);
    expect(location(app)).toBe(`/login/verify?next=${encodeURIComponent("/chronos/videos")}`);
  });

  it("/auth/callback passes signed out", async () => {
    const res = await get("/auth/callback?code=abc", NAV);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("/oauth/authorize signed out goes to /login with its next", async () => {
    const res = await get("/oauth/authorize?client_id=c&state=s", NAV);
    const url = new URL(res.headers.get("location") ?? "https://x/");
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("next")).toMatch(/^\/oauth\/authorize\?/);
  });

  it("a signed-out call to /api/x gets 401 JSON", async () => {
    const res = await get("/api/x", { "sec-fetch-mode": "cors" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthenticated" });
  });

  it("signed media, a review link and an invite link pass", async () => {
    for (const p of ["/api/media/file/3f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e/thumb", "/r/abcdefghijklmnop1234", "/i/abcdefghijklmnop1234"]) {
      const res = await get(p, NAV);
      expect(res.headers.get("location"), p).toBeNull();
      expect(res.headers.get("x-middleware-next"), p).toBe("1");
    }
  });

  it("fonts pass", async () => {
    const res = await get("/fonts/onest-latin-v1.woff2", { cookie: `${LOCALE_COOKIE}=ru` });
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("a dev page with its flag off is the 404", async () => {
    const res = await get("/docs/cli", NAV);
    expect(res.status).toBe(404);
  });

  it("/atelier with its flag off is the 404", async () => {
    const res = await get("/atelier", NAV);
    expect(res.status).toBe(404);
  });
});
