// @vitest-environment jsdom
/**
 * Probe on PR #1278 (0274): Lyria is priced 24 and held at greatest(price, job_minimum) = 30; the job captures 24 and the other 6
 * come back. create_creative_job refuses NS402 when fewer than 30 are available, so every surface that offers the press must compare
 * the credits available with the HOLD, not the price, and say what is held and what comes back.
 *
 * What would break without these:
 *  - GeneratePanel (the Studio composer) at 23, 24, 29 and 30 available: 24..29 cover the price but not the hold, and a key that
 *    presses there only meets the database's 402; 30 is exactly enough. The press still sends the PRICE as max_credits (never the
 *    hold), once, however often it is pressed.
 *  - The hold sentence in en/ru/uz from the server's numbers, a fractional "back", and none on a quote error.
 *  - MusicMaker (components/editor/MusicMaker.tsx), the ONLY browser surface that creates a music job (Lyria's terms keep music out
 *    of the Studio composer: lib/creative/studio.ts SOUND_TOOLS): the same two rules. See the bug note on that describe block.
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
import { GeneratePanel } from "@/components/studio/GeneratePanel";
import { MusicMaker } from "@/components/editor/MusicMaker";
import type { StudioModel } from "@/lib/creative/studio";
import { resetCreditsLive, seedCredits } from "@/lib/credits-live";

const ORG = "11111111-1111-4111-8111-111111111111";
const PID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OPEN: StudioModel = { id: "open", displayName: "Open", capabilities: ["t2i"], beta: false };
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

const panel = (locale: Locale = "en") =>
  render(
    withI18n(
      <GeneratePanel orgId={ORG} models={[OPEN]} layout="composer" desk="image" initial={{ capability: "t2i", model: "", prompt: "x", aspect: "16:9", duration: 5 }} />,
      locale,
    ),
  );
const seed = (available: number) => seedCredits(ORG, { balance: available, reserved: 0, available });

// =================================================================================================================================
describe("GeneratePanel: the balance is compared with the hold (24 priced, 30 held)", () => {
  it.each([23, 24, 29])("%i available: refused before the press, short by 30 - available, never by 24 - available", async (available) => {
    seed(available);
    panel();
    const key = await screen.findByTestId("gen-need-credits");
    expect(key.textContent).toContain(`Add credits · need ${30 - available} more`);
    expect(key.getAttribute("href")).toBe("/chronos/credits#topups");
    expect(key.getAttribute("aria-label")).toBe(
      `Not enough credits: this costs 24, holds 30 while it runs, and ${available} are available. Add credits.`,
    );
    expect(screen.getByTestId("gen-short-note").textContent).toBe(dictionaries.en.gen.needMoreHoldNote);
    // Neither a click on the link nor Enter in the prompt creates a job the database would answer 402.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    fireEvent.click(key);
    expect(creates()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /24 credits/ })).toBeNull();
  });

  it("30 available (exactly the hold): the ordinary key, the hold sentence, and one press sends max_credits 24, not 30", async () => {
    seed(30);
    panel();
    const key = await screen.findByRole("button", { name: /24 credits/ });
    expect(screen.queryByTestId("gen-need-credits")).toBeNull();
    expect(screen.getByTestId("gen-hold-note").textContent).toBe(
      "Holds 30 credits while it runs; 6 come back when it succeeds, and a failure returns everything.",
    );
    // Double submit: two presses before the answer are one job.
    fireEvent.click(key);
    fireEvent.click(key);
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(bodyOf(creates()[0]).max_credits).toBe(24);
    expect(bodyOf(creates()[0])).not.toHaveProperty("hold");
  });

  it("no credits read (the exempt organization): never a short-of-credits key, whatever the hold", async () => {
    panel();
    await screen.findByRole("button", { name: /24 credits/ });
    expect(screen.queryByTestId("gen-need-credits")).toBeNull();
  });

  // The exempt organization is never held (create_creative_job: creative_platform_reserve answers exempt, no credit_ref), and
  // quote_creative_job still names `hold` with exempt: true. "Holds 30 while it runs" there is a hold that does not happen (#5).
  it("a quote marked exempt does not claim a hold", async () => {
    quoteReply = () => json({ quote: { credits: 24, hold: 30, exempt: true } });
    panel();
    await screen.findByRole("button", { name: /24 credits/ });
    expect(screen.queryByTestId("gen-hold-note")).toBeNull();
  });

  it("a fractional price: what comes back is hold - price, rounded to the cent, never a float tail", async () => {
    quoteReply = () => json({ quote: { credits: 24.1, hold: 30 } });
    seed(100);
    panel();
    const note = await screen.findByTestId("gen-hold-note");
    expect(note.textContent).toBe(fmt(dictionaries.en.gen.holdMore, { hold: "30", unit: "credits", back: formatCredits(5.9, "en") }));
    expect(note.textContent).not.toMatch(/5\.8999/);
  });

  it.each([
    ["a string hold", { credits: 24, hold: "30" }],
    ["a NaN-ish hold", { credits: 24, hold: null }],
    ["a hold equal to the price", { credits: 24, hold: 24 }],
  ])("%s is not a hold: price compared, no hold sentence", async (_n, q) => {
    quoteReply = () => json({ quote: q });
    seed(25);
    panel();
    await screen.findByRole("button", { name: /24 credits/ });
    expect(screen.queryByTestId("gen-hold-note")).toBeNull();
    expect(screen.queryByTestId("gen-need-credits")).toBeNull();
  });

  it("a quote error shows the error, never a hold sentence or a price", async () => {
    quoteReply = () => json({ error: "unpriced" }, 422);
    seed(100);
    panel();
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u === "/api/creative/quote")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: /credits/ })).toBeNull());
    expect(screen.queryByTestId("gen-hold-note")).toBeNull();
  });

  it("a 402 from the create (the balance moved to 29 after the quote): credits read again, the key turns into need 1 more", async () => {
    createReply = () => json({ error: "insufficient_credits", detail: "available=29 needed=30" }, 402);
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/creative/quote") return quoteReply();
      if (url === "/api/creative/jobs" && init?.method === "POST") return createReply();
      if (url.startsWith("/api/credits/account")) return json({ supported: true, account: { balance: 29, reserved: 0 } });
      if (url.startsWith("/api/creative/jobs")) return json({ jobs: [] });
      return json({}, 404);
    });
    seed(30);
    panel();
    fireEvent.click(await screen.findByRole("button", { name: /24 credits/ }));
    await waitFor(() => expect(creates()).toHaveLength(1));
    const key = await screen.findByTestId("gen-need-credits");
    expect(key.textContent).toContain("Add credits · need 1 more");
    expect(creates()).toHaveLength(1);
  });

  it.each(LOCALES)("the hold sentence in %s carries both numbers, formatted for the locale", async (locale) => {
    seed(100);
    panel(locale);
    const note = await screen.findByTestId("gen-hold-note");
    expect(note.textContent).toBe(fmt(dictionaries[locale].gen.holdMore, { hold: formatCredits(30, locale), unit: creditUnit(30, locale, dictionaries[locale].shell.creditUnit), back: formatCredits(6, locale) }));
    expect(note.textContent).not.toMatch(/\{(hold|back)\}/);
  });
});

// =================================================================================================================================
// BUG (Probe, #1278): MusicMaker reads only `quote.credits`. It never reads `quote.hold`, so with 24..29 credits available it shows
// "Make music · 24 credits" enabled, asks for a confirm of 24, and the create meets create_creative_job's NS402 (nothing is spent,
// but the key was offered as available when it is not). It also says the generic hold note, never "Holds 30 …; 6 come back".
// Music is not on the Studio composer at all, so the GeneratePanel change in this PR does not reach a single music job in a browser.
describe("MusicMaker: the only browser surface that creates music compares with the hold and names it", () => {
  const tm = dictionaries.en.editorMusic;
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  async function mount(available: number) {
    vi.useFakeTimers();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    seed(available);
    render(
      withI18n(<MusicMaker orgId={ORG} projectId={PID} models={[LYRIA]} canAdd position={() => 0} onAdd={() => true} onClose={() => {}} />),
    );
    fireEvent.change(screen.getByLabelText(tm.promptLabel), { target: { value: "calm piano" } });
    await advance(450);
  }
  const makeKey = () => screen.getByTestId("music-make") as HTMLButtonElement;

  it.each([23, 24, 29])("%i available: the key is disabled and says how many are missing for the 30 held", async (available) => {
    await mount(available);
    expect(makeKey().disabled).toBe(true);
    expect(screen.getByTestId("music-short").textContent).toContain(fmt(dictionaries.en.gen.needMore, { n: String(30 - available) }));
    fireEvent.click(makeKey());
    expect(screen.queryByTestId("music-confirm")).toBeNull();
    expect(creates()).toHaveLength(0);
  });

  it("30 available: the key presses, the sentence names the hold and the 6 that come back, and the confirm sends 24", async () => {
    await mount(30);
    expect(makeKey().disabled).toBe(false);
    expect(screen.getByTestId("music-why").textContent).toBe(fmt(dictionaries.en.gen.holdMore, { hold: "30", unit: "credits", back: "6" }));
    fireEvent.click(makeKey());
    fireEvent.click(screen.getByRole("button", { name: fmt(tm.confirmGo, { n: "24", unit: "credits" }) }));
    await advance(0);
    expect(creates()).toHaveLength(1);
    expect(bodyOf(creates()[0]).max_credits).toBe(24);
  });
});
