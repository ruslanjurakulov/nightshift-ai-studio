// @vitest-environment jsdom
/**
 * Pixel on #1278 (MusicMaker, the only browser surface that makes music): the confirm names the hold and what comes back; a
 * disabled key looks disabled and says why; the exempt organization is told nothing is held; the create's 402 names the hold and
 * the shortfall with a top-up link; a price that could not be read can be asked again; Russian says "24 кредита".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => null, getUser: async () => null }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/create",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, fmt, type Locale } from "@/lib/i18n";
import { creditUnit, formatCredits } from "@/lib/credits";
import { MusicMaker } from "@/components/editor/MusicMaker";
import type { StudioModel } from "@/lib/creative/studio";
import { resetCreditsLive, seedCredits } from "@/lib/credits-live";

const ORG = "11111111-1111-4111-8111-111111111111";
const PID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LYRIA: StudioModel = { id: "google-lyria-3.5", displayName: "Lyria 3.5", capabilities: ["music"], beta: false };
const LOCALES: Locale[] = ["en", "ru", "uz"];

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const withI18n = (ui: ReactNode, locale: Locale = "en") => <I18nProvider locale={locale}>{ui}</I18nProvider>;

let fetchMock: ReturnType<typeof vi.fn>;
let quoteReply: () => Promise<Response>;
let createReply: () => Promise<Response>;
const creates = () =>
  fetchMock.mock.calls.filter(([u, init]) => u === "/api/creative/jobs" && (init as RequestInit | undefined)?.method === "POST");
const bodyOf = (c: unknown[]) => JSON.parse(String((c[1] as RequestInit).body)) as Record<string, unknown>;

beforeEach(() => {
  quoteReply = () => json({ quote: { credits: 24, hold: 30 } });
  createReply = () => json({ job: { id: "j1" }, replay: false }, 201);
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/creative/quote") return quoteReply();
    if (url === "/api/creative/jobs" && init?.method === "POST") return createReply();
    if (url.startsWith("/api/creative/jobs")) return json({ jobs: [] });
    if (url.startsWith("/api/credits/account")) return json({ supported: true, account: { balance: 30, reserved: 30 } });
    if (url.startsWith("/api/style-kits")) return json({ error: "not_available" }, 503);
    if (url.startsWith("/api/media")) return json({ available: true, assets: [], uploads: [] });
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  window.localStorage.clear();
  window.sessionStorage.clear();
  resetCreditsLive();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const seed = (available: number) => seedCredits(ORG, { balance: available, reserved: 0, available });

const tm = (l: Locale = "en") => dictionaries[l].editorMusic;
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function mount(available: number | null, locale: Locale = "en") {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  if (available !== null) seed(available);
  render(
    withI18n(<MusicMaker orgId={ORG} projectId={PID} models={[LYRIA]} canAdd position={() => 0} onAdd={() => true} onClose={() => {}} />, locale),
  );
  fireEvent.change(screen.getByLabelText(tm(locale).promptLabel), { target: { value: "calm piano" } });
  await advance(450);
}
const makeKey = () => screen.getByTestId("music-make") as HTMLButtonElement;
const goKey = () => screen.getByRole("button", { name: fmt(tm().confirmGo, { n: "24", unit: "credits" }) }) as HTMLButtonElement;

describe("the confirm names the hold and what comes back", () => {
  it("from the quote's numbers", async () => {
    await mount(30);
    fireEvent.click(makeKey());
    expect(screen.getByTestId("music-confirm-text").textContent).toBe(
      "Make this track for 24 credits? 30 credits are held while it is made; 6 come back if it succeeds, all of them if it fails.",
    );
  });

  it.each(["ru", "uz"] as Locale[])("in %s, with both numbers and the plural", async (locale) => {
    await mount(30, locale);
    fireEvent.click(makeKey());
    const text = screen.getByTestId("music-confirm-text").textContent ?? "";
    expect(text).toContain("30");
    expect(text).toContain("6");
    expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  });

  it("the balance drops while confirming: Make it is off and the reason is next to it, named by aria-describedby", async () => {
    await mount(30);
    fireEvent.click(makeKey());
    expect(goKey().disabled).toBe(false);
    act(() => seed(29));
    expect(goKey().disabled).toBe(true);
    const why = screen.getByTestId("music-confirm-why");
    expect(why.textContent).toContain(fmt(dictionaries.en.gen.needMore, { n: "1" }));
    expect(goKey().getAttribute("aria-describedby")).toBe(why.id);
    fireEvent.click(goKey());
    expect(creates()).toHaveLength(0);
  });
});

describe("a disabled key looks disabled and says why", () => {
  it("the primary key carries a disabled look of its own and points at the reason", async () => {
    await mount(29);
    expect(makeKey().disabled).toBe(true);
    expect(makeKey().className).toMatch(/disabled:opacity-45/);
    expect(makeKey().className).toMatch(/disabled:cursor-not-allowed/);
    const why = screen.getByTestId("music-why");
    expect(makeKey().getAttribute("aria-describedby")).toBe(why.id);
    expect(why.textContent).toContain(fmt(dictionaries.en.gen.needMore, { n: "1" }));
  });
});

describe("the exempt organization is told nothing is held", () => {
  it("no hold sentence and no hold in the confirm", async () => {
    quoteReply = () => json({ quote: { credits: 24, hold: 30, exempt: true } });
    await mount(null);
    expect(screen.getByTestId("music-why").textContent).toBe(tm().exemptNote);
    fireEvent.click(makeKey());
    const text = screen.getByTestId("music-confirm-text").textContent;
    expect(text).toBe(fmt(tm().confirmExempt, { n: "24", unit: "credits" }));
    expect(text).not.toMatch(/held while/);
  });
});

describe("the create's 402", () => {
  it("names the hold, the balance and the shortfall, with the top-ups link", async () => {
    createReply = () => json({ error: "insufficient_credits", detail: "available=29 needed=30" }, 402);
    await mount(30);
    fireEvent.click(makeKey());
    fireEvent.click(goKey());
    await advance(0);
    const refused = screen.getByTestId("music-refused");
    expect(refused.textContent).toContain(fmt(tm().short402, { hold: "30", unit: "credits", available: "29" }));
    const link = refused.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/chronos/credits#topups");
    expect(link?.textContent).toBe(fmt(dictionaries.en.gen.needMore, { n: "1" }));
    expect(creates()).toHaveLength(1);
  });
});

describe("a price that could not be read", () => {
  it("offers to ask again, and asks once more when pressed", async () => {
    quoteReply = () => json({ error: "failed" }, 500);
    await mount(100);
    const quotes = () => fetchMock.mock.calls.filter(([u]) => u === "/api/creative/quote").length;
    const before = quotes();
    quoteReply = () => json({ quote: { credits: 24, hold: 30 } });
    fireEvent.click(screen.getByTestId("music-retry-price"));
    await advance(450);
    expect(quotes()).toBe(before + 1);
    expect(screen.queryByTestId("music-retry-price")).toBeNull();
    expect(makeKey().disabled).toBe(false);
  });
});

describe("copy", () => {
  it("Russian says 24 кредита, not 24 кредитов, and the hold sentence names its unit", async () => {
    await mount(100, "ru");
    expect(makeKey().textContent).toContain("24 кредита");
    expect(screen.getByTestId("music-why").textContent).toContain("30 кредитов");
  });

  it("inline links are a thumb's height on touch widths", async () => {
    await mount(29);
    const link = screen.getByTestId("music-why").querySelector("a");
    expect(link?.className).toMatch(/\bpy-3\b/);
    expect(link?.className).toMatch(/-my-3/);
    expect(link?.className).toMatch(/sm:py-0/);
  });
});
