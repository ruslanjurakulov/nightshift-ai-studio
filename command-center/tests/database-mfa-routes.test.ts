import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The provider billing routes when the database's own second-factor gate (0107's admin_aal_ok(), applied to their tables by
 * migration 0271) refuses the write. Row-level security answers with a bare 42501, which reads the same as "not an
 * administrator"; the remedy is the opposite (type the code again), so the route asks the gate and answers 401 mfa_required,
 * which the Billing screen words as "enter your authenticator code". What would break without these: an administrator told
 * "save failed" (500) with no way forward, or a non-administrator's refusal reported as a second-factor problem.
 */

vi.mock("server-only", () => ({}));

const state: {
  write: { error: { code?: string; message?: string } | null };
  aal: { data: unknown; error: { message: string } | null };
} = { write: { error: null }, aal: { data: true, error: null } };
const rpcCalls: string[] = [];

const fakeClient = {
  rpc: async (fn: string) => {
    rpcCalls.push(fn);
    return fn === "admin_aal_ok" ? state.aal : { data: null, error: null };
  },
  from: () => ({ upsert: async () => state.write, insert: async () => state.write }),
};

vi.mock("@/lib/supabase/server", () => ({ getUser: async () => ({ id: "u-op" }), createClient: async () => fakeClient }));
vi.mock("@/lib/auth/roles", () => ({ requireRole: async () => true }));
vi.mock("@/lib/server/admin-post-guard", () => ({ guardAdminPost: async () => null }));
vi.mock("@/lib/server/audit", () => ({ logAudit: async () => undefined }));

const settings = (await import("../app/api/billing/settings/route")).POST;
const topup = (await import("../app/api/billing/topup/route")).POST;
const { BILLED_PROVIDER_IDS } = await import("../lib/billing");
const provider = BILLED_PROVIDER_IDS[0];

const call = (route: typeof settings, body: unknown) =>
  route(new Request("http://localhost/api/x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

const ROUTES = [
  ["billing/settings", () => call(settings, { provider, usd_per_unit: 1 })],
  ["billing/topup", () => call(topup, { provider, amount_usd: 5 })],
] as const;

beforeEach(() => {
  state.write = { error: null };
  state.aal = { data: true, error: null };
  rpcCalls.length = 0;
});

describe.each(ROUTES)("POST /api/%s refused by the database", (_name, send) => {
  it("answers 401 mfa_required when the second-factor gate is the reason", async () => {
    state.write = { error: { code: "42501", message: 'new row violates row-level security policy for table "x"' } };
    state.aal = { data: false, error: null };
    const res = await send();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "mfa_required" });
  });

  it("answers 403 forbidden for a refusal the gate does not explain, and never calls it a second-factor problem", async () => {
    state.write = { error: { code: "42501", message: "permission denied" } };
    const res = await send();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("keeps the plain refusal when the gate cannot be asked (an older database without admin_aal_ok)", async () => {
    state.write = { error: { code: "42501", message: "permission denied" } };
    state.aal = { data: null, error: { message: "function public.admin_aal_ok() does not exist" } };
    expect((await send()).status).toBe(403);
  });

  it("does not ask the gate for a write that went through", async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(rpcCalls).not.toContain("admin_aal_ok");
  });
});
