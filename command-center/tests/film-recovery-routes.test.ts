import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILM, ORG, withOrgSwitch } from "./films-fixtures";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ user: vi.fn(), client: vi.fn(), admin: vi.fn(), rate: vi.fn(), rpc: vi.fn(), segment: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getUser: h.user, createClient: h.client }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin }));
vi.mock("@/lib/orgs-server", async () => ({ getOrgContext: async () => (await import("./films-fixtures")).ORG_CONTEXT }));
vi.mock("@/lib/server/web-rate", async (orig) => ({ ...(await orig<typeof import("../lib/server/web-rate")>()), takeWebRate: h.rate }));

const quote = await import("../app/api/films/[id]/resume/quote/route");
const start = await import("../app/api/films/[id]/resume/start/route");
const SEGMENT = "787e1d2d-2b3f-4891-9a3a-9bf53ea39109";
const QID = `fq-3-${"c".repeat(32)}`;
const receipt = { quote_id: QID, idem: "film-0123456789abcdef", mode: "resume" };
const headers = { origin: "https://app.test", "sec-fetch-site": "same-origin", "content-type": "application/json" };
const post = (step: string, body: unknown, h = headers) =>
  new Request(`https://app.test/api/films/${FILM}/resume/${step}`, { method: "POST", headers: h, body: JSON.stringify(body) });
const OTHER_ORG = "15e24a3e-0025-4b4c-8e26-79eb330d443a";
let projectOrg = ORG;
const params = { params: Promise.resolve({ id: FILM }) };
const quoted = (extra: Record<string, unknown> = {}) => ({
  film_id: FILM, version: 3, purpose: "resume", resumed_from: SEGMENT, quote_id: QID,
  priced: true, total: 17, rerun: false, startable: true, may_start: true, exempt: false,
  lines: [{ line: "clip", params: { prompt: "private prompt" } }, { line: "assembly" }],
  carried: [{ take_id: "private", result_asset_id: "private" }], blocked_by: [], refusals: [],
  ...extra,
});

beforeEach(() => {
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  projectOrg = ORG;
  h.user.mockReset().mockResolvedValue({ id: "u1" });
  h.admin.mockReset().mockResolvedValue(false);
  h.rate.mockReset().mockResolvedValue("ok");
  h.rpc.mockReset();
  h.segment.mockReset().mockResolvedValue({ data: null, error: null });
  h.client.mockReset().mockResolvedValue({ rpc: h.rpc, from: withOrgSwitch((table) => {
    if (table !== "film_segments") throw Error(table);
    const query = { select: vi.fn(() => query), eq: vi.fn(() => query), maybeSingle: h.segment };
    return query;
  }, undefined, () => ({ data: { org_id: projectOrg }, error: null })) });
});
afterEach(() => vi.unstubAllEnvs());

function rpcAnswers(extra: Record<string, unknown> = {}, model = "ideogram-3") {
  h.rpc.mockImplementation(async (name) => {
    if (name === "quote_film_resume") return { data: quoted(extra), error: null };
    if (name === "film_json") return { data: { film: { id: FILM, clip_model: model }, scenes: [] }, error: null };
    return { data: { ok: true, id: SEGMENT, replayed: false, credit_ref: "credit-private", worker_id: "worker-private" }, error: null };
  });
}

