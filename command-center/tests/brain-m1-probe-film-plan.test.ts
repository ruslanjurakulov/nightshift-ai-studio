/**
 * Probe on Brain M1 (migration 0275): the film editor's "Write the storyboard with AI" when its OUTLINE call fails at the vendor
 * (lib/server/brain/film-plan.ts planFilm). The harness is brain-film-plan-route.test.ts's, copied (it is not exported); only the
 * describe block at the end is new. What would break, and which test says so:
 *  - the outline's vendor failure not labelled with its closed code, or on another call's id;
 *  - `charged` claimed without the database's word (pre-0275, a refused label, a lost one), or the quota taking a turn off on a guess;
 *  - the three outcomes that are not vendor_error labelled;
 *  - a model or vendor name reaching the body.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakePlanLease } from "./helpers/fakePlanLease";
import { createHash } from "node:crypto";

/**
 * /api/brain/film: the film editor's "Write the storyboard with AI" for ONE existing project, against a fake database and a fake
 * model. What breaks if these fail: a person's scenes are written over; an edit made while the plan wrote is lost; a 180 s project
 * becomes another length; two presses (or a refresh) write two storyboards and take every turn twice; a refused gate, a missing
 * plan, a dead model or the cap still spends a turn; the project's own text gets a price, a link or a vendor's name into a scene.
 */

vi.mock("server-only", () => ({}));
const ref = (id: string) => createHash("md5").update(`nightshift-chat-model:${id}`).digest("hex");

const lease = fakePlanLease();
const ORG = "11111111-2222-3333-4444-555555555555";
const FILM = "bbbbbbbb-0000-4000-8000-000000000002";
const SESSION = "aaaaaaaa-0000-4000-8000-000000000001";

const row = (id: string, name: string, cap: "i2v" | "t2i" | "edit", durations: number[], maxPrompt = 2000) => ({
  id, display_name: name, provider: "x", availability: "ga", verified_at: "2026-11-01", credit_unit: cap === "i2v" ? "second" : "image",
  credits_per_unit: 1, capabilities: [cap], takes_negative_prompt: false,
  spec: { output: cap === "i2v" ? "video" : "image", unit: cap === "i2v" ? "second" : "image", limits: { max_prompt_chars: maxPrompt, max_concurrent_per_org: 2 }, durations_s: durations },
});

type Part = { id: string; seconds: number };
type Plan = (parts: Part[], data: Record<string, unknown>) => Record<string, unknown>;
type Outline = (data: Record<string, unknown>) => Record<string, unknown>;

/** A plan call that obeys: each chapter as ~10 s scenes adding up exactly; the first has a line. */
const exact: Plan = (parts, data) => ({ ok: true, tokensIn: 100, tokensOut: 200, text: JSON.stringify({ chapters: parts.map((p) => {
  const room = Math.max(1, Math.floor(Number((data.limits as { max_scenes: number }).max_scenes) / parts.length));
  const k = Math.max(Math.ceil(p.seconds / 30), Math.min(room, Math.ceil(p.seconds / 10)));
  const lens = Array.from({ length: k }, (_, i) => Math.floor(p.seconds / k) + (i < p.seconds % k ? 1 : 0));
  return { id: p.id, scenes: lens.map((d, n) => ({ title: `${p.id}-${n}`, duration_s: d, visual_prompt: `shot of ${p.id}`, character_ids: ["c1"], location_id: "l1",
    dialogue: [] /* wordless: only speech "none" can be planned today (speechAllowed) */ })) };
}) }) });

/** An outline call that obeys: every chapter the server named, titled, with one beat. */
const outlineOk = (o: Record<string, unknown> = {}): Outline => (data) => ({ ok: true, tokensIn: 50, tokensOut: 80, text: JSON.stringify({
  title: "ignored", idea: "A guard must save a caravan.", story: { logline: "l", conflict: "c" },
  chapters: (data.chapters as Part[]).map((c, i) => ({ id: c.id, title: `Chapter ${i + 1}`, beats: [{ at_s: 0, text: "beat" }] })),
  characters: [{ id: "c1", name: "Aziz", description: "a guard", image_prompt: "guard" }],
  locations: [{ id: "l1", name: "Dune", description: "dunes", image_prompt: "dunes" }], props: [], ...o,
}) });

