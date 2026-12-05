import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { en } from "@/lib/i18n/en";
import { EMPTY, FAILED, esc } from "./helpers/supabaseStub";

const read = vi.hoisted(() => vi.fn());

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true }));
vi.mock("@/lib/supabase/server", async () => {
  const { supabaseStub } = await import("./helpers/supabaseStub");
  return { createClient: async () => supabaseStub(read) };
});
// The measurement page names the pricing variables to the platform operator only (vendor sweep 3); these read states are a
// customer's, so the operator check answers no rather than reaching for a session the stub does not have.
vi.mock("@/lib/auth/org-roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/org-roles")>()),
  isOperator: async () => false,
}));
vi.mock("@/lib/channels-server", async () => {
  const { unscopedScope } = await import("@/lib/channels");
  return { getChannelScope: async () => unscopedScope() };
});
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("@/lib/i18n/en");
  return { getDictionary: async () => ({ t: en, locale: "en" }) };
});
vi.mock("@/components/ReadError", () => ({
  ErrorState: ({ message }: { message: string }) => <div role="alert">{message}</div>,
}));

import AnalyticsPage from "../app/(app)/[channel]/analytics/page";
import MeasurePage from "../app/(app)/[channel]/measurement/page";

const publishedGate = {
  data: [{
    event_key: "gate-1",
    event: "publish.allowed",
    ts: "2026-11-01T12:00:00Z",
    metadata: { warnings: ["Sample gate decision"] },
  }],
  error: null,
};

beforeEach(() => {
  read.mockReset();
  read.mockReturnValue(EMPTY);
});

describe("channel reporting read states", () => {
  it("keeps a loaded gate decision visible while the costs query is unavailable", async () => {
    read.mockImplementation(table => table === "video_costs" ? FAILED : table === "system_events" ? publishedGate : EMPTY);
    const html = renderToStaticMarkup(await MeasurePage());
    expect(html).toContain(en.measure.costReadFailed);
    expect(html).toContain("Sample gate decision");
    expect(html).not.toContain("0002_measurement.sql");
    expect(html).not.toContain(en.measure.costEmpty);
  });

  it("survives a gate event whose reasons are malformed, showing only the strings", async () => {
    const malformed = {
      data: [
        { event_key: "gate-2", event: "publish.blocked", ts: "2026-11-01T12:00:00Z", metadata: { blocks: 5, warnings: { a: 1 } } },
        { event_key: "gate-3", event: "publish.blocked", ts: "2026-11-01T12:00:00Z", metadata: { blocks: ["Real reason", 7, { x: 1 }], warnings: "not a list" } },
      ],
      error: null,
    };
    read.mockImplementation(table => table === "system_events" ? malformed : EMPTY);
    const html = renderToStaticMarkup(await MeasurePage());
    expect(html).toContain("Real reason");
    expect(html).not.toContain("not a list");
  });

  it("shows the setup note when the cost table is actually missing", async () => {
    read.mockImplementation(table => table === "video_costs" ? { data: null, error: { code: "PGRST205" } } : EMPTY);
    const html = renderToStaticMarkup(await MeasurePage());
    expect(html).toContain("0002_measurement.sql");
    expect(html).not.toContain(en.measure.costReadFailed);
    expect(html).toContain(esc(en.measure.gateEmpty));
  });

  it("does not read an unavailable video list as empty experiment or retention results", async () => {
    read.mockImplementation(table => table === "videos" ? FAILED : EMPTY);
    const html = renderToStaticMarkup(await MeasurePage());
    expect(html).toContain(en.measure.experimentReadFailed);
    expect(html).toContain(en.measure.retentionReadFailed);
    expect(html).not.toContain(esc(en.measure.abEmpty));
    expect(html).not.toContain(esc(en.measure.retentionEmpty));
  });

  it("treats performance snapshots that fail to load differently from an empty result", async () => {
    const empty = renderToStaticMarkup(await AnalyticsPage());
    expect(empty).toContain(esc(en.analytics.empty));
    read.mockImplementation(table => table === "metrics_snapshots" ? FAILED : EMPTY);
    const failed = renderToStaticMarkup(await AnalyticsPage());
    expect(failed).toContain(en.analytics.readErr);
    expect(failed).not.toContain(esc(en.analytics.empty));
  });

  it.each([
    [null, null, "N/A"],
    [25, null, "N/A"],
    [0, 0, "0.00%"],
    [25, 17, "3.28%"],
  ])("calculates engagement with %s likes and %s comments as %s", async (likes, comment_count, value) => {
    read.mockImplementation(table => {
      if (table === "videos") {
        return { data: [{ video_id: "measured", published_at: "2026-11-15T10:00:00Z" }], error: null };
      }
      if (table === "metrics_snapshots") {
        return { data: [{ video_id: "measured", snapshot_date: "2026-12-01", views: 1280, likes, comment_count }], error: null };
      }
      return EMPTY;
    });
    const html = renderToStaticMarkup(await AnalyticsPage());
    expect(html).toMatch(new RegExp(`Avg engagement</div><div[^>]*>${value.replace(".", "\\.")}</div>`));
    expect(html).not.toContain("width:NaN%");
    if (value === "N/A") expect(html).not.toContain('class="g4-rank-val">0.00%');
  });
});
