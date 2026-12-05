// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { RefSheetsPanel } from "@/components/brain/RefSheetsPanel";
import { FILM, SESSION, storyBrief } from "./helpers/fakeSheetsDb";
import { planSheets, type RefSheet } from "@/lib/brain/ref-sheets";

/**
 * The panel's states (fakes only). What would break without these: a price shown that the server did not compute, or a hold
 * without the person's confirm; the gate note missing, so a person expects the sheets in their film; a failed view with no way
 * back; insufficient credits or an expired session read as a generic error; nothing said to a screen reader as pictures arrive.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const en = dictionaries.en.aiChat.sheets;
const brief = storyBrief();
const plan = planSheets(brief);
let answer: Record<string, unknown>;
let postAnswer: { status: number; body: Record<string, unknown> };
let posts: Record<string, unknown>[];
let getStatus = 200;
let mediaOk = true;
let statesAnswer: Record<string, unknown> | null = null;
const gets = { full: 0, states: 0 };

const withStatus = (sheets: RefSheet[], ch: string, stage: string | null, view: string, o: Record<string, unknown>) =>
  sheets.map((s) => (s.character_id === ch && s.stage === stage ? { ...s, views: s.views.map((v) => (v.view === view ? { ...v, ...o } : v)) } : s));

beforeEach(() => {
  mediaOk = true;
  gets.full = 0;
  gets.states = 0;
  posts = [];
  getStatus = 200;
  answer = { sheets: plan, model: { name: "GPT Image", film_own: "same" }, gate: { open: false, reason: "refs_not_on_keyframe" },
             quote: { total: 18, views: [{ view: "front" }, { view: "front" }, { view: "front" }], waiting: 6, token: "t-18" } };
  statesAnswer = null;
  postAnswer = { status: 200, body: { sheets: plan } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/media/")) return mediaOk ? new Response(JSON.stringify({ urls: { thumb: "/m/t.png" } }), { status: 200 }) : new Response("{}", { status: 404 });
    if (init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(postAnswer.body), { status: postAnswer.status });
    }
    if (url.includes("&states=1")) { gets.states += 1; return new Response(JSON.stringify(statesAnswer ?? { sheets: (answer as { sheets: unknown }).sheets }), { status: 200 }); }
    gets.full += 1;
    return new Response(JSON.stringify(getStatus === 200 ? answer : { error: "unauthorized" }), { status: getStatus });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (locale: "en" | "ru" | "uz" = "en", onNewChat?: () => void) =>
  render(<I18nProvider locale={locale}><RefSheetsPanel brief={brief} sessionId={SESSION} filmId={FILM} channelSlug="chronos" onNewChat={onNewChat} /></I18nProvider>);

describe("the character sheets panel", () => {
  it("loads, then shows the backend's price on the button, and the gate-closed note", async () => {
    mount();
    expect(screen.getByRole("status").textContent).toBe(en.loading);
    const button = await screen.findByRole("button", { name: /Make character sheets · 18 credits/ });
    expect(button).toBeTruthy();
    expect(screen.getByText(en.gateClosed)).toBeTruthy();
    expect(screen.getByText("6 more views are priced once their front pictures are made.")).toBeTruthy();
    expect(screen.getByText("Drawn with GPT Image.")).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it("holds nothing until the confirm, which sends exactly the total the server quoted; Cancel sends nothing", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    expect(screen.getByText("This holds 18 credits now. A picture that fails is refunded.")).toBeTruthy();
    // Keyboard: the confirm takes the focus.
    expect(document.activeElement?.textContent).toBe(en.confirmYes);
    fireEvent.click(screen.getByRole("button", { name: en.cancel }));
    expect(posts).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
    // The confirm carries the token of the very set it was shown (Breach BR-RS-01).
    expect(posts).toEqual([{ session: SESSION, film: FILM, action: "make", max_credits: 18, quote_token: "t-18" }]);
  });

  it("shows no price at all when the server could not quote, only the refusal by name", async () => {
    answer = { ...answer, quote: null, refusal: "no_sheet_model" };
    mount();
    expect(await screen.findByText(en.errors.no_sheet_model)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make character sheets/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\d+ credits/);
  });

  it("shows making, a made picture to approve or redo, an approved one, and a failed one with Retry", async () => {
    let sheets = withStatus(plan, "c1", "a1", "front", { status: "making", job_id: "dddddddd-0000-4000-8000-000000000001" });
    sheets = withStatus(sheets, "c1", "a2", "front", { status: "ready", asset_id: "eeeeeeee-0000-4000-8000-000000000001" });
    sheets = withStatus(sheets, "c2", null, "front", { status: "failed", error: "provider_error" });
    sheets = withStatus(sheets, "c1", "a2", "side", { status: "approved", asset_id: "eeeeeeee-0000-4000-8000-000000000002" });
    answer = { ...answer, sheets };
    mount();
    expect(await screen.findByText(en.status.making)).toBeTruthy();
    expect(screen.getByText(en.status.failed)).toBeTruthy();
    expect(screen.getByText(en.status.approved)).toBeTruthy();
    const picture = await screen.findByAltText("Front view of Mira (adult)");
    expect(screen.queryByRole("button", { name: en.approve })).toBeNull();
    fireEvent.load(picture);
    // Progress for a screen reader.
    expect(screen.getByText("2 of 9 pictures made")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.retry })); });
    expect(posts[0]).toMatchObject({ action: "redo", character_id: "c2", stage: null, view: "front" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.approve })); });
    expect(posts[1]).toMatchObject({ action: "approve", character_id: "c1", stage: "a2", view: "front" });
  });

  it("says insufficient credits by name, with the way to add them", async () => {
    postAnswer = { status: 402, body: { error: "insufficient_credits", available: 3, needed: 6 } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
    expect(await screen.findByText(en.errors.insufficient_credits)).toBeTruthy();
    expect(screen.getByRole("link", { name: en.topUp }).getAttribute("href")).toBe("/chronos/credits#topups");
  });

  it("says an expired session, with Sign in", async () => {
    getStatus = 401;
    mount();
    expect(await screen.findByText(en.errors.unauthorized)).toBeTruthy();
    expect(screen.getByRole("link", { name: en.signIn }).getAttribute("href")).toBe("/login?next=%2Fchronos%2Fstudio");
  });

  it("offers attaching only through an open gate, and only once a view is approved", async () => {
    answer = { ...answer, gate: { open: true }, sheets: withStatus(plan, "c2", null, "front", { status: "approved", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    postAnswer = { status: 200, body: { attached: 1, film: { id: FILM, version: 8 }, film_quote: {} } };
    mount();
    expect(await screen.findByText(en.gateOpen)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.attach })); });
    expect(posts[0]).toMatchObject({ action: "attach", film: FILM });
    await waitFor(() => expect(screen.getByText("Added to 1 scene. The film was priced again.")).toBeTruthy());
  });

  it("has no attach button while the gate is closed", async () => {
    answer = { ...answer, sheets: withStatus(plan, "c2", null, "front", { status: "approved", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    mount();
    await screen.findByText(en.gateClosed);
    expect(screen.queryByRole("button", { name: en.attach })).toBeNull();
  });

  it("polls the cheap states read while a picture is made, re-reads the quote only on a change, and closes a confirm whose price changed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sheets = withStatus(plan, "c2", null, "front", { status: "making", job_id: "dddddddd-0000-4000-8000-000000000001" });
      answer = { ...answer, sheets };
      mount();
      fireEvent.click(await screen.findByRole("button", { name: /Make character sheets · 18 credits/ }));
      expect(screen.getByRole("button", { name: en.confirmYes })).toBeTruthy();
      const full0 = gets.full;
      await act(async () => { vi.advanceTimersByTime(4100); });
      expect(gets.states).toBeGreaterThan(0);
      expect(gets.full).toBe(full0);
      // The front is made: the states read differs, so the full read (and its new quote) is asked once.
      const made = withStatus(plan, "c2", null, "front", { status: "ready", asset_id: "eeeeeeee-0000-4000-8000-000000000009" });
      statesAnswer = { sheets: made };
      answer = { ...answer, sheets: made, quote: { total: 28, views: [{ view: "front" }, { view: "front" }, { view: "side" }, { view: "back" }], waiting: 4, token: "t-28" } };
      await act(async () => { vi.advanceTimersByTime(4100); });
      await waitFor(() => expect(screen.queryByRole("button", { name: en.confirmYes })).toBeNull());
      expect(screen.getByText("The price changed while you were confirming. It is now 28 credits; press again to confirm the new one.")).toBeTruthy();
      // A mix of fronts and side/back views is labelled as pictures, counted.
      expect(screen.getByRole("button", { name: "Make 4 pictures · 28 credits" })).toBeTruthy();
      expect(posts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says pictures were started, not 'nothing held', when the sheet could not be saved after them", async () => {
    postAnswer = { status: 503, body: { error: "sheets_not_saved", started: 3 } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
    const alert = await screen.findByText(en.errors.sheets_not_saved);
    expect(alert.closest("[role=alert]")!.textContent).not.toMatch(/nothing (new )?was held/i);
  });

  // Pixel on 0276. What would break without these: "they have been reloaded" said over a reload that failed (the old price still
  // offered), a full conversation still offering Make with no way to the New chat its words name, and a Reload that reads like Make.
  const confirmMake = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
  };

  it("sheet_changed says the reload's real result: reloaded, or not readable with Reload and no Make", async () => {
    postAnswer = { status: 409, body: { error: "sheet_changed" } };
    mount();
    await confirmMake();
    const ok = await screen.findByText(en.errors.sheet_changed);
    expect(ok.closest("[role=alert]")!.textContent).toContain(en.reloaded);
    expect(screen.queryByRole("button", { name: en.reload })).toBeNull();
    cleanup();
    mount();
    await screen.findByRole("button", { name: /Make character sheets/ });
    getStatus = 503;
    await confirmMake();
    const alert = (await screen.findByText(en.errors.sheet_changed)).closest("[role=alert]") as HTMLElement;
    expect(alert.textContent).not.toContain(en.reloaded);
    expect(alert.textContent).toContain(en.errors.unavailable);
    expect(screen.queryByRole("button", { name: /Make character sheets/ })).toBeNull();
    // Focus lands on the refusal itself, not a heading a screen above it at 360 px.
    await waitFor(() => expect(document.activeElement).toBe(alert));
    getStatus = 200;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.reload })); });
    await waitFor(() => expect(screen.queryByText(en.errors.sheet_changed)).toBeNull());
    expect(await screen.findByRole("button", { name: /Make character sheets/ })).toBeTruthy();
  });

  it.each(["too_many_sheets", "sheets_too_large", "invalid_stored_sheets"])("%s offers New chat, never Make again", async (code) => {
    postAnswer = { status: 422, body: { error: code } };
    const newChat = vi.fn();
    mount("en", newChat);
    await confirmMake();
    expect(await screen.findByText((en.errors as Record<string, string>)[code])).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Make character sheets/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: en.newChat }));
    expect(newChat).toHaveBeenCalledTimes(1);
  });

  it("sheets_not_saved: the key reads Reload, not Try again, and the refusal goes once the reload shows the row", async () => {
    expect(en.reload).toBe("Reload");
    expect(dictionaries.ru.aiChat.sheets.reload).not.toBe(dictionaries.ru.aiChat.retry);
    expect(dictionaries.uz.aiChat.sheets.reload).not.toBe(dictionaries.uz.aiChat.retry);
    postAnswer = { status: 503, body: { error: "sheets_not_saved", started: 3 } };
    mount();
    await confirmMake();
    expect(await screen.findByText(en.errors.sheets_not_saved)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.reload })); });
    await waitFor(() => expect(screen.queryByText(en.errors.sheets_not_saved)).toBeNull());
  });

  it("names the film model's absence, not an inability, when the film has none", async () => {
    answer = { ...answer, model: { name: "GPT Image", film_own: "none" } };
    mount();
    expect(await screen.findByText("Drawn with GPT Image, because the film has no picture model set yet.")).toBeTruthy();
  });

  it("Cancel and Escape give the focus back to Make; after a press it goes to the section's heading, never to <body>", async () => {
    mount();
    const makeBtn = await screen.findByRole("button", { name: /Make character sheets/ });
    fireEvent.click(makeBtn);
    expect(screen.getByRole("group", { name: "This holds 18 credits now. A picture that fails is refunded." })).toBeTruthy();
    expect(screen.getByText(en.confirmGateClosed)).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.cancel })); await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(document.activeElement?.textContent).toMatch(/Make character sheets/);
    fireEvent.click(screen.getByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.keyDown(screen.getByRole("button", { name: en.confirmYes }), { key: "Escape" }); await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(screen.queryByRole("button", { name: en.confirmYes })).toBeNull();
    expect(document.activeElement?.textContent).toMatch(/Make character sheets/);
    fireEvent.click(screen.getByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
    await waitFor(() => expect(document.activeElement?.textContent).toBe(en.title));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("an approved picture is replaced only after asking, and the note is visible text tied to the button", async () => {
    answer = { ...answer, sheets: withStatus(plan, "c2", null, "front", { status: "approved", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    mount();
    const redo = await screen.findByRole("button", { name: en.redo });
    expect(document.getElementById(redo.getAttribute("aria-describedby")!)!.textContent).toBe(en.redoNote);
    fireEvent.click(redo);
    expect(posts).toHaveLength(0);
    expect(screen.getByText(en.replaceAsk)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: en.keep }));
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: en.redo }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.replaceYes })); });
    expect(posts[0]).toMatchObject({ action: "redo", character_id: "c2", view: "front" });
  });

  it("offers no Approve for a picture that cannot be shown, and a way to load it again", async () => {
    mediaOk = false;
    answer = { ...answer, sheets: withStatus(plan, "c2", null, "front", { status: "ready", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    mount();
    expect(await screen.findByText(en.imageUnavailable)).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.approve })).toBeNull();
    mediaOk = true;
    fireEvent.click(screen.getByRole("button", { name: en.reloadImage }));
    const picture = await screen.findByRole("img");
    expect(screen.queryByRole("button", { name: en.approve })).toBeNull();
    fireEvent.load(picture);
    expect(await screen.findByRole("button", { name: en.approve })).toBeTruthy();
    fireEvent.error(picture);
    expect(screen.queryByRole("button", { name: en.approve })).toBeNull();
  });

  it("taps a picture to show it larger", async () => {
    answer = { ...answer, sheets: withStatus(plan, "c2", null, "front", { status: "ready", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    mount();
    const toggle = await screen.findByRole("button", { name: "Show Front larger" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Show Front smaller" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("a price that could not be read has a way out; with no sheet model the gate note and empty rows are not shown", async () => {
    answer = { ...answer, quote: null };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.reload }));
    await waitFor(() => expect(gets.full).toBe(2));
    cleanup();
    answer = { ...answer, refusal: "no_sheet_model", gate: null, model: null };
    mount();
    expect(await screen.findByText(en.errors.no_sheet_model)).toBeTruthy();
    expect(screen.queryByText(en.gateUnknown)).toBeNull();
    expect(screen.queryByText(en.allPlanned)).toBeNull();
  });

  it("collapses a character with nothing made yet into one line", async () => {
    mount();
    expect(await screen.findAllByText(en.allPlanned)).toHaveLength(3);
    expect(document.querySelectorAll("[data-view]")).toHaveLength(0);
  });

  it("says what the workspace has and what the pictures need when credits are short", async () => {
    postAnswer = { status: 402, body: { error: "insufficient_credits", available: 3, needed: 6 } };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Make character sheets/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: en.confirmYes })); });
    expect(await screen.findByText("You have 3 credits; these need 6 credits.")).toBeTruthy();
  });

  it("hides Attach after a successful attach until something new is approved", async () => {
    answer = { ...answer, gate: { open: true }, sheets: withStatus(plan, "c2", null, "front", { status: "approved", asset_id: "eeeeeeee-0000-4000-8000-000000000003" }) };
    postAnswer = { status: 200, body: { attached: 1, film: { id: FILM, version: 8 }, film_quote: {} } };
    mount();
    const button = await screen.findByRole("button", { name: en.attach });
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByText("Added to 1 scene. The film was priced again.")).toBeTruthy());
    expect(screen.queryByRole("button", { name: en.attach })).toBeNull();
  });

  it("speaks Russian and Uzbek", async () => {
    mount("uz");
    expect(await screen.findByText(dictionaries.uz.aiChat.sheets.gateClosed)).toBeTruthy();
    cleanup();
    mount("ru");
    expect(await screen.findByText(dictionaries.ru.aiChat.sheets.gateClosed)).toBeTruthy();
  });
});
