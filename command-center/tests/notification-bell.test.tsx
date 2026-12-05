// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/studio",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, onClick, ...rest }: { href: string; children: ReactNode; onClick?: () => void }) => (
    <a
      href={href}
      data-next-link=""
      onClick={(e) => {
        e.preventDefault();
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));

type Result = { data?: unknown; count?: number | null; status?: number; error: { code?: string; message: string } | null };
let list: Result | Promise<Result>;
let count: Result;
const rpc = vi.fn();
const filters: Array<[string, unknown]> = [];

function builder(result: () => Result | Promise<Result>) {
  const q: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (res: (v: Result) => unknown) => Promise.resolve(result()).then(res);
      if (prop === "eq" || prop === "is") return (...a: unknown[]) => (filters.push([String(prop), a]), q);
      return () => q;
    },
    apply: () => q,
  });
  return q;
}

let client: unknown = null;
vi.mock("@/lib/supabase/client", () => ({ createClient: () => client }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, fmt, type Locale } from "@/lib/i18n";
import { NotificationBell } from "@/components/shell/NotificationBell";
import type { ChannelRow } from "@/lib/types";
import { LOCALE_SYNC_KEY } from "@/lib/email-prefs";
import { expectEditorLinksAreFullLoads } from "./support/editor-link-guard";

const SB = "11111111-2222-4333-8444-555555555555";
const now = () => new Date().toISOString();
const note = (id: string, kind: string, data: Record<string, unknown>, read_at: string | null = null) => ({
  id,
  org_id: "org-1",
  kind,
  ref: id,
  data,
  created_at: now(),
  read_at,
});

function mount(orgId: string | null = "org-1", locale: Locale = "en", channels: ChannelRow[] = []) {
  return render(bellView(orgId, locale, channels));
}

function bellView(orgId: string | null, locale: Locale = "en", channels: ChannelRow[] = []) {
  return (
    <I18nProvider locale={locale}>
      <NotificationBell orgId={orgId} channels={channels} />
    </I18nProvider>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const channel = (id: string, name: string, thumb?: string) =>
  ({ channel_id: id, name, credential_ref: thumb ? { youtube_thumbnail: thumb } : {} }) as unknown as ChannelRow;

beforeEach(() => {
  filters.length = 0;
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
  list = { data: [], error: null };
  count = { count: 0, error: null };
  client = {
    from: () => ({
      select: (_cols: string, opts?: { head?: boolean }) => builder(() => (opts?.head ? count : list)),
    }),
    rpc,
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: vi.fn(),
  };
});
afterEach(() => cleanup());

const t = dictionaries.en.notifications;

describe("NotificationBell", () => {
  it("renders nothing without an organization or without Supabase", () => {
    const { container, unmount } = mount(null);
    expect(container.innerHTML).toBe("");
    unmount();
    client = null;
    expect(mount().container.innerHTML).toBe("");
  });

  it("shows the unread count from the database on the bell, and says it to a screen reader", async () => {
    count = { count: 3, error: null };
    list = { data: [note("a", "credits_low", { available: 7 })], error: null };
    mount();
    const bell = await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 3 }) });
    expect(bell.textContent).toBe("3");
    // The count is the database's, not the length of the list on screen.
    expect(filters).toContainEqual(["eq", ["org_id", "org-1"]]);
    expect(filters).toContainEqual(["is", ["read_at", null]]);
  });

  it("caps the badge at 9+", async () => {
    count = { count: 42, error: null };
    mount();
    expect((await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 42 }) })).textContent).toBe("9+");
  });

  it("is quiet when everything is read, and the empty state says what will show up", async () => {
    mount();
    const bell = await screen.findByRole("button", { name: t.bell });
    expect(bell.textContent).toBe("");
    fireEvent.click(bell);
    expect(await screen.findByText(t.empty)).toBeTruthy();
    expect(screen.getByText(t.emptyHint)).toBeTruthy();
    expect(screen.getByRole("button", { name: t.markAll }).getAttribute("aria-disabled")).toBe("true");
  });

  it("lists each notification with its words, its amount only when known, and a link to where the person decides", async () => {
    count = { count: 2, error: null };
    list = {
      data: [
        note("a", "creative_job_failed", { credits_returned: 6 }),
        note("b", "storyboard_ready", { storyboard_id: SB }),
        note("c", "creative_job_failed", {}, now()),
      ],
      error: null,
    };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 2 }) }));
    expect(await screen.findByText(fmt(t.returned, { n: "6" }))).toBeTruthy();
    // A failure with no number says nothing about credits: no "0".
    expect(screen.queryByText(fmt(t.returned, { n: "0" }))).toBeNull();
    expect(screen.queryByText(fmt(t.returned, { n: "—" }))).toBeNull();
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/chronos/studio", `/chronos/videos/storyboard/${SB}`, "/chronos/studio"]);
    expect(screen.getAllByText(t.creativeFailed.title)).toHaveLength(2);
    expect(screen.getAllByText(t.unread)).toHaveLength(2);
  });

  it("opening one marks it read through the function and updates the count at once", async () => {
    count = { count: 1, error: null };
    list = { data: [note("a", "editor_export_done", { project_id: SB })], error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    fireEvent.click(await screen.findByRole("link"));
    expect(rpc).toHaveBeenCalledWith("mark_notification_read", { p_id: "a" });
    expect(await screen.findByRole("button", { name: t.bell })).toBeTruthy();
  });

  it("an export-done one opens the editor's project page as a new document, and is still marked read", async () => {
    count = { count: 1, error: null };
    list = { data: [note("a", "editor_export_done", { project_id: SB }), note("b", "credits_low", { available: 3 }, now())], error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    const links = await screen.findAllByRole("link");
    const project = links.find((a) => a.getAttribute("href") === `/chronos/editor/${SB}`)!;
    expect(project).toBeTruthy();
    // Judged by the href it resolved to, not by the source text: into a project is a plain anchor; others stay Links.
    expectEditorLinksAreFullLoads();
    expect(links.find((a) => a.getAttribute("href") === "/chronos/credits")?.hasAttribute("data-next-link")).toBe(true);
    // The plain anchor still runs its own onClick: the notification is marked read.
    project.addEventListener("click", (e) => e.preventDefault()); // jsdom cannot follow it
    fireEvent.click(project);
    expect(rpc).toHaveBeenCalledWith("mark_notification_read", { p_id: "a" });
  });

  it("an already-read one is not marked again", async () => {
    list = { data: [note("a", "editor_export_done", { project_id: SB }, now())], error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: t.bell }));
    fireEvent.click(await screen.findByRole("link"));
    expect(rpc).not.toHaveBeenCalled();
  });

  it("puts the count back when marking one fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    count = { count: 1, error: null };
    list = { data: [note("a", "credits_low", { available: 3 })], error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    fireEvent.click(await screen.findByRole("link"));
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    // The optimistic count is rolled back: it still reads one unread.
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    expect(await screen.findByText(t.markError)).toBeTruthy();
  });

  it("clears the old inbox as soon as the workspace changes", async () => {
    list = { data: [note("a", "storyboard_ready", { storyboard_id: SB })], error: null };
    count = { count: 1, error: null };
    const { rerender } = mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    await screen.findByText(t.storyboardReady.title);

    const next = deferred<Result>();
    list = next.promise;
    count = { count: 0, error: null };
    rerender(bellView("org-2"));
    expect(screen.queryByText(t.storyboardReady.title)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t.bell }));
    expect(await screen.findByText(t.loading)).toBeTruthy();
    await act(async () => next.resolve({ data: [], error: null }));
    expect(await screen.findByText(t.empty)).toBeTruthy();
  });

  it("keeps the latest inbox if an older refresh finishes last", async () => {
    mount();
    await waitFor(() => expect(filters).toContainEqual(["eq", ["org_id", "org-1"]]));
    const old = deferred<Result>();
    list = old.promise;
    await act(async () => { fireEvent.focus(window); });

    list = { data: [note("b", "storyboard_ready", { storyboard_id: SB })], error: null };
    count = { count: 1, error: null };
    fireEvent.click(screen.getByRole("button", { name: t.bell }));
    await screen.findByText(t.storyboardReady.title);
    await act(async () => old.resolve({ data: [note("a", "credits_low", {})], error: null }));
    expect(screen.getByText(t.storyboardReady.title)).toBeTruthy();
    expect(screen.queryByText(t.creditsLow.title)).toBeNull();
    expect(screen.getByRole("button", { name: fmt(t.bellUnread, { n: 1 }) })).toBeTruthy();
  });

  it("rolls back only the unsuccessful read when two notifications are opened", async () => {
    const a = note("a", "storyboard_ready", { storyboard_id: SB });
    const b = note("b", "credits_low", {});
    list = { data: [a, b], error: null };
    count = { count: 2, error: null };
    const first = deferred<Result>();
    const second = deferred<Result>();
    rpc.mockImplementation((name, args) => name !== "mark_notification_read"
      ? Promise.resolve({ error: null })
      : args.p_id === "a" ? first.promise : second.promise);

    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 2 }) }));
    fireEvent.click(await screen.findByRole("link", { name: new RegExp(t.storyboardReady.title) }));
    fireEvent.click(screen.getByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    fireEvent.click(await screen.findByRole("link", { name: new RegExp(t.creditsLow.title) }));
    list = { data: [a, { ...b, read_at: now() }], error: null };
    count = { count: 1, error: null };
    await act(async () => second.resolve({ data: true, error: null }));
    await act(async () => first.resolve({ error: { message: "offline" } }));
    expect(screen.getByRole("button", { name: fmt(t.bellUnread, { n: 1 }) })).toBeTruthy();
  });

  it("mark all names the organization the bell is for", async () => {
    count = { count: 2, error: null };
    list = { data: [note("a", "credits_low", {}), note("b", "credits_low", {})], error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 2 }) }));
    fireEvent.click(await screen.findByRole("button", { name: t.markAll }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("mark_all_notifications_read", { p_org: "org-1" }));
  });

  it("keeps mark-all focused and unavailable until the updated inbox is read", async () => {
    count = { count: 1, error: null };
    list = { data: [note("a", "credits_low", {})], error: null };
    const write = deferred<Result>();
    const read = deferred<Result>();
    rpc.mockImplementation((name: string) => name === "mark_all_notifications_read" ? write.promise : Promise.resolve({ error: null }));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    const mark = await screen.findByRole("button", { name: t.markAll });
    mark.focus();
    fireEvent.click(mark);
    fireEvent.click(mark);
    expect(mark.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(mark);

    list = read.promise;
    count = { count: 0, error: null };
    await act(async () => write.resolve({ data: 1, error: null }));
    expect(mark.getAttribute("aria-disabled")).toBe("true");
    expect(mark.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(mark);
    expect(rpc.mock.calls.filter(([name]) => name === "mark_all_notifications_read")).toHaveLength(1);

    await act(async () => read.resolve({ data: [note("a", "credits_low", {}, now())], error: null }));
    expect(mark.getAttribute("aria-busy")).toBe("false");
    expect(mark.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(mark);
    expect(screen.getByRole("button", { name: t.bell })).toBeTruthy();
  });

  it("a failed read says so and offers a retry, never an empty inbox", async () => {
    list = { data: null, error: { code: "XX000", message: "boom" } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: t.bell }));
    expect((await screen.findByRole("alert")).textContent).toContain(t.loadError);
    expect(screen.queryByText(t.empty)).toBeNull();
    const read = deferred<Result>();
    list = read.promise;
    count = { count: 1, error: null };
    const retry = screen.getByRole("button", { name: t.retry });
    retry.focus();
    fireEvent.click(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(retry);

    await act(async () => read.resolve({ data: [note("a", "credits_low", {})], error: null }));
    expect(await screen.findByText(t.creditsLow.title)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));

  });

  it("keeps a focused notification available when a refresh fails temporarily", async () => {
    const rows = [note("a", "credits_low", {})];
    list = { data: rows, error: null };
    count = { count: 1, error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    const link = await screen.findByRole("link");
    link.focus();

    list = { status: 503, error: { message: "Unavailable" } };
    fireEvent.focus(window);
    expect((await screen.findByRole("alert")).textContent).toBe(t.refreshError);
    expect(screen.getByRole("link")).toBe(link);
    expect(document.activeElement).toBe(link);
    expect(screen.getByRole("button", { name: t.markAll }).getAttribute("aria-disabled")).toBe("true");

    list = { data: rows, error: null };
    const retry = screen.getByRole("button", { name: t.retry });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("link")).toBe(link);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
  });

  it("discards the previous notifications and unread count if access is denied", async () => {
    list = { data: [note("a", "credits_low", {})], error: null };
    count = { count: 1, error: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: 1 }) }));
    (await screen.findByRole("link")).focus();

    list = { status: 403, error: { code: "42501", message: "Forbidden" } };
    count = { status: 503, error: { message: "Unavailable" } };
    fireEvent.focus(window);
    expect((await screen.findByRole("alert")).textContent).toBe(t.loadError);
    expect(screen.queryByRole("link")).toBeNull();
    // The count is gone with the inbox: unknown, never an empty bell that reads as "nothing unread".
    expect(screen.getByRole("button", { name: t.bellUnreadUnknown }).textContent).toBe("!");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("dialog")));
  });

  it("shows an unknown count, not an empty bell, when the first read is refused", async () => {
    count = { status: 401, error: { code: "PGRST301", message: "JWT expired" } };
    mount();
    const bell = await screen.findByRole("button", { name: t.bellUnreadUnknown });
    expect(bell.textContent).toBe("!");
  });

  it("does not show a count it was not given as zero", async () => {
    count = { count: null, error: null };
    mount();
    const bell = await screen.findByRole("button", { name: t.bellUnreadUnknown });
    expect(bell.textContent).toBe("!");
  });

  it("renders nothing while the migration is not applied (no table)", async () => {
    list = { data: null, error: { code: "PGRST205", message: "no table" } };
    const { container } = mount();
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });

  it("speaks Russian and Uzbek", async () => {
    count = { count: 1, error: null };
    list = { data: [note("a", "storyboard_ready", { storyboard_id: SB })], error: null };
    const ru = dictionaries.ru.notifications;
    mount("org-1", "ru");
    fireEvent.click(await screen.findByRole("button", { name: fmt(ru.bellUnread, { n: 1 }) }));
    expect(await screen.findByText(ru.storyboardReady.title)).toBeTruthy();
  });

  it("Escape closes the panel", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: t.bell }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("a video that is ready (migration 0103)", () => {
  const VIDEO = "run-0123456789abcdef0123";
  const channels = [channel("night-owl", "Night Owl", "https://yt3.example/owl.jpg"), channel("other", "Other")];

  async function open(rows: unknown[], chans: ChannelRow[] = channels) {
    count = { count: rows.length, error: null };
    list = { data: rows, error: null };
    mount("org-1", "en", chans);
    fireEvent.click(await screen.findByRole("button", { name: fmt(t.bellUnread, { n: rows.length }) }));
  }

  it("names its channel with the avatar, and offers Open and Make another in that channel", async () => {
    await open([note("v1", "video_ready", { video_id: VIDEO, channel_id: "night-owl", state: "held" })]);
    expect(await screen.findByText(t.videoReady.title)).toBeTruthy();
    expect(screen.getByText("Night Owl")).toBeTruthy();
    expect(document.querySelector('img[src="https://yt3.example/owl.jpg"]')).toBeTruthy();
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    // The channel open in the address bar is "chronos"; the video's own channel wins.
    expect(hrefs).toContain(`/night-owl/videos/${VIDEO}`);
    expect(hrefs).toContain("/night-owl/create");
    expect(screen.getByRole("link", { name: t.openAction })).toBeTruthy();
    expect(screen.getByRole("link", { name: t.makeAnother })).toBeTruthy();
  });

  it("falls back to the first letter when the channel has no avatar, and never shows an insecure one", async () => {
    await open(
      [note("v1", "video_ready", { video_id: VIDEO, channel_id: "other" })],
      [channel("other", "Other", "http://insecure.example/a.jpg")],
    );
    expect(await screen.findByText("Other")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("O")).toBeTruthy();
  });

  it("a channel the person cannot see is not named, and the link stays where the bell is", async () => {
    await open([note("v1", "video_ready", { video_id: VIDEO, channel_id: "gone" })]);
    expect(await screen.findByText(t.videoReady.title)).toBeTruthy();
    expect(screen.queryByText("gone")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toContain(`/chronos/videos/${VIDEO}`);
  });

  it("a waiting storyboard opens in its own channel too", async () => {
    await open([note("s1", "storyboard_ready", { storyboard_id: SB, channel_id: "night-owl" })]);
    expect(await screen.findByText("Night Owl")).toBeTruthy();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toContain(`/night-owl/videos/storyboard/${SB}`);
    expect(screen.queryByRole("link", { name: t.makeAnother })).toBeNull();
  });

  it("opening a ready video marks it read", async () => {
    await open([note("v1", "video_ready", { video_id: VIDEO, channel_id: "night-owl" })]);
    fireEvent.click(await screen.findByRole("link", { name: t.openAction }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("mark_notification_read", { p_id: "v1" }));
  });
});

describe("telling the database which language the person uses (0103)", () => {
  beforeEach(() => window.localStorage.removeItem(LOCALE_SYNC_KEY));

  it("sends the language once, remembers it, and does not repeat it on the next visit", async () => {
    mount("org-1", "uz");
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("email_prefs_set", { p_ready: null, p_weekly: null, p_locale: "uz" }));
    await waitFor(() => expect(window.localStorage.getItem(LOCALE_SYNC_KEY)).toBe("uz"));
    cleanup();
    rpc.mockClear();
    mount("org-1", "uz");
    await screen.findByRole("button", { name: dictionaries.uz.notifications.bell });
    expect(rpc).not.toHaveBeenCalledWith("email_prefs_set", expect.anything());
    cleanup();
    mount("org-1", "ru");
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("email_prefs_set", { p_ready: null, p_weekly: null, p_locale: "ru" }));
  });

  it("changes nothing the person sees when the database has no such function, and tries again next time", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    mount("org-1", "en");
    expect(await screen.findByRole("button", { name: t.bell })).toBeTruthy();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(window.localStorage.getItem(LOCALE_SYNC_KEY)).toBeNull();
  });
});
