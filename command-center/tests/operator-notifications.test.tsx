// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const createDataClient = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => createDataClient() }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (path: string) => `/chronos${path}` }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { NotificationsCenter } from "@/components/NotificationsCenter";
import { unscopedScope } from "@/lib/channels";

beforeEach(() => {
  createDataClient.mockReset();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("notifications panel", () => {
  const published = {
    event: "video.published", event_key: "fixture-published", video_id: "fixture-video", ts: "2026-10-01T08:00:00Z",
  };

  function notificationClient(read: (table: string) => Promise<unknown>) {
    const channel = { on: () => channel, subscribe: () => channel };
    return {
      from(table: string) {
        const query = { select: () => query, order: () => query, limit: () => query, abortSignal: () => read(table) };
        return query;
      },
      channel: () => channel,
      removeChannel: vi.fn(),
    };
  }

  function openNotifications() {
    render(<I18nProvider locale="en"><NotificationsCenter scope={unscopedScope()} /></I18nProvider>);
    const bell = screen.getByRole("button", { name: dictionaries.en.ops.notifTitle });
    bell.focus();
    fireEvent.click(bell);
    return { bell, dialog: screen.getByRole("dialog", { name: dictionaries.en.ops.notifTitle }) };
  }

  it("distinguishes loading from a failed read and keeps Retry focused until recovery", async () => {
    const { notifications, ops } = dictionaries.en;
    let finish!: (status: number) => void;
    let status = new Promise<number>((resolve) => { finish = resolve; });
    const read = vi.fn(async (table: string) => {
      const code = await status;
      return {
        status: code,
        error: code === 200 ? null : { message: "Fixture unavailable" },
        data: table === "system_events" ? [published] : [],
      };
    });
    createDataClient.mockReturnValue(notificationClient(read));
    const { bell, dialog } = openNotifications();
    expect(within(dialog).getByRole("status").textContent).toBe(notifications.loading);
    expect(within(dialog).queryByText(ops.notifEmpty)).toBeNull();
    await act(async () => finish(503));
    expect(within(dialog).getByRole("status").textContent).toBe(notifications.loadError);
    expect(within(dialog).queryByText(ops.notifEmpty)).toBeNull();

    status = new Promise<number>((resolve) => { finish = resolve; });
    const retry = within(dialog).getByRole("button", { name: notifications.retry });
    retry.focus();
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(read).toHaveBeenCalledTimes(4);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    await act(async () => finish(200));
    expect(within(dialog).getByText("fixture-video")).toBeTruthy();
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(bell);
  });

  it("keeps the last read on a temporary failure and clears it when access is denied", async () => {
    let code = 200;
    createDataClient.mockReturnValue(notificationClient(async (table) => ({
      status: code,
      error: code === 200 ? null : { message: "Failure" },
      data: code === 200 && table === "system_events" ? [published] : [],
    })));
    const { dialog } = openNotifications();
    await within(dialog).findByText("fixture-video");
    const list = within(dialog).getByRole("list");
    list.focus();

    code = 503;
    await act(async () => fireEvent.focus(window));
    expect(within(dialog).getByRole("status").textContent).toBe(dictionaries.en.notifications.refreshError);
    expect(within(dialog).getByText("fixture-video")).toBeTruthy();
    expect(document.activeElement).toBe(list);
    expect(within(dialog).getByRole("button", { name: dictionaries.en.ops.notifClear }).getAttribute("aria-disabled")).toBe("true");

    code = 403;
    await act(async () => fireEvent.focus(window));
    expect(within(dialog).queryByText("fixture-video")).toBeNull();
    expect(within(dialog).getByRole("status").textContent).toBe(dictionaries.en.notifications.loadError);
    expect(document.activeElement).toBe(dialog);
  });

  it("shows an unknown unread count, not an empty bell, when the feed could not be read", async () => {
    createDataClient.mockReturnValue(notificationClient(async () => ({ status: 403, error: { message: "Denied" }, data: null })));
    render(<I18nProvider locale="en"><NotificationsCenter scope={unscopedScope()} /></I18nProvider>);
    const bell = await screen.findByRole("button", { name: dictionaries.en.notifications.bellUnreadUnknown });
    expect(bell.textContent).toContain("!");
  });

  it("keeps a notification whose time cannot be read after Clear, instead of hiding it unseen", async () => {
    const undated = { ...published, event_key: "fixture-undated", video_id: "undated-video", ts: "not a time" };
    createDataClient.mockReturnValue(notificationClient(async (table) => ({
      status: 200, error: null, data: table === "system_events" ? [published, undated] : [],
    })));
    const { dialog } = openNotifications();
    await within(dialog).findByText("undated-video");
    fireEvent.click(within(dialog).getByRole("button", { name: dictionaries.en.ops.notifClear }));
    expect(within(dialog).queryByText("fixture-video")).toBeNull();
    expect(within(dialog).getByText("undated-video")).toBeTruthy();
  });

  it("says the unread count in the bell's name, since the badge is hidden from screen readers (Probe #1273)", async () => {
    createDataClient.mockReturnValue(notificationClient(async (table) => ({
      status: 200, error: null, data: table === "system_events" ? [published] : [],
    })));
    render(<I18nProvider locale="en"><NotificationsCenter scope={unscopedScope()} /></I18nProvider>);
    await screen.findByRole("button", { name: dictionaries.en.notifications.bellUnread.replace("{n}", "1") });
  });
});
