import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelFacts } from "@/lib/brain/prompt";

/**
 * Probe on Brain M1 (migration 0275), the turn route's edges Forge's suite does not reach. What would break, and which test says so:
 *  - a pre-0275 database answered by Postgres itself (42883, 42703) or by PostgREST's schema cache (PGRST204), not only PGRST202,
 *    logged as a refusal or worse, read as "not charged";
 *  - a label the database answers without a boolean `charged` ("false" as text, a missing key, null data) read as a verdict;
 *  - a refusal whose message is not a bare refusal word (an SQL error with text in it) copied into the log;
 *  - a re-read that fails in each way (an error, a throw, a body with no number) replaced by a guess in the wrong direction: a call
 *    the database CHARGED shown as free, or one it forgave shown as charged;
 *  - the re-read's `reserved` lost, so the panel's "held" line drifts from the database;
 *  - a call that ran long and finished late judged by the route instead of the database: the route must take the label's verdict for
 *    that one call, whatever the clock says (0275: a late finish is judged again by its outcome);
 *  - a request that dies after the vendor was called: finished vendor_error with unknown tokens, the quota re-read, and NO claim
 *    either way about the charge (no `charged` key, no reason);
 *  - the Free trial's count in the fallback: 0275 gives a forgiven failure back to the trial (ai_chat_trial_left counts charged calls
 *    only), so a fallback that keeps the reserve's trial_left shows one message fewer than the database has.
 * Every database call and every vendor call is mocked.
 */

vi.mock("server-only", () => ({}));
import { createHash } from "node:crypto";
const ref = (id: string) => createHash("md5").update(`nightshift-chat-model:${id}`).digest("hex");

const ORG = "11111111-2222-3333-4444-555555555555";
const SESSION = "aaaaaaaa-0000-0000-0000-000000000001";
const emptyFacts: ChannelFacts = { state: "none", source: null, name: "Chan", statuses: {}, ownRecent: [], competitorTop: [], audienceAsks: [] };

type Rpc = { data: unknown; error: unknown };
const state = {
  llm: { ok: false, error: "vendor_error", tokensIn: null, tokensOut: null } as Record<string, unknown> | "throw",
  reserve: { call_id: "call-1", used: 4, limit: 30 } as Record<string, unknown>,
  label: { data: { call_id: "call-1", error_code: "vendor_error", charged: false }, error: null } as Rpc | "throw",
  quotaReads: 0,
  after: { data: { used: 3, limit: 30, trial_left: null }, error: null } as Rpc | "throw",
  llmDelayMs: 0,
  /** An ai_chat_finish_turn with this outcome throws (the request dies after the vendor answered). */
  finishThrowsOn: null as string | null,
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
    if (fn === "ai_chat_reserve_turn") return { data: state.reserve, error: null };
    if (fn === "ai_chat_quota") {
      state.quotaReads += 1;
      if (state.quotaReads === 1) return { data: { used: 3, limit: 30, model_ref: ref("anthropic-claude-sonnet-5-5") }, error: null };
      if (state.after === "throw") throw new Error("fetch failed: ECONNRESET 10.0.0.7");
      return state.after;
    }
    if (fn === "ai_chat_finish_turn" && state.finishThrowsOn && (args as { p_outcome?: string }).p_outcome === state.finishThrowsOn) {
      throw new Error("socket hang up");
    }
    if (fn === "ai_chat_call_failure") {
      if (state.label === "throw") throw new TypeError("fetch failed");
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
  return {
    ...real,
    chatModelConfigured: () => true,
    callChatModel: async () => {
      if (state.llmDelayMs) await new Promise((r) => setTimeout(r, state.llmDelayMs));
      if (state.llm === "throw") throw new Error("stream reset by peer");
      return state.llm;
    },
  };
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
  state.reserve = { call_id: "call-1", used: 4, limit: 30 };
  state.label = { data: { call_id: "call-1", error_code: "vendor_error", charged: false }, error: null };
  state.after = { data: { used: 3, limit: 30, trial_left: null }, error: null };
  state.llmDelayMs = 0;
  state.finishThrowsOn = null;
});

describe("pre-0275 databases, in every way one says so", () => {
  it.each([
    ["PGRST202", "Could not find the function public.ai_chat_call_failure(p_call, p_code) in the schema cache"],
    ["42883", "function public.ai_chat_call_failure(uuid, text) does not exist"],
    ["42703", "column \"error_code\" does not exist"],
    ["PGRST204", "Could not find the 'error_code' column of 'ai_chat_calls' in the schema cache"],
  ])("%s: charged null, nothing logged, the turn still finished vendor_error and the quota re-read", async (code, message) => {
    state.label = { data: null, error: { code, message } };
    state.after = { data: { used: 4, limit: 30, trial_left: null }, error: null };
    const res = await turn();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "model_failed", reason: "vendor_error", charged: null, quota: { used: 4, limit: 30, trial_left: null } });
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_outcome: "vendor_error" });
    expect(called("ai_chat_quota").at(-1)).toEqual({ p_org: ORG });
    expect(warn).not.toHaveBeenCalled();
  });

  it("pre-0275 and the re-read fails: the reserve's own count stands (the turn counted), never 'uncharged'", async () => {
    state.label = { data: null, error: { code: "42883", message: "function does not exist" } };
    state.after = { data: null, error: { code: "PGRST202", message: "missing" } };
    expect(await (await turn()).json()).toMatchObject({ charged: null, quota: { used: 4, limit: 30 } });
  });
});

