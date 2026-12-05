import { beforeEach, describe, expect, it, vi } from "vitest";
import { FILM, SESSION, USER, makeFake, sellable } from "./helpers/fakeSheetsDb";

/**
 * The sheets route's writes with and without migration 0276 (ai_chat_save_sheets), through fakes (no database, no spend; the merge
 * and the trigger themselves are pinned in the lab, tests/security/test_sec_sheets_writer_0276.py). What would break without these:
 * a sheets write still going through a whole BRIEF once 0276 is on (the race it closes reopens); an approval another tab saved
 * between this request's read and its write put back to "ready"; 0276's refusal of a list turned into "unavailable" or into a
 * hold; a database without 0276 left with no way to save a sheet at all.
 */

vi.mock("server-only", () => ({}));
let fake = makeFake();
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client, getUser: async () => ({ id: USER }) }));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true, role: "editor", orgId: "x", source: "org" }) }));
vi.mock("@/lib/server/same-origin", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/server/age", () => ({ readAgeState: async () => "adult" }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: null }) }));
vi.mock("@/lib/server/audit", () => ({ logAudit: async () => undefined }));
vi.mock("@/lib/server/geo", () => ({ geoRefusal: () => null }));
vi.mock("@/lib/server/geo-claim", () => ({ geoClaimHeaders: () => undefined }));
vi.mock("@/lib/server/films", () => ({ filmGateFor: async () => ({ ok: true }) }));

import { GET, POST } from "@/app/api/brain/sheets/route";
import { holdsPaid, mergeConcurrent, readSheets, staleView, type RefSheet } from "@/lib/brain/ref-sheets";

const get = async () => {
  const res = await GET(new Request(`http://x/api/brain/sheets?session=${SESSION}`));
  return { status: res.status, body: await res.json() };
};
const post = async (body: Record<string, unknown>) => {
  const res = await POST(new Request("http://x/api/brain/sheets", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ session: SESSION, ...body }) }));
  return { status: res.status, body: await res.json() };
};
const make = async () => {
  const g = await get();
  return post({ action: "make", max_credits: g.body.quote.total, quote_token: g.body.quote.token });
};
const calls = (fn: string) => fake.state.calls.filter((c) => c.fn === fn);
const storedSheets = () => (fake.state.session!.brief as { ref_sheets: RefSheet[] }).ref_sheets;
const at = (sheets: RefSheet[], ch: string, stage: string | null, v: string) =>
  sheets.find((s) => s.character_id === ch && s.stage === stage)!.views.find((x) => x.view === v)!;
/** Every front made and finished by the worker: each is "ready", for the person to approve. */
const madeFronts = async () => {
  await make();
  for (const id of [...fake.state.jobs.keys()]) fake.finish(id);
  await get();
};

beforeEach(() => {
  process.env.NIGHTSHIFT_AI_CHAT = "on";
  fake = makeFake();
});

