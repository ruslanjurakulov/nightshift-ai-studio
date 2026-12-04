// @vitest-environment jsdom
/**
 * The Models hub screen's states, and the write controls it mounts, driven like a person would.
 *
 * What would break: an empty registry or a filter that matches nothing leaving a dead end; an unknown or hostile ?model= crashing
 * the screen; the back key dropping keyboard focus on the page body; a section's Retry doing anything but asking the server for a
 * fresh page (no fetch, no write); a double press sending two writes; an ended session read as success or as a server error; a
 * price the server calls big saved without the typed confirmation; a switch-off sent without the preview and the confirmation;
 * Russian or Uzbek screens leaking English. Synthetic rows only; every route and body is asserted exactly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { jsonRes } from "./helpers/response";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { fmt } from "../lib/i18n";
import { I18nContext } from "../lib/i18n/public-context";
import { buildHubModels, sortHubModels, type HubInput } from "../lib/models-hub";
import { coerceSwitchDoc } from "../lib/model-switch";
import { SESSION_ENDED_EVENT } from "../lib/operator-post";
import { priceTypedFigure } from "../lib/confirm-tier";
import type { HubDoc } from "../lib/models-hub-view";
import type { ProviderRunway } from "../lib/owner-analytics/runway";

const h = vi.hoisted(() => ({ model: null as string | null, fetch: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/owner/models",
  useSearchParams: () => new URLSearchParams(h.model ? { model: h.model } : {}),
}));
vi.mock("@/lib/supabase/client", () => ({
  // The hub's price editor must never write the table directly: any call here fails the test.
  createClient: () => {
    throw new Error("the hub must not use the browser Supabase client to write");
  },
}));

import { ModelsHub } from "../components/models-hub/ModelsHub";

const row = (id: string, provider: string, over: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) => ({
  id,
  provider,
  display_name: `Lab ${id}`,
  capabilities: [provider === "elevenlabs" ? "tts" : "t2v"],
  availability: "ga",
  verified_at: "2026-11-01T00:00:00Z",
  verified_by: "probe",
  credit_unit: `u_${id.replace(/-/g, "_")}`,
  entitlement: null,
  spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" }, ...spec },
  ...over,
});

const SWITCH_DOC = coerceSwitchDoc({
  enforced: true,
  auto_suggest: false,
  suggest_threshold: 3,
  suggest_window_minutes: 60,
  providers: [
    {
      provider: "kling",
      switch: null,
      hidden: false,
      models: [{ id: "clip-a", display_name: "Lab clip-a", capabilities: ["t2v"], availability: "ga", switch: null, hidden: false }],
    },
  ],
  alerts: [],
  log: [],
})!;

type DocOver = { input?: Partial<HubInput>; doc?: Partial<HubDoc> };
function makeDoc({ input = {}, doc = {} }: DocOver = {}): HubDoc {
  const base: HubInput = {
    nowMs: Date.parse("2026-12-04T00:00:00Z"),
    registry: [row("clip-a", "kling"), row("voice-b", "elevenlabs", { verified_at: null })],
    probes: [],
    prices: [
      { unit: "u_clip_a", creditsPerUnit: 4, margin: 0, note: null, updatedAt: null },
      { unit: "u_voice_b", creditsPerUnit: 1, margin: 0, note: null, updatedAt: null },
    ],
    terms: {},
    switches: { state: "off" },
    balances: [],
    runway: [{ id: "elevenlabs", name: "ElevenLabs", status: "ok", leftUsd: null, leftNative: { amount: 900, unit: "credits" }, runsOut: 20, autoRecharge: false, quotaAt: null } as ProviderRunway],
    activity: [],
    providerNames: { kling: "Kling", elevenlabs: "ElevenLabs" },
    ...input,
  };
  return {
    models: sortHubModels(buildHubModels(base)),
    reads: { probes: "ok", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "ok" },
    priceEdit: { state: "flag_off" },
    history: null,
    priceList: null,
    switchFlag: false,
    asOf: "2026-12-04T00:00:00Z",
    ...doc,
  };
}

const DICTS = { en, ru, uz } as const;
type Loc = keyof typeof DICTS;
function show(d: HubDoc = makeDoc(), locale: Loc = "en") {
  const ctx = { locale, t: DICTS[locale], fmt, setLocale: () => {}, full: true as const };
  const ui = () => (
    <I18nContext.Provider value={ctx}>
      <ModelsHub doc={d} />
    </I18nContext.Provider>
  );
  const r = render(ui());
  // useSearchParams is mocked: a "navigation" is setting h.model and drawing again, as Next does after pushState.
  return { ...r, navigate: (model: string | null) => act(() => { h.model = model; r.rerender(ui()); }) };
}
const tap = async (el: Element) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const sent = (n = 0) => {
  const [url, init] = h.fetch.mock.calls[n] as [string, RequestInit];
  return { url, method: init?.method, body: init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>) };
};
const sectionEl = (id: string) => document.querySelector(`[data-section="${id}"]`) as HTMLElement;
const sheet = () => screen.getByRole("alertdialog");
const H = en.modelsHub;
/** The mark ModelsHub puts on an entry it pushed from the list (components/models-hub/ModelsHub.tsx FROM_LIST). */
const FROM_LIST = { nsModelsHubFromList: true };

