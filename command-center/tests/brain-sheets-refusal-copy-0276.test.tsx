// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { RefSheetsPanel } from "@/components/brain/RefSheetsPanel";
import { FILM, SESSION, storyBrief } from "./helpers/fakeSheetsDb";
import { planSheets } from "@/lib/brain/ref-sheets";

/**
 * Probe on 0276's refusals as a person reads them (fakes only). What would break without these: too_many_sheets, sheets_too_large,
 * invalid_stored_sheets or invalid_film_link shown as "That didn't work. Try again." (a press that meets the same refusal), in any
 * of en/ru/uz; the chat's brief_too_large or invalid_film_link read as "unavailable"; Uzbek copy written with ' or ‘ instead of
 * ʻ (U+02BB) and ʼ (U+02BC).
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const LOCALES = ["en", "ru", "uz"] as const;
const SHEET_CODES = ["too_many_sheets", "sheets_too_large", "invalid_stored_sheets", "invalid_film_link"] as const;
const CHAT_CODES = ["brief_too_large", "invalid_film_link"] as const;
const brief = storyBrief();
const plan = planSheets(brief);
let refusal: { status: number; body: Record<string, unknown> };

beforeEach(() => {
  refusal = { status: 422, body: { error: "too_many_sheets" } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/media/")) return new Response(JSON.stringify({ urls: { thumb: "/m/t.png" } }), { status: 200 });
    if (init?.method === "POST") return new Response(JSON.stringify(refusal.body), { status: refusal.status });
    return new Response(JSON.stringify({ sheets: plan, model: { name: "GPT Image", film_own: "same" }, gate: { open: false, reason: "refs_not_on_keyframe" },
      quote: { total: 18, views: [{ view: "front" }, { view: "front" }, { view: "front" }], waiting: 6, token: "t-18" } }), { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the copy itself", () => {
  it.each(LOCALES)("%s: each sheets refusal has its own words, none of them the generic failure", (loc) => {
    const e = dictionaries[loc].aiChat.sheets.errors as Record<string, string>;
    const texts = SHEET_CODES.map((k) => e[k]);
    for (const t of texts) {
      expect(typeof t).toBe("string");
      expect(t.trim().length).toBeGreaterThan(20);
      expect(t).not.toBe(e.failed);
    }
    expect(new Set(texts).size).toBe(texts.length);
  });

  it.each(LOCALES)("%s: the chat's brief_too_large and invalid_film_link differ from unavailable and from each other", (loc) => {
    const e = dictionaries[loc].aiChat.errors as Record<string, string>;
    const texts = CHAT_CODES.map((k) => e[k]);
    for (const t of texts) {
      expect(t.trim().length).toBeGreaterThan(20);
      expect(t).not.toBe(e.unavailable);
      expect(t).not.toBe(e.assistant_unavailable);
    }
    expect(new Set(texts).size).toBe(2);
  });

  it("Uzbek uses ʻ (U+02BB) and ʼ (U+02BC), never an ASCII or typographic apostrophe, in every one of them", () => {
    const uz = dictionaries.uz.aiChat;
    const all = [...SHEET_CODES.map((k) => (uz.sheets.errors as Record<string, string>)[k]), ...CHAT_CODES.map((k) => (uz.errors as Record<string, string>)[k])];
    for (const t of all) expect(t).not.toMatch(/['‘’`]/);
    // Words these sentences contain that need the letters: each is spelled with them.
    expect(all.join(" ")).toMatch(/ʻ/);
    expect(all.join(" ")).toMatch(/ʼ/);
    expect((uz.sheets.errors as Record<string, string>).too_many_sheets).toContain("varagʻi");
    expect((uz.sheets.errors as Record<string, string>).sheets_too_large).toContain("maʼlumot");
  });

  it("ru has no Latin look-alike letters inside Cyrillic words", () => {
    const ru = dictionaries.ru.aiChat;
    const all = [...SHEET_CODES.map((k) => (ru.sheets.errors as Record<string, string>)[k]), ...CHAT_CODES.map((k) => (ru.errors as Record<string, string>)[k])];
    for (const t of all) expect(t).not.toMatch(/[Ѐ-ӿ][A-Za-z]|[A-Za-z][Ѐ-ӿ]/);
  });
});

describe("the sheets panel says each refusal by name, in each language", () => {
  const mount = (loc: (typeof LOCALES)[number]) =>
    render(<I18nProvider locale={loc}><RefSheetsPanel brief={brief} sessionId={SESSION} filmId={FILM} channelSlug="chronos" /></I18nProvider>);

  for (const loc of LOCALES) {
    for (const code of SHEET_CODES) {
      it(`${loc}: ${code}`, async () => {
        const c = dictionaries[loc].aiChat.sheets;
        refusal = { status: 422, body: { error: code } };
        mount(loc);
        const prefix = c.make.split("{credits}")[0];
        const make = (await screen.findAllByRole("button")).find((b) => (b.textContent ?? "").startsWith(prefix));
        expect(make).toBeTruthy();
        fireEvent.click(make!);
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: c.confirmYes })); });
        const alert = await screen.findByRole("alert");
        expect(alert.getAttribute("data-sheets-problem")).toBe(code);
        expect(alert.textContent).toContain((c.errors as Record<string, string>)[code]);
        expect(alert.textContent).not.toContain(c.errors.failed);
      });
    }
  }
});

describe("the chat panel maps brief_too_large and invalid_film_link to their own words", () => {
  const panel = readFileSync(join(process.cwd(), "components/brain/NightshiftAiPanel.tsx"), "utf8");
  it("each is returned by its own branch, before the generic fallback", () => {
    const generic = panel.lastIndexOf("return c.errors.unavailable;\n  };");
    expect(generic).toBeGreaterThan(0);
    for (const k of CHAT_CODES) {
      const at = panel.indexOf(`if (e === "${k}") return c.errors.${k};`);
      expect(at).toBeGreaterThan(0);
      expect(at).toBeLessThan(generic);
    }
  });

  it("brief_too_large offers no Retry (the same press meets the same plan); invalid_film_link may be pressed again", () => {
    const noRetry = panel.slice(panel.indexOf("const NO_RETRY = ["), panel.indexOf("];", panel.indexOf("const NO_RETRY = [")));
    expect(noRetry).toContain('"brief_too_large"');
  });
});