const state = {
  label: { data: { charged: false }, error: null } as { data: unknown; error: unknown } | "throw",
  finishThrowsOn: null as string | null,
  film: {} as Record<string, unknown>,
  scenes: [] as unknown[],
  version: 3,
  quota: { used: 3, limit: 30 } as Record<string, unknown>,
  catalogue: { i2v: [row("minimax-h3", "MiniMax H3", "i2v", [6, 10])], t2i: [row("openai-gpt-image-2.6-sunburst", "Sunburst", "t2i", [])], edit: [] as unknown[] },
  sessions: [] as Record<string, unknown>[],
  last: null as Record<string, unknown> | null,
  saveError: null as null | { code?: string; message: string },
  /** Called right before save_film: what happens meanwhile (another tab taking the lease over). */
  beforeSave: null as null | (() => void),
  plan: exact as Plan,
  outline: outlineOk(),
  /** The owner's chat model on sale (sellable_models, describe). */
  chatOnSale: true,
  /** What ai_chat_start refuses with, when it does. */
  startError: null as null | { code?: string; message: string },
  /** Runs inside ai_chat_quota (the precheck): the clock moving on while it waits. */
  onQuota: null as null | (() => void),
  /** The project's version moves on when the lease is granted (an edit landing between the first read and the plan). */
  bumpOnBegin: false,
  /** Which reserve (1-based) answers without a call id: a reservation that cannot be read. */
  unreadableReserve: 0,
};
const rpc = vi.fn();
const llm = vi.fn();
let reserved = 0;

function table(name: string) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "neq", "is", "order", "limit", "in"]) b[m] = () => b;
  b.then = (resolve: (v: unknown) => void) => {
    if (name === "ai_chat_sessions") return resolve({ data: state.sessions, error: null });
    if (name === "ai_chat_messages") return resolve({ data: state.last ? [state.last] : [], error: null });
    return resolve({ data: [], error: null });
  };
  return b;
}

const client = {
  from: (t: string) => table(t),
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpc(fn, args);
    if (fn === "ai_chat_plan_begin" && state.bumpOnBegin) state.version += 1;
    const leased = lease.rpc(fn, args);
    if (leased) return leased;
    if (fn === "film_json") {
      return { data: { film: { id: FILM, org_id: ORG, channel_id: "chan-1", title: "The lost caravan", source_kind: "topic", source_text: "A guard and a caravan in the desert.",
                               language: "en", aspect: "9:16", target_seconds: 180, status: "draft", version: state.version, clip_model: null, keyframe_model: null, ...state.film },
                       editable: true, scenes: state.scenes, totals: { scenes: state.scenes.length }, limits: { max_shots: 3 } }, error: null };
    }
    if (fn === "sellable_models") {
      const cap = args.p_capability as "i2v" | "t2i" | "edit" | "describe";
      if (cap === "describe") return { data: state.chatOnSale ? [{ id: "anthropic-claude-sonnet-5-5" }] : [], error: null };
      return { data: state.catalogue[cap], error: null };
    }
    if (fn === "ai_chat_quota") {
      state.onQuota?.();
      return { data: { ...state.quota, model_ref: ref("anthropic-claude-sonnet-5-5") }, error: null };
    }
    if (fn === "ai_chat_finish_turn" && state.finishThrowsOn && args.p_outcome === state.finishThrowsOn) throw new Error("socket hang up");
    if (fn === "ai_chat_call_failure") {
      if (state.label === "throw") throw new Error("lost");
      return state.label;
    }
    if (fn === "ai_chat_start") return state.startError ? { data: null, error: state.startError } : { data: SESSION, error: null };
    if (fn === "ai_chat_save_brief") {
      const marker = (args.p_brief as { film_plan?: { film_id?: string } }).film_plan;
      if (marker && !state.sessions.length) state.sessions = [{ id: args.p_session, org_id: ORG, created_by: "user-1", step: "ready" }];
      return { data: null, error: null };
    }
    if (fn === "ai_chat_reserve_turn") {
      reserved += 1;
      if (reserved === state.unreadableReserve) return { data: { used: 3 + reserved, limit: 30 }, error: null };
      return { data: { call_id: `call-${reserved}`, used: 3 + reserved, limit: 30 }, error: null };
    }
    if (fn === "save_film") {
      state.beforeSave?.();
      if (state.saveError) return { data: null, error: state.saveError };
      return { data: { film: { id: FILM, version: state.version + 1 } }, error: null };
    }
    return { data: null, error: null };
  },
};

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client, getUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true, role: "editor", orgId: ORG, source: "org" }) }));
vi.mock("@/lib/server/same-origin", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/server/age", () => ({ readAgeState: async () => "adult" }));
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => "en" }));
vi.mock("@/lib/server/films", () => ({ filmGateFor: async () => ({ ok: true, supabase: client, userId: "user-1" }) }));
const gate = { refusal: null as null | { status: number; error: string } };
vi.mock("@/lib/server/brain/google-gate", () => ({ chatModelGate: async () => gate.refusal }));
vi.mock("@/lib/server/brain/llm", async () => {
  const real = await vi.importActual<typeof import("@/lib/server/brain/llm")>("@/lib/server/brain/llm");
  const { FILM_OUTLINE_SYSTEM_PROMPT } = await vi.importActual<typeof import("@/lib/brain/prompt")>("@/lib/brain/prompt");
  return {
    ...real, chatModelConfigured: () => true,
    callChatModel: async (...a: unknown[]) => {
      llm(...a);
      const data = JSON.parse(String(a[2]).split("\n").slice(1).join("\n")) as Record<string, unknown>;
      if (a[1] === FILM_OUTLINE_SYSTEM_PROMPT) return state.outline(data);
      const parts = (data.write_chapters as Part[]).map((p) => ({ id: p.id, seconds: p.seconds }));
      return state.plan(parts, data);
    },
  };
});

