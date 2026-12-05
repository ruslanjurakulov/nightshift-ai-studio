import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelFacts } from "@/lib/brain/prompt";

/**
 * Migration 0275 on the turn route: a vendor failure is finished `vendor_error`, labelled with its closed code
 * (ai_chat_call_failure), and answered with that code as `reason`, the database's own `charged` verdict, and the quota re-read from
 * ai_chat_quota AFTER the finish. What breaks if these move: a turn the database forgave shown as used (or the reverse, "not
 * charged" claimed on a guess); a failed label that loses the answer; the model's id reaching the browser.
 */

vi.mock("server-only", () => ({}));
import { createHash } from "node:crypto";
const ref = (id: string) => createHash("md5").update(`nightshift-chat-model:${id}`).digest("hex");

const ORG = "11111111-2222-3333-4444-555555555555";
const SESSION = "aaaaaaaa-0000-0000-0000-000000000001";
const emptyFacts: ChannelFacts = { state: "none", source: null, name: "Chan", statuses: {}, ownRecent: [], competitorTop: [], audienceAsks: [] };

type Rpc = { data: unknown; error: unknown };
const state = {
  llm: { ok: false, error: "vendor_error", tokensIn: null, tokensOut: null } as Record<string, unknown>,
  label: { data: { call_id: "call-1", error_code: "vendor_error", charged: false }, error: null } as Rpc | "throw",
  quotaReads: 0,
  // What ai_chat_quota answers after the finish (the first read is the model's reference, before the reserve).
  after: { data: { used: 3, limit: 30, trial_left: null }, error: null } as Rpc,
};
const rpc = vi.fn();
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

function table(name: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "not", "gte", "neq", "is"]) b[m] = () => b;
  b.maybeSingle = async () => {
    if (name === "ai_chat_sessions") {
      return { data: { id: SESSION, org_id: ORG, channel_id: "chan-1", slots: {}, step: "asking", card: null, brief: {} }, error: null };
    }
    if (name === "channels") return { data: { org_id: ORG, name: "Chan" }, error: null };
    return { data: null, error: null };
  };
  b.then = (resolve: (v: unknown) => void) => resolve({ data: name === "ai_chat_messages" ? [{ role: "user", content: "hi" }] : [], error: null });
  return b;
}
const client = {
  from: (t: string) => table(t),
  rpc: async (fn: string, args: unknown) => {
    rpc(fn, args);
    if (fn === "sellable_models") return { data: [{ id: "anthropic-claude-sonnet-5-5" }], error: null };
    // The reserve counted this call (used 4 of 30): the database's answer before the finish.
    if (fn === "ai_chat_reserve_turn") return { data: { call_id: "call-1", used: 4, limit: 30 }, error: null };
    if (fn === "ai_chat_quota") {
      state.quotaReads += 1;
      if (state.quotaReads === 1) return { data: { used: 3, limit: 30, model_ref: ref("anthropic-claude-sonnet-5-5") }, error: null };
      return state.after;
    }
    if (fn === "ai_chat_call_failure") {
      if (state.label === "throw") throw new Error("socket hang up");
      return state.label;
    }
    return { data: null, error: null };
  },
};

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client, getUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true, role: "editor", orgId: ORG, source: "org" }) }));
vi.mock("@/lib/server/same-origin", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/server/age", () => ({ readAgeState: async () => "adult" }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: { id: ORG, role: "owner" } }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/server/films", () => ({ filmGate: async () => ({ ok: true, supabase: client, userId: "user-1" }) }));
vi.mock("@/lib/server/brain/facts", () => ({ readChannelFacts: async () => emptyFacts }));
vi.mock("@/lib/server/brain/llm", async () => {
  const real = await vi.importActual<typeof import("@/lib/server/brain/llm")>("@/lib/server/brain/llm");
  return { ...real, chatModelConfigured: () => true, callChatModel: () => Promise.resolve(state.llm) };
});

const { POST } = await import("@/app/api/brain/turn/route");
const turn = () => POST(new Request("https://x/api/brain/turn", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ action: "turn", session: SESSION, text: "a video like this" }) }));
const called = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  rpc.mockReset();
  warn.mockClear();
  process.env.NIGHTSHIFT_AI_CHAT = "orgs";
  process.env.NIGHTSHIFT_AI_CHAT_ORGS = ORG;
  state.quotaReads = 0;
  state.llm = { ok: false, error: "vendor_error", tokensIn: null, tokensOut: null };
  state.label = { data: { call_id: "call-1", error_code: "vendor_error", charged: false }, error: null };
  state.after = { data: { used: 3, limit: 30, trial_left: null }, error: null };
});

const CODES = ["vendor_auth", "vendor_quota", "vendor_rate_limited", "vendor_unavailable", "timeout", "model_not_found", "vendor_region",
  "vendor_error", "fake_vendor_unflagged"] as const;

