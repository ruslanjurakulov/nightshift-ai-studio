import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResearchStarterPreview } from "@/components/brain/ResearchStarterPreview";
import { aiChatEn } from "@/lib/i18n/ai-chat/en";
import type { ChannelFacts } from "@/lib/brain/prompt";

const { createClient, readChannelFacts } = vi.hoisted(() => ({ createClient: vi.fn(), readChannelFacts: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/server/brain/facts", () => ({ readChannelFacts }));

const client = { viewer: true };
const labels = aiChatEn.researchContext;
const empty: ChannelFacts = {
  name: "Channel", state: "none", source: "youtube", statuses: {}, ownRecent: [], competitorTop: [], audienceAsks: [],
};
const preview = async () => renderToStaticMarkup(await ResearchStarterPreview({
  channelId: "channel-1", channelSlug: "night-owl", labels, locale: "en",
}));

beforeEach(() => {
  vi.resetAllMocks();
  createClient.mockResolvedValue(client);
});

describe("research available before sending", () => {
  it("shows the bounded reader's available sources and dates without rendering the underlying records", async () => {
    readChannelFacts.mockResolvedValue({
      ...empty, state: "data",
      research: {
        research_own_channel: { status: "ok", source: "youtube", fetched_at: "2026-11-29T10:23:00Z", data: { analytics: { views: 35001, title: "private title" } } },
        research_competitors_view: { status: "ok", source: "youtube", data: { truncated: true } },
        research_comment_themes: { status: "ok", source: "nightshift", data: { total_comments: 2 } },
      },
    });
    const html = await preview();
    expect(readChannelFacts).toHaveBeenCalledWith(client, "channel-1", "");
    expect(html).toContain(labels.preview.title);
    expect(html).toContain("Channel analytics · YouTube");
    expect(html).toMatch(/datetime="2026-11-29T10:23:00\.000Z"/i);
    expect(html).toContain("Comment themes · Nightshift");
    expect(html).toContain(labels.unknownDate);
    expect(html).toContain('href="/night-owl/research"');
    expect(html).not.toMatch(/35001|private title|Competitor data/);
  });

  it("distinguishes an empty channel from an unavailable read", async () => {
    readChannelFacts.mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error("read refused"));
    expect(await preview()).toContain(labels.preview.empty);
    const failed = await preview();
    expect(failed).toContain(labels.preview.unavailable);
    expect(failed).not.toContain(labels.preview.empty);
    expect(failed).toContain(labels.preview.recheck);
  });
});