beforeEach(() => {
  h.model = null;
  h.fetch.mockReset().mockImplementation(async () => jsonRes({ ok: true }));
  h.refresh.mockReset();
  vi.stubGlobal("fetch", h.fetch);
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── states ──────────────────────────────────────────────────────────────────

describe("states of the list", () => {
  it("an empty registry draws the 'nothing' state, a 0 of 0 count, and no Clear (there is nothing to clear)", () => {
    show(makeDoc({ input: { registry: [] } }));
    expect(screen.getByText(H.list.none)).toBeTruthy();
    expect(screen.getByText(fmt(H.list.count, { shown: 0, total: 0 }))).toBeTruthy();
    expect(screen.queryByText(H.list.clear)).toBeNull();
    // The provider and capability filters offer only "all".
    expect((screen.getByRole("combobox", { name: H.list.provider }) as HTMLSelectElement).options).toHaveLength(1);
  });

  it("a filter combination that matches nothing offers Clear, and Clear resets every filter, not only the search", async () => {
    show();
    fireEvent.change(screen.getByRole("combobox", { name: H.list.provider }), { target: { value: "elevenlabs" } });
    fireEvent.change(screen.getByRole("combobox", { name: H.list.capability }), { target: { value: "t2v" } });
    expect(document.querySelectorAll("[data-model]")).toHaveLength(0);
    expect(screen.getByText(H.list.none)).toBeTruthy();
    await tap(screen.getByRole("button", { name: H.list.clear }));
    expect(document.querySelectorAll("[data-model]")).toHaveLength(2);
    // Clear is unmounted with the empty state: focus goes to the search, not to <body>.
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    expect((screen.getByRole("combobox", { name: H.list.provider }) as HTMLSelectElement).value).toBe("all");
    expect((screen.getByRole("combobox", { name: H.list.capability }) as HTMLSelectElement).value).toBe("all");
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });

  it("'needs attention' plus a status that no flagged model has matches nothing, and says so", async () => {
    show();
    await tap(screen.getByRole("button", { name: new RegExp(H.list.attention) }));
    fireEvent.change(screen.getByRole("combobox", { name: H.list.status }), { target: { value: "plan_gated" } });
    expect(screen.getByText(H.list.none)).toBeTruthy();
    expect(screen.getByText(fmt(H.list.count, { shown: 0, total: 2 }))).toBeTruthy();
  });

  it("the count is announced politely as the search narrows", () => {
    show();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "voice" } });
    const count = screen.getByText(fmt(H.list.count, { shown: 1, total: 2 }));
    expect(count.getAttribute("aria-live")).toBe("polite");
  });
});

describe("an unknown ?model=", () => {
  it.each([
    ["a retired id", "gone-z"],
    ["markup", '<img src=x onerror="alert(1)">'],
    ["a very long id", "z".repeat(2000)],
    ["Unicode", "модель-ʻ-😀"],
  ])("%s: says it was not found, offers the way back, and injects nothing", async (_n, id) => {
    h.model = id;
    show();
    const msg = screen.getByText(fmt(H.notFound, { id }));
    expect(msg).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(H.back)).toBeTruthy();
    // The list is still there to choose from.
    expect(document.querySelectorAll("[data-model]")).toHaveLength(2);
  });
});