describe("with 0276 applied", () => {
  beforeEach(() => { fake.state.with0276 = true; });

  it("every sheets write is ai_chat_save_sheets with the base it started from, never a whole BRIEF", async () => {
    const r = await make();
    expect(r.status).toBe(200);
    expect(calls("ai_chat_save_brief")).toHaveLength(0);
    const writes = calls("ai_chat_save_sheets");
    // The intent before the creates, the job ids after them.
    expect(writes).toHaveLength(2);
    for (const w of writes) {
      expect(w.args.p_session).toBe(SESSION);
      expect(Array.isArray(w.args.p_sheets)).toBe(true);
      expect(Array.isArray(w.args.p_base)).toBe(true);
      expect(w.args.p_film_link).toBeNull();
    }
    expect(storedSheets().flatMap((s) => s.views).filter((v) => v.status === "making" && v.job_id)).toHaveLength(3);
  });

  it("an approval another tab saved between this request's read and its write is kept", async () => {
    await madeFronts();
    // Another tab approves Mira's child front right before this request's write takes the row.
    fake.state.beforeSheetsWrite = () => {
      const s = fake.state.session!;
      const sheets = (s.brief as { ref_sheets: RefSheet[] }).ref_sheets.map((x) => x.character_id !== "c1" || x.stage !== "a1" ? x
        : { ...x, views: x.views.map((v) => v.view === "front" ? { ...v, status: "approved" as const } : v) });
      fake.state.session = { ...s, brief: { ...(s.brief as object), ref_sheets: sheets } };
    };
    const r = await post({ action: "approve", character_id: "c2", stage: null, view: "front" });
    expect(r.status).toBe(200);
    expect(at(storedSheets(), "c2", null, "front").status).toBe("approved");
    expect(at(storedSheets(), "c1", "a1", "front").status).toBe("approved");
    // And the answer is the merged list as stored, not this request's own copy.
    expect(at(r.body.sheets, "c1", "a1", "front").status).toBe("approved");
  });

  it("a chat turn's whole BRIEF after the approval keeps it (the trigger), so the next read still shows it approved", async () => {
    await madeFronts();
    expect((await post({ action: "approve", character_id: "c2", stage: null, view: "front" })).status).toBe(200);
    // The turn route's write with a copy of the sheets read before the approval.
    const stale = { ...(fake.state.session!.brief as Record<string, unknown>), title: "Turned", ref_sheets: [] };
    await fake.client.rpc("ai_chat_save_brief", { p_session: SESSION, p_brief: stale, p_step: "ready" });
    const g = await get();
    expect(at(g.body.sheets, "c2", null, "front").status).toBe("approved");
    expect((fake.state.session!.brief as { title: string }).title).toBe("Turned");
  });

  it("a list 0276 refuses is said by name, and nothing is held", async () => {
    fake.state.sheetsError = { code: "NS400", message: "too_many_sheets", details: "at most 40 sheets" };
    const r = await make();
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("too_many_sheets");
    expect(calls("create_creative_job")).toHaveLength(0);
  });

  it("the plan's state is said as 0276 reads it under the lock: not ready (with its step), handed off, a project's own", async () => {
    await madeFronts();
    const approve = () => post({ action: "approve", character_id: "c2", stage: null, view: "front" });
    fake.state.sheetsError = { code: "NS409", message: "plan_not_ready", details: "proposing" };
    expect(await approve()).toEqual({ status: 409, body: { error: "plan_not_ready", step: "proposing" } });
    fake.state.sheetsError = { code: "NS409", message: "session_closed", details: "handed off" };
    expect(await approve()).toEqual({ status: 409, body: { error: "session_closed" } });
    fake.state.sheetsError = { code: "NS409", message: "film_conversation", details: "x" };
    expect(await approve()).toEqual({ status: 409, body: { error: "film_conversation" } });
    fake.state.sheetsError = { code: "XX000", message: "relation does not exist", details: "" };
    expect(await approve()).toEqual({ status: 503, body: { error: "unavailable" } });
    fake.state.sheetsError = { code: "NS404", message: "session_not_found", details: "" };
    expect((await approve()).status).toBe(404);
    expect(calls("ai_chat_save_brief")).toHaveLength(0);
  });
});

