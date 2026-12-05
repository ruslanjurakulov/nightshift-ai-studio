// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DownloadMenu, type DownloadMenuProps } from "@/components/videos/DownloadMenu";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (path: string) => `/chronos${path}` }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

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

afterEach(cleanup);

describe("download-quality price", () => {
  it("shows the full price as text outside the select and updates it with quality", () => {
    render(
      <I18nProvider locale="en">
        <DownloadMenu {...props} />
      </I18nProvider>,
    );
    const quality = screen.getByRole("combobox", { name: "Quality", description: "free" });
    expect(screen.getByRole("option", { name: "480p" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("free");

    fireEvent.change(quality, { target: { value: "1080p" } });
    expect(screen.getByRole("combobox", { name: "Quality", description: "17 credits" })).toBe(quality);
    expect(screen.getByRole("status").textContent).toBe("17 credits");

    fireEvent.change(quality, { target: { value: "720p" } });
    expect(screen.getByRole("status").textContent).toBe("not priced yet");
  });
});