describe("keyboard", () => {
  it("every row is a real link (Enter opens it natively), the chosen row is marked aria-current", () => {
    h.model = "clip-a";
    show();
    const rows = [...document.querySelectorAll<HTMLAnchorElement>("a[data-model]")];
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.getAttribute("href")).toBe(`/owner/models?model=${encodeURIComponent(r.dataset.model!)}`);
    expect(rows.find((r) => r.dataset.model === "clip-a")!.getAttribute("aria-current")).toBe("true");
  });

  it("a modified click (open in a new tab) is left to the browser: no pushState", async () => {
    show();
    const row = document.querySelector('[data-model="clip-a"]')!;
    // jsdom cannot navigate: stop the default after React had its say, and remember whether React stopped it first.
    let preventedByHub: boolean | null = null;
    const stop = (e: Event) => {
      preventedByHub = e.defaultPrevented;
      e.preventDefault();
    };
    document.addEventListener("click", stop);
    await act(async () => {
      fireEvent.click(row, { ctrlKey: true });
    });
    document.removeEventListener("click", stop);
    expect(preventedByHub).toBe(false);
    expect(window.history.pushState).not.toHaveBeenCalled();
  });

  // Phone flow: the list is display:none while a model is open, so the row that opened it cannot hold focus. When the back key
  // takes the owner back, focus must land on that row again, not on <body> (the back key itself is unmounted by then).
  it("BUG (a11y, phone): the back key returns keyboard focus to the row that opened the model", async () => {
    const { navigate } = show();
    const row = document.querySelector<HTMLAnchorElement>('[data-model="voice-b"]')!;
    row.focus();
    await tap(row);
    expect(window.history.pushState).toHaveBeenCalledWith(FROM_LIST, "", "/owner/models?model=voice-b");
    navigate("voice-b");
    // The entry the tap pushed carries the list mark; the back key is then the browser's Back, whose popstate redraws the list.
    vi.spyOn(window.history, "state", "get").mockReturnValue({ ...FROM_LIST });
    const goBack = vi.spyOn(window.history, "back").mockImplementation(() => navigate(null));
    const back = screen.getByText(H.back).closest("a")!;
    back.focus();
    await tap(back);
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.querySelector('[data-model="voice-b"]'));
  });
});

// One list -> model -> back key round trip must leave one entry behind, so one browser Back then leaves the page. Pushing the
// list again stacked [list, model, list]: Back returned to the model the owner had just closed.
describe("the back key and the browser's history", () => {
  it("after opening a model from the list, it goes back (no new entry, no replace)", async () => {
    const { navigate } = show();
    await tap(document.querySelector('[data-model="clip-a"]')!);
    navigate("clip-a");
    vi.spyOn(window.history, "state", "get").mockReturnValue({ ...FROM_LIST, __NA: true });
    const goBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    await tap(screen.getByText(H.back).closest("a")!);
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    expect(window.history.pushState).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["opened from a link or a refresh (no list behind it)", null],
    ["an entry Next wrote, without the list mark", { __NA: true }],
  ])("%s: replaces the address, never goes back out of the page or pushes", async (_n, state) => {
    h.model = "clip-a";
    show();
    vi.spyOn(window.history, "state", "get").mockReturnValue(state);
    const goBack = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => {});
    await tap(screen.getByText(H.back).closest("a")!);
    expect(goBack).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledWith(null, "", "/owner/models");
    expect(window.history.pushState).not.toHaveBeenCalled();
  });

  it("a row chosen while another model is open is not marked: its entry before is that model, not the list", async () => {
    h.model = "clip-a";
    show();
    await tap(document.querySelector('[data-model="voice-b"]')!);
    expect(window.history.pushState).toHaveBeenCalledWith(null, "", "/owner/models?model=voice-b");
  });
});

describe("a section's Retry", () => {
  const failed = makeDoc({
    input: { activity: null, probes: null },
    doc: { reads: { probes: "failed", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "failed" } },
  });

  it("asks the server for the page again (router.refresh), fetches nothing and writes nothing", async () => {
    h.model = "clip-a";
    show(failed);
    const failures = sectionEl("failures");
    await tap(within(failures).getByRole("button", { name: en.common.retry }));
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("each failed section has its own Retry, and the sections that read fine have none", () => {
    h.model = "clip-a";
    show(failed);
    expect(within(sectionEl("failures")).getAllByRole("button", { name: en.common.retry })).toHaveLength(1);
    expect(within(sectionEl("verify")).getAllByRole("button", { name: en.common.retry })).toHaveLength(1);
    for (const ok of ["price", "vendor", "terms"]) expect(within(sectionEl(ok)).queryByRole("button", { name: en.common.retry })).toBeNull();
  });

  it("a missing migration is not a failure: no Retry, the 'not installed' words instead", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: null }, doc: { reads: { probes: "ok", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "missing" } } }));
    const f = sectionEl("failures");
    expect(within(f).queryByRole("button", { name: en.common.retry })).toBeNull();
    expect(f.textContent).toContain(H.failures.missing);
  });
});

