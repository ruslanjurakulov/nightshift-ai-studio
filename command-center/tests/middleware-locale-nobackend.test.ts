import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { LOCALE_HEADER } from "@/lib/i18n/locale-path";
import { LOCALE_COOKIE } from "@/lib/i18n/core";

// The language URLs work on a site with no backend too (the public site alone): nobody can be signed in there, so
// /ru is the landing in Russian rather than a redirect into an app that does not exist.

vi.mock("@/lib/config", () => ({ SUPABASE_URL: "", SUPABASE_ANON_KEY: "", isSupabaseConfigured: false }));
const { middleware } = await import("@/middleware");

const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
const get = (path: string, headers: Record<string, string> = {}) =>
  middleware(new NextRequest(new URL(path, "https://nightshift.test"), { headers }));

describe("language URLs without a backend", () => {
  it("serves /ru as the landing in Russian", async () => {
    const res = await get("/ru", NAV);
    expect(new URL(res.headers.get("x-middleware-rewrite") ?? "https://x/").pathname).toBe("/");
    expect(res.headers.get(`x-middleware-request-${LOCALE_HEADER}`)).toBe("ru");
  });

  it("redirects / to the cookie's language and 404s a prefix over an app URL", async () => {
    const res = await get("/", { ...NAV, cookie: `${LOCALE_COOKIE}=uz` });
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "https://x/").pathname).toBe("/uz");
    expect((await get("/ru/chronos/videos", NAV)).status).toBe(404);
  });
});
