import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePlanLease } from "./helpers/fakePlanLease";
const lease = fakePlanLease();

/**
 * Probe on 0276's turn route (fakes only; the harness is tests/brain-story-route.test.ts's, with throws added). What would break
 * without these: a vendor-paid call left pending when the BRIEF is too large, its end refused, or anything on the way throws; the
 * size check running after the stored sheets are read or the "ok" is sent; a person charged nothing for a paid call, or charged
 * for one never sent; and (Lens L5) the invalid_film_link remedy, "choose the scenario again", that cannot work.
 */

vi.mock("server-only", () => ({}));
import { createHash } from "node:crypto";
const ref = (id: string) => createHash("md5").update(`nightshift-chat-model:${id}`).digest("hex");

const ORG = "11111111-2222-3333-4444-555555555555";
const SESSION = "aaaaaaaa-0000-0000-0000-000000000001";
const FILM = "bbbbbbbb-0000-0000-0000-000000000002";
const FULL_SHORT = { kind: "short", target_seconds: 60, aspect: "9:16", style: "noir", language: "English", audience: "teens" };
const scen = (o: Record<string, unknown> = {}) => ({ title: "T", idea: "I", story: { logline: "", conflict: "" }, credits: 1,
  scenes: [{ title: "a", duration_s: 30, visual_prompt: "v1" }, { title: "b", duration_s: 30, visual_prompt: "v2" }], ...o });

const state = {
  onSale: ["anthropic-claude-sonnet-5-5"],
  reserve: { data: { call_id: "call-1", used: 3, limit: 30 }, error: null } as { data: unknown; error: unknown },
  session: null as Record<string, unknown> | null,
  payload: null as unknown,
  llm: { ok: true, text: "", tokensIn: 10, tokensOut: 20 } as Record<string, unknown>,
  filmOpen: true,
  /** Answers given in order before state.llm (a re-ask's second answer). */
  queue: [] as Record<string, unknown>[],
  /** save_film's scenes (0166 film_read), when a test needs them. */
  savedScenes: null as { id: string; position: number }[] | null,
  /** ai_chat_save_sheets' answer (0276); null answers like any other call here (applied, nothing to say). */
  sheetsAnswer: null as { data: unknown; error: unknown } | null,
  /** create_film_draft answers with these scenes: the draft already has a storyboard (a choice made again). */
  draftScenes: null as unknown[] | null,
  /** The re-read of the stored sheets just before the write (storedSheets) throws. */
  storedThrows: false,
};
const rpc = vi.fn();
const reads = { stored: 0 };
const llm = vi.fn();

