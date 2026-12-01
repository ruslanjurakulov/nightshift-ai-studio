// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainActivity, BrainOverview } from "@/components/brain/BrainActivity";
import { coerceFacts } from "@/lib/brain/dashboard";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const facts = coerceFacts({
  org_id: "dashboard-fixture",
  credits: {
    daily_14d: [{ day: "2026-11-30", credits: 40 }, { day: "2026-12-01", credits: -10 }],
    usage: { spendable_now: 80 },
  },
  projects: {
    videos_total: 3,
    recent_videos: [
      { video_id: "unread", title: "Waiting for statistics" },
      { video_id: "second", title: "Second video", latest: { views: 30 } },
      { video_id: "first", title: "First video", latest: { views: 50 } },
    ],
  },
})!;

describe("Brain charts use measured amounts", () => {
  it("shows a refund below zero and ranks only videos with a measured view count", () => {
    const { container } = render(<I18nProvider locale="en"><BrainActivity facts={facts} /></I18nProvider>);
    const refund = container.querySelector<HTMLElement>('.brain-credit-column span[data-refund="true"]');
    expect(refund?.style.bottom).toBe("0%");
    expect(refund?.style.height).toBe("20%");
    fireEvent.click(screen.getByRole("button", { name: "Video performance" }));
    const list = within(screen.getByRole("list"));
    expect(list.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["First video50", "Second video30"]);
    expect(screen.queryByText("Waiting for statistics")).toBeNull();
  });

  it("gives an exempt workspace video analysis without rendering a zero-spend chart", () => {
    const { container } = render(<I18nProvider locale="en">
      <BrainOverview facts={{ ...facts, spendable: "exempt" }} channel={{ state: "not_connected", channelId: "channel", fetchedAt: null, remedy: null }} />
      <BrainActivity facts={{ ...facts, spendable: "exempt", recentVideos: [] }} />
    </I18nProvider>);
    expect(screen.getAllByText("unknown")).toHaveLength(2);
    expect(screen.getByText("Credit exempt")).toBeTruthy();
    expect(screen.getByText("Views will appear after a video gets its first statistics reading.")).toBeTruthy();
    expect(container.querySelector(".brain-credit-plot")).toBeNull();
  });
});
