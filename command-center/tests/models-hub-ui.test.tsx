// @vitest-environment jsdom
/**
 * The Models hub in a browser: what a tap does.
 *
 * What would break: choosing a model fetching or writing anything (it only changes the address, so a refresh or a shared link
 * opens the same model); the back key on a phone not returning to the list; a filter hiding the model the owner searched for;
 * the availability control or the balance refresh posting anywhere but their existing routes. Synthetic rows only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { jsonRes } from "./helpers/response";
import { en } from "../lib/i18n/en";
import { fmt } from "../lib/i18n";
import { I18nContext } from "../lib/i18n/public-context";
import { buildHubModels, type HubInput } from "../lib/models-hub";
import type { HubDoc } from "../lib/models-hub-view";
import type { ProviderRunway } from "../lib/owner-analytics/runway";

const h = vi.hoisted(() => ({ model: null as string | null, fetch: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: h.refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/owner/models",
  useSearchParams: () => new URLSearchParams(h.model ? { model: h.model } : {}),
}));

import { ModelsHub } from "../components/models-hub/ModelsHub";

const row = (id: string, provider: string, over: Record<string, unknown> = {}) => ({
  id,
  provider,
  display_name: `Lab ${id}`,
  capabilities: [provider === "elevenlabs" ? "tts" : "t2v"],
  availability: "ga",
  verified_at: "2026-11-01T00:00:00Z",
  verified_by: "probe",
  credit_unit: `u_${id.replace(/-/g, "_")}`,
  entitlement: null,
  spec: { output: "video", pricing: { unit: "second", provider_usd_per_unit: 0.05, confirmed: true, as_of: "2026-11-01" } },
  ...over,
});

function doc(): HubDoc {
  const input: HubInput = {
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
  };
  return {
    models: buildHubModels(input),
    reads: { probes: "ok", prices: "ok", terms: "ok", balances: "ok", runway: "ok", activity: "ok" },
    priceEdit: { state: "flag_off" },
    history: null,
    priceList: null,
    switchFlag: false,
    asOf: "2026-12-04T00:00:00Z",
  };
}

const ctx = { locale: "en" as const, t: en, fmt, setLocale: () => {}, full: true as const };
const show = () => render(<I18nContext.Provider value={ctx}><ModelsHub doc={doc()} /></I18nContext.Provider>);
const tap = async (el: Element) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const posted = () => h.fetch.mock.calls.map(([url]) => String(url));

beforeEach(() => {
  // jsdom keeps one history for the whole file: an entry an earlier test pushed (with the list mark) must not leak into the next.
  window.history.replaceState(null, "", "/owner/models");
  h.model = null;
  h.fetch.mockReset().mockImplementation(async () => jsonRes({ ok: true }));
  h.refresh.mockReset();
  vi.stubGlobal("fetch", h.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("choosing a model", () => {
  it("only changes the address: nothing is fetched or written", async () => {
    const push = vi.spyOn(window.history, "pushState");
    show();
    await tap(document.querySelector('[data-model="voice-b"]')!);
    expect(push).toHaveBeenCalledWith({ nsModelsHubFromList: true }, "", "/owner/models?model=voice-b");
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("opens from the address, and the back key returns to the list", async () => {
    h.model = "clip-a";
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    show();
    expect(screen.getByRole("heading", { level: 2, name: "Lab clip-a" })).toBeTruthy();
    expect(document.querySelector('[data-model="clip-a"]')?.getAttribute("aria-current")).toBe("true");
    await tap(screen.getByText(en.modelsHub.back));
    // Opened from the address, there is no list entry behind it: the address is replaced, nothing is stacked.
    expect(replace).toHaveBeenCalledWith(null, "", "/owner/models");
    expect(push).not.toHaveBeenCalled();
  });

  it("an id the registry does not have says so, instead of an empty detail", () => {
    h.model = "gone-z";
    show();
    expect(screen.getByText(fmt(en.modelsHub.notFound, { id: "gone-z" }))).toBeTruthy();
  });
});

describe("the list", () => {
  it("searches and filters 'needs attention'", async () => {
    show();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "clip" } });
    expect(document.querySelector('[data-model="voice-b"]')).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    await tap(screen.getByRole("button", { name: new RegExp(en.modelsHub.list.attention) }));
    // voice-b is not verified; clip-a's provider has no runway line, so its balance is unknown: both need attention.
    expect(document.querySelector('[data-model="voice-b"]')).not.toBeNull();
  });

  it("a filter that matches nothing says so and offers to clear", async () => {
    show();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing-matches" } });
    expect(screen.getByText(en.modelsHub.list.none)).toBeTruthy();
    await tap(screen.getByText(en.modelsHub.list.clear));
    expect(document.querySelector('[data-model="clip-a"]')).not.toBeNull();
  });
});

describe("the detail's controls post to their existing routes only", () => {
  it("availability -> /api/models/availability", async () => {
    h.model = "clip-a";
    show();
    await tap(screen.getByRole("radio", { name: en.models.avail_hidden }));
    expect(posted()).toEqual(["/api/models/availability"]);
    expect(JSON.parse(String(h.fetch.mock.calls[0][1]?.body))).toEqual({ id: "clip-a", availability: "hidden" });
  });

  it("refresh balances -> /api/billing/refresh, offered for a provider read automatically", async () => {
    h.model = "voice-b";
    show();
    await tap(screen.getByRole("button", { name: en.modelsHub.account.refresh }));
    expect(posted()).toEqual(["/api/billing/refresh"]);
    expect(screen.getByText(en.modelsHub.account.refreshQueued)).toBeTruthy();
  });

  it("no refresh for a provider whose balance is only ever typed in", () => {
    h.model = "clip-a";
    show();
    expect(screen.queryByRole("button", { name: en.modelsHub.account.refresh })).toBeNull();
    expect(screen.getByText(en.modelsHub.account.notAutomatic)).toBeTruthy();
  });
});