function table(name: string) {
  const b: Record<string, unknown> = {};
  let cols = "";
  for (const m of ["eq", "in", "order", "limit", "not", "gte", "neq", "is"]) b[m] = () => b;
  b.select = (c: string) => { cols = c; return b; };
  b.maybeSingle = async () => {
    if (name === "ai_chat_sessions" && cols === "brief") { reads.stored += 1; if (state.storedThrows) throw new Error("socket hang up"); }
    if (name === "ai_chat_sessions") return { data: state.session, error: null };
    if (name === "channels") return { data: { org_id: ORG, name: "Chan" }, error: null };
    return { data: null, error: null };
  };
  b.then = (resolve: (v: unknown) => void) =>
    resolve({ data: name === "ai_chat_messages" ? [{ role: "user", content: "hi", payload: state.payload }] : [], error: null });
  return b;
}
const client = {
  from: (t: string) => table(t),
  rpc: async (fn: string, args: unknown) => {
    rpc(fn, args);
    if (fn === "ai_chat_finish_turn" && size.throwOn.includes(String((args as { p_outcome?: string }).p_outcome))) throw new Error("fetch failed");
    const leased = lease.rpc(fn, args as Record<string, unknown>);
    if (leased) return leased;
    if (fn === "sellable_models") return { data: state.onSale.map((id) => ({ id })), error: null };
    if (fn === "ai_chat_reserve_turn") return state.reserve;
    // The owner's model reaches the server only as a reference (0199): never the id a member could read.
    if (fn === "ai_chat_quota") return { data: { used: 3, limit: 30, model_ref: ref("anthropic-claude-sonnet-5-5") }, error: null };
    if (fn === "create_film_draft") return { data: { film: { id: FILM, version: 1 }, ...(state.draftScenes ? { scenes: state.draftScenes } : {}) }, error: null };
    if (fn === "save_film") return { data: { film: { id: FILM, version: 2 }, ...(state.savedScenes ? { scenes: state.savedScenes } : {}) }, error: null };
    if (fn === "quote_film") return { data: { priced: true, total: 240, quote_id: `fq-2-${"a".repeat(32)}`, startable: true, available: 500 }, error: null };
    if (fn === "ai_chat_save_sheets" && state.sheetsAnswer) return state.sheetsAnswer;
    // Before 0276 the database has no brief_too_large outcome: finish_turn refuses it as invalid_params.
    if (fn === "ai_chat_finish_turn" && size.finishError && (args as { p_outcome?: string }).p_outcome === "brief_too_large") {
      return { data: null, error: { code: "NS400", message: "invalid_params" } };
    }
    if (fn === "ai_chat_finish_turn" && size.okError && (args as { p_outcome?: string }).p_outcome === "ok") return { data: null, error: size.okError };
    if (fn === "ai_chat_finish_turn" && size.restError && (args as { p_outcome?: string }).p_outcome !== "ok") return { data: null, error: size.restError };
    return { data: null, error: null };
  },
};

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client, getUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true, role: "editor", orgId: ORG, source: "org" }) }));
vi.mock("@/lib/server/same-origin", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/server/age", () => ({ readAgeState: async () => "adult" }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: { id: ORG, role: "owner" } }) }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/server/films", () => ({
  filmGate: async () => (state.filmOpen ? { ok: true, supabase: client, userId: "user-1" } : { ok: false, response: new Response(null, { status: 404 }) }),
}));
vi.mock("@/lib/server/brain/facts", () => ({
  readChannelFacts: async () => ({ state: "none", source: null, name: "Chan", statuses: {}, ownRecent: [], competitorTop: [], audienceAsks: [] }),
}));
vi.mock("@/lib/server/brain/quote", () => ({
  chatPricing: async () => ({ ok: true, spendable: 100, quote: async (l: number) => ({ ok: true, credits: ({ 60: 30, 180: 80, 300: 130 } as Record<number, number>)[l] ?? 999 }) }),
}));
/** When set, the turn's BRIEF measures over the database's 262144 bytes (lib/brain/brief-size), whatever it holds. */
const size = vi.hoisted(() => ({ over: false, finishError: false,
  /** The database's answer to finish_turn's "ok" (a refusal rolls the whole call back: it stays pending). */
  okError: null as { code: string; message: string } | null,
  /** The answer to every other finish_turn, to see a fallback that fails. */
  restError: null as { code: string; message: string } | null,
  /** finish_turn outcomes whose call throws (a dropped connection), not answered with an error. */
  throwOn: [] as string[],
  /** The vendor call itself throws. */
  llmThrows: false }));
vi.mock("@/lib/brain/brief-size", async () => {
  const real = await vi.importActual<typeof import("@/lib/brain/brief-size")>("@/lib/brain/brief-size");
  return { ...real, briefBytes: (b: unknown) => (size.over ? real.BRIEF_MAX_BYTES + 1 : real.briefBytes(b)) };
});
vi.mock("@/lib/server/brain/llm", async () => {
  const real = await vi.importActual<typeof import("@/lib/server/brain/llm")>("@/lib/server/brain/llm");
  return { ...real, chatModelConfigured: () => true, callChatModel: (...a: unknown[]) => { llm(...a); if (size.llmThrows) return Promise.reject(new Error("ECONNRESET")); return Promise.resolve(state.queue.length ? state.queue.shift()! : state.llm); } };
});