describe("a long name or id", () => {
  it("is drawn whole (no truncation in the DOM) in the row and the detail title", () => {
    const name = "Ü".repeat(240);
    const id = `m-${"q".repeat(60)}`;
    h.model = id;
    show(makeDoc({ input: { registry: [row(id, "kling", { display_name: name })], prices: [] } }));
    expect(document.querySelector(`[data-model="${id}"] .mh-row-name`)!.textContent).toBe(name);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(name);
    expect(screen.getByText(id, { selector: ".mh-mono" })).toBeTruthy();
  });
});

// ── write controls ──────────────────────────────────────────────────────────

describe("availability, mounted in the hub", () => {
  it("a double press sends one request", async () => {
    let release!: () => void;
    h.fetch.mockImplementation(() => new Promise((ok) => (release = () => ok(jsonRes({ ok: true })))));
    h.model = "clip-a";
    show();
    // Two presses are two browser tasks: React draws between them, as it does in a real browser.
    await tap(screen.getByRole("radio", { name: en.models.avail_hidden }));
    await tap(screen.getByRole("radio", { name: en.models.avail_hidden }));
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual({ url: "/api/models/availability", method: "POST", body: { id: "clip-a", availability: "hidden" } });
    await act(async () => release());
  });

  it("an ended session (401) says to sign in again, announces it, and is not a success", async () => {
    h.fetch.mockImplementation(async () => jsonRes({ error: "unauthorized" }, 401));
    const ended = vi.fn();
    window.addEventListener(SESSION_ENDED_EVENT, ended);
    h.model = "clip-a";
    show();
    await tap(screen.getByRole("radio", { name: en.models.avail_hidden }));
    expect(screen.getByText(en.ownerTruth.sessionEnded)).toBeTruthy();
    expect(ended).toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
    window.removeEventListener(SESSION_ENDED_EVENT, ended);
  });
});

describe("refresh balances, mounted in the hub", () => {
  it("a double press sends one POST with no body", async () => {
    let release!: () => void;
    h.fetch.mockImplementation(() => new Promise((ok) => (release = () => ok(jsonRes({ ok: true })))));
    h.model = "voice-b";
    show();
    await tap(screen.getByRole("button", { name: H.account.refresh }));
    await tap(screen.getByRole("button", { name: H.account.refreshing }));
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual({ url: "/api/billing/refresh", method: "POST", body: undefined });
    await act(async () => release());
    expect(screen.getByText(H.account.refreshQueued)).toBeTruthy();
  });

  it("an ended session says to sign in again, never 'queued'", async () => {
    h.fetch.mockImplementation(async () => jsonRes({ error: "unauthorized" }, 401));
    h.model = "voice-b";
    show();
    await tap(screen.getByRole("button", { name: H.account.refresh }));
    expect(screen.getByText(en.ownerTruth.sessionEnded)).toBeTruthy();
    expect(screen.queryByText(H.account.refreshQueued)).toBeNull();
  });

  it("a sign-in page served with 200 (a followed redirect) is a failure, not 'queued'", async () => {
    h.fetch.mockImplementation(async () => new Response("<html>sign in</html>", { status: 200, headers: { "content-type": "text/html" } }));
    h.model = "voice-b";
    show();
    await tap(screen.getByRole("button", { name: H.account.refresh }));
    expect(screen.queryByText(H.account.refreshQueued)).toBeNull();
    expect(screen.getByText(en.ownerTruth.sessionEnded)).toBeTruthy();
  });
});

