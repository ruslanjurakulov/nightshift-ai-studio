// @vitest-environment jsdom
/**
 * Probe on Brain M1 (migration 0275): a storyboard plan that failed with one of 0275's closed codes. M1 added vendor_quota,
 * model_not_found, vendor_region and fake_vendor_unflagged to NO_RETRY_REASONS (our side's fix, no Retry), beside vendor_auth and
 * not_configured. What would break, and which test says so:
 *  - a Retry offered for those, or withheld for a transient one (vendor_unavailable, vendor_rate_limited, timeout);
 *  - the words under a plan with no Retry still telling the person to "Try again" (en.errors.plan_failed_plain ends with it): a dead
 *    end that reads as a way forward. Fixed: a fix on our side (failure class operator) reads errors.plan_failed_setup.
 * Harness: brain-panel-plan.test.tsx's (a stored proposal, the plan read back as failed by the history route), trimmed.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const en = dictionaries.en.aiChat;
const outline = (title: string) => ({ title, idea: `idea ${title}`, target_seconds: 120, characters: [{ id: "c1" }], scenes: [],
  chapters: [{ id: "ch1", title: "a", seconds: 60, beats: [] }, { id: "ch2", title: "b", seconds: 60, beats: [] }] });
let plan: Record<string, unknown> | null = null;

beforeEach(() => {
  plan = null;
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (url.startsWith("/api/brain/history")) {
      if (/session=/.test(url)) {
        return json(200, { session: { id: S1, step: "proposing" }, card: null, brief: { version: 1, kind: "short" }, plan,
          messages: [{ id: 1, role: "assistant", content: "Pick one", payload: { scenarios: [outline("Alpha"), outline("Beta")] } }] });
      }
      return json(200, { sessions: [], next_before: null });
    }
    if (url.startsWith("/api/brain/turn")) return json(502, { error: "plan_failed", reason: "vendor_error", step: null });
    return json(200, { plan: { used: 0, limit: 30, trial_left: null, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: true, session: { id: S1 } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const failedWith = async (reason: string) => {
  plan = { state: "failed", reason, expires_at: new Date().toISOString(), scenario_index: 0 };
  render(<I18nProvider locale="en"><NightshiftAiPanel channelId="c1" channelSlug="chronos" /></I18nProvider>);
  return screen.findByRole("alert");
};

describe("a plan that failed with a 0275 code", () => {
  it.each(["vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged", "vendor_auth"])("%s: our side's fix, no Retry", async (reason) => {
    await failedWith(reason);
    expect(screen.queryByRole("button", { name: en.retry })).toBeNull();
  });

  it.each(["vendor_unavailable", "vendor_rate_limited", "timeout", "vendor_error"])("%s: may clear, Retry offered", async (reason) => {
    await failedWith(reason);
    expect(screen.getByRole("button", { name: en.retry })).toBeTruthy();
  });

  it.each(["vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged"])(
    "%s: with no Retry, the words do not tell the person to try again", async (reason) => {
      const alert = await failedWith(reason);
      expect(alert.textContent).not.toMatch(/Try again/);
    });
});
