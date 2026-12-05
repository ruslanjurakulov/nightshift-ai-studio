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

describe("Brain overview credit metric", () => {
  it.each([
    ["en", "Spendable credits", 0, "0"],
    ["ru", "Доступные для трат кредиты", null, "неизвестно"],
    ["uz", "Sarflash mumkin boʻlgan kreditlar", "exempt", "Kredit yechilmaydi"],
  ] as const)("identifies the spendable amount and its state in %s", (locale, label, spendable, expected) => {
    render(<I18nProvider locale={locale}>
      <BrainOverview facts={{ ...facts, spendable }} channel={{ state: "not_connected", channelId: "channel", fetchedAt: null, remedy: null }} />
    </I18nProvider>);
    const term = screen.getByText(label, { selector: "dt" });
    expect(term.nextElementSibling?.textContent).toBe(expected);
  });
});

describe("Brain charts use measured amounts", () => {
  it("labels the recent upload ranking and leaves an unmeasured view count out of the bars", () => {
    const channel = coerceChannel("science", {
      status: "ok",
      data: {
        analytics: { views: null, estimated_minutes_watched: 1135363180 },
        recent_videos: [
          { video_id: "pending", title: "Waiting for a reading" },
          { video_id: "known", title: "City at night", view_count: 263800146, privacy_status: "unlisted" },
        ],
      },
    }, null);
    const navigation = { researchHref: null, videoHrefs: {} };
    render(<I18nProvider locale="en">
      <BrainDashboard read={{ state: "ok", facts }} channel={channel}
        renderedAt="2026-12-02T00:00:00Z" canRefresh={false} activeProject={null} {...navigation} />
    </I18nProvider>);
    const ranking = within(screen.getByRole("list", { name: "Most viewed recent uploads" }));
    const [measured, pending] = ranking.getAllByRole("listitem");
    expect(within(measured).getByText("263,800,146 views")).toBeTruthy();
    expect(within(measured).getByText("unlisted")).toBeTruthy();
    expect(within(pending).getByText("unknown")).toBeTruthy();
    expect(pending.querySelector(".brain-bar")).toBeNull();
    expect(screen.getByText("1,135,363,180")).toBeTruthy();
  });

  it("shows a refund below zero and ranks only videos with a measured view count", () => {
    const { container } = render(<I18nProvider locale="en"><BrainActivity facts={facts} /></I18nProvider>);
    const refund = container.querySelector<HTMLElement>('.brain-credit-column span[data-refund="true"]');
    expect(refund?.style.bottom).toBe("0%");
    expect(refund?.style.height).toBe("20%");
    expect(Array.from(container.querySelectorAll(".brain-chart-tick"), (tick) => tick.textContent)).toEqual(["40", "0", "-10"]);
    expect(screen.getByText("Net spending: 30 credits")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Video performance" }));
    const list = within(screen.getByRole("list"));
    expect(list.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["First video50", "Second video30"]);
    expect(screen.queryByText("Waiting for statistics")).toBeNull();
  });

  it.each([
    { spend: 95, refund: -12, ticks: ["95", "0"] },
    { spend: 12, refund: -95, ticks: ["0", "-95"] },
  ])("gives zero room with $spend spending and $refund refund while retaining daily values", ({ spend, refund, ticks }) => {
    const { container } = render(<I18nProvider locale="en"><BrainActivity facts={{ ...facts, daily: [
      { day: "2026-11-30", credits: spend }, { day: "2026-12-01", credits: refund },
    ] }} /></I18nProvider>);
    expect(Array.from(container.querySelectorAll(".brain-chart-tick"), (tick) => tick.textContent)).toEqual(ticks);
    expect(Array.from(container.querySelectorAll(".brain-chart-details dd"), (value) => value.textContent)).toEqual([String(spend), String(refund)]);
  });

  it("labels a known ranking date and omits an invalid date", () => {
    const withDates = {
      ...facts,
      recentVideos: facts.recentVideos.map((video) => ({
        ...video, snapshotDate: video.videoId === "first" ? "2026-12-01" : "invalid",
      })),
    };
    render(<I18nProvider locale="en"><BrainActivity facts={withDates} /></I18nProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Video performance" }));
    const list = within(screen.getByRole("list"));
    expect(list.getAllByText("Statistics date")).toHaveLength(1);
    expect(list.getByText("Dec 1, 2026").closest("time")?.dateTime).toBe("2026-12-01");
    expect(list.queryByText("invalid")).toBeNull();
  });

  it("describes a net refund by tool and associates the list with the selected period", () => {
    const spend = coerceFacts({
      org_id: "dashboard-fixture",
      credits: {
        spend_by_tool_14d: { film: -35, "cj:t2i": 14 },
        spend_by_tool_30d: { "cj:tts": 289 },
        usage: { spendable_now: 80 },
      },
    })!;
    const navigation = { researchHref: null, videoHrefs: {} };
    render(<I18nProvider locale="en">
      <BrainDashboard read={{ state: "ok", facts: spend }} channel={{ state: "not_enabled" }}
        renderedAt="2026-12-02T00:00:00Z" canRefresh={false} activeProject={null} {...navigation} />
    </I18nProvider>);
    const period = within(screen.getByRole("group", { name: "Tool spending period" }));
    const refund = within(screen.getByRole("list", { name: "Net credits by tool · 14 days" })).getAllByRole("listitem")[0];
    expect(within(refund).getByText("Films")).toBeTruthy();
    expect(within(refund).getByText("-35")).toBeTruthy();
    expect(within(refund).getByText("Net refund")).toBeTruthy();
    fireEvent.click(period.getByRole("button", { name: "30 days" }));
    const thirtyDays = within(screen.getByRole("list", { name: "Net credits by tool · 30 days" }));
    expect(thirtyDays.getByText("Voice and sound")).toBeTruthy();
    expect(thirtyDays.getByText("289")).toBeTruthy();
    expect(thirtyDays.queryByText("Net refund")).toBeNull();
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

  it("uses the same video destination in the ranking and the recent table, with the measurement date", () => {
    const withDate = { ...facts, recentVideos: facts.recentVideos.map((video) =>
      video.videoId === "first" ? { ...video, snapshotDate: "2026-12-01" } : video) };
    const href = "/science-daily/videos/first";
    render(<I18nProvider locale="en">
      <BrainDashboard read={{ state: "ok", facts: withDate }} channel={{ state: "not_enabled" }}
        renderedAt="2026-12-02T00:00:00Z" canRefresh={false} activeProject={null} researchHref={null} videoHrefs={{ first: href }} />
    </I18nProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Video performance" }));
    const ranking = within(screen.getByRole("region", { name: "Activity analysis" }));
    expect(ranking.getByRole("link", { name: "First video" }).getAttribute("href")).toBe(href);
    expect(ranking.getByText("Dec 1, 2026").closest("time")?.dateTime).toBe("2026-12-01");
    expect(ranking.queryByRole("link", { name: "Second video" })).toBeNull();
    const recent = within(screen.getByRole("table"));
    expect(recent.getByRole("link", { name: "First video" }).getAttribute("href")).toBe(href);
  });

  it("keeps recent video headers and a single set of accessible values", () => {
    render(<I18nProvider locale="en">
      <BrainDashboard read={{ state: "ok", facts }} channel={{ state: "not_enabled" }}
        renderedAt="2026-12-02T00:00:00Z" canRefresh={false} activeProject={null} researchHref={null} videoHrefs={{}} />
    </I18nProvider>);
    const table = screen.getByRole("table", { name: "Recent workspace videos" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Video", "Views", "Likes", "Comments", "Statistics date",
    ]);
    const second = within(table).getByRole("row", { name: /Second video/ });
    expect(within(second).getByRole("cell", { name: "30" })).toBeTruthy();
    expect(within(second).getAllByRole("cell", { name: "unknown" })).toHaveLength(3);
    expect(table.parentElement?.tabIndex).toBe(-1);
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
        canRefresh activeProject={null} researchHref={null} videoHrefs={{}} />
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
    expect(screen.queryByRole("button", { name: "Check request status" })).toBeNull();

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
    expect(screen.getByRole("button", { name: "Check request status" })).toBeTruthy();

    act(() => vi.advanceTimersByTime(60_000));
    expect(router.refresh).toHaveBeenCalledTimes(20);
  });

  it.each(["ok", "refreshing"] as const)("uses the same button for a read-only status check when the last read is %s", async (status) => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const send = vi.fn(async () => Response.json({ status: "queued" }));
    vi.stubGlobal("fetch", send);
    const view = render(dashboard(coerceChannel("science", snapshot, null)));
    const original = refreshButton();
    original.focus();
    await act(async () => { fireEvent.click(original); });
    view.rerender(dashboard(coerceChannel("science", { ...snapshot, status }, null)));

    act(() => vi.advanceTimersByTime(315_000));
    const check = screen.getByRole("button", { name: "Check request status" });
    expect(check).toBe(original);
    expect(check).toBe(document.activeElement);
    expect(check.getAttribute("aria-disabled")).toBe("false");
    const reads = router.refresh.mock.calls.length;

    await act(async () => { fireEvent.click(check); });
    expect(router.refresh).toHaveBeenCalledTimes(reads + 1);
    expect(send).toHaveBeenCalledOnce();
    expect(check).toBe(document.activeElement);
    expect(screen.queryByRole("button", { name: "Ask for fresh numbers" })).toBeNull();

    view.rerender(dashboard(coerceChannel("science", {
      ...snapshot, last_request: { status: "failed", finished_at: "2026-12-01T12:02:00Z" },
    }, null)));
    expect(refreshButton()).toBe(original);
    expect(original.getAttribute("aria-disabled")).toBe("false");
  });

  it("keeps an acknowledged request and its focused control through a temporary read failure", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const send = vi.fn(async () => Response.json({ status: "queued" }));
    vi.stubGlobal("fetch", send);
    const good = coerceChannel("science", {
      ...snapshot,
      data: { ...snapshot.data, channel: { ...snapshot.data.channel, view_count: 8_000 } },
    }, null);
    const view = render(dashboard(good));
    const original = refreshButton();
    original.focus();
    await act(async () => { fireEvent.click(original); });

    view.rerender(dashboard({ state: "failed", channelId: "science" }));
    expect(screen.getByText(/Showing the last available reading/)).toBeTruthy();
    expect(screen.getAllByText("Last reading")).toHaveLength(2);
    expect(screen.getByText("1,200")).toBeTruthy();
    const check = screen.getByRole("button", { name: "Check request status" });
    expect(check).toBe(original);
    expect(check).toBe(document.activeElement);
    act(() => vi.advanceTimersByTime(60_000));
    expect(router.refresh).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(check); });
    expect(router.refresh).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();

    view.rerender(dashboard(good));
    expect(refreshButton()).toBe(original);
    expect(original.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText(/Showing the last available reading/)).toBeNull();
  });

  it.each([{ state: "failed" }, { state: "failed", channelId: "other" }] as const)(
    "drops channel numbers when a failed read does not match the last channel (%j)",
    (failed) => {
      const view = render(dashboard(coerceChannel("science", snapshot, null)));
      expect(screen.getByText("1,200")).toBeTruthy();
      view.rerender(dashboard(failed));
      expect(screen.queryByText("1,200")).toBeNull();
      expect(screen.queryByText("Last reading")).toBeNull();
      view.rerender(dashboard({ state: "failed", channelId: "science" }));
      expect(screen.queryByText("1,200")).toBeNull();
      expect(screen.queryByRole("button", { name: "Ask for fresh numbers" })).toBeNull();
    },
  );

  it("checks an accepted request without claiming to have numbers before the first reading", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: "queued" })));
    const view = render(dashboard({ state: "no_data", channelId: "science", fetchedAt: null, remedy: null }));
    await act(async () => { fireEvent.click(refreshButton()); });
    view.rerender(dashboard({ state: "failed", channelId: "science" }));
    expect(screen.getByRole("button", { name: "Check request status" })).toBeTruthy();
    expect(screen.queryByText(/Showing the last available reading/)).toBeNull();
    expect(screen.queryByText("Last reading")).toBeNull();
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