describe("a stale view never drops what another request stored (Lens M2, Breach BRK2-01; sheet_changed)", () => {
  // What would break without these: two overlapping makes of one view, the later one's intent or job-id save taking the whole view
  // and so dropping the other's paid job id, picture or key from the sheet (the person pays again; the first picture is lost).
  const J1 = "11111111-1111-4111-8111-111111111111";
  const J2 = "22222222-2222-4222-8222-222222222222";
  const K = (n: number) => `sheet:${String(n).repeat(48)}`;
  const one = (front: Partial<RefSheet["views"][number]>): RefSheet[] => [{ character_id: "c1", stage: null, views: [
    { view: "front", prompt: "p", asset_id: null, status: "planned", job_id: null, attempt: 0, error: null, key: null, ...front }] }];

  it("names the view whose stored job or key neither the caller's view nor its base has", () => {
    const stored = one({ status: "making", job_id: J1, key: K(1) });
    expect(staleView(stored, one({ status: "making", job_id: J2, key: K(2) }), one({}))).toBe("c1::front");
    // The caller started from what is stored: theirs, a redo dropping the job included.
    expect(staleView(stored, one({}), stored)).toBeNull();
    // A job id saved on the caller's own stored key: nothing lost.
    expect(staleView(one({ status: "making", key: K(1) }), one({ status: "making", key: K(1), job_id: J1 }), one({}))).toBeNull();
    // An unchanged view never refuses (the further state wins in the merge).
    expect(staleView(stored, one({}), one({}))).toBeNull();
    // An approval stored meanwhile is held too.
    expect(staleView(one({ status: "approved", asset_id: J1 }), one({ status: "planned", attempt: 1 }), one({ status: "ready", asset_id: J1 }))).toBe("c1::front");
  });

  it("with 0276: the refusal is said as sheet_changed, nothing is created, and the panel has words for it", async () => {
    fake.state.with0276 = true;
    fake.state.sheetsError = { code: "NS409", message: "sheet_changed", details: "c1::front" };
    const r = await make();
    expect(r).toMatchObject({ status: 409, body: { error: "sheet_changed" } });
    expect(calls("create_creative_job")).toHaveLength(0);
  });

  it("with 0276: a make's job-id save is based on the intent it stored, so its own reverts and job ids are never stale", async () => {
    fake.state.with0276 = true;
    expect((await make()).status).toBe(200);
    const [intent, jobs] = calls("ai_chat_save_sheets");
    // Phase 3's base is exactly what phase 1 stored (and answered), not the older read phase 1 started from.
    expect(jobs.args.p_base).toEqual(readSheets(fake.state.saved[0].ref_sheets));
    expect(intent.args.p_base).not.toEqual(jobs.args.p_base);
    expect(storedSheets().flatMap((x) => x.views).filter((v) => v.status === "making" && v.job_id && v.key)).toHaveLength(3);
  });

  const pictureMeanwhile = (shown: RefSheet[]) => {
    fake.state.beforeSheetsWrite = () => {
      const s = fake.state.session!;
      const sheets = shown.map((x, i) => i !== 0 ? x
        : { ...x, views: x.views.map((v) => v.view === "front" ? { ...v, status: "ready" as const, job_id: J1, asset_id: J2, key: K(3) } : v) });
      fake.state.session = { ...s, brief: { ...(s.brief as object), ref_sheets: sheets } };
    };
  };

  it.each([true, false])("with 0276 %s: a picture another tab stored between this make's read and its intent is kept, the make refused", async (on) => {
    fake.state.with0276 = on;
    pictureMeanwhile((await get()).body.sheets);
    const r = await make();
    expect(r).toMatchObject({ status: 409, body: { error: "sheet_changed" } });
    expect(calls("create_creative_job")).toHaveLength(0);
    expect(calls("ai_chat_save_brief")).toHaveLength(0);
    expect(storedSheets()[0].views.find((v) => v.view === "front")).toMatchObject({ job_id: J1, asset_id: J2, key: K(3) });
  });
});