describe("the price editor, mounted in the hub while NIGHTSHIFT_OWNER_RPC is on", () => {
  const priceDoc = () =>
    makeDoc({
      doc: {
        priceEdit: { state: "on", maxRatio: 3 },
        history: { state: "ok", entries: [] },
        priceList: [
          { unit: "u_clip_a", creditsPerUnit: 4, margin: 0, note: null, updatedAt: null },
          { unit: "u_voice_b", creditsPerUnit: 1, margin: 0, note: null, updatedAt: null },
        ],
      },
    });
  const price = () => within(sectionEl("price"));
  const fill = (rate: string) => {
    fireEvent.change(price().getByPlaceholderText(en.credits.unitPh), { target: { value: "u_clip_a" } });
    fireEvent.change(price().getByPlaceholderText(en.credits.ratePh), { target: { value: rate } });
    fireEvent.change(price().getByPlaceholderText(en.credits.marginPh), { target: { value: "0" } });
  };

  it("lists only this model's rows (not another model's price)", () => {
    h.model = "clip-a";
    show(priceDoc());
    expect(sectionEl("price").textContent).toContain("u_clip_a");
    expect(sectionEl("price").textContent).not.toContain("u_voice_b");
  });

  it("a 409 confirm_required opens the big-change sheet with the server's figures; nothing saves until it is typed", async () => {
    h.fetch
      .mockImplementationOnce(async () => jsonRes({ ok: false, error: "confirm_required", rate_ratio: 4, charged_ratio: 4, max_ratio: 3 }, 409))
      .mockImplementation(async () => jsonRes({ ok: true }));
    h.model = "clip-a";
    show(priceDoc());
    fill("5"); // 4 -> 5: not big on this screen
    await tap(price().getByRole("button", { name: en.credits.savePrice }));
    expect(h.fetch).not.toHaveBeenCalled();
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.priceSaveConfirm }));
    expect(sent(0)).toEqual({ url: "/api/owner/prices", method: "POST", body: { action: "set", unit: "u_clip_a", rate: 5, margin: 0, confirm: false } });
    expect(sheet().textContent).toContain("rate ×4, charged ×4");
    const key = within(sheet()).getByRole("button", { name: en.ownerRpc.prices.bigConfirm });
    expect(key.hasAttribute("disabled")).toBe(true);
    fireEvent.click(key);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    // What the sheet asks to be typed: the new figure when it is worth typing, else the word.
    const typed = priceTypedFigure({ rate: 4, margin: 0, charged: 4 }, { rate: 5, margin: 0, charged: 5 }) ?? en.ownerRpc.prices.bigWord;
    expect(sheet().textContent).toContain(fmt(en.ownerSafety.typeToConfirm, { word: typed }));
    fireEvent.change(within(sheet()).getByRole("textbox"), { target: { value: typed } });
    await tap(key);
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(sent(1)).toEqual({ url: "/api/owner/prices", method: "POST", body: { action: "set", unit: "u_clip_a", rate: 5, margin: 0, confirm: true } });
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  it("an ended session during the save is shown in the sheet in plain words, and nothing refreshes", async () => {
    h.fetch.mockImplementation(async () => jsonRes({ error: "unauthorized" }, 401));
    h.model = "clip-a";
    show(priceDoc());
    fill("4.5");
    await tap(price().getByRole("button", { name: en.credits.savePrice }));
    await tap(within(sheet()).getByRole("button", { name: en.ownerSafety.priceSaveConfirm }));
    expect(sheet().textContent).toContain(en.ownerTruth.sessionEnded);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("a double press on the sheet's key sends one save", async () => {
    let release!: () => void;
    h.fetch.mockImplementation(() => new Promise((ok) => (release = () => ok(jsonRes({ ok: true })))));
    h.model = "clip-a";
    show(priceDoc());
    fill("4.5");
    await tap(price().getByRole("button", { name: en.credits.savePrice }));
    const key = within(sheet()).getByRole("button", { name: en.ownerSafety.priceSaveConfirm });
    await tap(key);
    await tap(key);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await act(async () => release());
  });
});

describe("the owner switch, mounted in the hub while NIGHTSHIFT_MODEL_SWITCH is on", () => {
  const switchDoc = () => makeDoc({ input: { switches: { state: "ok", doc: SWITCH_DOC } }, doc: { switchFlag: true } });
  const status = () => within(sectionEl("status"));
  const PREVIEW = { ok: true, models: 1, queued: 2, running: 1, waiting: 3, in_flight: 1 };

  beforeEach(() => {
    h.fetch.mockImplementation(async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}"));
      if (b.action === "preview") return jsonRes(PREVIEW);
      return jsonRes({ ok: true, jobs_stopped: 3, in_flight: 1, remaining: 0 });
    });
  });

  const openModelOff = async () => {
    const btn = status().getByRole("button", { name: fmt(en.modelSwitch.switchLabel, { name: "Lab clip-a", state: en.modelSwitch.stateOn }) });
    await tap(btn);
    fireEvent.change(status().getByLabelText(en.modelSwitch.reasonLabel), { target: { value: "out_of_funds" } });
  };

  it("OFF: the first press only opens the form; Review asks the preview, the sheet shows its counts, confirm sends confirm:true", async () => {
    h.model = "clip-a";
    show(switchDoc());
    await openModelOff();
    expect(h.fetch).not.toHaveBeenCalled();
    await tap(status().getByRole("button", { name: en.modelSwitch.form.review }));
    expect(sent(0)).toEqual({ url: "/api/owner/model-switch", method: "POST", body: { action: "preview", scope: "model", target: "clip-a" } });
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const dlg = sheet();
    expect(dlg.textContent).toContain(fmt(en.modelSwitch.confirmOff.title, { name: "Lab clip-a" }));
    expect(within(dlg).getByText(en.modelSwitch.confirmOff.waiting).parentElement!.textContent).toContain("3");
    await tap(within(dlg).getByRole("button", { name: en.modelSwitch.confirmOff.confirm }));
    expect(sent(1)).toEqual({
      url: "/api/owner/model-switch",
      method: "POST",
      body: { action: "set", scope: "model", target: "clip-a", enabled: false, reason: "out_of_funds", confirm: true },
    });
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it("a double press on Review sends one preview", async () => {
    let release!: () => void;
    h.fetch.mockImplementation(() => new Promise((ok) => (release = () => ok(jsonRes(PREVIEW)))));
    h.model = "clip-a";
    show(switchDoc());
    await openModelOff();
    const review = status().getByRole("button", { name: en.modelSwitch.form.review });
    await tap(review);
    await tap(review);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await act(async () => release());
  });

  it("an ended session on the preview switches nothing and says to sign in again", async () => {
    h.fetch.mockImplementation(async () => jsonRes({ error: "unauthorized" }, 401));
    h.model = "clip-a";
    show(switchDoc());
    await openModelOff();
    await tap(status().getByRole("button", { name: en.modelSwitch.form.review }));
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const line = sectionEl("status").querySelector(".mh-msg")!.textContent!;
    expect(line).toContain(en.modelSwitch.confirmOff.previewFailed);
    expect(line).toContain(en.ownerTruth.sessionEnded);
  });

  it("cancelling the sheet sends nothing after the preview", async () => {
    h.model = "clip-a";
    show(switchDoc());
    await openModelOff();
    await tap(status().getByRole("button", { name: en.modelSwitch.form.review }));
    await tap(within(sheet()).getByRole("button", { name: en.ux.confirmCancel }));
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });
});

// ── i18n ────────────────────────────────────────────────────────────────────

/** Every string leaf of a dictionary slice, by its dotted path. */
function leaves(o: unknown, path = ""): [string, string][] {
  if (typeof o === "string") return [[path, o]];
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  return [];
}

describe("Russian and Uzbek", () => {
  it.each(["ru", "uz"] as const)("%s: the modelsHub slice has every English key, none empty", (loc) => {
    const want = new Map(leaves(en.modelsHub));
    const have = new Map(leaves(DICTS[loc].modelsHub));
    const missing = [...want.keys()].filter((k) => !have.has(k));
    const empty = [...have.entries()].filter(([, v]) => v.trim() === "").map(([k]) => k);
    expect(missing).toEqual([]);
    expect(empty).toEqual([]);
    // Same placeholders, so fmt never leaves a {name} on screen.
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(",");
    const wrong = [...want.entries()].filter(([k, v]) => have.has(k) && ph(have.get(k)!) !== ph(v)).map(([k]) => k);
    expect(wrong).toEqual([]);
  });

  // A string identical in English and the other language (a code, "ElevenLabs", "—") is not a leak; any other English hub, switch
  // or common string on a ru/uz screen is.
  const englishOnly = (loc: Loc) => {
    const other = new Set(
      [...leaves(DICTS[loc].modelsHub), ...leaves(DICTS[loc].modelSwitch), ...leaves(DICTS[loc].common), ...leaves(DICTS[loc].models)].map(([, v]) => v),
    );
    return [...leaves(en.modelsHub), ...leaves(en.modelSwitch), ...leaves(en.common), ...leaves(en.models)]
      .map(([, v]) => v)
      .filter((v) => !other.has(v) && !/\{\w+\}/.test(v) && v.length >= 4);
  };

  /** The English string as words on screen, not as part of a code ("second" inside "render_seconds" is a code). */
  const shows = (text: string, s: string) =>
    new RegExp(`(^|[^\\p{L}\\p{N}_])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}_])`, "u").test(text);

  it.each(["ru", "uz"] as const)("%s: the list and every detail section, flags on and reads failing, show no English and no raw {placeholder}", (loc) => {
    h.model = "clip-a";
    const d = makeDoc({
      input: {
        switches: { state: "ok", doc: SWITCH_DOC },
        activity: [{ model: "clip-a", unit: "second", jobs: 3, completed: 1, failed: 2, quotaFailed: 1, units: 1, unitsCounted: 1, firstAt: null, lastAt: "2026-12-01T00:00:00Z", lastStatus: "failed", lastErrorCode: "quota", lastOkAt: null, lastQuotaAt: "2026-12-01T00:00:00Z" }],
        probes: [{ model_id: "clip-a", ok: false, error_code: "auth", capability: "t2v", created_at: "2026-12-01T00:00:00Z" }],
      },
      doc: {
        switchFlag: true,
        reads: { probes: "ok", prices: "ok", terms: "ok", balances: "failed", runway: "ok", activity: "ok" },
        priceEdit: { state: "on", maxRatio: 3 },
        history: { state: "ok", entries: [] },
        priceList: [{ unit: "u_clip_a", creditsPerUnit: 4, margin: 0, note: null, updatedAt: null }],
      },
    });
    show(d, loc);
    const text = document.body.textContent ?? "";
    const leaked = englishOnly(loc).filter((s) => shows(text, s));
    expect(leaked).toEqual([]);
    expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
    // Spot check the hub's own words are the language's own.
    expect(text).toContain(DICTS[loc].modelsHub.sections.failures);
    expect(text).toContain(DICTS[loc].modelsHub.failures.cause.quota);
  });

  it.each(["ru", "uz"] as const)("%s: the not-found, no-match and pick states show no English", (loc) => {
    h.model = "gone-z";
    show(makeDoc(), loc);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing-matches" } });
    const text = document.body.textContent ?? "";
    expect(text).toContain(fmt(DICTS[loc].modelsHub.notFound, { id: "gone-z" }));
    expect(text).toContain(DICTS[loc].modelsHub.list.none);
    expect(englishOnly(loc).filter((s) => shows(text, s))).toEqual([]);
  });
});

// ── the review's fixes (Sentinel's M2, M3, M4/L7, M1, P1, L8, #13) ───────────

const act0 = (model: string, over: Record<string, unknown>) => ({
  model, unit: "second", jobs: 4, completed: 3, failed: 1, quotaFailed: 0, units: 20, unitsCounted: 4,
  firstAt: "2026-11-10T00:00:00Z", lastAt: "2026-12-01T00:00:00Z", lastStatus: "failed", lastErrorCode: "unavailable",
  lastOkAt: "2026-11-30T00:00:00Z", lastQuotaAt: null, ...over,
});

describe("recent failures, as 0184 really answers", () => {
  it("M3: a refusal met only while routing is shown in the detail and the row, never 'no jobs'", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: [act0("clip-a", { jobs: 0, completed: 0, failed: 0, lastAt: null, lastStatus: null, lastErrorCode: null, lastOkAt: null, lastQuotaAt: "2026-12-03T22:00:00Z" })] } }));
    const f = sectionEl("failures");
    expect(f.textContent).not.toContain(H.failures.noJobs);
    expect(f.querySelector("[data-routed-refusal]")).not.toBeNull();
    const row = document.querySelector('[data-model="clip-a"]')!;
    expect(row.textContent).toContain(H.list.refused.split("{when}")[0].trim());
  });

  it("M3: no job and no refusal is still 'no jobs'", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: [] } }));
    expect(sectionEl("failures").textContent).toContain(H.failures.noJobs);
  });

  it("M2: failures in the period but a newest job that did not fail: never 'not in this period' beside 'Failed 7'", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: [act0("clip-a", { jobs: 10, completed: 3, failed: 7, lastStatus: "completed", lastErrorCode: null })] } }));
    const f = sectionEl("failures");
    expect(f.querySelector("[data-earlier-errors]")?.textContent).toBe(H.failures.earlierErrors);
    expect(f.textContent).not.toContain(H.failures.never + H.failures.lastOk);
  });

  it("M2: with no failure at all, the newest error is 'not in this period'", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: [act0("clip-a", { jobs: 3, completed: 3, failed: 0, lastStatus: "completed", lastErrorCode: null })] } }));
    const f = sectionEl("failures");
    expect(f.querySelector("[data-earlier-errors]")).toBeNull();
    expect(within(f).getAllByText(H.failures.never).length).toBeGreaterThan(0);
  });

  it("M2: jobs ran but the newest one's status did not come back: 'unknown', not 'not in this period'", () => {
    h.model = "clip-a";
    show(makeDoc({ input: { activity: [act0("clip-a", { jobs: 2, completed: 2, failed: 0, lastStatus: null, lastErrorCode: null })] } }));
    expect(within(sectionEl("failures")).getByText(H.failures.statusUnknown)).toBeTruthy();
  });
});