const { GET, POST } = await import("@/app/api/brain/film/route");
const press = () => POST(new Request("https://x/api/brain/film", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ film: FILM }) }));
const read = () => GET(new Request(`https://x/api/brain/film?film=${FILM}`));
const called = (fn: string) => rpc.mock.calls.filter((c) => c[0] === fn).map((c) => c[1] as Record<string, unknown>);
/** No turn, no vendor call, no conversation, nothing written: what every refusal before the plan must leave. */
const nothingSpent = () => {
  expect(called("ai_chat_reserve_turn")).toHaveLength(0);
  expect(llm).not.toHaveBeenCalled();
  expect(called("save_film")).toHaveLength(0);
  expect(called("ai_chat_start")).toHaveLength(0);
};
/** Never anything that prices, holds, starts or publishes (CLAUDE.md rule 3). */
const nothingPriced = () => {
  for (const fn of ["quote_film", "start_film", "credit_hold", "credit_capture", "approve_video_publish"]) expect(called(fn)).toHaveLength(0);
};

beforeEach(() => {
  lease.reset();
  rpc.mockReset();
  llm.mockReset();
  process.env.NIGHTSHIFT_AI_CHAT = "orgs";
  process.env.NIGHTSHIFT_AI_CHAT_ORGS = ORG;
  state.film = {};
  state.scenes = [];
  state.version = 3;
  state.quota = { used: 3, limit: 30 };
  state.catalogue = { i2v: [row("minimax-h3", "MiniMax H3", "i2v", [6, 10])], t2i: [row("openai-gpt-image-2.6-sunburst", "Sunburst", "t2i", [])], edit: [] };
  state.sessions = [];
  state.last = null;
  state.saveError = null;
  state.beforeSave = null;
  state.plan = exact;
  state.outline = outlineOk();
  state.chatOnSale = true;
  state.startError = null;
  state.onQuota = null;
  state.bumpOnBegin = false;
  state.unreadableReserve = 0;
  gate.refusal = null;
  reserved = 0;
});

beforeEach(() => {
  state.label = { data: { charged: false }, error: null };
  state.finishThrowsOn = null;
});

describe("the outline call failed at the vendor (0275)", () => {
  const failing = (error: string, tokensOut: number | null = null): Outline => () => ({ ok: false, error, tokensIn: null, tokensOut });

  it.each([
    ["charged false", { data: { charged: false }, error: null }, { charged: false }, 3],
    ["charged true", { data: { charged: true }, error: null }, { charged: true }, 4],
    ["pre-0275", { data: null, error: { code: "PGRST202", message: "missing" } }, {}, 4],
    ["refused", { data: null, error: { code: "NS409", message: "call_label_expired" } }, {}, 4],
    ["lost", "throw", {}, 4],
  ] as const)("%s: labelled on the outline's own call, `charged` only on the database's word", async (_n, label, extra, used) => {
    state.label = label as typeof state.label;
    state.outline = failing("vendor_unavailable");
    const res = await press();
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body).toMatchObject({ error: "plan_failed", reason: "vendor_unavailable", step: null, quota: { used } });
    if ("charged" in extra) expect(body.charged).toBe(extra.charged);
    else expect(body).not.toHaveProperty("charged");
    expect(called("ai_chat_finish_turn")[0]).toMatchObject({ p_call: "call-1", p_outcome: "vendor_error" });
    expect(called("ai_chat_call_failure")).toEqual([{ p_call: "call-1", p_code: "vendor_unavailable" }]);
    // One turn for the outline, none for the plan's windows.
    expect(called("ai_chat_reserve_turn")).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/anthropic|claude|sonnet|openai|gemini/i);
    nothingPriced();
  });

  it.each(["not_configured", "vendor_refused", "output_too_long"])("%s takes no label and claims nothing", async (error) => {
    state.outline = failing(error);
    const body = await (await press()).json();
    expect(called("ai_chat_call_failure")).toEqual([]);
    expect(body).not.toHaveProperty("charged");
  });
});

describe("the outline's catch path after the vendor reported output (Lens/Breach on M1)", () => {
  // The outline call answered (tokens reported: paid), and its own "ok" finish throws: a catch that finished vendor_error with NULL
  // tokens would be forgiven by 0275 as "no output" (Lens L-M4). The tokens it reported reach the catch's finish: it stays charged.
  it("finishes with the tokens the vendor reported", async () => {
    state.finishThrowsOn = "ok";
    const res = await press();
    expect(res.status).toBe(502);
    const last = called("ai_chat_finish_turn").at(-1)!;
    expect(last).toMatchObject({ p_call: "call-1", p_outcome: "vendor_error" });
    expect(last.p_tokens_out).toBe(80);
  });
});
