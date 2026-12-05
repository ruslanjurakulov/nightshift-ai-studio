import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BrainPage from "../app/(app)/[channel]/brain/page";
import { ALL_CHANNELS, ALL_CHANNELS_SLUG } from "../lib/channels";
import { CHANNEL_RESEARCH_STUDIO } from "../lib/brain/research-starter";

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
  BrainDashboard: ({ canRefresh, researchHref, videoHrefs }: {
    canRefresh: boolean; researchHref: string | null; videoHrefs: Record<string, string>;
  }) => <div data-can-refresh={canRefresh} data-research-href={researchHref ?? undefined}>
    {Object.entries(videoHrefs).map(([id, href]) => <a key={id} href={href}>{id}</a>)}
  </div>,
}));

beforeEach(() => {
  vi.resetAllMocks();
  getOrgContext.mockResolvedValue({ supported: true, current: { id: "org-1" } });
  resolveCurrentOrgRole.mockResolvedValue("viewer");
  readBrainFacts.mockResolvedValue({ state: "not_available" });
  readBrainChannel.mockResolvedValue({ state: "not_enabled" });
});

afterEach(() => vi.unstubAllEnvs());

describe("Brain navigation", () => {
  it("links to Channels and Research under the selected channel slug without allowing viewer refresh", async () => {
    const scope = { selection: "channel-123", orgChannelIds: ["channel-123"] };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: "science-daily", scope });

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain('href="/science-daily/channels"');
    expect(html).toContain('href="/science-daily/research"');
    expect(html).not.toContain('/analytics/results"');
    expect(html).toContain('data-can-refresh="false"');
    expect(readBrainChannel).toHaveBeenCalledWith(scope);
  });

  it("offers results in the open channel only when the member report is enabled", async () => {
    const scope = { selection: "channel-123", orgChannelIds: ["channel-123"] };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: "science-daily", scope });
    vi.stubEnv("NIGHTSHIFT_RESULTS_DASHBOARD", "on");
    expect(renderToStaticMarkup(await BrainPage())).toContain('href="/science-daily/analytics/results"');
  });

  it("links to Channels from the aggregate view even when the workspace has one channel", async () => {
    const scope = { selection: ALL_CHANNELS, orgChannelIds: ["channel-123"] };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: ALL_CHANNELS_SLUG, scope });

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain(`href="/${ALL_CHANNELS_SLUG}/channels"`);
    expect(html).not.toContain('/research"');
    expect(readBrainChannel).toHaveBeenCalledWith(scope);
  });

  it("links readable channel data to the exact channel even from the aggregate page", async () => {
    const scope = { selection: ALL_CHANNELS, orgChannelIds: ["channel-123"] };
    const channel = { channel_id: "channel-123", name: "Science Daily", org_id: "org-1" };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: ALL_CHANNELS_SLUG, scope, channels: [channel] });
    resolveCurrentOrgRole.mockResolvedValue("editor");
    readBrainChannel.mockResolvedValue({ state: "ok", channelId: channel.channel_id });
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", "on");

    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain(`data-research-href="/science-daily${CHANNEL_RESEARCH_STUDIO.replace("&", "&amp;")}"`);
    expect(html).toContain('href="/science-daily/research"');
  });

  it("links workspace videos to their owning channel's current slug, with a fallback for older rows", async () => {
    const scope = { selection: "other", orgChannelIds: ["other", "channel-123"] };
    const channels = [
      { channel_id: "other", name: "Documentaries", org_id: "org-1" },
      { channel_id: "channel-123", name: "Science Daily", org_id: "org-1" },
      { channel_id: "foreign", name: "Foreign channel", org_id: "org-2" },
    ];
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: "documentaries", scope, channels });
    readBrainFacts.mockResolvedValue({ state: "ok", facts: { recentVideos: [
      { videoId: "v1", channelId: "channel-123" },
      { videoId: "legacy", channelId: null },
      { videoId: "unavailable", channelId: "foreign" },
    ] } });
    const html = renderToStaticMarkup(await BrainPage());
    expect(html).toContain('href="/science-daily/videos/v1"');
    expect(html).toContain('href="/documentaries/videos/legacy"');
    expect(html).not.toContain("/videos/unavailable");
  });

  it.each(["viewer", "off", "foreign", "failed"])("hides the channel starter if %s", async (condition) => {
    const scope = { selection: "channel-123", orgChannelIds: ["channel-123"] };
    const channel = { channel_id: "channel-123", name: "Science Daily", org_id: condition === "foreign" ? "org-2" : "org-1" };
    getChannelContext.mockResolvedValue({ selection: scope.selection, slug: "science-daily", scope, channels: [channel] });
    resolveCurrentOrgRole.mockResolvedValue(condition === "viewer" ? "viewer" : "editor");
    readBrainChannel.mockResolvedValue(condition === "failed" ? { state: "failed" } : { state: "ok", channelId: channel.channel_id });
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", condition === "off" ? "off" : "on");
    expect(renderToStaticMarkup(await BrainPage())).not.toContain("data-research-href");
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
