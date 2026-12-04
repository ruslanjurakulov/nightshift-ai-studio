// @vitest-environment jsdom
/**
 * 0266: the two country refusals of the start, as a person meets them, in FilmCreateButton and in the Timeline's Assemble panel.
 *
 * What would break:
 *   - country_unverified: "Try again" re-sends the SAME idempotency key (the database's replay of a refusal) or asks for a new price
 *     (the quote is still good); focus is left on the region instead of the key; a ru/uz person reads the English sentence.
 *   - country_blocked: any key that asks for a new price or starts again (a new price is refused again: nothing on the screen helps
 *     but the support link); the sentence missing in ru/uz. (The Assemble panel's key after country_blocked is pinned in
 *     assemble-country-blocked.test.tsx, which fails on this branch: Probe's finding on 0266.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FilmCreateButton } from "../components/studio-timeline/FilmCreateButton";
import { AssemblePanel } from "../components/studio-timeline/AssemblePanel";
import { coerceQuote, type FilmQuote } from "../lib/studio/timeline";
import { studioTimelineEn } from "../lib/i18n/studio-timeline/en";
import { studioTimelineRu } from "../lib/i18n/studio-timeline/ru";
import { studioTimelineUz } from "../lib/i18n/studio-timeline/uz";

let locale = "en";
vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { ru } = await import("../lib/i18n/ru");
  const { uz } = await import("../lib/i18n/uz");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: locale === "ru" ? ru : locale === "uz" ? uz : en, fmt, locale }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/synthetic-channel${p}` }));
vi.mock("@/lib/credits-live", () => ({ refreshCredits: vi.fn() }));

const DICTS = { en: studioTimelineEn, ru: studioTimelineRu, uz: studioTimelineUz } as const;
const QID = (ch: string) => `fq-3-${ch.repeat(32)}`;
const RAW = { priced: true, total: 16, quote_id: QID("b"), startable: true, may_start: true, blocked_by: [], refusals: [], assembly_minutes: 8,
  available: 100, exempt: false };
function q(over: Record<string, unknown> = {}): FilmQuote {
  const out = coerceQuote({ ...RAW, ...over });
  if (!out) throw new Error("fixture is not a quote");
  return out;
}

let starts: { quote_id: string; idem: string }[];
let answers: Record<string, unknown>[];
let quotes: number;
beforeEach(() => {
  locale = "en";
  starts = [];
  answers = [];
  quotes = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (/^\/api\/films\/synthetic\/start$/.test(url)) {
      starts.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ start: answers.shift() ?? { ok: true, replayed: false } }));
    }
    if (/^\/api\/films\/synthetic\/quote$/.test(url)) {
      quotes += 1;
      return new Response(JSON.stringify({ quote: { ...RAW, quote_id: QID(String.fromCharCode(98 + quotes)) } }));
    }
    throw new Error(`Unexpected request in local mock: ${url}`);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FilmCreateButton", () => {
  const mount = (requote = vi.fn(async () => q({ quote_id: QID("z") }))) => {
    render(<FilmCreateButton filmId="synthetic" quote={q()} onStarted={vi.fn()} requote={requote} progressHref="/synthetic-channel/studio" />);
    return { requote, key: () => screen.queryByTestId("film-create-key") as HTMLButtonElement | null };
  };
  const pressAndConfirm = async (key: HTMLButtonElement | null) => {
    fireEvent.click(key!);
    fireEvent.click(await screen.findByTestId("film-create-confirm-key"));
  };

  it.each(Object.keys(DICTS))("%s: country_unverified retries the same quote with a NEW key, focus on the key, no new price", async (lang) => {
    locale = lang;
    const c = DICTS[lang as keyof typeof DICTS];
    answers = [{ ok: false, reason: "country_unverified" }, { ok: true, replayed: false }];
    const { requote, key } = mount();
    key()!.focus();
    await pressAndConfirm(key());
    await waitFor(() => expect(screen.getByTestId("film-create-refusal").textContent).toBe(c.startFailed.country_unverified));
    expect(key()!.textContent).toBe(c.create.tryAgain);
    expect(key()!.disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(key()));
    fireEvent.click(key()!);
    const confirm = screen.queryByTestId("film-create-confirm-key");
    if (confirm) fireEvent.click(confirm);
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(starts[1].quote_id).toBe(starts[0].quote_id);
    // A refusal is an answer: the retry is a new press (0171 would answer a reused key with the first start's outcome).
    expect(starts[1].idem).not.toBe(starts[0].idem);
    expect(requote).not.toHaveBeenCalled();
  });

  it("country_unverified: the support link sits beside Try again (its sentence says to contact support: Sentinel S4)", async () => {
    answers = [{ ok: false, reason: "country_unverified" }];
    const { key } = mount();
    await pressAndConfirm(key());
    await waitFor(() => expect(screen.getByTestId("film-create-refusal").textContent).toBe(studioTimelineEn.startFailed.country_unverified));
    const support = screen.getByRole("link", { name: studioTimelineEn.create.support });
    // No NEXT_PUBLIC_CONTACT_EMAIL in tests: the site's own contact block, never a dead end.
    expect(support.getAttribute("href")).toBe("/terms#contact-details");
    expect(key()!.textContent).toBe(studioTimelineEn.create.tryAgain);
  });

  it.each(Object.keys(DICTS))("%s: country_blocked focuses Open Nightshift AI, support beside it, and nothing re-quotes or starts", async (lang) => {
    locale = lang;
    const c = DICTS[lang as keyof typeof DICTS];
    answers = [{ ok: false, reason: "country_blocked" }];
    const { requote, key } = mount();
    key()!.focus();
    await pressAndConfirm(key());
    await waitFor(() => expect(screen.getByTestId("film-create-refusal").textContent).toBe(c.startFailed.country_blocked));
    expect(key()).toBeNull();
    // Pixel N4: the Timeline's ways on, in its order: Nightshift AI (primary, focused), then support.
    const ai = screen.getByRole("link", { name: c.openAi });
    const support = screen.getByRole("link", { name: c.create.support });
    expect(ai.getAttribute("href")).toBe("/synthetic-channel/brain");
    expect(ai.compareDocumentPosition(support) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(ai));
    for (const b of screen.queryAllByRole("button")) fireEvent.click(b);
    expect(requote).not.toHaveBeenCalled();
    expect(starts).toHaveLength(1);
  });
});

describe("AssemblePanel", () => {
  const mount = () => {
    render(<AssemblePanel filmId="synthetic" orgId="synthetic-org" version={3} editable status="draft" onStarted={vi.fn()} />);
    return screen.getByTestId("assemble-key") as HTMLButtonElement;
  };
  async function refusedWith(reason: string) {
    answers = [{ ok: false, reason }];
    const key = mount();
    key.focus();
    fireEvent.click(key);
    await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/));
    fireEvent.click(key);
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(screen.getByTestId("assemble-note-text").textContent).toBe(studioTimelineEn.startFailed[reason as "country_blocked"]));
    return key;
  }

  it("country_unverified: the note names it and the key takes focus back, usable", async () => {
    const key = await refusedWith("country_unverified");
    await waitFor(() => expect(document.activeElement).toBe(key));
    expect(key.disabled).toBe(false);
    expect(starts).toHaveLength(1);
  });

  it("country_unverified: a press reopens the confirmation of the SAME quote, and the second start sends its key and quote_id again", async () => {
    const key = await refusedWith("country_unverified");
    expect(screen.getByTestId("assemble-support").getAttribute("href")).toBe("/terms#contact-details");
    expect(screen.queryByTestId("assemble-open-ai")).toBeNull();
    // The key still shows the quote's credits, never "Get the price".
    expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/);
    const quoted = quotes;
    answers = [{ ok: true, replayed: false }];
    fireEvent.click(key);
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(starts).toHaveLength(2));
    expect(quotes).toBe(quoted);
    // start_film returned before the hold and wrote no segment under that key, so the same key is the same press, not a replay.
    expect(starts[1]).toEqual(starts[0]);
  });

  it("country_blocked: inside Nightshift AI (inPlace) the button offers support only, never a link to where the person already is", async () => {
    answers = [{ ok: false, reason: "country_blocked" }];
    render(<FilmCreateButton filmId="synthetic" quote={q()} onStarted={vi.fn()} requote={vi.fn(async () => null)} inPlace />);
    fireEvent.click(screen.getByTestId("film-create-key"));
    fireEvent.click(await screen.findByTestId("film-create-confirm-key"));
    await waitFor(() => expect(screen.getByRole("link", { name: studioTimelineEn.create.support })).toBeTruthy());
    expect(screen.queryByRole("link", { name: studioTimelineEn.openAi })).toBeNull();
  });

  it("country_blocked: the key is disabled, and the note links to support and to Nightshift AI", async () => {
    const key = await refusedWith("country_blocked");
    expect(key.disabled).toBe(true);
    // Pixel N5: the disabled key says why, never "Get the price".
    expect(screen.getByTestId("assemble-amount").textContent).toBe(studioTimelineEn.unavailableHere);
    // Pixel N1: focus is on the first way on, not on the unnamed panel.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("assemble-open-ai")));
    // Pixel N2: two separate 44px keys, not two words in the sentence.
    for (const id of ["assemble-open-ai", "assemble-support"]) expect(screen.getByTestId(id).className).toMatch(/btn-quiet .*min-h-11/);
    expect(screen.getByTestId("assemble-open-ai").parentElement).toBe(screen.getByTestId("assemble-support").parentElement);
    expect(screen.getByTestId("assemble-support").getAttribute("href")).toBe("/terms#contact-details");
    expect(screen.getByTestId("assemble-support").textContent).toBe(studioTimelineEn.create.support);
    expect(screen.getByTestId("assemble-open-ai").getAttribute("href")).toBe("/synthetic-channel/brain");
    expect(screen.getByTestId("assemble-open-ai").textContent).toBe(studioTimelineEn.openAi);
    const quoted = quotes;
    fireEvent.click(key);
    await new Promise((r) => setTimeout(r, 20));
    expect(quotes).toBe(quoted);
    expect(starts).toHaveLength(1);
  });

  it("a refusal that spends its quote (price_changed) still asks for a new price, with no country links (BR-790-02)", async () => {
    answers = [{ ok: false, reason: "price_changed" }];
    const key = mount();
    fireEvent.click(key);
    await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/));
    fireEvent.click(key);
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(screen.getByTestId("assemble-note-text").textContent).toBe(studioTimelineEn.startFailed.price_changed));
    expect(screen.queryByTestId("assemble-support")).toBeNull();
    expect(key.disabled).toBe(false);
    const quoted = quotes;
    fireEvent.click(key);
    await waitFor(() => expect(quotes).toBe(quoted + 1));
  });
});