describe("a label the database answers without a verdict", () => {
  it.each([
    ["charged as text", { call_id: "call-1", error_code: "timeout", charged: "false" }],
    ["charged as a number", { call_id: "call-1", error_code: "timeout", charged: 0 }],
    ["charged missing", { call_id: "call-1", error_code: "timeout" }],
    ["charged null", { call_id: "call-1", error_code: "timeout", charged: null }],
    ["no data at all", null],
  ])("%s: logged as unread, charged null, and the quota is the reserve's when the re-read fails too", async (_name, data) => {
    state.llm = { ok: false, error: "timeout", tokensIn: null, tokensOut: null };
    state.label = { data, error: null };
    state.after = { data: null, error: { code: "57014", message: "canceling statement" } };
    const body = await (await turn()).json();
    expect(body).toEqual({ error: "model_failed", reason: "timeout", charged: null, quota: { used: 4, limit: 30, trial_left: null } });
    expect(warn).toHaveBeenCalledWith("brain: failure_label_unread", "timeout");
  });
});

describe("what a refused or lost label may put in the log", () => {
  it("a refusal whose message is SQL text is logged by its code, never its message", async () => {
    const leaky = "new row for relation \"ai_chat_calls\" violates check constraint, Failing row contains (sk-live-abc123, prompt text)";
    state.label = { data: null, error: { code: "23514", message: leaky } };
    const body = await (await turn()).json();
    expect(body).toMatchObject({ error: "model_failed", charged: null });
    expect(warn).toHaveBeenCalledWith("brain: failure_label_refused", "23514", "vendor_error");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-live");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("prompt text");
  });

  it("a refusal with neither a code nor a word is logged as unknown", async () => {
    state.label = { data: null, error: { message: "Internal Server Error <html>" } };
    await turn();
    expect(warn).toHaveBeenCalledWith("brain: failure_label_refused", "unknown", "vendor_error");
  });

  it("a label lost as a TypeError names the error class only, and the browser sees no part of it", async () => {
    state.label = "throw";
    const res = await turn();
    const text = await res.text();
    expect(warn).toHaveBeenCalledWith("brain: failure_label_lost", "TypeError", "vendor_error");
    expect(text).not.toContain("fetch failed");
  });
});

describe("the quota re-read, each way it can fail, against each verdict", () => {
  it("the database CHARGED the call and the re-read throws: the reserve's count (used 4), never handed back", async () => {
    state.label = { data: { call_id: "call-1", error_code: "vendor_unavailable", charged: true }, error: null };
    state.llm = { ok: false, error: "vendor_unavailable", tokensIn: 100, tokensOut: 7 };
    state.after = "throw";
    const res = await turn();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "model_failed", reason: "vendor_unavailable", charged: true, quota: { used: 4, limit: 30, trial_left: null } });
    // The re-read's own error text never reaches the browser.
    expect(text).not.toContain("ECONNRESET");
  });

  it.each([
    ["used missing", { limit: 30, trial_left: null }],
    ["used as text", { used: "3", limit: 30 }],
    ["data is a number", 3],
    ["data is null", null],
  ])("the database FORGAVE the call and the re-read is unusable (%s): this request's arithmetic, one turn off", async (_n, data) => {
    state.after = { data, error: null };
    expect(await (await turn()).json()).toMatchObject({ charged: false, quota: { used: 3, limit: 30 } });
  });

  it("the re-read's reserved count reaches the browser, and a non-number one does not", async () => {
    state.after = { data: { used: 3, limit: 30, trial_left: null, reserved: 2 }, error: null };
    expect((await (await turn()).json()).quota).toEqual({ used: 3, limit: 30, trial_left: null, reserved: 2 });
    state.quotaReads = 0;
    state.after = { data: { used: 3, limit: 30, trial_left: null, reserved: "2" }, error: null };
    expect((await (await turn()).json()).quota).toEqual({ used: 3, limit: 30, trial_left: null });
  });

  it("the re-read is the database's word even where it disagrees with the label (it counts what is charged now)", async () => {
    // A label that says free, and a re-read that still counts 4 (another tab's turn landed between the two): the re-read wins.
    state.after = { data: { used: 4, limit: 30, trial_left: null }, error: null };
    expect(await (await turn()).json()).toMatchObject({ charged: false, quota: { used: 4 } });
  });
});