describe("Film Studio recovery API", () => {
  it("quotes the member's film version and returns only the confirmation fields", async () => {
    rpcAnswers();
    const response = await quote.POST(post("quote", { version: 3, total: 1 }), params);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(h.rpc).toHaveBeenCalledWith("quote_film_resume", { p_film: FILM, p_version: 3 });
    expect(await response.json()).toEqual({ quote: {
      mode: "resume", from: SEGMENT, quoteId: QID, carried: 1, total: 17, exempt: false, startable: true, blockedBy: [],
    } });
  });

  it("gates real database refusals, and refuses a retry that carries an ineligible assembly", async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "forbidden" } });
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(403);
    rpcAnswers({ lines: [{ line: "assembly" }], rerun: true, assembly_retryable: false, blocked_by: [{ reason: "assembly_not_retryable" }] });
    const r = await quote.POST(post("quote", { version: 3 }), params);
    expect((await r.json()).quote).toMatchObject({ mode: "assembly", startable: false, blockedBy: ["assembly_not_retryable"] });
    expect(h.rpc.mock.calls.every(([name]) => name === "quote_film_resume")).toBe(true);
  });

  it("does not trust a browser price or return the worker segment payload", async () => {
    rpcAnswers();
    const r = await start.POST(post("start", { ...receipt, total: 0 }), params);
    expect(h.rpc).toHaveBeenCalledWith("start_film_resume", { p_film: FILM, p_quote_id: QID, p_idempotency_key: receipt.idem });
    expect(await r.json()).toEqual({ start: { ok: true, id: SEGMENT, replayed: false } });
  });

  it("uses the dedicated assembly retry RPC even if the prior film had regional models", async () => {
    rpcAnswers({ lines: [{ line: "assembly" }], rerun: true, assembly_retryable: true }, "veo-3.1");
    const price = await quote.POST(post("quote", { version: 3 }), params);
    expect((await price.json()).quote).toMatchObject({ mode: "assembly", startable: true });
    const r = await start.POST(post("start", { ...receipt, mode: "assembly" }), params);
    expect(r.status).toBe(200);
    expect(h.rpc).toHaveBeenLastCalledWith("rerun_film_assembly", { p_film: FILM, p_quote_id: QID, p_idempotency_key: receipt.idem });
    expect(h.rpc.mock.calls.some(([name]) => name === "start_film_resume" || name === "film_json")).toBe(false);
  });

  it("prevents a new regional hold and permits only an exact existing recovery replay", async () => {
    rpcAnswers({}, "veo-3.1");
    const price = await quote.POST(post("quote", { version: 3 }), params);
    expect((await price.json()).quote).toMatchObject({ startable: false, blockedBy: ["regional_recovery_unavailable"] });
    expect((await start.POST(post("start", receipt), params)).status).toBe(451);
    expect(h.rpc.mock.calls.some(([name]) => name === "start_film_resume")).toBe(false);
    h.segment.mockResolvedValueOnce({ data: { id: SEGMENT }, error: null });
    expect((await start.POST(post("start", receipt), params)).status).toBe(200);
    expect(h.rpc).toHaveBeenLastCalledWith("start_film_resume", { p_film: FILM, p_quote_id: QID, p_idempotency_key: receipt.idem });
  });

  it("rejects both paid actions when the project belongs to a different open workspace", async () => {
    projectOrg = OTHER_ORG;
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(404);
    expect((await start.POST(post("start", receipt), params)).status).toBe(404);
    expect(h.rate).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("does not send a cross-site or invalid confirmation or continue past a switched-off gate", async () => {
    const cross = await start.POST(post("start", receipt, { ...headers, origin: "https://other.test", "sec-fetch-site": "cross-site" }), params);
    expect(cross.status).toBe(403);
    expect((await start.POST(post("start", { ...receipt, idem: "" }), params)).status).toBe(400);
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "off");
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(404);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it("refuses an expired session before any database call", async () => {
    h.user.mockResolvedValue(null);
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(401);
    expect((await start.POST(post("start", receipt), params)).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("a double press sends the same key twice and the database's replay comes back as the first segment, not a second hold", async () => {
    let first = true;
    h.rpc.mockImplementation(async (name) => {
      if (name === "film_json") return { data: { film: { id: FILM, clip_model: "ideogram-3" }, scenes: [] }, error: null };
      const replayed = !first;
      first = false;
      return { data: { ok: true, id: SEGMENT, replayed }, error: null };
    });
    const a = await (await start.POST(post("start", receipt), params)).json();
    const b = await (await start.POST(post("start", receipt), params)).json();
    expect(a).toEqual({ start: { ok: true, id: SEGMENT, replayed: false } });
    expect(b).toEqual({ start: { ok: true, id: SEGMENT, replayed: true } });
    const keys = h.rpc.mock.calls.filter(([n]) => n === "start_film_resume").map(([, args]) => args.p_idempotency_key);
    expect(keys).toEqual([receipt.idem, receipt.idem]);
  });

  it("names insufficient credits at quote time and at start (a counted refusal), with no hold", async () => {
    rpcAnswers({ startable: false, blocked_by: [{ reason: "insufficient_credits", available: 3, needed: 17 }] });
    const q = await (await quote.POST(post("quote", { version: 3 }), params)).json();
    expect(q.quote).toMatchObject({ startable: false, blockedBy: ["insufficient_credits"], total: 17 });
    h.rpc.mockImplementation(async (name) => name === "film_json"
      ? { data: { film: { id: FILM, clip_model: "ideogram-3" }, scenes: [] }, error: null }
      : { data: { ok: false, reason: "insufficient_credits", code: "NS402", detail: "available=3 needed=17" }, error: null });
    const r = await start.POST(post("start", receipt), params);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ start: { ok: false, reason: "insufficient_credits" } });
  });

  it("names an unavailable model (provider down) instead of a generic failure, and never prices around it", async () => {
    rpcAnswers({ priced: false, total: null, quote_id: null, startable: false, refusals: [{ reason: "model_not_available", detail: "scene 1" }] });
    const q = await (await quote.POST(post("quote", { version: 3 }), params)).json();
    expect(q.quote).toMatchObject({ startable: false, total: null, quoteId: null, blockedBy: ["model_not_available"] });
    h.rpc.mockImplementation(async (name) => name === "film_json"
      ? { data: { film: { id: FILM, clip_model: "ideogram-3" }, scenes: [] }, error: null }
      : { data: null, error: { code: "NS400", message: "model_temporarily_off" } });
    const r = await start.POST(post("start", receipt), params);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "model_temporarily_off" });
  });

  it("a malformed database answer is a 502, never a made-up success", async () => {
    h.rpc.mockImplementation(async (name) => name === "film_json"
      ? { data: { film: { id: FILM, clip_model: "ideogram-3" }, scenes: [] }, error: null }
      : { data: { ok: true, id: "not-a-uuid", replayed: false }, error: null });
    expect((await start.POST(post("start", receipt), params)).status).toBe(502);
    rpcAnswers({ film_id: OTHER_ORG });
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(502);
  });

  it("a quote of another version than the one asked is refused, so a stale tab never confirms a newer price", async () => {
    rpcAnswers({ version: 4 });
    expect((await quote.POST(post("quote", { version: 3 }), params)).status).toBe(502);
  });
});
