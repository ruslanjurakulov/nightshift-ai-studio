/**
 * 0272 (docs/studio/S9_PARAM_PARITY.md §6) at the routes: the quote now refuses what the worker would refuse, and each refusal is
 * one sentence that names the fix. What crosses the web route (/api/creative/quote) and the public API (/v1/creative/quote) must
 * keep that sentence word for word (a caller acts on it), give prompt_required its own 422 on the web, and never hand the caller's
 * words back in a refusal (they would be shown or logged as the server's own text).
 *
 * The database answers are what creative_refuse raises (message = the code, details = the 0272 sentence) and, for /v1, what
 * api_creative_refusal (0192) builds from them. The SQL itself is measured in tests/security/test_sec_param_parity*.py.
 *
 * What would break without these: a route that maps prompt_required to a generic 400; a detail truncated, rewritten or dropped on
 * the way out; a refusal body that carries params.prompt back; zero-width words priced on the web because the route's own check
 * used String.trim().
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  rpc: vi.fn(async (_fn: string, _args?: unknown) => ({ data: null as unknown, error: null as unknown })),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/server/audit", () => ({ logAudit: async () => {} }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: { id: ORG } }) }));
vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => ({ id: "u1" }),
  createClient: async () => ({ rpc: h.rpc }),
}));

const ORG = "11111111-1111-4111-8111-111111111111";
const PIC = "55555555-5555-4555-8555-555555555555";
// A marker no sentence of ours contains: if it shows up in a response, the caller's text was echoed.
const MARKER = "PROBE-ECHO-7f3a";

const quoteRoute = await import("@/app/api/creative/quote/route");
const { quoteCreative } = await import("@/lib/api/operations");
const { toWire } = await import("@/lib/api/http");

// The 0272 sentences, as supabase/migrations/0272_param_parity.sql formats them for these models.
const SENTENCE = {
  shape: "minimax-h3 keeps the picture's own shape for i2v; remove the shape",
  words: "minimax-h3 needs words for i2v; describe the motion or the shot",
  luma: "luma-ray-3.2 makes i2v clips of 5 seconds only; choose one of those lengths",
  pika: "pika-pikaframes needs a last picture as well as the first; add an end frame (end_asset_id)",
  blank: "prompt is required: white space and invisible characters are not words; write them, or leave prompt out where it is optional",
} as const;

const H3_ROW = { id: "minimax-h3", display_name: "MiniMax H3", spec: { inputs: { image_refs_max: 1, prompt_required: ["t2v", "i2v"] } } };

/** What the next quote_creative_job call raises (null = it prices). */
let refusal: { message: string; details: string } | null = null;
let sellable: { data: unknown; error: unknown } = { data: [H3_ROW], error: null };

beforeEach(() => {
  refusal = null;
  sellable = { data: [H3_ROW], error: null };
  h.rpc.mockReset().mockImplementation(async (fn: string) => {
    if (fn === "sellable_models") return sellable;
    if (fn === "quote_creative_job")
      return refusal
        ? { data: null, error: { code: "NS400", message: refusal.message, details: refusal.details } }
        : { data: { credits: 7, model: "minimax-h3", capability: "i2v", available: 100 }, error: null };
    return { data: [], error: null };
  });
});

function post(body: unknown) {
  return new Request("https://nightshift.test/api/creative/quote", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://nightshift.test" },
    body: JSON.stringify(body),
  });
}
const i2v = (model: string, params: Record<string, unknown>) => ({ org_id: ORG, capability: "i2v", model, params: { source_asset_id: PIC, ...params } });
const dbFns = () => h.rpc.mock.calls.map(([f]) => f);

