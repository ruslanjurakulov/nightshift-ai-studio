import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import VideoDetail from "@/app/(app)/[channel]/videos/[id]/page";

const reads = vi.hoisted(() => ({
  video: { data: null as { channel_id: string; title: string } | null, error: null as { code: string } | null },
  refresh: vi.fn(),
}));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://example.test", SUPABASE_ANON_KEY: "test" }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("@/lib/i18n/en");
  return { getDictionary: async () => ({ t: en, locale: "en" }), getLocale: async () => "en" };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (path: string) => `/chronos${path}` }));
vi.mock("@/lib/channels-server", () => ({ getChannelScope: async () => ({ orgChannelIds: ["chronos"] }) }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(),
  useRouter: () => ({ refresh: reads.refresh }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const rows = Promise.resolve({ data: [], error: null });
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        then: rows.then.bind(rows),
        maybeSingle: async () => reads.video,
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
});
