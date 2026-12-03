import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import type { VideoRow } from "@/lib/types";
import VideoDetail from "@/app/(app)/[channel]/videos/[id]/page";

type ReadError = { code: string };

const reads = vi.hoisted(() => ({
  video: { data: null as Partial<VideoRow> | null, error: null as ReadError | null },
  tables: {} as Record<string, { data: unknown[] | null; error: ReadError | null }>,
  refresh: vi.fn(),
}));

const video = {
  video_id: "qa-video",
  channel_id: "chronos",
  title: "Fixture video",
  topic: "Sea life",
  privacy: "private",
  published_at: "2026-12-01T10:00:00Z",
};

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://example.test", SUPABASE_ANON_KEY: "test" }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("@/lib/i18n/en");
  return { getDictionary: async () => ({ t: en, locale: "en" }), getLocale: async () => "en" };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (path: string) => `/chronos${path}` }));
vi.mock("@/lib/channels-server", () => ({
  getChannelScope: async () => ({ orgChannelIds: ["chronos"] }),
  fetchChannelTopicScores: async () => [],
}));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: false }) }));
vi.mock("@/lib/auth/org-roles", () => ({ resolveCurrentOrgRole: async () => "viewer" }));
vi.mock("@/lib/server/publish", () => ({
  loadPublishPanel: async () => ({ available: false, accounts: [], youtube: [], requests: [] }),
}));
vi.mock("@/lib/server/downloads", () => ({
  loadDownloads: async () => ({ available: false, host: false, master: null, prices: {}, requests: [], balance: null, exempt: false }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  useRouter: () => ({ refresh: reads.refresh }),
  usePathname: () => "/chronos/videos/qa-video",
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: "not_admin", error: null }),
    from: (table: string) => {
      const rows = Promise.resolve(reads.tables[table] ?? { data: [], error: null });
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        in: () => query,
        is: () => query,
        then: rows.then.bind(rows),
        maybeSingle: async () => table === "videos" ? reads.video : { data: null, error: null },
      };
      return query;
    },
  }),
}));

async function load() {
  const page = await VideoDetail({ params: Promise.resolve({ id: "qa-video" }) });
  return renderToStaticMarkup(<I18nProvider locale="en">{page}</I18nProvider>);
}

describe("video detail recovery", () => {
  beforeEach(() => {
    reads.video = { data: null, error: null };
    reads.tables = {};
  });

  it("offers a retry and a library link when the video lookup fails", async () => {
    reads.video.error = { code: "temporary_failure" };
    const html = await load();
    expect(html).toContain(`>${en.videoDetail.detailsTitle}</h1>`);
    expect(html).toContain("data-read-error");
    expect(html).toContain(en.videoDetail.readFailed);
    expect(html).toContain(`>${en.common.retry}</button>`);
    expect(html).toContain('href="/chronos/videos"');
    expect(html).not.toContain(en.videoDetail.notFound);
  });

  it("keeps a missing video indistinguishable from one outside the current organization", async () => {
    const missing = await load();
    expect(missing).toContain(`>${en.videoDetail.notFound}</h1>`);
    expect(missing).toContain('href="/chronos/videos"');
    expect(missing).not.toContain("data-read-error");

    reads.video.data = { channel_id: "another-org", title: "Other organization video" };
    expect(await load()).toEqual(missing);
  });

  it("offers an analytics retry while keeping recorded pipeline events available", async () => {
    reads.video.data = video;
    reads.tables.metrics_snapshots = { data: null, error: { code: "unavailable" } };
    reads.tables.system_events = {
      data: [{ event_key: "render-event", event: "render.completed", video_id: video.video_id, ts: video.published_at }],
      error: null,
    };
    const html = await load();

    expect(html).toContain(en.videoDetail.analyticsReadFailed);
    expect(html).not.toContain(en.videoDetail.noAnalytics);
    expect(html).toContain("render.completed");
    expect(html).not.toContain(en.videoDetail.pipelineReadFailed);
    expect(html).toContain('id="video-analytics-heading" tabindex="-1"');
  });

  it("keeps measured zero when events cannot be read and leaves event-based results unknown", async () => {
    reads.video.data = video;
    reads.tables.system_events = { data: null, error: { code: "unavailable" } };
    reads.tables.metrics_snapshots = { data: [{ video_id: video.video_id, snapshot_date: video.published_at, views: 0 }], error: null };
    const html = await load();

    expect(html).toContain(en.videoDetail.pipelineReadFailed);
    expect(html).toContain(en.review.ai.readFailed);
    expect(html).not.toContain(en.videoDetail.noPipeline);
    expect(html).not.toContain(en.auto.gNotReady);
    expect(html).not.toContain(en.videoDetail.analyticsReadFailed);
    expect(html).toContain(en.videoDetail.views);
    expect(html).toContain(">0</div>");
  });

  it("makes learning signals recoverable while keeping the successful empty reads", async () => {
    reads.video.data = video;
    reads.tables.feedback_signals = { data: null, error: { code: "unavailable" } };
    const html = await load();

    expect(html).toContain(en.videoDetail.learningReadFailed);
    expect(html).toContain('id="video-trace-heading" tabindex="-1"');
    expect(html).toContain(en.videoDetail.noAnalytics);
    expect(html).toContain(en.videoDetail.noPipeline);
    expect(html).not.toContain(en.videoDetail.analyticsReadFailed);
    expect(html).not.toContain(en.videoDetail.pipelineReadFailed);
  });

  it("offers a retention retry while keeping the saved storyboard visible", async () => {
    reads.video.data = {
      ...video,
      scenes: [{ id: "s000", narration: "A diver follows the octopus.", start_s: 0, end_s: 40 }],
    };
    reads.tables.retention_points = { data: null, error: { code: "unavailable" } };
    const html = await load();

    expect(html).toContain(en.videoDetail.storyboardRetentionReadFailed);
    expect(html).not.toContain(en.videoDetail.storyboardRetentionNoCurve);
    expect(html).toContain("A diver follows the octopus.");
    expect(html).toContain('id="video-storyboard-heading" tabindex="-1"');

    reads.tables.retention_points = { data: [], error: null };
    expect(await load()).toContain(en.videoDetail.storyboardRetentionNoCurve);
  });

  it("offers a retry when clip requests cannot load and distinguishes a successful empty history", async () => {
    reads.video.data = video;
    reads.tables.repurpose_requests = { data: null, error: { code: "temporary_failure" } };
    const failed = await load();
    expect(failed).toContain(en.repurpose.requestsReadFailed);
    expect(failed).toContain('id="video-repurpose-heading" tabindex="-1"');
    expect(failed).not.toContain(en.repurpose.noRequests);
    expect(failed).not.toContain(en.repurpose.pickHint);

    reads.tables.repurpose_requests = { data: [], error: null };
    reads.tables.repurpose_clips = { data: null, error: { code: "temporary_failure" } };
    const empty = await load();
    expect(empty).toContain(en.repurpose.noRequests);
    expect(empty).not.toContain(en.repurpose.clipDetailsReadFailed);
  });

  it("leaves repurposing unavailable when the request table has not been installed", async () => {
    reads.video.data = video;
    reads.tables.repurpose_requests = { data: null, error: { code: "PGRST205" } };
    const html = await load();
    expect(html).not.toContain(en.repurpose.title);
    expect(html).not.toContain(en.repurpose.requestsReadFailed);
  });
});
