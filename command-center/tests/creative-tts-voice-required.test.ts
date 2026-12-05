/**
 * Speech without a voice of the account is refused at the door, before a quote or a hold.
 * What would break without this: the database accepts speech with no voice (0156), the credits are held, and the
 * worker's ElevenLabs adapter then refuses the job for want of a voice (rule 6: fail before spending).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseGenerationInput } from "../lib/creative/operations";

const ORG = "11111111-1111-4111-8111-111111111111";
const body = (params: Record<string, unknown>) => ({ capability: "tts", model: "elevenlabs-v3", params });

describe("tts voice_id", () => {
  it.each([
    ["missing", { prompt: "Salom" }],
    ["a typed number", { prompt: "Salom", voice_id: "16516516145" }],
    ["the wrong length", { prompt: "Salom", voice_id: "pNInz6obpgDQGcFmaJg" }],
    ["not a string", { prompt: "Salom", voice_id: 12345678901234567890 }],
  ])("refuses a quote and a create when the voice is %s", (_name, params) => {
    for (const requirePrice of [false, true]) {
      const parsed = parseGenerationInput({ ...body(params), ...(requirePrice ? { max_credits: 5, idempotency_key: "studio:k" } : {}) }, ORG, { requirePrice });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.result.status).toBe(400);
        expect(parsed.result.body).toMatchObject({ error: "invalid_params", detail: expect.stringContaining("voice_id") });
      }
    }
  });

  it("accepts a voice picked from the list", () => {
    const parsed = parseGenerationInput(body({ prompt: "Salom", voice_id: "pNInz6obpgDQGcFmaJgB" }), ORG, { requirePrice: false });
    expect(parsed.ok).toBe(true);
  });
});

describe("a retired ElevenLabs Default voice", () => {
  const GEORGE = "JBFqnCBsd6RMkjVDRZzb"; // a Default voice (lib/voiceRetirement)
  afterEach(() => vi.useRealTimers());

  it.each(["tts", "voice_change"])("%s: accepted at 2026-12-31T23:59:59Z, refused from 2027-01-01T00:00:00Z before any quote or hold", (capability) => {
    const params = capability === "tts"
      ? { prompt: "Salom", voice_id: GEORGE }
      : { voice_id: GEORGE, source_asset_id: "22222222-2222-4222-8222-222222222222" };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
    expect(parseGenerationInput({ capability, model: "elevenlabs-v3", params }, ORG, { requirePrice: false }).ok).toBe(true);
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    for (const requirePrice of [false, true]) {
      const parsed = parseGenerationInput(
        { capability, model: "elevenlabs-v3", params, ...(requirePrice ? { max_credits: 5, idempotency_key: "studio:k" } : {}) }, ORG, { requirePrice });
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.result.status).toBe(400);
        expect(parsed.result.body).toMatchObject({ error: "invalid_params", detail: expect.stringContaining("retired on 31 Dec 2026") });
        expect(JSON.stringify(parsed.result.body)).not.toContain(GEORGE);
      }
    }
  });
});
