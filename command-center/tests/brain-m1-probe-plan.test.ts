import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Probe on Brain M1 (migration 0275): the storyboard plan's own vendor failures (lib/server/brain/plan.ts writeStoryboard), which
 * Forge's suite does not reach. What would break, and which test says so:
 *  - a plan call that failed at the vendor not labelled with its closed code, or labelled on another call's id;
 *  - the plan's quota taking a turn off on a guess: only the database's `charged: false` may; `true`, a pre-0275 database
 *    (PGRST202) and a lost label leave the reserve's count;
 *  - the three outcomes that are not vendor_error (not_configured, vendor_refused, output_too_long) labelled at all.
 * Scripted model and database; nothing leaves the process.
 */
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  llm: { ok: false, error: "vendor_unavailable", tokensIn: null, tokensOut: null } as Record<string, unknown>,
  label: { data: { charged: false }, error: null } as { data: unknown; error: unknown } | "throw",
  finishThrowsOn: null as string | null,
}));
vi.mock("@/lib/server/brain/llm", async () => {
  const real = await vi.importActual<typeof import("@/lib/server/brain/llm")>("@/lib/server/brain/llm");
  return { ...real, callChatModel: () => Promise.resolve(state.llm) };
});
const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
const { writeStoryboard } = await import("@/lib/server/brain/plan");
const { readScenario } = await import("@/lib/brain/logic");
const { planLimits } = await import("@/lib/brain/plan");
const { storyOutline } = await import("./helpers/storyFixtures");

const calls: [string, Record<string, unknown>][] = [];
const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
  calls.push([fn, args]);
  if (fn === "ai_chat_finish_turn" && state.finishThrowsOn && args.p_outcome === state.finishThrowsOn) throw new Error("socket hang up");
  if (fn === "ai_chat_reserve_turn") return { data: { call_id: "plan-call-7", used: 5, limit: 30 }, error: null };
  if (fn === "ai_chat_call_failure") {
    if (state.label === "throw") throw new Error("lost");
    return state.label;
  }
  return { data: null, error: null };
});
const slots = { kind: "short" as const, target_seconds: 40, aspect: "9:16" as const, style: "multfilm", language: "Uzbek" as const, audience: "oilalar" };
const outline = readScenario(storyOutline([10, 10, 10, 10]), slots, { outline: true })!;
const run = () => writeStoryboard({ supabase: { rpc } as never, sessionId: "s", model: "m" as never, endUser: "u",
  requestBase: "plxxxxxxxx", choiceStored: false, choiceText: "Far city", outline, slots, limits: planLimits(null, null, 40) });
const named = (fn: string) => calls.filter((c) => c[0] === fn).map((c) => c[1]);

beforeEach(() => {
  calls.length = 0;
  warn.mockClear();
  state.llm = { ok: false, error: "vendor_unavailable", tokensIn: null, tokensOut: null };
  state.label = { data: { charged: false }, error: null };
  state.finishThrowsOn = null;
});

describe("a plan call that failed at the vendor", () => {
  it.each([
    ["charged false", { data: { charged: false }, error: null }, 4],
    ["charged true", { data: { charged: true }, error: null }, 5],
    ["pre-0275", { data: null, error: { code: "PGRST202", message: "missing" } }, 5],
    ["refused", { data: null, error: { code: "NS409", message: "call_label_expired" } }, 5],
    ["lost", "throw", 5],
  ] as const)("%s: labelled on its own call with its own code; the quota drops a turn only on the database's 'not charged'", async (_n, label, used) => {
    state.label = label as typeof state.label;
    const r = await run();
    expect(r.ok).toBe(false);
    const res = (r as { res: Response }).res;
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toMatchObject({ error: "plan_failed", reason: "vendor_unavailable", quota: { used, limit: 30 } });
    expect(named("ai_chat_finish_turn")[0]).toMatchObject({ p_call: "plan-call-7", p_outcome: "vendor_error" });
    expect(named("ai_chat_call_failure")).toEqual([{ p_call: "plan-call-7", p_code: "vendor_unavailable" }]);
  });

  it.each(["not_configured", "vendor_refused", "output_too_long"])("%s takes no label", async (error) => {
    state.llm = { ok: false, error, tokensIn: null, tokensOut: null };
    await run();
    expect(named("ai_chat_call_failure")).toEqual([]);
  });
});

describe("the catch path after the vendor reported output (Lens/Breach on M1)", () => {
  // A plan call the vendor answered (tokens reported: paid), whose own finish then throws: the catch finishes vendor_error with
  // NULL tokens, which 0275 would forgive as "no output" (Lens L-M4). Fixed: the reported tokens reach that finish.
  it("finishes with the tokens the vendor reported", async () => {
    state.llm = { ok: true, text: "{}", tokensIn: 300, tokensOut: 50 };
    state.finishThrowsOn = "invalid_output";
    await run();
    const last = named("ai_chat_finish_turn").at(-1)!;
    expect(last).toMatchObject({ p_outcome: "vendor_error" });
    expect(last.p_tokens_out).toBe(50);
  });
});