describe("a vendor failure on /api/brain/turn (0275)", () => {
  it.each(CODES)("%s: finished vendor_error, labelled with its own code, 502 with that reason and the database's quota", async (code) => {
    state.llm = { ok: false, error: code, tokensIn: null, tokensOut: null };
    state.label = { data: { call_id: "call-1", error_code: code, charged: false }, error: null };
    const res = await turn();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ error: "model_failed", reason: code, charged: false, quota: { used: 3, limit: 30, trial_left: null } });
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_call: "call-1", p_outcome: "vendor_error" });
    expect(called("ai_chat_call_failure")).toEqual([{ p_call: "call-1", p_code: code }]);
    // The label comes after the finish (0275 refuses a call that is not vendor_error yet), the quota after both.
    const order = rpc.mock.calls.map((c) => c[0]).filter((f) => ["ai_chat_finish_turn", "ai_chat_call_failure", "ai_chat_quota"].includes(f));
    expect(order.slice(-3)).toEqual(["ai_chat_finish_turn", "ai_chat_call_failure", "ai_chat_quota"]);
    // The model is never named to the browser.
    const { CHAT_MODELS } = await import("@/lib/server/brain/llm");
    for (const [id, wire] of Object.entries(CHAT_MODELS)) {
      expect(JSON.stringify(body)).not.toContain(id);
      expect(JSON.stringify(body)).not.toContain(wire.vendorModel);
    }
  });

  it("a failure that reported output stays charged: the database says so, and the quota still counts it", async () => {
    state.llm = { ok: false, error: "vendor_unavailable", tokensIn: 900, tokensOut: 40 };
    state.label = { data: { call_id: "call-1", error_code: "vendor_unavailable", charged: true }, error: null };
    state.after = { data: { used: 4, limit: 30, trial_left: null }, error: null };
    const body = await (await turn()).json();
    expect(body).toMatchObject({ reason: "vendor_unavailable", charged: true, quota: { used: 4 } });
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_tokens_in: 900, p_tokens_out: 40 });
  });

  it("before 0275 (no such function): still finished vendor_error, nothing claimed free, the quota as counted", async () => {
    state.label = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
    state.after = { data: { used: 4, limit: 30, trial_left: null }, error: null };
    const res = await turn();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toEqual({ error: "model_failed", reason: "vendor_error", charged: null, quota: { used: 4, limit: 30, trial_left: null } });
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_outcome: "vendor_error" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("a refused label is logged by its refusal word and the turn goes on, with charged unknown", async () => {
    state.label = { data: null, error: { code: "NS409", message: "call_label_expired", details: "a failure code is set within 15 minutes" } };
    const body = await (await turn()).json();
    expect(body).toMatchObject({ error: "model_failed", reason: "vendor_error", charged: null });
    expect(warn).toHaveBeenCalledWith("brain: failure_label_refused", "call_label_expired", "vendor_error");
  });

  it("a label lost on the wire is logged without its message, and the turn goes on", async () => {
    state.label = "throw";
    const body = await (await turn()).json();
    expect(body).toMatchObject({ error: "model_failed", charged: null });
    expect(warn).toHaveBeenCalledWith("brain: failure_label_lost", "Error", "vendor_error");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("socket hang up");
  });

  it("the quota cannot be re-read: the database's 'not charged' still takes the turn off, never a guess the other way", async () => {
    state.after = { data: null, error: { code: "57014", message: "canceling statement" } };
    const body = await (await turn()).json();
    expect(body).toMatchObject({ charged: false, quota: { used: 3, limit: 30 } });
    state.quotaReads = 0;
    state.label = { data: null, error: { code: "PGRST202", message: "missing" } };
    const before = await (await turn()).json();
    // Before 0275 and with no re-read: the reserve's own count (the turn counted), never "uncharged".
    expect(before).toMatchObject({ charged: null, quota: { used: 4, limit: 30 } });
  });

  it("not_configured, vendor_refused and output_too_long are not vendor_error and take no label", async () => {
    for (const error of ["not_configured", "vendor_refused", "output_too_long"]) {
      rpc.mockReset();
      state.quotaReads = 0;
      state.llm = { ok: false, error, tokensIn: null, tokensOut: null };
      await turn();
      expect(called("ai_chat_call_failure")).toHaveLength(0);
      expect(called("ai_chat_finish_turn")[0].p_outcome).not.toBe("vendor_error");
    }
  });

  it("chat_model_failing, the person's ceiling on forgiven failures, is said by name with 503", async () => {
    const { dbRefusal } = await import("@/lib/server/brain/session");
    const res = dbRefusal({ code: "NS503", message: "chat_model_failing", details: "failed=299 in_flight=1 limit=300 until=2026-12-05T09:00:00Z" })!;
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "chat_model_failing", failed: 299, in_flight: 1, limit: 300, until: "2026-12-05T09:00:00Z" });
  });
});
