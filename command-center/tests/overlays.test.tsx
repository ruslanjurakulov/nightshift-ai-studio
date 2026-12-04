// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

const push = vi.fn();
const createDataClient = vi.fn();
let pathname = "/chronos/videos";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push, refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => createDataClient() }));
vi.mock("@/components/navigation/NavigationProvider", () => ({
  useNavigation: () => ({ canGoBack: () => false, goBack: vi.fn(), channelName: () => null, showChannel: false }),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}`, useChannelSlug: () => "chronos" }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";
import { SideNav } from "@/components/SideNav";
import { CommandPalette } from "@/components/CommandPalette";
import { NotificationsCenter } from "@/components/NotificationsCenter";
import { SectionShell } from "@/components/SectionShell";
import { unscopedScope } from "@/lib/channels";

function withI18n(ui: ReactNode, locale: Locale = "en") {
  return <I18nProvider locale={locale}>{ui}</I18nProvider>;
}

beforeEach(() => {
  pathname = "/chronos/videos";
  push.mockClear();
  createDataClient.mockReset().mockReturnValue(null);
  // jsdom has no matchMedia; nothing here depends on it beyond existing.
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(cleanup);

describe("mobile navigation", () => {
  // The owner's standing decision: no hamburger or drawer as the way to reach the main navigation.
  // The operator's phone has a visible bottom tab bar (tests/owner-mobile-shell.test.tsx covers it in depth).
  it("gives the operator visible tabs on a phone and no Menu button or drawer to open", () => {
    render(withI18n(<SideNav operator />));
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    const bar = screen.getByRole("navigation", { name: dictionaries.en.ownerShell.tabsLabel });
    const labels = Array.from(bar.querySelectorAll("a")).map((a) => a.textContent);
    // Videos are a shelf of Nightshift Studio now, so Studio takes their tab.
    expect(labels).toEqual(["Home", "Studio", "Billing", "Alerts", "More"]);
  });

  it("gives a customer visible Home, Studio and Brain destinations with no drawer", () => {
    render(withI18n(<SideNav />));
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    const bar = screen.getAllByRole("navigation", { name: "Menu" }).at(-1)!;
    const labels = Array.from(bar.querySelectorAll("a")).map((a) => a.textContent);
    expect(labels).toEqual(["Home", "Studio", "Brain"]);
    expect(Array.from(bar.querySelectorAll("a")).map((a) => a.getAttribute("href"))).toEqual(["/chronos/home", "/chronos/studio", "/chronos/brain"]);
  });

  it("keeps the Studio name across locales and the short operator tab label", () => {
    for (const code of ["en", "ru", "uz"] as const) {
      expect(dictionaries[code].nav.hub).toBe("Nightshift Studio");
      expect(dictionaries[code].nav.studio).toBe("Nightshift Studio");
      expect(dictionaries[code].ownerShell.tabStudio).toBe("Studio");
    }
  });
});

describe("command palette", () => {
  function open() {
    act(() => {
      window.dispatchEvent(new CustomEvent("chronos:palette-open"));
    });
  }

  function searchClient(load: (table: string, channels: string[], signal: AbortSignal) => Promise<unknown>) {
    return {
      from(table: string) {
        let channels: string[] = [];
        const query = {
          select: () => query,
          eq: (_column: string, id: string) => { channels = [id]; return query; },
          in: (_column: string, ids: string[]) => { channels = ids; return query; },
          or: () => query,
          order: () => query,
          limit: () => query,
          abortSignal: (signal: AbortSignal) => load(table, channels, signal),
        };
        return query;
      },
    };
  }

  it("opens videos under their current channel name while searching the whole workspace", async () => {
    const load = vi.fn(async (table: string) => ({
      data: table === "videos" ? [{ video_id: "v1", title: "Octopus film", topic: null, channel_id: "old-id" }] : [],
      error: null,
    }));
    createDataClient.mockReturnValue(searchClient(load));
    render(withI18n(<CommandPalette scope={{ selection: "chronos", orgChannelIds: ["chronos", "old-id"], includeGlobal: false }}
      channelSlugs={{ chronos: "chronos", "old-id": "night-owl-studio" }} />));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "Octopus" } });
    await screen.findByRole("option", { name: "Octopus film" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/night-owl-studio/videos/v1");
    expect(load).toHaveBeenCalledWith("videos", ["chronos", "old-id"], expect.any(AbortSignal));
  });

  it("ignores a late answer from another workspace while the palette stays open", async () => {
    let release!: (value: unknown) => void;
    const late = new Promise((resolve) => { release = resolve; });
    let oldSignal: AbortSignal | undefined;
    createDataClient.mockReturnValue(searchClient(async (table, channels, signal) => {
      if (table !== "videos") return { data: [], error: null };
      if (channels[0] === "old") {
        oldSignal = signal;
        return late;
      }
      return { data: [{ video_id: "new-clip", title: "Current studio film", channel_id: "new" }], error: null };
    }));
    const palette = (id: string) => withI18n(<CommandPalette scope={{ selection: id, orgChannelIds: [id], includeGlobal: false }} />);
    const { rerender } = render(palette("old"));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "film" } });
    expect(oldSignal?.aborted).toBe(false);
    rerender(palette("new"));
    await screen.findByRole("option", { name: "Current studio film" });
    await act(async () => release({ data: [{ video_id: "old-clip", title: "Previous studio film" }], error: null }));
    expect(oldSignal?.aborted).toBe(true);
    expect(screen.queryByText("Previous studio film")).toBeNull();
    expect(screen.getByRole("option", { name: "Current studio film" })).toBeTruthy();
  });

  it("retries a failed search without closing the palette", async () => {
    let failed = true;
    createDataClient.mockReturnValue(searchClient(async (table) => ({
      data: table === "videos" && !failed ? [{ video_id: "v1", title: "Octopus film" }] : [],
      error: failed ? { message: "offline" } : null,
    })));
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "Octopus" } });
    const retry = await screen.findByRole("button", { name: dictionaries.en.ux.errorRetry });
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(retry.closest('[role="listbox"]')).toBeNull();
    failed = false;
    fireEvent.click(retry);
    await screen.findByRole("option", { name: "Octopus film" });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
  });

  it("says the search could not read, before anything is typed, when the read failed", async () => {
    createDataClient.mockReturnValue(searchClient(async () => ({ data: null, error: { message: "offline" } })));
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    expect(await screen.findByRole("button", { name: dictionaries.en.ux.errorRetry })).toBeTruthy();
    expect(screen.getByText(dictionaries.en.ux.errorTitle)).toBeTruthy();
  });

  it("treats a missing database client as a failed search, not as no results", async () => {
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "Octopus" } });
    expect(await screen.findByRole("button", { name: dictionaries.en.ux.errorRetry })).toBeTruthy();
    expect(screen.queryByText(dictionaries.en.ops.paletteNoResults)).toBeNull();
  });

  it("exposes the arrow-highlighted customer search result while focus stays on the search", async () => {
    const titles = ["Voyager archive chapter seven: Kestrel transmission", "Voyager archive chapter seven: Otter telemetry"];
    createDataClient.mockReturnValue(searchClient(async (table) => ({
      data: table === "videos" ? titles.map((title, i) => ({ video_id: `film-${i}`, title })) : [],
      error: null,
    })));
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "Voyager" } });
    const options = await screen.findAllByRole("option");
    const list = screen.getByRole("listbox");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    expect(options.map((option) => option.textContent)).toEqual(titles);
    expect(options.every((option) => option.querySelector(".g3-pal-label"))).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true })).toBe(options[1]);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/chronos/videos/film-1");
  });

  it("keeps an arrow selection until a mouse pointer actually moves over a result", () => {
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const input = within(screen.getByRole("dialog")).getByRole("combobox");
    const [first, second] = screen.getAllByRole("option");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true })).toBe(second);
    fireEvent.mouseOver(first);
    const move = (pointerType: string, clientX: number) => fireEvent(first,
      Object.assign(new Event("pointermove", { bubbles: true }), { pointerType, clientX, clientY: 20 }));
    move("mouse", 10);
    move("mouse", 10);
    move("touch", 11);
    expect(input.getAttribute("aria-activedescendant")).toBe(second.id);
    move("mouse", 11);
    expect(input.getAttribute("aria-activedescendant")).toBe(first.id);
  });

  it("keeps the Studio editor launcher and its Escape behavior", () => {
    pathname = "/chronos/studio";
    render(withI18n(<><button type="button">opener</button><CommandPalette scope={unscopedScope()} /></>));
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    open();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("textbox")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Nightshift Brain" })).toBeTruthy();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
  });

  it("is a labelled modal dialog that opens on the search field", () => {
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const dialog = screen.getByRole("dialog", { name: dictionaries.en.ops.shortcutsPalette });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement?.tagName).toBe("INPUT");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape from the search field and from a button inside, and returns focus to the opener", () => {
    render(
      withI18n(
        <>
          <button type="button">opener</button>
          <CommandPalette scope={unscopedScope()} />
        </>,
      ),
    );
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    open();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);

    // Focus on a result button, not the input: Escape used to do nothing there.
    open();
    const dialog = screen.getByRole("dialog");
    within(dialog).getByRole("button", { name: dictionaries.en.ops.shortcutsClose }).focus();
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("lists Getting Started for the operator only", () => {
    const { unmount } = render(withI18n(<CommandPalette scope={unscopedScope()} operator />));
    open();
    expect(within(screen.getByRole("dialog")).queryByText(dictionaries.en.nav.onboarding)).not.toBeNull();
    unmount();
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    open();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText(dictionaries.en.nav.onboarding)).toBeNull();
    // The customer's palette still lists their own places.
    expect(within(dialog).queryByText(dictionaries.en.nav.credits)).not.toBeNull();
  });

  it("the shortcuts help is a dialog named by its heading, and Escape closes it", () => {
    render(withI18n(<CommandPalette scope={unscopedScope()} />));
    fireEvent.keyDown(document.body, { key: "?" });
    const dialog = screen.getByRole("dialog", { name: dictionaries.en.ops.shortcutsTitle });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("notifications panel", () => {
  it("is a labelled dialog, Escape closes it, and focus returns to the bell", () => {
    render(withI18n(<NotificationsCenter scope={unscopedScope()} />));
    const bell = screen.getByRole("button", { name: dictionaries.en.notifications.bellUnreadUnknown });
    bell.focus();
    fireEvent.click(bell);

    const dialog = screen.getByRole("dialog", { name: dictionaries.en.ops.notifTitle });
    expect(bell.getAttribute("aria-expanded")).toBe("true");
    expect(bell.getAttribute("aria-controls")).toBe(dialog.id);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bell.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(bell);
  });

  it("spans the screen on a phone instead of hanging off the left edge", () => {
    render(withI18n(<NotificationsCenter scope={unscopedScope()} />));
    fireEvent.click(screen.getByRole("button", { name: dictionaries.en.notifications.bellUnreadUnknown }));
    const cls = screen.getByRole("dialog").className.split(/\s+/);
    // `absolute right-0 w-80` started at x = -92px at 360px wide.
    expect(cls).toContain("fixed");
    expect(cls).toContain("inset-x-3");
    expect(cls).toContain("sm:absolute");
    expect(cls).not.toContain("w-80");
  });

  it("does not leave the page when Escape is pressed with the panel open", () => {
    pathname = "/chronos/agents";
    render(
      withI18n(
        <>
          <NotificationsCenter scope={unscopedScope()} />
          <SectionShell>
            <p>page</p>
          </SectionShell>
        </>,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: dictionaries.en.notifications.bellUnreadUnknown }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("operator workspace pages", () => {
  it("has one in-app back button with no modal close control or scrim", () => {
    pathname = "/chronos/agents";
    render(
      withI18n(
        <SectionShell>
          <p>page</p>
        </SectionShell>,
      ),
    );
    expect(screen.getByRole("button", { name: dictionaries.en.navigation.back })).toBeTruthy();
    expect(document.querySelector(".operator-workspace")).toBeTruthy();
    expect(screen.queryByRole("button", { name: dictionaries.en.ops.shortcutsClose })).toBeNull();
    expect(document.querySelector(".section-scrim")).toBeNull();
  });

  it("keeps the same page when Escape is pressed with no overlay open", () => {
    pathname = "/chronos/agents";
    render(
      withI18n(
        <SectionShell>
          <p>page</p>
        </SectionShell>,
      ),
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(push).not.toHaveBeenCalled();
  });
});
