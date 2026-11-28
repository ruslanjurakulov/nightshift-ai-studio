import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newDocForAsset } from "../lib/editor";
import { FILM, ORG, ORG_CONTEXT, PIC, withOrgSwitch } from "./films-fixtures";

const h = vi.hoisted(() => ({ user: vi.fn(), client: vi.fn(), admin: vi.fn(), org: vi.fn(), channels: vi.fn(), rate: vi.fn(), rpc: vi.fn(), film: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ getUser: h.user, createClient: h.client }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: h.org }));
vi.mock("@/lib/channels-server", () => ({ getChannelContext: h.channels }));
vi.mock("@/lib/server/web-rate", async (orig) => ({ ...(await orig<typeof import("../lib/server/web-rate")>()), takeWebRate: h.rate }));

const { GET, POST } = await import("../app/api/films/[id]/editor/route");
const MASTER = "a0000000-0000-4000-8000-000000000001";
const KEY = "a0000000-0000-4000-8000-000000000002";
const PROJECT = "a0000000-0000-4000-8000-000000000003";
const SNAPSHOT = "a0000000-0000-4000-8000-000000000004";
const OTHER_ORG = "a0000000-0000-4000-8000-000000000005";
const DOC = newDocForAsset({ id: PIC, durationS: 4, width: 1080, height: 1920 });
const SCOPE = { org_id: ORG, channel: "night-owl", master_id: MASTER };
const DB_SCOPE = { p_org: ORG, p_film: FILM, p_master: MASTER };
const URL_ROOT = `https://app.test/api/films/${FILM}/editor`;
const CTX = { params: Promise.resolve({ id: FILM }) };
const get = (over = {}) => GET(new Request(`${URL_ROOT}?${new URLSearchParams({ ...SCOPE, ...over })}`), CTX);
const post = (over = {}, origin = "https://app.test") => POST(new Request(URL_ROOT, {
  method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ ...SCOPE, request_id: KEY, ...over }),
}), CTX);

beforeEach(() => {
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  h.user.mockReset().mockResolvedValue({ id: "u1" });
  h.admin.mockReset().mockResolvedValue(false);
  h.org.mockReset().mockResolvedValue(ORG_CONTEXT);
  h.channels.mockReset().mockResolvedValue({ channels: [{ channel_id: "owl", name: "Night Owl" }, { channel_id: "other", name: "Other" }] });
  h.rate.mockReset().mockResolvedValue("ok");
  h.film.mockReset().mockResolvedValue({ data: { org_id: ORG, channel_id: "owl" }, error: null });
  h.client.mockReset().mockResolvedValue({
    rpc: h.rpc,
    from: withOrgSwitch(() => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: h.film }) }) }) })),
  });
  h.rpc.mockReset().mockImplementation(async (method) => method === "get_film_editor_cut"
    ? { data: { snapshot_id: SNAPSHOT, doc: DOC, project_id: null }, error: null }
    : { data: { project_id: PROJECT, created: true }, error: null });
});

afterEach(() => vi.unstubAllEnvs());

describe("Film → Editor routes", () => {
  it("checks eligibility without publishing the snapshot or creating a project", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ available: true });
    expect(h.rpc.mock.calls).toEqual([["get_film_editor_cut", DB_SCOPE]]);
  });

  it("creates and reopens the same independent project using the server-scoped cut and the request key", async () => {
    const created = await post({ doc: { untrusted: true } });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ project_id: PROJECT, created: true });
    expect(h.rpc).toHaveBeenLastCalledWith("import_film_editor_cut", { ...DB_SCOPE, p_request: KEY });
    h.rpc.mockResolvedValueOnce({ data: { snapshot_id: SNAPSHOT, project_id: PROJECT }, error: null });
    h.rpc.mockResolvedValueOnce({ data: { project_id: PROJECT, created: false }, error: null });
    const reopened = await post();
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toEqual({ project_id: PROJECT, created: false });
    expect(h.rpc).toHaveBeenLastCalledWith("import_film_editor_cut", { ...DB_SCOPE, p_request: KEY });
  });

  it("requires the Film Studio switch and a signed-in member before reading a cut", async () => {
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "off");
    expect((await get()).status).toBe(404);
    expect(h.user).not.toHaveBeenCalled();
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
    h.user.mockResolvedValue(null);
    expect((await post()).status).toBe(401);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("rejects cross-origin writes, foreign workspace/channel and viewer writes before cut lookup", async () => {
    expect((await post({}, "https://elsewhere.test")).status).toBe(403);
    expect(h.user).not.toHaveBeenCalled();
    expect((await post({ org_id: OTHER_ORG })).status).toBe(404);
    expect((await get({ channel: "other" })).status).toBe(404);
    expect((await post({ channel: "other" })).status).toBe(404);
    h.org.mockResolvedValue({ ...ORG_CONTEXT, current: { id: ORG, role: "viewer" } });
    expect((await get()).status).toBe(403);
    expect((await post()).status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it.each(["editor_snapshot_missing", "editor_source_unavailable", "editor_project_deleted"])("leaves the original film alone on %s", async (message) => {
    h.rpc.mockResolvedValue({ data: null, error: { code: "NS409", message, details: "private" } });
    const r = await post();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: message });
    expect(h.rpc.mock.calls).toEqual([["get_film_editor_cut", DB_SCOPE]]);
  });

  it("checks a new snapshot against the existing Editor document contract before creating anything", async () => {
    h.rpc.mockResolvedValueOnce({ data: { snapshot_id: SNAPSHOT, project_id: null, doc: { version: 999 } }, error: null });
    const r = await post();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "editor_cut_unsupported" });
    expect(h.rpc).toHaveBeenCalledTimes(1);
  });

  it("reports an unapplied migration and refuses an invalid request key", async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "private schema error" } });
    const r = await get();
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: "not_available" });
    h.rpc.mockClear();
    expect((await post({ request_id: "bad" })).status).toBe(400);
    expect(h.rpc).not.toHaveBeenCalled();
  });
});