describe("web /api/creative/quote: 0272 refusals", () => {
  it("prompt_required from the database is a 422 with the sentence verbatim, not a generic invalid_params", async () => {
    // The route's own check cannot read the models here, so the database's refusal is the one that answers.
    sellable = { data: null, error: { message: "down" } };
    refusal = { message: "prompt_required", details: SENTENCE.words };
    const res = await quoteRoute.POST(post(i2v("minimax-h3", { prompt: "​⁠" })));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "prompt_required", detail: SENTENCE.words });
  });

  it("zero-width-only words for MiniMax H3 are refused by the route itself (422), before any price is asked", async () => {
    for (const prompt of ["​", "﻿‍", " ⁠ ", "　 "]) {
      h.rpc.mockClear();
      const res = await quoteRoute.POST(post(i2v("minimax-h3", { prompt })));
      expect(res.status, JSON.stringify(prompt)).toBe(422);
      const body = await res.json();
      expect(body).toMatchObject({ error: "prompt_required", model: "minimax-h3" });
      expect(String(body.detail)).toContain("MiniMax H3");
      expect(dbFns()).not.toContain("quote_creative_job");
    }
  });

  it.each([
    ["G2 shape", "minimax-h3", { prompt: `slow push ${MARKER}`, aspect_ratio: "16:9" }, SENTENCE.shape],
    ["G4 length", "luma-ray-3.2", { prompt: `the fox turns ${MARKER}`, duration_s: 10 }, SENTENCE.luma],
    ["G5 end frame", "pika-pikaframes", { prompt: `walks to the gate ${MARKER}` }, SENTENCE.pika],
    ["BR-0272-01 blank", "luma-ray-3.2", { prompt: "​​" }, SENTENCE.blank],
  ])("%s: invalid_params is a 400 that carries the 0272 sentence verbatim", async (_name, model, params, sentence) => {
    refusal = { message: "invalid_params", details: sentence };
    const res = await quoteRoute.POST(post(i2v(model, params)));
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(JSON.parse(text)).toEqual({ error: "invalid_params", detail: sentence });
    expect(dbFns()).toContain("quote_creative_job");
  });

  it("no refusal body echoes the caller's words, Unicode and a very long prompt included", async () => {
    const prompts = [`${MARKER} обычный промпт`, `${MARKER} oʻzbekcha 🎬`, `${MARKER} ${"x".repeat(1900)}`];
    for (const [message, details] of [["invalid_params", SENTENCE.shape], ["prompt_required", SENTENCE.words]] as const) {
      for (const prompt of prompts) {
        refusal = { message, details };
        sellable = { data: null, error: { message: "down" } };
        const res = await quoteRoute.POST(post(i2v("minimax-h3", { prompt, aspect_ratio: "16:9" })));
        expect(res.status).toBeGreaterThanOrEqual(400);
        const text = await res.text();
        expect(text).not.toContain(MARKER);
        expect(text).not.toContain("oʻzbekcha");
      }
    }
  });
});

// ── /v1/creative/quote ────────────────────────────────────────────────────────

/** api_creative_refusal (0192) for an NS400 word it has no branch for: 400 invalid_params, the database's sentence as `detail`. */
const apiRefusal = (detail: string) => ({
  ok: false,
  status: 400,
  error: { code: "invalid_params", message: "The request has a parameter this API does not accept.", detail },
});

function v1(answer: unknown) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    return { data: answer, error: null };
  };
  return { c: { keyHash: "b".repeat(64), requestId: "req_probe", rpc, backend: "queue" as const, downloads: false }, calls };
}

describe("/v1/creative/quote: 0272 refusals", () => {
  it.each([
    ["G2 shape", "minimax-h3", { prompt: `slow push ${MARKER}`, aspect_ratio: "16:9" }, SENTENCE.shape],
    ["G3 words", "minimax-h3", { prompt: "​" }, SENTENCE.words],
    ["G4 length", "luma-ray-3.2", { prompt: `the fox turns ${MARKER}`, duration_s: 10 }, SENTENCE.luma],
    ["G5 end frame", "pika-pikaframes", { prompt: `walks ${MARKER}` }, SENTENCE.pika],
  ])("%s: the database's sentence reaches the caller verbatim, and the caller's words do not", async (_name, model, params, sentence) => {
    const { c, calls } = v1(apiRefusal(sentence));
    const r = await quoteCreative(c, { capability: "i2v", model, params: { source_asset_id: PIC, ...params } });
    expect(r.ok).toBe(false);
    // The request reached the database as sent: the shape and the length are the database's to refuse, not stripped here.
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe("api_creative_quote");
    expect(calls[0].args.p_params).toMatchObject(params);
    const wire = toWire(r, "req_probe");
    expect(wire.status).toBe(400);
    const text = JSON.stringify(wire.body);
    expect(text).toContain(JSON.stringify(sentence).slice(1, -1));
    expect(text).not.toContain(MARKER);
  });
});