describe("a call that finished late", () => {
  it("is judged by the database's label for that one call, not by how long it took", async () => {
    // The vendor answered after a long wait with output reported (billed): 0275 judges a late finish by its outcome again, so the
    // database says charged, and the route must not assume an orphan's forgiveness from the time it spent.
    state.llmDelayMs = 30;
    state.llm = { ok: false, error: "timeout", tokensIn: 5000, tokensOut: 12 };
    state.label = { data: { call_id: "call-1", error_code: "timeout", charged: true }, error: null };
    state.after = { data: { used: 4, limit: 30, trial_left: null }, error: null };
    const body = await (await turn()).json();
    expect(body).toEqual({ error: "model_failed", reason: "timeout", charged: true, quota: { used: 4, limit: 30, trial_left: null } });
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_call: "call-1", p_outcome: "vendor_error", p_tokens_in: 5000, p_tokens_out: 12 });
    expect(called("ai_chat_call_failure")).toEqual([{ p_call: "call-1", p_code: "timeout" }]);
  });

  it("a label refused as too late (call_label_expired) claims nothing, and the re-read still says what was counted", async () => {
    state.label = { data: null, error: { code: "NS409", message: "call_label_expired" } };
    state.after = { data: { used: 3, limit: 30, trial_left: null }, error: null };
    expect(await (await turn()).json()).toEqual({ error: "model_failed", reason: "vendor_error", charged: null, quota: { used: 3, limit: 30, trial_left: null } });
  });
});

describe("a request that dies after the vendor was called", () => {
  it("finishes vendor_error with unknown tokens, takes no label, re-reads the quota and claims nothing about the charge", async () => {
    state.llm = "throw";
    state.after = { data: { used: 3, limit: 30, trial_left: null }, error: null };
    const res = await turn();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ error: "unavailable", quota: { used: 3, limit: 30, trial_left: null } });
    expect(body).not.toHaveProperty("charged");
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_outcome: "vendor_error", p_tokens_in: null, p_tokens_out: null });
    expect(called("ai_chat_call_failure")).toEqual([]);
  });

  it("and with no re-read, the reserve's count (the vendor may have been paid), never one off", async () => {
    state.llm = "throw";
    state.after = { data: null, error: { code: "57014", message: "x" } };
    expect(await (await turn()).json()).toEqual({ error: "unavailable", quota: { used: 4, limit: 30, trial_left: null } });
  });
});

describe("outcomes that are not vendor_error keep their pre-0275 bodies", () => {
  it("not_configured: reason not_configured, no `charged`, no label (the panel words it as our side's setup)", async () => {
    state.llm = { ok: false, error: "not_configured", tokensIn: null, tokensOut: null };
    const body = await (await turn()).json();
    expect(body).toMatchObject({ error: "model_failed", reason: "not_configured" });
    expect(body).not.toHaveProperty("charged");
    expect(called("ai_chat_call_failure")).toEqual([]);
  });
});

describe("the Free trial in the fallback", () => {
  // 0275's ai_chat_trial_left counts what ai_chat_call_charged charges: a vendor_error with no output is given back to the trial.
  // When the re-read fails, a fallback that kept the RESERVE's trial_left (taken with this call counted) showed one trial message
  // fewer than the database has, beside "This message wasn't counted" (rule 5). Fixed: on the database's `charged: false`, it is given back.
  it("a forgiven failure on the Free trial, re-read lost: trial_left is given back as the database gives it back", async () => {
    state.reserve = { call_id: "call-1", used: 0, limit: null, trial_left: 2 };
    state.label = { data: { call_id: "call-1", error_code: "vendor_unavailable", charged: false }, error: null };
    state.llm = { ok: false, error: "vendor_unavailable", tokensIn: null, tokensOut: null };
    state.after = { data: null, error: { code: "57014", message: "x" } };
    const body = await (await turn()).json();
    expect(body.charged).toBe(false);
    expect(body.quota.trial_left).toBe(3);
  });
});

describe("the catch path after the vendor reported output (Lens/Breach on M1)", () => {
  // The vendor answered and reported its tokens (it was paid); then the request died before its own finish landed (here the
  // invalid_output finish throws). The catch finishes vendor_error with NULL tokens, and 0275's ai_chat_call_charged reads a
  // vendor_error with no tokens_out as "no output": the billed call is forgiven. The tokens the vendor reported are known at that
  // point and reach the finish (Lens L-M4, fixed).
  it("finishes with the tokens the vendor reported, so a billed call stays charged", async () => {
    state.llm = { ok: true, text: "not an answer at all", tokensIn: 1200, tokensOut: 200 };
    state.finishThrowsOn = "invalid_output";
    const res = await turn();
    expect(res.status).toBe(503);
    const finishes = called("ai_chat_finish_turn");
    expect(finishes.at(-1)).toMatchObject({ p_outcome: "vendor_error" });
    expect(finishes.at(-1)!.p_tokens_out).toBe(200);
  });

  it("a vendor call that itself threw reported nothing: the catch finish carries unknown tokens", async () => {
    state.llm = "throw";
    await turn();
    expect(called("ai_chat_finish_turn").at(-1)).toMatchObject({ p_outcome: "vendor_error", p_tokens_in: null, p_tokens_out: null });
  });
});
