import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResearchPage from "../app/(app)/[channel]/research/page";
import { ALL_CHANNELS, ALL_CHANNELS_SLUG } from "../lib/channels";
import { en } from "../lib/i18n/en";
import { I18nProvider } from "../lib/i18n/context";

const { getChannelContext, rpc, role } = vi.hoisted(() => ({ getChannelContext: vi.fn(), rpc: vi.fn(), role: vi.fn() }));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/all-channels/research" }));
vi.mock("@/lib/channels-server", () => ({ getChannelContext }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/auth/org-roles", () => ({ resolveCurrentOrgRole: role }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }) };
});
vi.mock("@/components/research/ResearchBoard", () => ({ ResearchBoard: ({ canPlanWithAI }: { canPlanWithAI: boolean }) => <div data-can-plan={canPlanWithAI} /> }));

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const renderPage = async (conversation?: string | string[], topic?: string) =>
  renderToStaticMarkup(await ResearchPage({ searchParams: Promise.resolve({ conversation, topic }) }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NIGHTSHIFT_AI_CHAT", "on");
  getChannelContext.mockResolvedValue({
    selection: "science", slug: "science-daily", channels: [{ channel_id: "science", org_id: "org-1" }],
  });
  role.mockResolvedValue("viewer");
  rpc.mockResolvedValue({ data: null, error: null });
});

afterEach(() => vi.unstubAllEnvs());

describe("Research navigation from Nightshift AI", () => {
  it("returns only to the provided conversation in the selected channel and labels current data", async () => {
    const html = await renderPage(ID);
    expect(html).toContain(`href="/science-daily/studio?brain=${ID}"`);
    expect(html).toContain("Return to conversation");
    expect(html).toContain("The chat keeps the dates from when the AI answered.");
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it.each([undefined, "https://elsewhere.example", ID + "?other=1", [ID, ID]])("ignores missing or malformed conversation input %j", async (value) => {
    expect(await renderPage(value)).not.toContain("Return to conversation");
  });

  it.each([
    ["editor", "on", true],
    ["viewer", "on", false],
    ["editor", "off", false],
  ])("offers drafting only for an editor with chat enabled (%s, %s)", async (currentRole, mode, enabled) => {
    role.mockResolvedValue(currentRole);
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", mode);
    expect(await renderPage()).toContain(`data-can-plan="${enabled}"`);
  });

  it("links to Channels when the workspace has no available channels and makes no research read", async () => {
    getChannelContext.mockResolvedValue({ selection: ALL_CHANNELS, slug: ALL_CHANNELS_SLUG, channels: [] });
    const html = await renderPage(ID);
    expect(html).toContain('href="/all-channels/channels"');
    expect(html).toContain("No channels are available");
    expect(html).not.toContain("Return to conversation");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says the channel list could not be read, not that there are no channels, when that read failed", async () => {
    getChannelContext.mockResolvedValue({ selection: ALL_CHANNELS, slug: ALL_CHANNELS_SLUG, channels: [], channelListFailed: true });
    // ErrorState reads the dictionary from context, as it does under the app's layout.
    const page = await ResearchPage({ searchParams: Promise.resolve({}) });
    const html = renderToStaticMarkup(<I18nProvider locale="en">{page}</I18nProvider>);
    expect(html).toContain(en.channels.listReadFailed);
    expect(html).not.toContain(en.research.noChannels);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("links to each available channel by its display slug, carrying the topic but not the conversation", async () => {
    getChannelContext.mockResolvedValue({
      selection: ALL_CHANNELS,
      slug: ALL_CHANNELS_SLUG,
      channels: [
        { channel_id: "science", name: "Science Daily" },
        { channel_id: "history", name: "History Desk" },
      ],
    });
    const html = await renderPage(ID, "  ocean & coast  ");
    expect(html).toContain('href="/science-daily/research?topic=ocean+%26+coast"');
    expect(html).toContain('href="/history-desk/research?topic=ocean+%26+coast"');
    expect(html).not.toContain(ID);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("hides the return link when its workspace no longer has chat enabled", async () => {
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", "off");
    expect(await renderPage(ID)).not.toContain("Return to conversation");
  });
});
