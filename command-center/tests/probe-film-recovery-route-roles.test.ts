/**
 * Probe, PR #1008: who the live route names as the recovery panel's reader (viewer_id), per role and per workspace. What would
 * break without these: a viewer-role member, or an admin of ANOTHER open workspace, being offered a paid panel whose quote the
 * database would refuse, and an unreadable org context being read as "admin" instead of "no panel".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ user: vi.fn(), client: vi.fn(), admin: vi.fn(), org: vi.fn(), rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getUser: h.user, createClient: h.client }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: h.org }));

const { filmJson, FILM, ORG, withOrgSwitch } = await import("./films-fixtures");
const live = await import("../app/api/films/[id]/live/route");

const OTHER_ORG = "0e000000-0000-4000-8000-0000000000e9";
const req = () => new Request(`https://app.test/api/films/${FILM}/live`);
const params = { params: Promise.resolve({ id: FILM }) };

function empty() {
  const chain = { eq: () => chain, order: () => chain, limit: async () => ({ data: [], error: null }), in: async () => ({ data: [], error: null }) };
  return { select: () => chain };
}

function setup(status: string, switchedOn: string[] = [ORG]) {
  h.rpc.mockReset().mockImplementation(async (name: string) => (name === "film_take_typical_seconds" ? { data: [], error: null } : { data: filmJson({ status }), error: null }));
  h.from.mockReset().mockImplementation(() => empty());
  h.client.mockReset().mockResolvedValue({ rpc: h.rpc, from: withOrgSwitch((t) => h.from(t), () => ({ data: switchedOn.map((org_id) => ({ org_id, film_studio_enabled: true })), error: null })) });
}

async function viewerId(): Promise<unknown> {
  const res = await live.GET(req(), params);
  expect(res.status).toBe(200);
  return (await res.json()).viewer_id;
}

beforeEach(() => {
  vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
  h.user.mockReset().mockResolvedValue({ id: "u1" });
  h.admin.mockReset().mockResolvedValue(false);
});

describe("viewer_id per role and per film state (#1008)", () => {
  it("owner and admin of the film's own workspace are named only while it is paused", async () => {
    for (const role of ["owner", "admin"]) {
      for (const status of ["paused", "running", "draft", "ready", "failed", "cancelled", "draining"]) {
        setup(status);
        h.org.mockReset().mockResolvedValue({ supported: true, orgs: [], current: { id: ORG, role } });
        expect(await viewerId(), `${role} ${status}`).toBe(status === "paused" ? "u1" : null);
      }
    }
  });

  it("editor and viewer of the same workspace are never named (the lane then says ask an owner or admin)", async () => {
    for (const role of ["editor", "viewer", "member", ""]) {
      setup("paused");
      h.org.mockReset().mockResolvedValue({ supported: true, orgs: [], current: { id: ORG, role } });
      expect(await viewerId(), role).toBeNull();
    }
  });

  it("an admin whose open workspace is not the film's is not named, and neither is a reader with no org context", async () => {
    // Both workspaces switched on, so the read gate lets a member of both read the film and the route's own check is what decides.
    setup("paused", [ORG, OTHER_ORG]);
    h.org.mockReset().mockResolvedValue({ supported: true, orgs: [], current: { id: OTHER_ORG, role: "admin" } });
    const res = await live.GET(req(), params);
    expect(res.status).toBe(200);
    expect((await res.json()).viewer_id).toBeNull();
    setup("paused");
    h.org.mockReset().mockResolvedValue({ supported: true, orgs: [], current: null });
    const res2 = await live.GET(req(), params);
    // No open workspace: the gate refuses (404) or, if it answers, names no one.
    if (res2.status !== 404) expect((await res2.json()).viewer_id).toBeNull();
  });
});
