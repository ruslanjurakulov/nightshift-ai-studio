import { describe, expect, it, vi } from "vitest";

/**
 * Probe on the conversation view with 0276's sheets beside the BRIEF (fakes only). tests/brain-history-route.test.ts pins one
 * opened conversation with 40 small sheets; these pin the worst case and the other ways a sheet could reach the view. What would
 * break without these: a history or canvas read growing by up to 196608 bytes of sheets per conversation (40 sheets, three views,
 * long prompts), because the sheets came through a message payload, a non-array value, or the list's select.
 */

vi.mock("server-only", () => ({}));
const { conversationView } = await import("@/lib/server/brain/conversation");

const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const fake = (messages: Record<string, unknown>[]) => ({
  from: () => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit"]) b[m] = () => b;
    b.then = (resolve: (v: unknown) => void) => resolve({ data: messages, error: null });
    return b;
  },
  rpc: async () => ({ data: null, error: { code: "PGRST202", message: "missing" } }),
}) as never;

// 40 sheets, three views each, prompts as long as a view's: just under the sheets' own 196608-byte budget.
const views = (i: number) => ["front", "side", "back"].map((v) => ({ view: v, prompt: `${i}`.padEnd(750, "ʻ"), asset_id: null, status: "approved", job_id: `job-${i}-${v}`, attempt: 2 }));
const SHEETS = Array.from({ length: 40 }, (_, i) => ({ character_id: `c${i}`, stage: null, views: views(i) }));
const BRIEF = { version: 1, kind: "short", title: "Oʻzbek hikoyasi", scenes: [{ id: "s1", title: "a" }] };
const row = (brief: unknown) => ({ id: S1, channel_id: "c1", step: "ready", slots: {}, brief, card: null, handoff: null, updated_at: "2026-12-01T00:00:00Z" });
const size = async (brief: unknown, messages: Record<string, unknown>[] = []) => {
  const v = await conversationView(fake(messages), row(brief));
  if (!v.ok) throw new Error("view failed");
  return { bytes: new TextEncoder().encode(JSON.stringify(v.body)).length, body: v.body };
};

describe("the view stays the size of the plan, whatever sheets are stored", () => {
  it("40 sheets near the 196608-byte budget and a film link add nothing", async () => {
    const sheetBytes = new TextEncoder().encode(JSON.stringify(SHEETS)).length;
    expect(sheetBytes).toBeGreaterThan(170_000);
    expect(sheetBytes).toBeLessThanOrEqual(196_608);
    const plain = await size(BRIEF);
    const heavy = await size({ ...BRIEF, ref_sheets: SHEETS, film_link: { film_id: S1, scenes: [{ brief: "s1", film: S1 }] } });
    expect(heavy.bytes).toBe(plain.bytes);
    expect(heavy.body.brief).toEqual(BRIEF);
  });

  it("a stored ref_sheets that is not a list (a forged or broken one) is left out the same way", async () => {
    const plain = await size(BRIEF);
    expect((await size({ ...BRIEF, ref_sheets: { x: "y".repeat(100_000) }, film_link: "z".repeat(100_000) })).bytes).toBe(plain.bytes);
  });

  it("sheets written into a message's payload are not passed through (only scenarios, facts state, research)", async () => {
    const msgs = Array.from({ length: 200 }, (_, i) => ({ id: i, role: i % 2 ? "assistant" : "user", content: "ok", created_at: "t",
      payload: { ref_sheets: SHEETS, film_link: { film_id: S1 }, brief: { ref_sheets: SHEETS } } }));
    const { body, bytes } = await size(BRIEF, msgs);
    expect(JSON.stringify(body)).not.toContain("ref_sheets");
    expect(JSON.stringify(body)).not.toContain("job-0-front");
    // 200 messages of the plan's own size, never 200 copies of the sheets.
    expect(bytes).toBeLessThan(40_000);
  });
});

describe("the history list never reads the BRIEF whole", () => {
  it("its select names only the plan's title out of the BRIEF", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(join(process.cwd(), "app/api/brain/history/route.ts"), "utf8");
    const list = /\.select\("(id,org_id,channel_id,created_by,step,updated_at[^"]*)"\)/.exec(src);
    expect(list).not.toBeNull();
    const cols = list![1].split(",");
    expect(cols).not.toContain("brief");
    expect(cols.filter((c) => c.includes("brief"))).toEqual(["plan_title:brief->>title"]);
  });
});
