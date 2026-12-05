// Breach, PR #1008: the exact-replay exception to the recovery country check (existingRecovery) must be scoped to this film, a
// resume segment, the quote AND the key the browser sent; a row of another film or another key must not unlock a new hold.
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { existingRecovery } = await import("../lib/server/film-recovery");

const FILM = "0f3d8a4e-1b2c-4d5e-8f90-123456789abc";
const SEG = "787e1d2d-2b3f-4891-9a3a-9bf53ea39109";
const receipt = { quote_id: `fq-3-${"c".repeat(32)}`, idem: "film-0123456789abcdef", mode: "resume" as const };

function client(answer: unknown) {
  const filters: Array<[string, unknown]> = [];
  const q = { select: vi.fn(() => q), eq: vi.fn((c: string, v: unknown) => { filters.push([c, v]); return q; }), maybeSingle: vi.fn(async () => answer) };
  return { filters, supabase: { from: vi.fn(() => q) } as never };
}

describe("existingRecovery (the replay exception to the regional refusal)", () => {
  it("asks for this film's resume segment with this exact quote and key, never a looser match", async () => {
    const c = client({ data: { id: SEG }, error: null });
    expect(await existingRecovery(c.supabase, FILM, receipt)).toBe(true);
    expect(Object.fromEntries(c.filters)).toEqual({ film_id: FILM, purpose: "resume", quote_id: receipt.quote_id, idempotency_key: receipt.idem });
  });

  it("a read error, an ambiguous answer or a malformed id never unlocks a hold", async () => {
    for (const answer of [{ data: null, error: { code: "42501" } }, { data: null, error: { code: "PGRST116" } }, { data: { id: "x" }, error: null }, { data: null, error: null }]) {
      expect(await existingRecovery(client(answer).supabase, FILM, receipt)).toBe(false);
    }
  });
});
