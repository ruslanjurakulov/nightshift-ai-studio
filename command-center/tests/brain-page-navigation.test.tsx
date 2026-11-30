import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BrainPage from "../app/(app)/[channel]/brain/page";
import { ALL_CHANNELS, ALL_CHANNELS_SLUG } from "../lib/channels";

const { getOrgContext, getChannelContext, readBrainFacts, readBrainChannel, resolveCurrentOrgRole } = vi.hoisted(() => ({
  getOrgContext: vi.fn(),
  getChannelContext: vi.fn(),
  readBrainFacts: vi.fn(),
  readBrainChannel: vi.fn(),
  resolveCurrentOrgRole: vi.fn(),
}));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext }));
vi.mock("@/lib/channels-server", () => ({ getChannelContext }));
vi.mock("@/lib/server/brain-facts", () => ({ readBrainFacts }));
vi.mock("@/lib/server/brain-channel", () => ({ readBrainChannel }));
vi.mock("@/lib/server/brain-project", () => ({ readBrainProject: vi.fn() }));
vi.mock("@/lib/auth/org-roles", () => ({ resolveCurrentOrgRole }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }) };
});
vi.mock("@/components/brain/BrainDashboard", () => ({
  BrainDashboard: ({ canRefresh }: { canRefresh: boolean }) => <div data-can-refresh={canRefresh} />,
}));

beforeEach(() => {
  vi.resetAllMocks();
  getOrgContext.mockResolvedValue({ supported: true, current: { id: "org-1" } });
  resolveCurrentOrgRole.mockResolvedValue("viewer");
  readBrainFacts.mockResolvedValue({ state: "not_available" });
  readBrainChannel.mockResolvedValue({ state: "not_enabled" });
});

describe("Brain navigation", () => {
  it("links to Channels and Research under the selected channel slug without allowing viewer refresh", async () => {
    const scope = { selection: "channel-123", orgChannelIds: ["channel-123"] };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: "science-daily", scope });

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain('href="/science-daily/channels"');
    expect(html).toContain('href="/science-daily/research"');
    expect(html).toContain('data-can-refresh="false"');
    expect(readBrainChannel).toHaveBeenCalledWith(scope);
  });

  it("links to Channels from the aggregate view even when the workspace has one channel", async () => {
    const scope = { selection: ALL_CHANNELS, orgChannelIds: ["channel-123"] };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: ALL_CHANNELS_SLUG, scope });

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain(`href="/${ALL_CHANNELS_SLUG}/channels"`);
    expect(html).not.toContain('/research"');
    expect(readBrainChannel).toHaveBeenCalledWith(scope);
  });

  it("preserves the no-workspace state without reading Brain or building links", async () => {
    getOrgContext.mockResolvedValue({ supported: true, current: null });

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).not.toContain('/channels"');
    expect(html).not.toContain('/research"');
    expect(getChannelContext).not.toHaveBeenCalled();
    expect(readBrainFacts).not.toHaveBeenCalled();
  });
});
