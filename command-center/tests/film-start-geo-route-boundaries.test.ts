/**
 * 0266, the film start route's boundaries around the signed country (film-start-geo-claim.test.ts covers the claim itself).
 *
 * What would break, and which test says so:
 *   - a refusal or a malformed request reads the project's models (or starts) before it is refused          "nothing is read ..."
 *   - a project whose models could not be read (the films read failing, or throwing) is started WITH a claim
 *     it was never checked for, or not started at all (the database must decide)                             "a failed read ..."
 *   - a project the member cannot read answers anything but 404, or start_film is called                      "404 ..."
 *   - start_film answering nothing (or not an object) reads as a start instead of 502                          "502 ..."
 *   - start_film's country refusal leaks its detail (it names the model) or its code to the browser, or loses
 *     its word                                                                                                 "the country refusal ..."
 *   - a Google model only in the narration voice, or only in a later scene, starts without a claim             "a gated model anywhere ..."
 *   - the key missing on the server signs nothing and still lets the database decide                          "no key ..."
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({
  user: vi.fn(), client: vi.fn(), admin: vi.fn(), rate: vi.fn(),
  calls: [] as Array<{ fn: string; args: Record<string, unknown>; headers: Record<string, string> }>,
  reads: [] as string[],
  answer: { data: null as unknown, error: null as unknown },
}));
vi.mock("@/lib/supabase/server", () => ({ getUser: h.user, createClient: h.client }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin }));
vi.mock("@/lib/orgs-server", async () => ({ getOrgContext: async () => (await import("./films-fixtures")).ORG_CONTEXT }));
vi.mock("@/lib/server/web-rate", async (orig) => ({ ...(await orig<typeof import("../lib/server/web-rate")>()), takeWebRate: h.rate }));

const { FILM, FILM_MODEL_COLUMNS, FILM_SCENE_MODEL_COLUMNS, withOrgSwitch } = await import("./films-fixtures");
type FilmModelsAnswer = import("./films-fixtures").FilmModelsAnswer;
const startRoute = await import("../app/api/films/[id]/start/route");

const USER = "55555555-5555-4555-8555-555555555555";
const KEY = "a-test-only-key-that-is-long-enough-0123456789";
const UZ = "84.54.64.1";
const GOOGLE = "gemini-3.1-flash-image";
const GOOGLE_VIDEO = "veo-3.1";
const QID = `fq-3-${"c".repeat(32)}`;
const IDEM = "film-0123456789abcdef0123456789abcdef";
const SEG = "9bd8a435-c433-43a7-8aac-3844c6138d3b";
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown, headers: Record<string, string> = { "x-nightshift-client-ip": UZ }) =>
  new Request(`https://app.test/api/films/${FILM}/start`, {
    method: "POST",
    headers: { origin: "https://app.test", "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

function rpc(fn: string, args?: unknown) {
  const call = { fn, args: (args ?? {}) as Record<string, unknown>, headers: {} as Record<string, string> };
  const b = {
    setHeader(k: string, v: string) {
      call.headers[k] = v;
      return b;
    },
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
      h.calls.push(call);
      return Promise.resolve(h.answer).then(res, rej);
    },
  };
  return b;
}

const models = (film: FilmModelsAnswer["film"], scenes: FilmModelsAnswer["scenes"]): FilmModelsAnswer => ({
  film: () => {
    h.reads.push(FILM_MODEL_COLUMNS);
    return film();
  },
  scenes: () => {
    h.reads.push(FILM_SCENE_MODEL_COLUMNS);
    return scenes();
  },
});
const ON_GOOGLE = models(
  () => ({ data: { keyframe_model: GOOGLE, clip_model: "vid-a", voice: { model: "tts-a" } }, error: null }),
  () => ({ data: [], error: null }),
);
function client(m: FilmModelsAnswer = ON_GOOGLE) {
  return { rpc, from: withOrgSwitch(() => { throw new Error("no other table read here"); }, undefined, undefined, m) };
}
const started = () => h.calls.filter((c) => c.fn === "start_film");
const OK = { data: { ok: true, replayed: false, id: SEG, status: "queued", confirmed_credits: 49 }, error: null };

beforeEach(() => {
  h.calls = [];
  h.reads = [];
  h.answer = OK;
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  vi.stubEnv("NIGHTSHIFT_GEO_CLAIM_KEY", KEY);
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.user.mockReset().mockResolvedValue({ id: USER });
  h.admin.mockReset().mockResolvedValue(false);
  h.rate.mockReset().mockResolvedValue("ok");
  h.client.mockReset().mockResolvedValue(client());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("0266: the start route's boundaries", () => {
  it("nothing is read or started for a malformed body or a rate-limited press", async () => {
    for (const body of [{ quote_id: "fq-nope", idem: IDEM }, { quote_id: QID, idem: "x" }, { quote_id: QID }, "not json"]) {
      const r = await startRoute.POST(post(body), params(FILM));
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect(h.reads).toEqual([]);
    expect(started()).toEqual([]);
    h.rate.mockResolvedValue("limited");
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(429);
    expect(h.reads).toEqual([]);
    expect(started()).toEqual([]);
  });

  it("a malformed project id is 404 before anything is read", async () => {
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params("not-a-uuid"));
    expect(r.status).toBe(404);
    expect(h.reads).toEqual([]);
    expect(started()).toEqual([]);
  });

  it.each([
    ["the project's own row fails", models(() => ({ data: null, error: { code: "57014", message: "timeout" } }), () => ({ data: [], error: null }))],
    ["the project's read throws", models(() => new Error("Synthetic network failure"), () => ({ data: [], error: null }))],
    ["the scenes read throws", models(() => ({ data: { keyframe_model: GOOGLE, clip_model: null, voice: null }, error: null }),
      () => new Error("Synthetic network failure"))],
    ["the scenes read is not a list", models(() => ({ data: { keyframe_model: GOOGLE, clip_model: null, voice: null }, error: null }),
      () => ({ data: { not: "a list" }, error: null }))],
  ])("a failed read (%s) starts once, with no claim, and the database decides", async (_n, m) => {
    h.client.mockResolvedValue(client(m));
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(200);
    expect(started()).toHaveLength(1);
    expect(started()[0].headers).toEqual({});
    expect(started()[0].args).toEqual({ p_film: FILM, p_quote_id: QID, p_idempotency_key: IDEM });
  });

  it("the database's country_unverified for that claimless start reaches the screen as its word", async () => {
    h.client.mockResolvedValue(client(models(() => new Error("Synthetic network failure"), () => ({ data: [], error: null }))));
    h.answer = { data: { ok: false, reason: "country_unverified", code: "NS400",
      detail: `${GOOGLE} is sold only where the country of the request is confirmed by the web app; nothing was held` }, error: null };
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(200);
    expect(((await r.json()) as { start: unknown }).start).toEqual({ ok: false, reason: "country_unverified" });
  });

  it("404: a project the member cannot read (film row missing) is not found, nothing started, no claim signed", async () => {
    h.client.mockResolvedValue(client(models(() => ({ data: null, error: null }), () => ({ data: [], error: null }))));
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toBe("not_found");
    expect(started()).toEqual([]);
  });

  it.each([
    ["null", { data: null, error: null }],
    ["a string", { data: "ok", error: null }],
    ["a number", { data: 1, error: null }],
  ])("502: start_film answering %s is a failure, never a start", async (_n, answer) => {
    h.answer = answer;
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toBe("failed");
    expect(started()).toHaveLength(1);
  });

  it.each(["country_unverified", "country_blocked"])(
    "the country refusal (%s) keeps its word and drops the model-naming detail and the code", async (reason) => {
      h.answer = { data: { ok: false, reason, code: "NS400", detail: `${GOOGLE} is not available in this region; nothing was held` },
        error: null };
      const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
      expect(r.status).toBe(200);
      const text = await r.text();
      expect(JSON.parse(text).start).toEqual({ ok: false, reason });
      expect(text).not.toContain(GOOGLE);
      expect(text).not.toContain("NS400");
    });

  it.each([
    ["only the narration voice", models(() => ({ data: { keyframe_model: "img-a", clip_model: "vid-a", voice: { model: GOOGLE } }, error: null }),
      () => ({ data: [], error: null }))],
    ["only a later scene's clip", models(() => ({ data: { keyframe_model: "img-a", clip_model: "vid-a", voice: null }, error: null }),
      () => ({ data: [{ keyframe_model: null, clip_model: null }, { keyframe_model: null, clip_model: GOOGLE_VIDEO }], error: null }))],
  ])("a gated model anywhere in the project (%s) sends the claim", async (_n, m) => {
    h.client.mockResolvedValue(client(m));
    await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(started()[0].headers["x-nightshift-geo"]).toMatch(new RegExp(`^v1\\.UZ\\.${USER}\\.`));
  });

  it("a voice that is not an object, or models that are not strings, are ignored, never a crash", async () => {
    h.client.mockResolvedValue(client(models(
      () => ({ data: { keyframe_model: 7, clip_model: null, voice: "tts-a" }, error: null }),
      () => ({ data: [{ keyframe_model: { id: GOOGLE }, clip_model: [GOOGLE] }], error: null }),
    )));
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(200);
    expect(started()[0].headers).toEqual({});
  });

  it("no key on the server: nothing is signed, the start still goes to the database (which refuses a gated project)", async () => {
    vi.stubEnv("NIGHTSHIFT_GEO_CLAIM_KEY", "");
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(200);
    expect(started()).toHaveLength(1);
    expect(started()[0].headers).toEqual({});
  });

  it("an address the server cannot place signs nothing for a gated project", async () => {
    const r = await startRoute.POST(post({ quote_id: QID, idem: IDEM }, {}), params(FILM));
    expect(r.status).toBe(200);
    expect(started()[0].headers).toEqual({});
  });
});
