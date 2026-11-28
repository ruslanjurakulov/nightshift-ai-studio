import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { verifyMedia } from "@/lib/server/media";
import cut from "./fixtures/film-editor-cut.json";

vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ user: vi.fn(), rpc: vi.fn(), project: vi.fn(), exports: vi.fn(), assets: vi.fn(), filters: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  getUser: db.user,
  createClient: async () => ({
    rpc: db.rpc,
    from: (table: string) => ({
      select: () => {
        const filters: unknown[][] = [];
        const q = {
          eq(column: string, value: unknown) { filters.push(["eq", column, value]); return q; },
          in(column: string, value: unknown) { filters.push(["in", column, value]); return q; },
          is(column: string, value: unknown) { filters.push(["is", column, value]); return q; },
          order() { return q; },
          limit: db.exports,
          maybeSingle: db.project,
          then(resolve: (result: unknown) => void, reject: (error: unknown) => void) {
            db.filters(table, filters);
            return Promise.resolve(db.assets()).then(resolve, reject);
          },
        };
        return q;
      },
    }),
  }),
}));

const { GET } = await import("../app/api/editor/projects/[id]/route");
const PROJECT = "0b000000-0000-4000-8000-00000000000b";
const ORG = "0a000000-0000-4000-8000-00000000000a";
const MASTER = "0c000000-0000-4000-8000-00000000000c";
const PIC = cut.doc.tracks[0].clips[0].asset_id;
const TEST_KEY = "sample-signing-key-used-by-this-test-only";
const source = { master_asset_id: MASTER, project_rev: 1, matches_import: true };
const asset = (id: string) => ({ id, kind: "video", mime: "video/mp4", bytes: 1000, width: 720, height: 1280,
  duration_s: 12, source: "upload", original_name: "test-cut.mp4", variants: ["thumb", "proxy"], version: 1,
  created_at: "2026-10-01T00:00:00Z" });
const filmDoc = { ...cut.doc, film_mix: { format: 2, caption_mode: "both", dialogue: [], sound: cut.sound } };
const row = { id: PROJECT, org_id: ORG, title: "The river", rev: 1, doc: filmDoc };
const get = () => GET(new Request(`https://app.test/api/editor/projects/${PROJECT}`), { params: Promise.resolve({ id: PROJECT }) });

beforeEach(() => {
  vi.stubEnv("NIGHTSHIFT_MEDIA_DIR", fileURLToPath(new URL("./fixtures", import.meta.url)));
  vi.stubEnv("MEDIA_URL_SECRET", TEST_KEY);
  db.user.mockReset().mockResolvedValue({ id: "editor" });
  db.project.mockReset().mockResolvedValue({ data: row, error: null });
  db.exports.mockReset().mockResolvedValue({ data: [], error: null });
  db.rpc.mockReset().mockResolvedValue({ data: source, error: null });
  db.assets.mockReset().mockResolvedValue({ data: [asset(PIC), asset(MASTER)], error: null });
  db.filters.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("Film source on the existing Editor GET", () => {
  it("checks the private import against the current project and signs its live original, not the proxy", async () => {
    const reply = await get();
    expect(reply.status).toBe(200);
    const body = await reply.json();
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith("get_editor_film_source", { p_org: ORG, p_project: PROJECT });
    expect(db.filters).toHaveBeenCalledWith("media_assets", expect.arrayContaining([
      ["in", "id", expect.arrayContaining([PIC, MASTER])], ["eq", "org_id", ORG], ["is", "deleted_at", null],
    ]));
    const path = new URL(body.filmSource.url, "https://app.test");
    expect(path.origin).toBe("https://app.test");
    expect(path.pathname).toBe(`/api/media/file/${MASTER}/original`);
    expect(verifyMedia(Buffer.from(TEST_KEY), { id: MASTER, variant: "original", mime: path.searchParams.get("t"),
      exp: path.searchParams.get("exp"), sig: path.searchParams.get("sig") })).toBe("ok");
    expect(body.filmSource.matchesImport).toBe(true);
    expect(Object.keys(body.filmSource).sort()).toEqual(["matchesImport", "url"]);
  });

  it.each([{ project_rev: 2, matches_import: true }, { project_rev: 1, matches_import: false }])(
    "keeps the comparison available without claiming a different revision matches (%j)", async (flags) => {
      db.rpc.mockResolvedValue({ data: { ...source, ...flags }, error: null });
      const reply = await get();
      expect(reply.status).toBe(200);
      expect((await reply.json()).filmSource).toMatchObject({ url: expect.any(String), matchesImport: false });
    },
  );

  it("omits an unavailable master while continuing to read the editable sources", async () => {
    db.assets.mockResolvedValue({ data: [asset(PIC)], error: null });
    const reply = await get();
    expect(reply.status).toBe(200);
    const body = await reply.json();
    expect(body.filmSource).toBeUndefined();
    expect(body.assets[PIC]).toMatchObject({ id: PIC, kind: "video" });
    db.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    const noRpc = await get();
    expect(noRpc.status).toBe(200);
    expect((await noRpc.json()).filmSource).toBeUndefined();
  });

  it("keeps ordinary projects unchanged and avoids the import RPC altogether", async () => {
    db.project.mockResolvedValue({ data: { ...row, doc: cut.doc }, error: null });
    const reply = await get();
    expect(reply.status).toBe(200);
    const body = await reply.json();
    expect(body).toMatchObject({ id: PROJECT, doc: cut.doc, exports: [], rev: 1 });
    expect(body.filmSource).toBeUndefined();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("only looks up the original for a signed-in caller whose project row was readable", async () => {
    db.project.mockResolvedValue({ data: null, error: null });
    expect((await get()).status).toBe(404);
    expect(db.rpc).not.toHaveBeenCalled();
    db.user.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(db.project).toHaveBeenCalledTimes(1);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
