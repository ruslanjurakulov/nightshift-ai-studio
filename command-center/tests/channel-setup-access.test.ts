import { beforeEach, describe, expect, it, vi } from "vitest";
import { getChannelSetupAccess } from "@/lib/server/channel-setup-access";
import { getOrgContext } from "@/lib/orgs-server";
import { requireRole, type Role } from "@/lib/auth/roles";
import type { OrgSummary } from "@/lib/orgs";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: vi.fn() }));
vi.mock("@/lib/auth/roles", async () => ({
  ...(await import("@/lib/auth/roles-shared")),
  requireRole: vi.fn(),
}));

const workspace: OrgSummary = {
  id: "studio",
  slug: "studio",
  name: "Studio",
  role: "viewer",
  is_default: false,
};

function useWorkspace(role: Role, isDefault = false) {
  const current = { ...workspace, role, is_default: isDefault };
  vi.mocked(getOrgContext).mockResolvedValue({
    supported: true,
    current,
    orgs: [current],
    switchable: [current],
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireRole).mockResolvedValue(null);
});

describe("channel setup actions", () => {
  it.each([
    ["viewer", false, false],
    ["editor", true, false],
    ["admin", true, true],
    ["owner", true, true],
  ] as const)("keeps the customer workspace actions appropriate for a %s", async (role, canCreate, canYoutube) => {
    useWorkspace(role);
    expect(await getChannelSetupAccess()).toMatchObject({ canCreate, canYoutube, readFailed: false });
    expect(requireRole).not.toHaveBeenCalled();
  });

  it("lets a default workspace editor add a draft while leaving YouTube to a platform admin", async () => {
    useWorkspace("editor", true);
    expect(await getChannelSetupAccess()).toMatchObject({ canCreate: true, canYoutube: false });
    expect(requireRole).toHaveBeenCalledWith("admin");
  });

  it("preserves a platform admin's YouTube action in the default workspace", async () => {
    useWorkspace("viewer", true);
    vi.mocked(requireRole).mockResolvedValue("admin");
    expect(await getChannelSetupAccess()).toMatchObject({ canCreate: false, canYoutube: true });
  });

  it("distinguishes a missing workspace from a membership read failure", async () => {
    vi.mocked(getOrgContext).mockResolvedValue({ supported: true, current: null, orgs: [], switchable: [] });
    expect(await getChannelSetupAccess()).toMatchObject({
      workspace: null, canCreate: false, canYoutube: false, readFailed: false,
    });
    vi.mocked(getOrgContext).mockResolvedValue({
      supported: false, current: null, orgs: [], switchable: [], unavailable: true,
    });
    expect(await getChannelSetupAccess()).toMatchObject({
      workspace: null, canCreate: false, canYoutube: false, readFailed: true,
    });
    expect(requireRole).not.toHaveBeenCalled();
  });
});
