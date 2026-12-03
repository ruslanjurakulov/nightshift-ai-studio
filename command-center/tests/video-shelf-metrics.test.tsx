// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { VideosShelf } from "@/components/studio-hub/VideosShelf";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { EMPTY, FAILED } from "./helpers/supabaseStub";

const read = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true }));
vi.mock("@/lib/supabase/server", async () => {
  const { supabaseStub } = await import("./helpers/supabaseStub");
  return { createClient: async () => supabaseStub(read) };
});
vi.mock("@/lib/channels-server", async () => {
  const { unscopedScope } = await import("@/lib/channels");
  return { getChannelScope: async () => unscopedScope() };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (section: string) => `/chronos${section}` }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (section: string) => `/chronos${section}` }));
vi.mock("@/lib/server/storyboards", () => ({ listWaitingStoryboards: async () => [] }));
vi.mock("@/lib/i18n/server", () => ({ getDictionary: async () => ({ t: en, locale: "en" }) }));

const title = "Nighttime wildlife";
const video = { video_id: "fixture-v1", title, topic: "Wildlife", published_at: "2026-11-30T12:00:00Z", privacy: "private" };

async function openShelf() {
  render(<I18nProvider locale="en">{await VideosShelf()}</I18nProvider>);
}

beforeEach(() => read.mockReset().mockReturnValue(EMPTY));
afterEach(cleanup);

it("keeps loaded videos accessible while their metrics are unavailable", async () => {
  read.mockReturnValueOnce({ data: [video], error: null }).mockReturnValueOnce(EMPTY);
  read.mockImplementation((table) => table === "metrics_snapshots" ? FAILED : EMPTY);
  await openShelf();

  expect(screen.getByRole("alert").textContent).toContain(en.videos.metricsReadErr);
  expect(screen.getByText(en.common.unknown)).toBeTruthy();
  const row = screen.getByRole("row", { name: new RegExp(title) });
  expect(within(row).getByRole("link", { name: title }).getAttribute("href")).toBe("/chronos/videos/fixture-v1");
  expect(within(row).getAllByRole("cell")[4].textContent).toBe("N/A");
  expect(screen.getByRole("searchbox")).toBeTruthy();
  expect(screen.getByRole("heading", { name: en.videos.library }).getAttribute("tabindex")).toBe("-1");
});

it("shows a library read error when the videos themselves fail to load", async () => {
  read.mockReturnValueOnce(FAILED).mockReturnValueOnce(EMPTY);
  await openShelf();

  expect(screen.getByRole("alert").textContent).toContain(en.videos.readErr);
  expect(screen.queryByText(en.videos.metricsReadErr)).toBeNull();
  expect(screen.queryByText(en.videos.empty)).toBeNull();
  expect(read).not.toHaveBeenCalledWith("metrics_snapshots");
});

it("shows measured zero views when the metrics read succeeds", async () => {
  read.mockReturnValueOnce({ data: [video], error: null }).mockReturnValueOnce(EMPTY);
  read.mockImplementation((table) => table === "metrics_snapshots" ? {
    data: [{ video_id: video.video_id, snapshot_date: "2026-11-30", views: 0 }],
    error: null,
  } : EMPTY);
  await openShelf();

  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(en.common.unknown)).toBeNull();
  const row = screen.getByRole("row", { name: new RegExp(title) });
  expect(within(row).getAllByRole("cell")[4].textContent).toBe("0");
});
