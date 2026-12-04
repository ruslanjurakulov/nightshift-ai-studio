// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DownloadMenu, type DownloadMenuProps } from "@/components/videos/DownloadMenu";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import type { DownloadRequestRow } from "@/lib/downloads";

const reads = vi.hoisted(() => ({ refresh: vi.fn(), abortSignal: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: reads.refresh }) }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (path: string) => `/chronos${path}` }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        abortSignal: reads.abortSignal,
      };
      return query;
    },
  }),
}));

const t = en.publish.dl;
const preparing: DownloadRequestRow = {
  id: 91,
  video_id: "video",
  quality: "1080p",
  status: "processing",
  charged: 17,
  free_reason: null,
  paid_until: null,
  reason: null,
  error: null,
  bytes: null,
  expires_at: null,
  created_at: null,
  refunded: false,
};

const props: DownloadMenuProps = {
  video: { video_id: "video", title: "Preview", preview_path: "video/preview.mp4" },
  available: true,
  host: true,
  master: { width: 1920, height: 1080, durationSeconds: 195, bytes: 1 },
  prices: { download_1080p_minute: { unit: "download_1080p_minute", credits: 5 } },
  requests: [],
  balance: 100,
  exempt: false,
  role: "editor",
};

function menu(overrides: Partial<DownloadMenuProps> = {}) {
  return <I18nProvider locale="en"><DownloadMenu {...props} {...overrides} /></I18nProvider>;
}

beforeEach(() => {
  reads.refresh.mockReset();
  reads.abortSignal.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("download availability and status reads", () => {
  it("offers a server retry for an HD read failure while keeping the review download open", () => {
    const { rerender } = render(menu({ available: false, readFailed: true, master: null }));
    const error = screen.getByRole("alert");
    expect(error.textContent).toContain(t.optionsReadFailed);
    expect(screen.queryByText(t.notAvailable)).toBeNull();
    expect((screen.getByRole("button", { name: en.publish.download }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(error).getByRole("button", { name: en.common.retry }));
    expect(reads.refresh).toHaveBeenCalledOnce();

    rerender(menu({ available: false, readFailed: false, master: null }));
    expect(screen.getByText(t.notAvailable)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("updates the status on navigation refresh while keeping the selected quality", () => {
    const { rerender } = render(menu());
    const quality = screen.getByRole("combobox", { name: t.quality }) as HTMLSelectElement;
    fireEvent.change(quality, { target: { value: "1080p" } });
    rerender(menu({ requests: [{ ...preparing, status: "ready", expires_at: new Date(Date.now() + 60000).toISOString() }] }));

    expect(quality.value).toBe("1080p");
    expect(screen.getByRole("link", { name: "Download 1080p" }).getAttribute("href")).toBe("/api/downloads/91");
  });

  it("keeps the last status and allows a fresh read after an automatic poll fails", async () => {
    vi.useFakeTimers();
    reads.abortSignal.mockResolvedValueOnce({ data: null, error: { code: "temporary_failure" } });
    render(menu({ requests: [preparing] }));
    const quality = screen.getByRole("combobox", { name: t.quality }) as HTMLSelectElement;
    fireEvent.change(quality, { target: { value: "1080p" } });

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    const error = screen.getByRole("alert");
    expect(error.textContent).toContain(t.statusReadFailed);
    expect(screen.getByText(t.status.processing)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Get 1080p" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(reads.abortSignal).toHaveBeenCalledTimes(1);

    const expires = new Date(Date.now() + 60000).toISOString();
    reads.abortSignal.mockResolvedValueOnce({ data: [{ ...preparing, status: "ready", expires_at: expires }], error: null });
    await act(async () => { fireEvent.click(within(error).getByRole("button", { name: en.common.retry })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(quality.value).toBe("1080p");
    expect(screen.getByRole("link", { name: "Download 1080p" }).getAttribute("href")).toBe("/api/downloads/91");
  });
});
