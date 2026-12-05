/**
 * Probe's edges for the ElevenLabs Default voice retirement (PR #924): the cut-off instant through every server entry point
 * that is not already pinned at the exact second, a server in Tashkent, duplicate submits, look-alike ids, and that no refusal
 * repeats the caller's id.
 *
 * What would break without these: a server whose local zone is ahead of UTC (Asia/Tashkent, +05:00) refusing a voice at
 * 00:30 local on 1 Jan, while the scheduled run (UTC) still accepts it; a film saved or started at exactly 00:00:00Z slipping
 * through a ">" that should be ">="; a second press of Start holding credits the first was refused; an id that only looks like
 * a Default voice (case, Cyrillic letter) being refused, or a padded one being let through.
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
const { parseGenerationInput } = await import("../lib/creative/operations");
const { parseDnaInput } = await import("../lib/channel-dna");
const { filmVoiceRetired } = await import("../lib/films");
const { voiceRetirement, offeredVoices, channelVoiceNotices, DEFAULT_VOICES } = await import("../lib/voiceRetirement");

const GEORGE = "JBFqnCBsd6RMkjVDRZzb"; // an ElevenLabs Default voice
const ELDRIN = DEFAULT_VOICES[GEORGE].suggestedId; // ElevenLabs' suggestion: never put in its place
const ADAM = "pNInz6obpgDQGcFmaJgB"; // not one
const LAST = "2026-12-31T23:59:59Z";
const FIRST = "2027-01-01T00:00:00Z";
// 00:30 on 1 Jan in Tashkent is 19:30Z on 31 Dec; 05:00 local is the cut-off itself.
const TASHKENT_AFTER_LOCAL_MIDNIGHT = "2027-01-01T00:30:00+05:00";
const TASHKENT_CUTOFF = "2027-01-01T05:00:00+05:00";

const ORG = "11111111-1111-4111-8111-111111111111";
const speaker = (voice_id: string) => ({ source: "creative_tts", model: "elevenlabs-v3", voice_id });
const QID = `fq-3-${"c".repeat(32)}`;
const IDEM = "film-0123456789abcdef0123456789abcdef";
const SAME = { origin: "https://app.test", "sec-fetch-site": "same-origin", "content-type": "application/json" };
const send = (url: string, method: string, body: unknown) => new Request(`https://app.test${url}`, { method, headers: SAME, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const ORIGINAL_TZ = process.env.TZ;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // The server's own zone must not matter: everything is judged by the UTC day.
  process.env.TZ = "Asia/Tashkent";
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  h.user.mockReset().mockResolvedValue({ id: "u1" });
  h.admin.mockReset().mockResolvedValue(false);
  h.rate.mockReset().mockResolvedValue("ok");
  h.rpc.mockReset().mockResolvedValue({ data: { ok: true, replayed: false }, error: null });
  h.voice.mockReset().mockReturnValue({ data: { voice: speaker(GEORGE) }, error: null });
  const films = () => ({ select: (cols: string) => ({ eq: () => ({ maybeSingle: async () => (cols === "voice" ? h.voice() : { data: null, error: null }) }) }) });
  h.client.mockReset().mockResolvedValue({ rpc: h.rpc, from: withOrgSwitch(films) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("the cut-off instant, on a server in Tashkent", () => {
  it("is 2027-01-01T00:00:00Z, not the server's local midnight", () => {
    expect(new Date(TASHKENT_AFTER_LOCAL_MIDNIGHT).getDate()).toBe(1); // local calendar already says 1 Jan
    expect(voiceRetirement(GEORGE, new Date(TASHKENT_AFTER_LOCAL_MIDNIGHT))).toBe("leaving");
    expect(voiceRetirement(GEORGE, new Date(LAST))).toBe("leaving");
    expect(voiceRetirement(GEORGE, new Date(TASHKENT_CUTOFF))).toBe("retired");
    expect(voiceRetirement(GEORGE, new Date(FIRST))).toBe("retired");
  });

  it("a picker hides the retired voice and never offers the suggestion in its place", () => {
    const list = [{ id: GEORGE }, { id: ADAM }];
    expect(offeredVoices(list, new Date(LAST))).toEqual(list);
    expect(offeredVoices(list, new Date(FIRST))).toEqual([{ id: ADAM }]);
    expect(offeredVoices(list, new Date(FIRST)).some((v) => v.id === ELDRIN)).toBe(false);
  });
});

describe("look-alike and malformed ids", () => {
  it("only the exact id (padding aside) is a Default voice", () => {
    const after = new Date(FIRST);
    expect(voiceRetirement(`  ${GEORGE}\n`, after)).toBe("retired");
    for (const other of [GEORGE.toLowerCase(), GEORGE.toUpperCase(), "JBFqnCBsd6RMkjVDRZzб", `${GEORGE}x`, GEORGE.repeat(400), "", null, undefined, 42, [GEORGE], { id: GEORGE }, "__proto__", "constructor", "hasOwnProperty"])
      expect(voiceRetirement(other, after), JSON.stringify(other)?.slice(0, 40)).toBeNull();
  });

  it("a channel config with junk in the voice fields yields no notice and no crash", () => {
    const after = new Date(FIRST);
    expect(channelVoiceNotices({ elevenlabs_voice_id: 7 as unknown as string, elevenlabs_secondary_voice_id: {} as unknown as string }, after)).toEqual([]);
    expect(channelVoiceNotices({ elevenlabs_voice_id: ` ${GEORGE} `, elevenlabs_secondary_voice_id: GEORGE }, after)).toMatchObject([{ slot: "both", state: "retired" }]);
  });
});

describe("Studio / connected-app generation input (parseGenerationInput)", () => {
  const input = (capability: string, voice_id: unknown) => ({
    capability,
    model: "elevenlabs-v3",
    params: capability === "tts" ? { prompt: "Salom, dunyo \u{1F30D}", voice_id } : { voice_id, source_asset_id: "22222222-2222-4222-8222-222222222222" },
  });

  it.each(["tts", "voice_change"])("%s: a Tashkent server after its local midnight still accepts it; the UTC cut-off refuses it", (capability) => {
    at(TASHKENT_AFTER_LOCAL_MIDNIGHT);
    expect(parseGenerationInput(input(capability, GEORGE), ORG, { requirePrice: false }).ok).toBe(true);
    at(TASHKENT_CUTOFF);
    expect(parseGenerationInput(input(capability, GEORGE), ORG, { requirePrice: false }).ok).toBe(false);
  });

  it("voice_change: a padded retired id is refused, and the refusal repeats neither it nor the suggestion", () => {
    at(FIRST);
    const parsed = parseGenerationInput(input("voice_change", `  ${GEORGE}  `), ORG, { requirePrice: false });
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      const text = JSON.stringify(parsed.result.body);
      expect(parsed.result.body).toMatchObject({ error: "invalid_params" });
      expect(text).not.toContain(GEORGE);
      expect(text).not.toContain(ELDRIN);
      expect(text).not.toContain("George"); // the caller's choice is not named back either
    }
  });

  it("a look-alike id is not refused as retired", () => {
    at(FIRST);
    const parsed = parseGenerationInput(input("tts", GEORGE.toLowerCase()), ORG, { requirePrice: false });
    if (!parsed.ok) expect(JSON.stringify(parsed.result.body)).not.toContain("retired");
  });
});

describe("channel DNA save at the boundary", () => {
  it("takes the voice at 23:59:59Z and in Tashkent after local midnight; refuses it at 00:00:00Z", () => {
    const body = { channel_id: "chan-a", voice_id: GEORGE };
    expect(parseDnaInput(body, new Date(LAST)).ok).toBe(true);
    expect(parseDnaInput(body, new Date(TASHKENT_AFTER_LOCAL_MIDNIGHT)).ok).toBe(true);
    expect(parseDnaInput(body, new Date(FIRST))).toEqual({ ok: false, error: "voice_retired" });
  });
});

describe("film routes at the exact second", () => {
  it("start, quote and save all refuse at exactly 2027-01-01T00:00:00Z, before any database function", async () => {
    at(FIRST);
    const s = await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
    expect(await s.json()).toEqual({ start: { ok: false, reason: "voice_retired" } });
    const q = await quote.POST(send(`/api/films/${FILM}/quote`, "POST", { version: 3 }), params(FILM));
    expect(q.status).toBe(400);
    const p = await one.PATCH(send(`/api/films/${FILM}`, "PATCH", { version: 3, patch: { voice: speaker(GEORGE) } }), params(FILM));
    expect(p.status).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("in Tashkent after local midnight (still 31 Dec UTC) the film quotes and starts as usual", async () => {
    at(TASHKENT_AFTER_LOCAL_MIDNIGHT);
    const s = await start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM));
    expect((await s.json()).start.ok).toBe(true);
    expect(h.rpc).toHaveBeenCalledWith("start_film", expect.anything());
  });

  it("a duplicate Start (double press, or a retry after refresh) is refused each time and never reaches start_film", async () => {
    at(FIRST);
    const both = await Promise.all([0, 1].map(() => start.POST(send(`/api/films/${FILM}/start`, "POST", { quote_id: QID, idem: IDEM }), params(FILM))));
    for (const r of both) expect(await r.json()).toEqual({ start: { ok: false, reason: "voice_retired" } });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("save refuses a padded retired speaker, and never answers with the id it was sent", async () => {
    at(FIRST);
    const r = await one.PATCH(send(`/api/films/${FILM}`, "PATCH", { version: 3, patch: { voice: speaker(` ${GEORGE} `) } }), params(FILM));
    expect(r.status).toBe(400);
    const text = await r.text();
    expect(text).not.toContain(GEORGE);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("a film whose speaker is the channel's voice is never judged by a voice_id it happens to carry", () => {
    expect(filmVoiceRetired({ source: "channel", voice_id: GEORGE }, new Date(FIRST))).toBe(false);
    expect(filmVoiceRetired(speaker(GEORGE), new Date(FIRST))).toBe(true);
    expect(filmVoiceRetired("JBFqnCBsd6RMkjVDRZzb", new Date(FIRST))).toBe(false);
  });
});
