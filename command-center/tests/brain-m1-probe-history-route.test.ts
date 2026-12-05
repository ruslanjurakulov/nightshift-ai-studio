import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Probe on Brain M1 (migration 0275): /api/brain/history's research lookup passes the database's reason and verdict for an
 * unanswered first send. What would break, and which test says so:
 *  - a reason the panel has no words for (a different case, padding, an outcome that is not a failure, a prototype key, an error
 *    text, a non-string) passed to the browser, where it would be worded by guess or shown raw;
 *  - a `charged` that is not a boolean ("false", 0, null) passed as if it were the database's verdict;
 *  - either one passed on a pending or answered read, where there is nothing to explain;
 *  - any other key of the database's answer leaking through.
 * Every database call is mocked.
 */

vi.mock("server-only", () => ({}));

const ORG = "11111111-2222-3333-4444-555555555555";
const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const s = vi.hoisted(() => ({ attempt: vi.fn() }));

function table(name: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "or", "order", "limit", "neq", "in"]) b[m] = () => b;
  b.maybeSingle = async () => (name === "channels" ? { data: { org_id: ORG, name: "Chan" }, error: null } : { data: null, error: null });
  b.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  return b;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => table(t), rpc: async (name: string, args: unknown) => name === "ai_chat_research_attempt" ? s.attempt(args) : { data: null, error: null } }),
  getUser: async () => ({ id: "user-1" }),
}));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true }) }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: { id: ORG, role: "owner" } }) }));

const { GET } = await import("@/app/api/brain/history/route");
const { FAILURE_CODES, RESEARCH_REASONS } = await import("@/lib/brain/failure");
const read = async (row: unknown) => {
  s.attempt.mockResolvedValue({ data: row, error: null });
  const res = await GET(new Request("https://x/api/brain/history?channel=c1&attempt=press-first"));
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  process.env.NIGHTSHIFT_AI_CHAT = "orgs";
  process.env.NIGHTSHIFT_AI_CHAT_ORGS = ORG;
  s.attempt.mockReset();
});

describe("research reasons the route passes", () => {
  it.each([...RESEARCH_REASONS])("%s passes on an unanswered read", async (reason) => {
    expect((await read({ state: "unanswered", session: S1, reason, charged: false })).body).toEqual({ state: "unanswered", session: S1, reason, charged: false });
  });

  it("every closed code and interrupted are among them", () => {
    for (const c of [...FAILURE_CODES, "interrupted"]) expect(RESEARCH_REASONS.has(c)).toBe(true);
  });
});

describe("unknown reason words are dropped, the verdict kept only as a boolean", () => {
  it.each([
    "VENDOR_AUTH", "Vendor_auth", " timeout", "timeout ", "timeout\n", "vendor_auth;drop", "pending", "unanswered", "answered", "charged",
    "__proto__", "constructor", "toString", "hasOwnProperty", "", "vendor_errors", "vendor", "error", "<script>alert(1)</script>",
    "sk-ant-api03-not-a-key", "x".repeat(10_000), "vendor​_auth", "ｔｉｍｅｏｕｔ",
  ])("%j → no reason", async (reason) => {
    const { status, body } = await read({ state: "unanswered", session: S1, reason, charged: true });
    expect(status).toBe(200);
    expect(body).toEqual({ state: "unanswered", session: S1, charged: true });
  });

  it.each([1, true, null, ["timeout"], { code: "timeout" }])("a non-string reason %j → no reason", async (reason) => {
    expect((await read({ state: "unanswered", session: S1, reason })).body).toEqual({ state: "unanswered", session: S1 });
  });

  it.each(["false", "true", 0, 1, null, {}, []])("charged %j is not a boolean → no charged", async (charged) => {
    expect((await read({ state: "unanswered", session: S1, reason: "timeout", charged })).body).toEqual({ state: "unanswered", session: S1, reason: "timeout" });
  });

  it.each(["pending", "answered"])("%s carries neither, whatever the database sent", async (state) => {
    expect((await read({ state, session: S1, reason: "interrupted", charged: false })).body).toEqual({ state, session: S1 });
  });

  it("no other key of the database's answer passes", async () => {
    const { body } = await read({ state: "unanswered", session: S1, reason: "timeout", charged: false, error_code: "timeout", tokens_out: 0,
      user_id: "u-2", call_id: "c-9", outcome: "vendor_error" });
    expect(Object.keys(body).sort()).toEqual(["charged", "reason", "session", "state"]);
  });
});