describe("reads that stopped at a ceiling (M4, L7)", () => {
  it("a model absent from a truncated probe read says 'none among the newest N' and 'last probe: unknown'", () => {
    h.model = "voice-b";
    show(makeDoc({ input: { probes: [{ model_id: "clip-a", ok: true, error_code: null, capability: "t2v", created_at: "2026-12-01T00:00:00Z" }] }, doc: { limits: { probes: 20000 } } }));
    const v = sectionEl("verify");
    expect(v.textContent).toContain(fmt(H.verify.noneTruncated, { n: 20000 }));
    expect(v.textContent).toContain(H.verify.lastUnknown);
    expect(v.textContent).not.toContain(H.verify.none);
  });

  it("a complete probe read with nothing for the model still says 'no probe has run'", () => {
    h.model = "voice-b";
    show(makeDoc({ doc: { limits: { probes: null } } }));
    expect(sectionEl("verify").textContent).toContain(H.verify.none);
  });

  it("a price history cut at 200 with none of this model's units says 'none among the newest 200'", () => {
    h.model = "clip-a";
    const entries = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, at: "2026-11-01T00:00:00Z", unit: "other_unit", action: "set" as const, oldRate: 1, oldMargin: 0, newRate: 2, newMargin: 0, reason: null, source: "rpc" as const }));
    show(makeDoc({ doc: { priceEdit: { state: "on", maxRatio: 3 }, history: { state: "ok", entries, truncated: true, limit: 200 }, priceList: [{ unit: "u_clip_a", creditsPerUnit: 4, margin: 0, note: null, updatedAt: null }] } }));
    const p = sectionEl("price");
    expect(p.querySelector('[data-history="truncated-none"]')?.textContent).toBe(fmt(H.priceSec.historyNoneTruncated, { n: 200 }));
    expect(p.textContent).not.toContain(en.ownerRpc.prices.historyEmpty);
  });
});