const { POST: routePost } = await import("@/app/api/brain/turn/route");
// The parity suite (tests/helpers/brainStreamParity): JSON as written, or streamed with end.body read as the answer.
const { viaMode } = await import("./helpers/brainStreamParity");
const POST = (r: Request) => viaMode(routePost, r);
const post = (body: unknown) => POST(new Request("https://x/api/brain/turn", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
const turn = () => post({ action: "turn", session: SESSION, text: "a video like this" });
const called = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn);

beforeEach(() => {
  lease.reset();
  rpc.mockReset();
  llm.mockReset();
  process.env.NIGHTSHIFT_AI_CHAT = "orgs";
  process.env.NIGHTSHIFT_AI_CHAT_ORGS = ORG;
  state.onSale = ["anthropic-claude-sonnet-5-5"];
  state.reserve = { data: { call_id: "call-1", used: 3, limit: 30 }, error: null };
  state.session = { id: SESSION, org_id: ORG, channel_id: "chan-1", model: "anthropic-claude-sonnet-5-5", slots: {}, step: "asking", card: null, brief: {} };
  state.payload = null;
  state.filmOpen = true;
  state.queue = [];
  state.savedScenes = null;
  state.sheetsAnswer = null;
  size.over = false;
  size.finishError = false;
  size.okError = null;
  size.restError = null;
  size.throwOn = [];
  size.llmThrows = false;
  state.draftScenes = null;
  state.storedThrows = false;
  reads.stored = 0;
  state.llm = { ok: true, text: JSON.stringify({ reply: "Which kind?", slots: {}, card: { thread_title: "New video", question: "Long or short?", options: ["Long", "Short", "Not sure"] } }), tokensIn: 10, tokensOut: 20 };
});


const finishes = () => called("ai_chat_finish_turn").map((c) => c[1] as { p_call: string; p_outcome: string; p_tokens_in: number | null; p_tokens_out: number | null; p_brief: unknown });
/** The finish calls the (fake) database accepted: the call's recorded end. Refused or thrown ones leave it pending. */
const accepted = () => finishes().filter((f) => {
  if (size.throwOn.includes(f.p_outcome)) return false;
  if (f.p_outcome === "ok") return !size.okError;
  if (f.p_outcome === "brief_too_large" && size.finishError) return false;
  return !size.restError;
});
const silenced = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

describe("brief_too_large is measured before anything is read again or written", () => {
  it("the stored sheets are never re-read, 'ok' is never sent, and no BRIEF or sheets writer is called", async () => {
    size.over = true;
    const res = await turn();
    expect(res.status).toBe(422);
    expect(reads.stored).toBe(0);
    expect(finishes().map((f) => f.p_outcome)).toEqual(["brief_too_large"]);
    expect(called("ai_chat_save_brief")).toHaveLength(0);
    expect(called("ai_chat_save_sheets")).toHaveLength(0);
  });

  it("a BRIEF under the limit re-reads the stored sheets once, then sends 'ok' (the order the check relies on)", async () => {
    const res = await turn();
    expect(res.status).toBe(200);
    expect(reads.stored).toBe(1);
    expect(finishes().map((f) => f.p_outcome)).toEqual(["ok"]);
  });

  it("the person is charged the paid call: the quota is the reserve's, never handed one back", async () => {
    size.over = true;
    const body = await (await turn()).json();
    expect(body.quota).toEqual({ used: 3, limit: 30, trial_left: null });
  });
});

describe("every paid call ends, on every error path", () => {
  it("brief_too_large refused and its output_too_long fallback refused too: logged by codes, never silent", async () => {
    size.over = true;
    size.finishError = true;
    size.restError = { code: "NS404", message: "call_not_found" };
    const spy = silenced();
    try {
      const res = await turn();
      expect((await res.json()).error).toBe("brief_too_large");
      expect(finishes().map((f) => f.p_outcome)).toEqual(["brief_too_large", "output_too_long"]);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining("a paid call could not be ended"), "output_too_long", "NS400", "NS404");
    } finally {
      spy.mockRestore();
    }
  });

  it("brief_too_large's finish throws (a dropped connection): the call is ended vendor_error, charged, answered 503", async () => {
    size.over = true;
    size.throwOn = ["brief_too_large"];
    const res = await turn();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe("unavailable");
    expect(body.quota.used).toBe(3);
    expect(accepted().map((f) => f.p_outcome)).toEqual(["vendor_error"]);
  });

  // 0275 (L-M4): a catch path keeps the tokens the vendor reported, so the ended call is charged by what was measured, not unknown.
  it("'ok' throws: ended vendor_error with the vendor's reported tokens (0275), never left pending, charged", async () => {
    size.throwOn = ["ok"];
    const res = await turn();
    expect(res.status).toBe(503);
    expect((await res.json()).quota.used).toBe(3);
    const ends = accepted();
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ p_outcome: "vendor_error", p_tokens_in: 10, p_tokens_out: 20 });
  });

  it("the stored sheets' re-read throws before 'ok': the paid call is still ended vendor_error, 'ok' never sent", async () => {
    state.storedThrows = true;
    const res = await turn();
    expect(res.status).toBe(503);
    expect(finishes().map((f) => f.p_outcome)).toEqual(["vendor_error"]);
  });

  it("23514's output_too_long fallback throws: the catch still tries vendor_error, and the turn answers 503", async () => {
    size.okError = { code: "23514", message: "check" };
    size.throwOn = ["output_too_long"];
    const res = await turn();
    expect(res.status).toBe(503);
    expect(finishes().map((f) => f.p_outcome)).toEqual(["ok", "output_too_long", "vendor_error"]);
    expect(accepted().map((f) => f.p_outcome)).toEqual(["vendor_error"]);
  });

  it("a non-23514 refusal whose vendor_error end also throws answers 503 rather than crashing the route", async () => {
    size.okError = { code: "XX000", message: "boom" };
    size.throwOn = ["vendor_error"];
    const res = await turn();
    expect(res.status).toBe(503);
    expect(finishes().map((f) => f.p_outcome)).toEqual(["ok", "vendor_error", "vendor_error"]);
  });

  it("the trigger's own brief_too_large refusal of 'ok' (NS400) is answered by its remedy, and the paid call is ended", async () => {
    size.okError = { code: "NS400", message: "brief_too_large" };
    const res = await turn();
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("brief_too_large");
    expect(finishes().map((f) => [f.p_outcome, f.p_tokens_in, f.p_tokens_out])).toEqual([["ok", 10, 20], ["vendor_error", 10, 20]]);
  });

  it("the vendor call throws: ended vendor_error (the vendor may have been paid), charged", async () => {
    size.llmThrows = true;
    const res = await turn();
    expect(res.status).toBe(503);
    expect((await res.json()).quota.used).toBe(3);
    expect(finishes().map((f) => [f.p_outcome, f.p_tokens_in])).toEqual([["vendor_error", null]]);
  });

  it("every finish names the reserved call, whatever path it took", async () => {
    size.over = true;
    size.finishError = true;
    await turn();
    expect(new Set(finishes().map((f) => f.p_call))).toEqual(new Set(["call-1"]));
  });
});

