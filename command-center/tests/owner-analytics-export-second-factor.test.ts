/**
 * The owner analytics export (app/api/owner-analytics/export/route.ts) with 0107's second-factor gate refusing the session (0286).
 *
 * What would break: the route answering a refused read with 503 "read_failed" (a retry that can never succeed), a 500 (an
 * unhandled refusal), or 200 with an empty or header-only CSV (a file that says "no sales" when nothing was measured, CLAUDE.md
 * #5). The refusal can come from two places: 0182's audit record (refused before any read), or, when the audit row is written,
 * from the read itself (0286's eleven). Both must answer 401 { error: "mfa_required" }, no-store, JSON. Synthetic answers only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  /** Which RPCs answer NS401; owner_analytics_is_owner always answers true. */
  refused: /^owner_analytics_(?!is_owner$)/ as RegExp,
  calls: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<Record<string, unknown>>()), isSupabaseConfigured: true }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/supabase/server", () => {
  const rpc = (name: string) => {
    h.calls.push(name);
    const answer =
      name === "owner_analytics_is_owner"
        ? { data: true, error: null }
        : h.refused.test(name)
          ? { data: null, error: { code: "NS401", message: "mfa_required", details: null, hint: null } }
          : { data: name === "owner_analytics_record_export" ? 1 : [], error: null };
    return Object.assign(Promise.resolve(answer), { range: async () => answer });
  };
  const from = () => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "eq", "gte", "lte", "lt", "in", "range"]) b[m] = () => b;
    b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok);
    return b;
  };
  return {
    getUser: async () => ({ id: "00000000-0000-4000-8000-0000000002a6", email: "owner@example.test" }),
    createClient: async () => ({
      rpc,
      from,
      auth: {
        mfa: {
          // A password typed a minute ago: the route's own re-auth window passes, so only the database's gate decides.
          getAuthenticatorAssuranceLevel: async () => ({
            data: { currentLevel: "aal1", currentAuthenticationMethods: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) - 60 }] },
            error: null,
          }),
        },
      },
    }),
  };
});

const ORIGIN = "http://localhost";
const post = (body: unknown) =>
  new Request(`${ORIGIN}/api/owner-analytics/export`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", host: "localhost" },
    body: JSON.stringify(body),
  });

async function expectMfaRequired(res: Response, label: string) {
  expect(res.status, label).toBe(401);
  expect(res.headers.get("content-type") ?? "", label).toMatch(/application\/json/);
  expect(res.headers.get("content-type") ?? "", label).not.toMatch(/csv|spreadsheet|pdf/);
  expect(res.headers.get("content-disposition"), label).toBeNull();
  expect(res.headers.get("cache-control") ?? "", label).toMatch(/no-store/);
  expect(await res.json(), label).toEqual({ error: "mfa_required" });
}

describe("export with the second-factor gate refusing the session (0286)", () => {
  beforeEach(() => {
    h.refused = /^owner_analytics_(?!is_owner$)/;
    h.calls = [];
  });

  it("the audit record refuses first: 401 mfa_required and no read is made", async () => {
    const { POST } = await import("@/app/api/owner-analytics/export/route");
    const res = await POST(post({ what: "revenue.events", format: "csv", query: "period=30d" }));
    await expectMfaRequired(res, "audit refused");
    expect(h.calls).toContain("owner_analytics_record_export");
    // Nothing past the audit: a refused session does not even make the read that would be refused.
    expect(h.calls.filter((n) => n !== "owner_analytics_is_owner" && n !== "owner_analytics_record_export")).toEqual([]);
  });

  // The audit row is written, then 0286's read refuses: before 0286 these were the reads that answered, so this branch
  // (readRefusal) is new. Every exportable table, in every format it allows.
  it.each([
    ["revenue.events", "csv"],
    ["revenue.series", "xlsx"],
    ["users.signups", "csv"],
    ["usage.models", "csv"],
    ["costs.providers", "csv"],
    ["costs.entries", "xlsx"],
    ["costs.monthly", "csv"],
    ["tax.register", "csv"],
    ["runway.providers", "csv"],
    ["runway.models", "xlsx"],
    ["overview.kpis", "pdf"],
    ["report.full", "xlsx"],
    ["report.full", "pdf"],
  ] as const)("the read of %s (%s) refuses after the audit row: 401 mfa_required, never 500, 503 or an empty file", async (what, format) => {
    h.refused = /^owner_analytics_(?!is_owner$|record_export$)/;
    const { POST } = await import("@/app/api/owner-analytics/export/route");
    const res = await POST(post({ what, format, query: "period=30d" }));
    await expectMfaRequired(res, `${what}.${format}`);
    expect(h.calls).toContain("owner_analytics_record_export");
  });

  it("only a side read refusing (cost entries) still refuses the full report rather than shipping it thinner", async () => {
    h.refused = /^owner_analytics_costs$/;
    const { POST } = await import("@/app/api/owner-analytics/export/route");
    const res = await POST(post({ what: "report.full", format: "xlsx", query: "period=30d" }));
    await expectMfaRequired(res, "costs only");
  });

  it("a malformed request is still 400 before the gate is asked (no audit row for an export that never happened)", async () => {
    const { POST } = await import("@/app/api/owner-analytics/export/route");
    for (const body of [{ what: "revenue.events", format: "csv", query: "x".repeat(301) }, { what: "nope", format: "csv", query: "" }, { what: "report.full", format: "csv", query: "" }]) {
      h.calls = [];
      const res = await POST(post(body));
      expect(res.status).toBe(400);
      expect(h.calls).not.toContain("owner_analytics_record_export");
    }
  });
});