describe("price editing whose permission could not be read (M1)", () => {
  it("is read-only with 'could not be read' and Retry, never 'needs migration 0107'", () => {
    h.model = "clip-a";
    show(makeDoc({ doc: { priceEdit: { state: "failed" } } }));
    const p = sectionEl("price");
    expect(p.textContent).toContain(H.priceSec.editFailed);
    expect(p.textContent).not.toContain(H.priceSec.editUnsupported);
    expect(within(p).getByRole("button", { name: en.common.retry })).toBeTruthy();
    expect(p.textContent).not.toContain(en.credits.savePrice);
  });
});

describe("runway under a day (L8)", () => {
  it("says 'in less than a day', never 'in 0 days'", () => {
    h.model = "voice-b";
    show(makeDoc({ input: { runway: [{ id: "elevenlabs", name: "ElevenLabs", status: "low", leftUsd: null, leftNative: { amount: 10, unit: "credits" }, runsOut: 0.4, autoRecharge: false, quotaAt: null } as ProviderRunway] } }));
    const a = sectionEl("account");
    expect(a.textContent).toContain(H.account.lessThanDay);
    expect(a.textContent).not.toContain(fmt(H.account.days, { n: 0 }));
  });
});

describe("a double press is one write (#13)", () => {
  it("refresh balances: two synchronous clicks, one fetch", async () => {
    h.model = "voice-b";
    let release: (r: Response) => void = () => {};
    h.fetch.mockImplementation(() => new Promise<Response>((r) => (release = r)));
    show();
    const button = screen.getByRole("button", { name: H.account.refresh }) as HTMLButtonElement;
    act(() => {
      button.click();
      button.click();
    });
    expect(h.fetch).toHaveBeenCalledTimes(1);
    await act(async () => release(jsonRes({ ok: true })));
  });

  it("availability: two synchronous clicks, one fetch", async () => {
    h.model = "clip-a";
    let release: (r: Response) => void = () => {};
    h.fetch.mockImplementation(() => new Promise<Response>((r) => (release = r)));
    show();
    const hidden = screen.getByRole("radio", { name: en.models.avail_hidden }) as HTMLButtonElement;
    act(() => {
      hidden.click();
      hidden.click();
    });
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(sent().url).toBe("/api/models/availability");
    await act(async () => release(jsonRes({ ok: true })));
  });
});

describe("phone focus, opening direction (P1)", () => {
  it("below 768 px, opening a model puts focus on the detail heading", () => {
    const mm = vi.fn((q: string) => ({ matches: q.includes("max-width: 767px"), media: q, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("matchMedia", mm);
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { navigate } = show();
    navigate("clip-a");
    expect(document.activeElement).toBe(document.querySelector(".mh-model-name"));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  });

  it("from 768 px, opening a model leaves focus where the person is (the list stays beside it)", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
    const { navigate } = show();
    const row = document.querySelector<HTMLElement>('[data-model="clip-a"]')!;
    row.focus();
    navigate("clip-a");
    expect(document.activeElement).toBe(document.querySelector('[data-model="clip-a"]'));
  });
});