describe("Lens L5: the invalid_film_link remedy ('choose the scenario again') has to rewrite the link", () => {
  const quiet = (t: string) => ({ title: t, duration_s: 30, visual_prompt: "v", speech: "none" });
  const choose = (step = "proposing", brief: unknown = {}, index = 0) => {
    state.session = { ...state.session!, slots: FULL_SHORT, step, brief };
    state.payload = { scenarios: [scen({ scenes: [quiet("a"), quiet("b")] }), scen({ title: "Y", idea: "Other", scenes: [quiet("c"), quiet("d")] })] };
    state.savedScenes = [{ id: "dddddddd-0000-4000-8000-000000000901", position: 0 }, { id: "dddddddd-0000-4000-8000-000000000902", position: 1 }];
    return post({ action: "choose", session: SESSION, index });
  };
  /** The BRIEF the last choice saved (ai_chat_save_brief), as the row now holds it. */
  const savedBrief = () => (called("ai_chat_save_brief").at(-1)![1] as { p_brief: unknown }).p_brief;

  it("the first choice's refused link is said by name (precondition)", async () => {
    state.sheetsAnswer = { data: null, error: { code: "NS400", message: "invalid_film_link" } };
    expect((await choose()).status).toBe(422);
  });

  it("choosing again, the draft now holding its storyboard, writes the film link", async () => {
    state.sheetsAnswer = { data: null, error: { code: "NS400", message: "invalid_film_link" } };
    await choose();
    // With 0276 the row never got the link: its trigger keeps the BRIEF's copy out, and the writer refused it.
    const { film_link: _link, ...stored } = savedBrief() as Record<string, unknown>;
    // The same draft (create_film_draft is idempotent on its key), its scenes saved by the first choice.
    state.draftScenes = [{ id: "dddddddd-0000-4000-8000-000000000901", position: 0 }, { id: "dddddddd-0000-4000-8000-000000000902", position: 1 }];
    state.sheetsAnswer = { data: { ref_sheets: [], film_link: null }, error: null };
    rpc.mockClear();
    // The first choice saved the BRIEF as ready before its link was refused: the second choice starts from there.
    const again = await choose("ready", stored);
    expect(again.status).toBe(200);
    expect(called("save_film")).toHaveLength(0); // the hasScenes branch: nothing written over
    const links = called("ai_chat_save_sheets").map((c) => (c[1] as { p_film_link: unknown }).p_film_link);
    expect(links).toEqual([expect.objectContaining({ film_id: FILM })]);
  });

  it("choosing X, then Y whose draft already has scenes, never links Y's film to the BRIEF that still holds X (Lens on L5)", async () => {
    state.sheetsAnswer = { data: null, error: { code: "NS400", message: "invalid_film_link" } };
    await choose();
    const { film_link: _link, ...x } = savedBrief() as Record<string, unknown>;
    expect((x as { title?: string }).title).toBe("T");
    // Y's draft already carries a storyboard: the hasScenes branch re-prices it and writes no BRIEF, so the row still holds X.
    state.draftScenes = [{ id: "dddddddd-0000-4000-8000-000000000903", position: 0 }, { id: "dddddddd-0000-4000-8000-000000000904", position: 1 }];
    state.sheetsAnswer = { data: { ref_sheets: [], film_link: null }, error: null };
    rpc.mockClear();
    const y = await choose("ready", x, 1);
    expect(y.status).toBe(200);
    expect(called("save_film")).toHaveLength(0);
    expect(called("ai_chat_save_brief")).toHaveLength(0);
    expect(called("ai_chat_save_sheets")).toHaveLength(0);
  });
});
