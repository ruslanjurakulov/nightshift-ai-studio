// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainActivity, BrainOverview } from "@/components/brain/BrainActivity";
import { BrainDashboard } from "@/components/brain/BrainDashboard";
import { coerceChannel, coerceFacts, type ChannelRead } from "@/lib/brain/dashboard";
import { I18nProvider } from "@/lib/i18n/context";

const { router } = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/science-daily/brain" }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  router.refresh.mockClear();
});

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
    expect(screen.getByText("Net spending: 30 credits")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Video performance" }));
    const list = within(screen.getByRole("list"));
    expect(list.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["First video50", "Second video30"]);
    expect(screen.queryByText("Waiting for statistics")).toBeNull();
  });

  it("names the largest refund on a refund-only chart and omits the spending peak", () => {
    render(<I18nProvider locale="en"><BrainActivity facts={{ ...facts, daily: [
      { day: "2026-11-30", credits: 0 }, { day: "2026-12-01", credits: -10 },
    ] }} /></I18nProvider>);
    expect(screen.getByText("Net spending: -10 credits")).toBeTruthy();
    expect(screen.getByText(/Largest daily net refund: 10/)).toBeTruthy();
    expect(screen.queryByText(/Highest daily net spending/)).toBeNull();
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

describe("Brain channel monitoring", () => {
  const snapshot = {
    status: "ok",
    fetched_at: "2026-12-01T12:00:00Z",
    data: { channel: { title: "Science Daily", subscriber_count: 450 }, analytics: { views: 1200 } },
  };
  const dashboard = (channel: ChannelRead) => (
    <I18nProvider locale="en">
      <BrainDashboard read={{ state: "ok", facts }} channel={channel} renderedAt={snapshot.fetched_at}
        canRefresh activeProject={null} researchHref={null} />
    </I18nProvider>
  );
  const refreshButton = () => screen.getByRole("button", { name: "Ask for fresh numbers" });

  it("keeps cached figures visible and reads for progress without submitting again", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const send = vi.fn(async () => Response.json({ status: "queued" }));
    vi.stubGlobal("fetch", send);
    const view = render(dashboard(coerceChannel("science", snapshot, null)));
    await act(async () => { fireEvent.click(refreshButton()); });
    expect(refreshButton().getAttribute("aria-disabled")).toBe("true");

    view.rerender(dashboard(coerceChannel("science", { ...snapshot, status: "refreshing" }, null)));
    expect(screen.getByText("450")).toBeTruthy();
    expect(screen.getByText("1,200")).toBeTruthy();
    expect(screen.getByText("Updating")).toBeTruthy();
    router.refresh.mockClear();
    act(() => vi.advanceTimersByTime(15_000));
    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);

    // The worker may finish without a new snapshot. Its finished time is still a new reading of the request.
    view.rerender(dashboard(coerceChannel("science", {
      ...snapshot, last_request: { status: "failed", finished_at: "2026-12-01T12:02:00Z" }, remedy_code: "retry",
    }, null)));
    expect(refreshButton().getAttribute("aria-disabled")).toBe("false");
    act(() => vi.advanceTimersByTime(60_000));
    expect(router.refresh).toHaveBeenCalledTimes(1);
  });

  it("pauses hidden polling and reads once when a long-hidden tab returns", () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(dashboard(coerceChannel("science", { ...snapshot, status: "refreshing" }, null)));

    act(() => vi.advanceTimersByTime(330_000));
    expect(router.refresh).not.toHaveBeenCalled();
    expect(screen.queryByText("Still waiting. Check again later.")).toBeNull();

    act(() => {
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);

    act(() => {
      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(1_000);
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(router.refresh).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(14_000));
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("offers a manual read after twenty foreground checks", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    render(dashboard(coerceChannel("science", { ...snapshot, status: "refreshing" }, null)));

    act(() => vi.advanceTimersByTime(315_000));
    expect(router.refresh).toHaveBeenCalledTimes(20);
    expect(screen.getByText("Still waiting. Check again later.")).toBeTruthy();

    act(() => vi.advanceTimersByTime(60_000));
    expect(router.refresh).toHaveBeenCalledTimes(20);
  });

  it("unlocks within the same visit at the retry time returned by the server", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      status: "recent", next_at: new Date(Date.now() + 1000).toISOString(),
    })));
    render(dashboard(coerceChannel("science", snapshot, null)));
    await act(async () => { fireEvent.click(refreshButton()); });
    expect(refreshButton().getAttribute("aria-disabled")).toBe("true");
    act(() => vi.advanceTimersByTime(1000));
    expect(refreshButton().getAttribute("aria-disabled")).toBe("false");
  });
});
