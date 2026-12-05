import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCreative,
  listCreativeModels,
  oauthListCreativeModels,
  oauthQuoteCreative,
  quoteCreative,
  type ApiCaller,
  type Rpc,
} from "@/lib/api/operations";
import { apiError, type ApiResult } from "@/lib/api/http";

/**
 * 0267 (BR-S6-06) made `music` a capability the database knows, on the web only. The developer API, the key's MCP Studio tools and an
 * assistant's quote_creative must still refuse it with a 400 before any database function is asked, however the word is spelled: a
 * spelling the app passed through would reach SQL, where a routed door lower()s and btrim()s the capability (0075). The database's
 * own refusal is pinned in tests/security/test_sec_probe_music_0267.py; this pins that it is never the only one.
 */

const state = vi.hoisted(() => ({ calls: [] as { fn: string; args: Record<string, unknown> }[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/public-api", () => ({
  isCaller: (v: object) => "keyHash" in v,
  apiCaller: async (request: Request, requestId: string): Promise<ApiCaller | ApiResult> => {
    if (!request.headers.get("authorization")) return apiError(401, "invalid_api_key", "no key");
    const rpc: Rpc = async (fn, args) => {
      state.calls.push({ fn, args });
      return { data: { ok: true, status: 200, data: {} }, error: null };
    };
    return { keyHash: "b".repeat(64), requestId, rpc, backend: "queue", downloads: true };
  },
}));

const { POST } = await import("@/app/api/mcp/route");

const SONG = { prompt: "a calm solo piano piece" };
// Every spelling a client could send for music: case, padding, a control character, a Cyrillic look-alike, a zero-width tail.
const SPELLINGS = ["music", "MUSIC", "Music", " music", "music ", "\tmusic\n", "musіc", "music​"];

function caller() {
  const calls: string[] = [];
  const rpc: Rpc = async (fn) => {
    calls.push(fn);
    return { data: { ok: true, status: 200, data: { models: [] } }, error: null };
  };
  const c: ApiCaller = { keyHash: "b".repeat(64), requestId: "req_test", rpc, backend: "queue", downloads: false };
  return { c, calls };
}

/**
 * The canonical word is the Studio's capability, so refuseOffApiCapability answers it 400 capability_not_supported. Any other
 * spelling is not a capability at all: the Studio's parser answers it as it answers "teleport" (422 capability_not_supported). Both
 * are refusals before the database; what must never happen is a spelling that is neither and reaches SQL.
 */
function expectRefused(r: ApiResult, capability: string) {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  expect(r.ok ? null : r.code).toBe("capability_not_supported");
  expect(r.status).toBe(capability === "music" ? 400 : 422);
}

beforeEach(() => {
  state.calls = [];
});

describe("music never reaches the database through the API (0267, BR-S6-06)", () => {
  it.each(SPELLINGS)("quote and create refuse %j and ask nothing", async (capability) => {
    const { c, calls } = caller();
    const exact = { capability, model: "lab-song", params: SONG, max_credits: 3 };
    const results = [
      await quoteCreative(c, { capability, model: "lab-song", params: SONG }),
      await createCreative(c, exact, "k-exact"),
      ...(await Promise.all(
        ["auto", "cheap", "fast", "quality"].flatMap((mode) => [
          quoteCreative(c, { capability, params: SONG, mode }),
          createCreative(c, { ...exact, mode }, `k-${mode}`),
        ]),
      )),
    ];
    for (const r of results) expectRefused(r, capability);
    expect(calls).toEqual([]);
  });

  it.each(SPELLINGS)("an assistant's quote_creative refuses %j and asks nothing", async (capability) => {
    const { c, calls } = caller();
    const r = await oauthQuoteCreative(c, { capability, model: "lab-song", params: SONG });
    expectRefused(r, capability);
    expect(calls).toEqual([]);
  });

  it.each(SPELLINGS)("listing models for %j is a 400 invalid_params for a key and for an assistant, asking nothing", async (capability) => {
    const { c, calls } = caller();
    for (const r of [await listCreativeModels(c, capability), await oauthListCreativeModels(c, capability)])
      expect(r).toMatchObject({ ok: false, status: 400, code: "invalid_params" });
    expect(calls).toEqual([]);
  });

  it("a spelling of music is answered exactly as a capability nobody registered", async () => {
    const { c } = caller();
    const teleport = await quoteCreative(c, { capability: "teleport", model: "lab-song", params: SONG });
    for (const capability of SPELLINGS.filter((s) => s !== "music")) {
      const r = await quoteCreative(c, { capability, model: "lab-song", params: SONG });
      expect({ status: r.status, code: r.ok ? null : r.code }).toEqual({ status: teleport.status, code: teleport.ok ? null : teleport.code });
    }
  });

  it("a real API capability with the same padding still reaches the database once (the refusal is not a blanket one)", async () => {
    const { c, calls } = caller();
    await listCreativeModels(c, " TTS ");
    expect(calls).toEqual(["api_creative_models"]);
  });
});

describe("the key's MCP Studio tools refuse music before the database", () => {
  async function callTool(name: string, args: unknown) {
    const res = await POST(
      new Request("https://nightshift.test/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer nsk_live_" + "x".repeat(43) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
      }),
    );
    return (await res.json()) as { result?: { isError?: boolean }; error?: unknown };
  }

  it.each(SPELLINGS)("list_models, quote_generation and create_generation refuse %j", async (capability) => {
    const out = [
      await callTool("list_models", { capability }),
      await callTool("quote_generation", { capability, model: "lab-song", params: SONG }),
      await callTool("create_generation", { capability, model: "lab-song", params: SONG, max_credits: 3, idempotency_key: "k-mcp-1" }),
    ];
    for (const o of out) expect(o.result?.isError ?? Boolean(o.error), JSON.stringify(o)).toBe(true);
    expect(state.calls.filter((x) => x.fn !== "api_auth")).toEqual([]);
  });
});
