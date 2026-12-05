import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// What a signed-out caller on the internet gets from /api/health. Caddy proxies
// every path to the web container, so the Docker probe's route is public too.
const auth = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        auth.calls += 1;
        return { data: { user: null } };
      },
    },
  }),
}));

const URL_VALUE = "https://private-project-ref.supabase.test";
const KEY_VALUE = "synthetic-anon-key-value";
vi.mock("@/lib/config", () => ({
  SUPABASE_URL: "https://private-project-ref.supabase.test",
  SUPABASE_ANON_KEY: "synthetic-anon-key-value",
  isSupabaseConfigured: true,
}));

const { middleware } = await import("@/middleware");
const route = await import("@/app/api/health/route");

beforeEach(() => {
  auth.calls = 0;
});

describe("/api/health for an anonymous caller", () => {
  it("passes the gate without a session lookup, so a flood of probes never fans out to the auth server", async () => {
    const res = await middleware(new NextRequest("https://nightshift.test/api/health"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
    expect(auth.calls).toBe(0);
  });

  it.each(["/api/health/", "/api/health/detail", "/api/healthz", "/api/health.json", "/api/healthcheck"])(
    "%s is not the probe and stays behind sign-in",
    async (path) => {
      const res = await middleware(new NextRequest(`https://nightshift.test${path}`));
      expect([401, 307, 308]).toContain(res.status);
    },
  );

  it("answers with a status and nothing else: no body, no configuration, no vendor, no version", async () => {
    const res = route.GET();
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    const headers = [...res.headers.entries()];
    expect(headers).toEqual([["cache-control", "no-store"]]);
    const all = JSON.stringify(headers);
    for (const leak of [URL_VALUE, KEY_VALUE, "supabase", "SUPABASE", "NEXT_PUBLIC"]) expect(all).not.toContain(leak);
  });

  it("exposes only GET (HEAD follows it); there is no detailed mode or write method to reach", () => {
    const exported = Object.keys(route).filter((name) => /^[A-Z]+$/.test(name));
    expect(exported).toEqual(["GET"]);
    expect(route.GET.length).toBe(0);
  });
});