describe("choose's two writes: the storyboard saved, its film link refused, then attach (Lens on 0276)", () => {
  beforeEach(() => { fake.state.with0276 = true; });
  const gemini = () => sellable("fake-gemini", { requires_adult: true, inputs: { image_refs_max: 14, ref_capabilities: ["t2i", "edit"] }, image_sizes: ["1K"] });
  async function readyToAttach() {
    fake.state.t2i = [gemini(), sellable("openai-gpt-image-2.6-sunburst")];
    fake.state.edit = [gemini()];
    fake.state.film = fake.filmRow({ keyframe_model: "fake-gemini" });
    const make1 = async () => {
      const g = await get(true);
      return post({ action: "make", film: FILM, max_credits: g.body.quote.total, quote_token: g.body.quote.token });
    };
    expect((await make1()).status).toBe(200);
    for (const id of [...fake.state.jobs.keys()]) fake.finish(id);
    expect((await make1()).status).toBe(200);
    for (const [id, j] of fake.state.jobs) if (j.status !== "completed") fake.finish(id);
    for (const s of (await get(true)).body.sheets as RefSheet[]) for (const v of s.views) {
      await post({ action: "approve", film: FILM, character_id: s.character_id, stage: s.stage, view: v.view });
    }
  }
  const get = async (film = false) => {
    const res = await GET(new Request(`http://x/api/brain/sheets?session=${SESSION}${film ? `&film=${FILM}` : ""}`));
    return { status: res.status, body: await res.json() };
  };
  /** choose saved a new storyboard through ai_chat_save_brief (the trigger kept the stored link), then 0276 refused the new link. */
  const chooseWithLinkRefused = async (newScenes: Record<string, unknown>[]) => {
    const json = fake.state.film!.json as { scenes: Record<string, unknown>[] };
    json.scenes = newScenes;
    const b = fake.state.session!.brief as Record<string, unknown>;
    await fake.client.rpc("ai_chat_save_brief", { p_session: SESSION, p_brief: { ...b, title: "Chosen again", film_link: { film_id: FILM, scenes: [] } }, p_step: "ready" });
    fake.state.sheetsError = { code: "NS400", message: "invalid_film_link" };
    const r = await fake.client.rpc("ai_chat_save_sheets", { p_session: SESSION, p_sheets: null, p_base: null, p_film_link: { film_id: FILM, scenes: [] } });
    expect((r as { error: unknown }).error).not.toBeNull();
    fake.state.sheetsError = null;
  };
  const saves = () => fake.state.calls.filter((c) => c.fn === "save_film");

  it("the old link's scenes are gone from the film: attach says storyboard_changed and writes nothing", async () => {
    await readyToAttach();
    // save_film replaced the scenes (a scene left out of a patch is deleted, 0166): new ids, none the old link names.
    await chooseWithLinkRefused([{ id: "dddddddd-0000-4000-8000-000000000903", visual_prompt: "n1", refs: [], keyframe_model: null },
                                 { id: "dddddddd-0000-4000-8000-000000000904", visual_prompt: "n2", refs: [], keyframe_model: null }]);
    const r = await post({ action: "attach", film: FILM });
    expect(r.body.error).toBe("storyboard_changed");
    expect(saves()).toHaveLength(0);
  });

  it("no link was ever stored: attach says not_this_film and writes nothing", async () => {
    await readyToAttach();
    const b = { ...(fake.state.session!.brief as Record<string, unknown>) };
    delete b.film_link;
    fake.state.session = { ...fake.state.session!, brief: b };
    await chooseWithLinkRefused([]);
    expect((fake.state.session!.brief as Record<string, unknown>).film_link).toBeUndefined();
    const r = await post({ action: "attach", film: FILM });
    expect(r.body.error).toBe("not_this_film");
    expect(saves()).toHaveLength(0);
  });
});

