// @vitest-environment jsdom
/**
 * The Models hub after Pixel's second pass on PR #1268: what each finding would break if it came back.
 *
 *   H2  the balance form's --oa-* custom properties undefined outside `.oa`: invalid borders and backgrounds, inputs and the
 *       Save chip that draw nothing, and controls under 40 px to tap;
 *   M5  the price table's scroll cue interpolating --workspace-panel, a gradient in the dark theme, which voids the cue;
 *   R5  a "Left" figure from our own ledger (top-ups minus spend) shown with no source, beside readings that say "None";
 *   L   the status filter's unknown option cut off at 768 px; "18 000 credits" left in English on a Russian screen.
 *
 * Synthetic rows only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { fmt } from "../lib/i18n";
import { I18nContext } from "../lib/i18n/public-context";
import { accountOf, buildHubModels, type HubInput } from "../lib/models-hub";
import type { HubDoc } from "../lib/models-hub-view";
import type { ProviderRunway } from "../lib/owner-analytics/runway";
import { coerceBalanceRows } from "../lib/owner-analytics/costs";
import { amountFigure, unitWord } from "../components/models-hub/hub-text";
import { ScrollEdges } from "../components/models-hub/ScrollEdges";

const h = vi.hoisted(() => ({ model: null as string | null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/owner/models",
  useSearchParams: () => new URLSearchParams(h.model ? { model: h.model } : {}),
}));

import { ModelsHub } from "../components/models-hub/ModelsHub";

const ROOT = path.join(__dirname, "..");
const HUB_CSS = readFileSync(path.join(ROOT, "components", "models-hub", "models-hub.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const OA_CSS = readFileSync(path.join(ROOT, "app", "(app)", "[channel]", "owner-analytics", "owner-analytics.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Every `selector { body }` with no nested braces: the inner rules of an @media block come out whole. */
function rules(css: string): { selector: string; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

const row = (id: string, provider: string, over: Record<string, unknown> = {}) => ({
  id,
  provider,
  display_name: `Lab ${id}`,
  capabilities: ["t2v"],
  availability: "ga",
  verified_at: "2026-11-01T00:00:00Z",
  verified_by: "probe",
  credit_unit: `u_${id.replace(/-/g, "_")}`,
  entitlement: null,
  spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" } },
  ...over,
});
const line = (over: Partial<ProviderRunway> = {}): ProviderRunway =>
  ({ id: "kling", name: "Kling", status: "ok", leftUsd: 80, leftNative: null, runsOut: 12, autoRecharge: false, quotaAt: null, ...over }) as ProviderRunway;

function makeDoc(input: Partial<HubInput> = {}): HubDoc {
  const base: HubInput = {
    nowMs: Date.parse("2026-12-04T00:00:00Z"),
    registry: [row("clip-a", "kling")],
    probes: [],
    prices: [{ unit: "u_clip_a", creditsPerUnit: 3, margin: 0, note: null, updatedAt: null }],
    terms: {},
    switches: { state: "off" },
    balances: [],
    runway: [line()],
    activity: [],
    providerNames: { kling: "Kling" },
    ...input,
  };
  return {
    models: buildHubModels(base),
    reads: { probes: "ok", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "ok" },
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

beforeEach(() => {
  h.model = null;
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("H2: the balance form inside the hub", () => {
  const FORM_CLASSES = ["oa-picker", "oa-slider", "oa-chip", "oa-note"];

  it("every --oa-* property the form's rules read is defined on the hub's .mh-enter, without the navy .oa theme", () => {
    const used = new Set<string>();
    for (const r of rules(OA_CSS)) {
      if (!FORM_CLASSES.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(r.selector))) continue;
      for (const m of r.body.matchAll(/var\((--oa-[\w-]+)/g)) used.add(m[1]);
    }
    // The sheet really styles the form through these: an empty set would pass for the wrong reason.
    expect([...used]).toEqual(expect.arrayContaining(["--oa-surface", "--oa-rule", "--oa-ink"]));

    const scope = rules(HUB_CSS).filter((r) => r.selector.split(",").some((s) => s.trim() === ".mh-enter"));
    const defined = new Set(scope.flatMap((r) => [...r.body.matchAll(/(--oa-[\w-]+)\s*:/g)].map((m) => m[1])));
    for (const v of used) expect(defined, v).toContain(v);
    // Mapped to the app's tokens, never to a fixed navy colour.
    for (const r of scope) for (const m of r.body.matchAll(/--oa-[\w-]+\s*:\s*([^;]+);/g)) expect(m[1]).toMatch(/^var\(--(ds|color)-/);
    expect(HUB_CSS).not.toMatch(/(^|[\s,}])\.oa(?![\w-])/);
  });

  it("the inputs and the Save chip are at least 44 px tall in the hub", () => {
    const tall = (target: RegExp) =>
      rules(HUB_CSS).some((r) => r.selector.startsWith(".mh-enter") && target.test(r.selector) && /min-height:\s*var\(--ds-control-md,\s*44px\)/.test(r.body));
    expect(tall(/\.oa-slider input/)).toBe(true);
    expect(tall(/\.oa-chip(?![\w-:])/)).toBe(true);
  });

  it("the form mounts inside .mh-enter, where those properties are defined", () => {
    h.model = "clip-a";
    show(makeDoc());
    const form = sectionEl("account").querySelector("form.oa-picker")!;
    expect(form.closest(".mh-enter")).not.toBeNull();
  });
});

describe("M5: the price table's scroll cue", () => {
  it("never puts --workspace-panel (a gradient in the dark theme) inside a gradient", () => {
    for (const r of rules(HUB_CSS)) {
      for (const g of r.body.matchAll(/(?:linear|radial|conic)-gradient\(([^;]*)/g)) expect(g[1], r.selector).not.toContain("--workspace-panel");
    }
  });

  it("marks the edges that still have content behind them, and clears them as the table scrolls", () => {
    render(
      <ScrollEdges className="mh-table-wrap" label="Prices">
        <table />
      </ScrollEdges>,
    );
    const region = screen.getByRole("region", { name: "Prices" });
    const frame = region.parentElement!;
    Object.defineProperty(region, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(region, "clientWidth", { configurable: true, value: 300 });

    act(() => {
      region.scrollLeft = 0;
      fireEvent.scroll(region);
    });
    expect(frame.hasAttribute("data-scroll-start")).toBe(false);
    expect(frame.hasAttribute("data-scroll-end")).toBe(true);

    act(() => {
      region.scrollLeft = 150;
      fireEvent.scroll(region);
    });
    expect(frame.hasAttribute("data-scroll-start")).toBe(true);
    expect(frame.hasAttribute("data-scroll-end")).toBe(true);

    act(() => {
      region.scrollLeft = 300;
      fireEvent.scroll(region);
    });
    expect(frame.hasAttribute("data-scroll-start")).toBe(true);
    expect(frame.hasAttribute("data-scroll-end")).toBe(false);
  });

  it("a table that fits marks neither edge", () => {
    render(
      <ScrollEdges label="Fits">
        <table />
      </ScrollEdges>,
    );
    const region = screen.getByRole("region", { name: "Fits" });
    Object.defineProperty(region, "scrollWidth", { configurable: true, value: 300 });
    Object.defineProperty(region, "clientWidth", { configurable: true, value: 300 });
    act(() => {
      fireEvent.scroll(region);
    });
    expect(region.parentElement!.hasAttribute("data-scroll-start")).toBe(false);
    expect(region.parentElement!.hasAttribute("data-scroll-end")).toBe(false);
  });

  it("the price table is still a named, focusable region inside the frame", () => {
    h.model = "clip-a";
    show(makeDoc());
    const wrap = sectionEl("price").querySelector(".mh-table-wrap")!;
    expect(wrap.getAttribute("tabindex")).toBe("0");
    expect(wrap.getAttribute("role")).toBe("region");
    expect(wrap.parentElement!.classList.contains("mh-scroll-frame")).toBe(true);
  });
});

describe("rule 5: whose figure 'Left' is", () => {
  it.each(["en", "ru", "uz"] as Loc[])("%s: a ledger estimate says so in words, with both readings empty", (loc) => {
    h.model = "clip-a";
    show(makeDoc({ runway: [line({ leftUsd: 80, leftNative: null, leftSource: "ledger" })] }), loc);
    const H = DICTS[loc].modelsHub.account;
    const src = sectionEl("account").querySelector("[data-left-source]")!;
    expect(src.getAttribute("data-left-source")).toBe("ledger");
    expect(src.textContent).toContain(H.leftSource.ledger);
    expect(sectionEl("account").textContent).toContain(H.none);
  });

  it("a USD figure with no native reading is the ledger's, even where the runway named no source", () => {
    expect(accountOf("kling", "kling", [line({ leftUsd: 80, leftNative: null })], []).leftSource).toBe("ledger");
  });

  it("a vendor reading and a typed one carry their own source; an unknown figure carries none", () => {
    const api = line({ leftUsd: null, leftNative: { amount: 900, unit: "credits" }, leftSource: "api" });
    expect(accountOf("kling", "kling", [api], []).leftSource).toBe("api");
    const manual = line({ leftUsd: 12, leftNative: { amount: 12, unit: "usd" }, leftSource: "manual" });
    expect(accountOf("kling", "kling", [manual], []).leftSource).toBe("manual");
    expect(accountOf("kling", "kling", [line({ leftUsd: null, leftNative: null })], []).leftSource).toBeNull();
  });

  it("a native figure whose reading recorded no source says that, never a source it guessed", () => {
    h.model = "clip-a";
    show(makeDoc({ runway: [line({ leftUsd: null, leftNative: { amount: 900, unit: "credits" } })] }));
    const src = sectionEl("account").querySelector("[data-left-source]")!;
    expect(src.getAttribute("data-left-source")).toBe("unrecorded");
    expect(src.textContent).toContain(en.modelsHub.account.leftSource.unrecorded);
  });
});

describe("the status filter's short label", () => {
  it.each(["en", "ru", "uz"] as Loc[])("%s: the option is the short label; the row keeps the reason", (loc) => {
    const H = DICTS[loc].modelsHub;
    show(makeDoc({ prices: null }), loc);
    const option = document.querySelector('option[value="price_unknown"]')!;
    expect(option.textContent).toBe(H.stateOption.price_unknown);
    expect(H.stateOption.price_unknown.length).toBeLessThan(H.state.price_unknown.length);
    expect(document.querySelector('[data-model="clip-a"]')!.textContent).toContain(H.state.price_unknown);
  });
});

describe("the vendor's credits in the reader's language", () => {
  const forms = (loc: Loc) => DICTS[loc].shell.creditUnit;

  it("ru picks кредит / кредита / кредитов by the number", () => {
    expect(unitWord("credits", 1, "ru", forms("ru"))).toBe("кредит");
    expect(unitWord("credits", 21, "ru", forms("ru"))).toBe("кредит");
    expect(unitWord("credits", 3, "ru", forms("ru"))).toBe("кредита");
    expect(unitWord("credits", 5, "ru", forms("ru"))).toBe("кредитов");
    expect(unitWord("credits", 18000, "ru", forms("ru"))).toBe("кредитов");
    expect(unitWord("credits", 2.5, "ru", forms("ru"))).toBe("кредита");
  });

  it("uz says kredit, en credit / credits; any other unit is the vendor's own label", () => {
    expect(unitWord("credits", 18000, "uz", forms("uz"))).toBe("kredit");
    expect(unitWord("credits", 1, "en", forms("en"))).toBe("credit");
    expect(unitWord("credits", 2, "en", forms("en"))).toBe("credits");
    expect(unitWord("characters", 5, "ru", forms("ru"))).toBe("characters");
    expect(amountFigure(18000, "credits", "ru", forms("ru"))).toMatch(/^18\s000 кредитов$/);
  });

  it("the account section's readings and 'Left' are in Russian on a Russian screen", () => {
    h.model = "clip-a";
    const balances = coerceBalanceRows([
      { provider: "kling", metric: "credits", remaining: 18000, total: null, unit: "credits", source: "manual", checked_at: "2026-12-01T00:00:00Z" },
    ]);
    show(makeDoc({ balances, runway: [line({ leftUsd: null, leftNative: { amount: 18000, unit: "credits" }, leftSource: "manual" })] }), "ru");
    const text = sectionEl("account").textContent!;
    expect(text).toMatch(/18\s000 кредитов/);
    expect(text).not.toMatch(/\bcredits\b/);
    expect(text).toContain(ru.modelsHub.account.leftSource.manual);
  });
});
