// @vitest-environment jsdom
/**
 * The Models hub after Pixel's audit on PR #1268: what each finding would break if it came back.
 *
 *   H1  the price list unread, and a model that may have no price reads "On sale" (row, head, Status, the filter);
 *   M1  a figure formatted by the runtime's ICU: Node prints Uzbek "3,9", Chromium "3.9", and React discards the server HTML;
 *   M2  "Balance: Unknown" beside an amount the same card shows;
 *   M5  the price table not reachable by keyboard, with nothing saying it scrolls;
 *   L6  variant names left in English on a Russian or Uzbek screen.
 *
 * Synthetic rows only.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { fmt } from "../lib/i18n";
import { I18nContext } from "../lib/i18n/public-context";
import { buildHubModels, type HubInput } from "../lib/models-hub";
import type { HubDoc } from "../lib/models-hub-view";
import type { ProviderRunway } from "../lib/owner-analytics/runway";
import { rateFigure, usdFigure } from "../components/models-hub/hub-text";
import { formatSignificant } from "../lib/number-format";

const h = vi.hoisted(() => ({ model: null as string | null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/owner/models",
  useSearchParams: () => new URLSearchParams(h.model ? { model: h.model } : {}),
}));

import { ModelsHub } from "../components/models-hub/ModelsHub";

const row = (id: string, provider: string, over: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => ({
  id,
  provider,
  display_name: `Lab ${id}`,
  capabilities: ["t2v"],
  availability: "ga",
  verified_at: "2026-11-01T00:00:00Z",
  verified_by: "probe",
  credit_unit: `u_${id.replace(/-/g, "_")}`,
  entitlement: null,
  spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" }, ...spec },
  ...over,
});

const READ_OK: HubDoc["reads"] = { probes: "ok", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "ok" };

function makeDoc(input: Partial<HubInput> = {}, reads: Partial<HubDoc["reads"]> = {}): HubDoc {
  const base: HubInput = {
    nowMs: Date.parse("2026-12-04T00:00:00Z"),
    registry: [row("clip-a", "kling")],
    probes: [],
    prices: [{ unit: "u_clip_a", creditsPerUnit: 3.9, margin: 0, note: null, updatedAt: null }],
    terms: {},
    switches: { state: "off" },
    balances: [],
    runway: [{ id: "kling", name: "Kling", status: "ok", leftUsd: 40, leftNative: null, runsOut: 12, autoRecharge: false, quotaAt: null } as ProviderRunway],
    activity: [],
    providerNames: { kling: "Kling" },
    ...input,
  };
  return {
    models: buildHubModels(base),
    reads: { ...READ_OK, ...reads },
    priceEdit: { state: "flag_off" },
    history: null,
    priceList: null,
    switchFlag: false,
    asOf: "2026-12-04T00:00:00Z",
  };
}

const DICTS = { en, ru, uz } as const;
type Loc = keyof typeof DICTS;
function show(d: HubDoc, locale: Loc = "en") {
  const ctx = { locale, t: DICTS[locale], fmt, setLocale: () => {}, full: true as const };
  return render(
    <I18nContext.Provider value={ctx}>
      <ModelsHub doc={d} />
    </I18nContext.Provider>,
  );
}
const sectionEl = (id: string) => document.querySelector(`[data-section="${id}"]`) as HTMLElement;
const PRICE_FAIL = { prices: null } as const;

beforeEach(() => {
  h.model = null;
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("H1: the price list unread", () => {
  it.each(["en", "ru", "uz"] as Loc[])("%s: the row says the sale state is unknown, never 'On sale'", (loc) => {
    const H = DICTS[loc].modelsHub;
    show(makeDoc(PRICE_FAIL, { prices: "failed" }), loc);
    const r = document.querySelector('[data-model="clip-a"]')!;
    expect(r.textContent).toContain(H.state.price_unknown);
    expect(r.textContent).not.toContain(H.state.available);
    // Unlit: a reading not taken, not a warning about the model and not "on".
    expect(r.querySelector(".ns-lamp")!.getAttribute("data-tone")).toBe("idle");
  });

  it("the head and the Status section say it, with the reason, and the to-do names the unknown price", () => {
    h.model = "clip-a";
    show(makeDoc(PRICE_FAIL, { prices: "failed" }));
    const H = en.modelsHub;
    expect(document.querySelector(".mh-model-head")!.textContent).toContain(H.state.price_unknown);
    expect(sectionEl("status").textContent).toContain(H.state.price_unknown);
    expect(sectionEl("status").textContent).toContain(H.status.reason.price_unread);
    expect(screen.getByRole("note", { name: H.needs }).textContent).toContain(H.attention.price_unknown);
  });

  it("the 'On sale' filter hides it; the 'unknown' filter, its own option, shows it", () => {
    show(makeDoc(PRICE_FAIL, { prices: "failed" }));
    const status = screen.getByRole("combobox", { name: en.modelsHub.list.status });
    fireEvent.change(status, { target: { value: "available" } });
    expect(document.querySelector('[data-model="clip-a"]')).toBeNull();
    fireEvent.change(status, { target: { value: "price_unknown" } });
    expect(document.querySelector('[data-model="clip-a"]')).not.toBeNull();
  });
});

describe("M1: figures are the same text on the server and in any browser", () => {
  it("formats by table: Uzbek and Russian use a decimal comma, English a point", () => {
    expect(rateFigure(3.9, "uz")).toBe("3,9");
    expect(rateFigure(3.9, "ru")).toBe("3,9");
    expect(rateFigure(3.9, "en")).toBe("3.9");
    // Below one credit, three significant digits: a real 0.004 never prints as a free "0".
    expect(rateFigure(0.004123, "en")).toBe("0.00412");
    expect(usdFigure(0.0035, "en")).toBe("$0.0035");
    expect(usdFigure(1234.5678, "ru")).toBe("1 235 $");
  });

  it("rounds as Intl's maximumSignificantDigits does (English, which every ICU build carries)", () => {
    const values = [0, 0.004123, 0.09996, 0.5, 1, 3.9, 12.345678, 999.95, 1234.5678, 98765.4321, 123456789];
    for (const sig of [3, 4, 6, 8]) {
      for (const v of values) {
        expect(formatSignificant(v, "en", sig), `${v} @${sig}`).toBe(new Intl.NumberFormat("en", { maximumSignificantDigits: sig }).format(v));
      }
    }
  });

  it("no hub component, nor a control the hub mounts, asks the runtime's locale data for a number or a date", () => {
    const root = path.join(__dirname, "..");
    const dir = path.join(root, "components", "models-hub");
    const files = [
      ...readdirSync(dir).filter((x) => /\.(ts|tsx)$/.test(x)).map((x) => path.join(dir, x)),
      // Mounted by HubDetail: the price editor and its history, and the terms control.
      path.join(root, "components", "credits", "CreditPricesEditor.tsx"),
      path.join(root, "components", "credits", "OwnerPriceHistory.tsx"),
      path.join(root, "components", "models", "ModelAvailabilityBoard.tsx"),
    ];
    for (const f of files) {
      const code = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/Intl\.(NumberFormat|DateTimeFormat)|toLocaleString|toLocaleDateString/);
    }
  });

  it("the Uzbek price table prints the comma the server printed", () => {
    h.model = "clip-a";
    show(makeDoc(), "uz");
    expect(sectionEl("price").querySelector("tbody td.mh-num")!.textContent).toBe("3,9");
  });
});

describe("M2: the runway unknown beside a known balance", () => {
  const unknownRunway = { runway: [{ id: "kling", name: "Kling", status: "unknown", leftUsd: 40, leftNative: null, runsOut: null, autoRecharge: false, quotaAt: null } as ProviderRunway] };

  it("the row says 'Runway unknown', the card says the amount is known, and nothing says the balance is unknown", () => {
    h.model = "clip-a";
    show(makeDoc(unknownRunway));
    const H = en.modelsHub;
    expect(document.querySelector('[data-model="clip-a"]')!.textContent).toContain(H.balance.runwayUnknown);
    const account = sectionEl("account");
    const balanceRow = [...account.querySelectorAll(".mh-def")].find((d) => d.querySelector("dt")!.textContent === H.account.status)!;
    expect(balanceRow.querySelector("dd")!.textContent).toBe(H.account.runwayUnknown);
    expect(account.textContent).toContain("$40");
    const flags = screen.getByRole("note", { name: H.needs }).textContent!;
    expect(flags).toContain(H.attention.runway_unknown);
    expect(flags).not.toContain(H.attention.balance_unknown);
  });

  it("with no amount anywhere, the balance itself is still unknown", () => {
    h.model = "clip-a";
    show(makeDoc({ runway: [] }));
    const H = en.modelsHub;
    expect(document.querySelector('[data-model="clip-a"]')!.textContent).toContain(H.balance.unknown);
    expect(screen.getByRole("note", { name: H.needs }).textContent).toContain(H.attention.balance_unknown);
  });
});

describe("M5: the price table", () => {
  it("is a named, focusable scroll region", () => {
    h.model = "clip-a";
    show(makeDoc());
    const wrap = sectionEl("price").querySelector(".mh-table-wrap")!;
    expect(wrap.getAttribute("tabindex")).toBe("0");
    expect(wrap.getAttribute("role")).toBe("region");
    expect(wrap.getAttribute("aria-label")).toBe(`${en.modelsHub.sections.price} · ${en.common.scrollTable}`);
    expect(wrap.classList.contains("scroll-focus")).toBe(true);
  });
});

describe("L6: variant names", () => {
  const audioModel = {
    registry: [row("clip-a", "kling", {}, { audio_out: true, pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, variants: { by: "audio" } } })],
    prices: [
      { unit: "u_clip_a", creditsPerUnit: 2, margin: 0, note: null, updatedAt: null },
      { unit: "u_clip_a_silent", creditsPerUnit: 2, margin: 0, note: null, updatedAt: null },
      { unit: "u_clip_a_audio", creditsPerUnit: 3, margin: 0, note: null, updatedAt: null },
    ],
  };
  it.each(["ru", "uz"] as Loc[])("%s: the sound variants are in the screen's language", (loc) => {
    h.model = "clip-a";
    show(makeDoc(audioModel), loc);
    const names = [...sectionEl("price").querySelectorAll("tbody th > span:first-child")].map((s) => s.textContent);
    const P = DICTS[loc].modelsHub.priceSec.parts;
    expect(names).toEqual([DICTS[loc].modelsHub.priceSec.baseRow, P.silent, P.audio]);
  });
});
