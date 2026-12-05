/**
 * A film speaker ElevenLabs retired (lib/voiceRetirement) is refused by the routes before anything is held. What would break without
 * these: start_film holds the film's credits, the first spoken take is refused by the TTS adapter, and the person is told after the
 * hold (and a refund) what the route could have said before it; or a save stores a speaker every spoken take will refuse.
 * A direct start_film call skips these routes; its SQL check is a later migration's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ user: vi.fn(), client: vi.fn(), admin: vi.fn(), rate: vi.fn(), rpc: vi.fn(), voice: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getUser: h.user, createClient: h.client }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin }));
vi.mock("@/lib/orgs-server", async () => ({ getOrgContext: async () => (await import("./films-fixtures")).ORG_CONTEXT }));
vi.mock("@/lib/server/web-rate", async (orig) => ({ ...(await orig<typeof import("../lib/server/web-rate")>()), takeWebRate: h.rate }));

const { FILM, withOrgSwitch } = await import("./films-fixtures");
const one = await import("../app/api/films/[id]/route");
const quote = await import("../app/api/films/[id]/quote/route");
const start = await import("../app/api/films/[id]/start/route");

const GEORGE = "JBFqnCBsd6RMkjVDRZzb"; // an ElevenLabs Default voice
const ADAM = "pNInz6obpgDQGcFmaJgB"; // not one
const speaker = (voice_id: string) => ({ source: "creative_tts", model: "elevenlabs-v3", voice_id });
const QID = `fq-3-${"c".repeat(32)}`;
const IDEM = "film-0123456789abcdef0123456789abcdef";
const SAME = { origin: "https://app.test", "sec-fetch-site": "same-origin", "content-type": "application/json" };
const send = (url: string, method: string, body: unknown) => new Request(`https://app.test${url}`, { method, headers: SAME, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T00:00:01Z"));
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  h.user.mockReset().mockResolvedValue({ id: "u1" });
  h.admin.mockReset().mockResolvedValue(false);
  h.rate.mockReset().mockResolvedValue("ok");
  h.rpc.mockReset();
  h.voice.mockReset().mockReturnValue({ data: { voice: speaker(GEORGE) }, error: null });
  const films = () => ({ select: (cols: string) => ({ eq: () => ({ maybeSingle: async () => (cols === "voice" ? h.voice() : { data: null, error: null }) }) }) });
  h.client.mockReset().mockResolvedValue({ rpc: h.rpc, from: withOrgSwitch(films) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a retired film speaker", () => {
  it("start: answered as the start's own refusal, and start_film (the hold) is never called", async () => {
    const r = await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ start: { ok: false, reason: "voice_retired" } });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("quote: no price is offered for a film that cannot start", async () => {
    const r = await quote.POST(send(`/api/films/${FILM}/quote`, "POST", { version: 3 }), params(FILM));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "voice_retired" });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("save: a retired speaker is not stored; another speaker is", async () => {
    let r = await one.PATCH(send(`/api/films/${FILM}`, "PATCH", { version: 3, patch: { voice: speaker(GEORGE) } }), params(FILM));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("voice_retired");
    expect(h.rpc).not.toHaveBeenCalled();
    h.rpc.mockResolvedValue({ data: null, error: { code: "NS409", message: "film_changed" } });
    r = await one.PATCH(send(`/api/films/${FILM}`, "PATCH", { version: 3, patch: { voice: speaker(ADAM) } }), params(FILM));
    expect(h.rpc).toHaveBeenCalledWith("save_film", expect.anything());
  });

  it("on its last day (31 Dec UTC) it still works, so nothing is refused", async () => {
    vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
    h.rpc.mockResolvedValue({ data: { ok: true, replayed: false }, error: null });
    const r = await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
    expect((await r.json()).start.ok).toBe(true);
    expect(h.rpc).toHaveBeenCalledWith("start_film", expect.anything());
  });

  it("the channel's voice, or a voice that was never a Default one, goes on to the database", async () => {
    h.rpc.mockResolvedValue({ data: { ok: true, replayed: false }, error: null });
    for (const voice of [{ source: "channel" }, speaker(ADAM), null]) {
      h.voice.mockReturnValue({ data: { voice }, error: null });
      h.rpc.mockClear();
      await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
      expect(h.rpc, JSON.stringify(voice)).toHaveBeenCalledWith("start_film", expect.anything());
    }
  });

  it("a film this member cannot read goes on to start_film, which answers for it (not_found), not to a guess", async () => {
    h.voice.mockReturnValue({ data: null, error: null });
    h.rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "not_found" } });
    const r = await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
    expect(r.status).toBe(404);
  });
});