describe("without 0276 (the function missing)", () => {
  it("more than 40 sheets after the merge is refused by name, never cut", async () => {
    // 40 stored sheets of an earlier plan, each holding a picture: kept, so the current plan does not fit.
    const many = Array.from({ length: 40 }, (_, i) => ({ character_id: `x${i}`, stage: null, views: [{ view: "front", prompt: "p",
      asset_id: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, "0")}`, status: "ready", job_id: null, attempt: 0, error: null, key: null }] }));
    fake.state.session = { ...fake.state.session!, brief: { ...(fake.state.session!.brief as object), ref_sheets: many } };
    const r = await make();
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("too_many_sheets");
    expect(calls("create_creative_job")).toHaveLength(0);
    expect(storedSheets()).toHaveLength(40);
  });

  it("falls back to #980's path: the conversation read again, merged here, the whole BRIEF through 0199", async () => {
    const r = await make();
    expect(r.status).toBe(200);
    // Each write asks 0276 first and is told it is not there (PGRST202), then saves as before.
    expect(calls("ai_chat_save_sheets")).toHaveLength(2);
    const briefs = calls("ai_chat_save_brief");
    expect(briefs).toHaveLength(2);
    expect(briefs.every((c) => c.args.p_step === "ready" && Array.isArray((c.args.p_brief as { ref_sheets?: unknown }).ref_sheets))).toBe(true);
    expect(storedSheets().flatMap((s) => s.views).filter((v) => v.status === "making" && v.job_id)).toHaveLength(3);
  });

  it("an approval is saved the same way", async () => {
    await madeFronts();
    const r = await post({ action: "approve", character_id: "c2", stage: null, view: "front" });
    expect(r.status).toBe(200);
    expect(at(storedSheets(), "c2", null, "front").status).toBe("approved");
  });
});

describe("the app's merge drops an earlier plan's unpaid sheets only to make room, never a paid one (DB M1, BRK-02)", () => {
  const sh = (id: string, v: Partial<RefSheet["views"][number]> = {}): RefSheet =>
    ({ character_id: id, stage: null, views: [{ view: "front", prompt: "p", asset_id: null, status: "planned", job_id: null, attempt: 0, error: null, key: null, ...v }] });
  const ids = (l: RefSheet[]) => l.map((s) => s.character_id);

  it("keeps an unsent stored sheet while everything fits (40 or fewer together)", () => {
    expect(ids(mergeConcurrent([sh("a")], [sh("b")], []))).toEqual(["a", "b"]);
  });

  it("drops unpaid unsent stored sheets when together they would pass 40, and keeps every paid one", () => {
    const paid = sh("a0", { asset_id: "eeeeeeee-0000-4000-8000-000000000001", status: "ready" });
    const stored = [paid, ...Array.from({ length: 29 }, (_, i) => sh(`a${i + 1}`))];
    const plan = Array.from({ length: 39 }, (_, i) => sh(`b${i}`));
    const out = mergeConcurrent(stored, plan, plan);
    expect(out).toHaveLength(40);
    expect(out[0]).toEqual(paid);
    expect(ids(out).slice(1)).toEqual(ids(plan));
  });

  it("never cuts: a paid sheet plus a full 40 is 41, for the writer to refuse by name", () => {
    const paid = sh("a0", { job_id: "dddddddd-0000-4000-8000-000000000001", status: "making" });
    const plan = Array.from({ length: 40 }, (_, i) => sh(`b${i}`));
    expect(mergeConcurrent([paid], plan, plan)).toHaveLength(41);
  });

  it("counts a picture, a job, a job's key and an approval as held, and nothing else", () => {
    expect(holdsPaid(sh("x"))).toBe(false);
    expect(holdsPaid(sh("x", { status: "failed", error: "boom", attempt: 2 }))).toBe(false);
    expect(holdsPaid(sh("x", { asset_id: "eeeeeeee-0000-4000-8000-000000000001" }))).toBe(true);
    expect(holdsPaid(sh("x", { job_id: "dddddddd-0000-4000-8000-000000000001" }))).toBe(true);
    expect(holdsPaid(sh("x", { key: `sheet:${"a".repeat(48)}` }))).toBe(true);
    expect(holdsPaid(sh("x", { status: "approved" }))).toBe(true);
  });
});

describe("every refusal 0276 names reaches the person as words, in all three languages", () => {
  // What would break without this: a code the writer raises falling through RefSheetsPanel's lookup to the generic "failed", so a
  // conversation locked by 40 kept sheets reads as a passing error with no remedy (or a string missing in ru/uz shows English).
  const codes = ["too_many_sheets", "sheets_too_large", "invalid_stored_sheets", "invalid_film_link", "sheet_changed"] as const;

  it.each(codes)("%s has its own sheets copy in en, ru and uz", async (code) => {
    const { aiChatEn } = await import("@/lib/i18n/ai-chat/en");
    const { aiChatRu } = await import("@/lib/i18n/ai-chat/ru");
    const { aiChatUz } = await import("@/lib/i18n/ai-chat/uz");
    const texts = [aiChatEn, aiChatRu, aiChatUz].map((d) => (d.sheets.errors as Record<string, string>)[code]);
    for (const [i, d] of [aiChatEn, aiChatRu, aiChatUz].entries()) {
      expect(texts[i], code).toBeTruthy();
      expect(texts[i]).not.toBe(d.sheets.errors.failed);
    }
    expect(new Set(texts).size).toBe(3);
  });

  it("the chat's own invalid_film_link (choose's second write) has copy in all three and the panel says it", async () => {
    const { aiChatEn } = await import("@/lib/i18n/ai-chat/en");
    const { aiChatRu } = await import("@/lib/i18n/ai-chat/ru");
    const { aiChatUz } = await import("@/lib/i18n/ai-chat/uz");
    const texts = [aiChatEn, aiChatRu, aiChatUz].map((d) => d.errors.invalid_film_link);
    for (const t of texts) expect(t).toBeTruthy();
    expect(new Set(texts).size).toBe(3);
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync(new URL("../components/brain/NightshiftAiPanel.tsx", import.meta.url), "utf8");
    expect(panel).toContain('if (e === "invalid_film_link") return c.errors.invalid_film_link;');
  });
});
