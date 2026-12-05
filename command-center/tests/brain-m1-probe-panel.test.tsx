// @vitest-environment jsdom
/**
 * Probe on Brain M1 (migration 0275): the Nightshift AI panel's failed-answer states, every closed code in every locale, through the
 * real component with only fetch mocked. What would break, and which test says so:
 *  - "This message wasn't counted" said on a guess: it may appear only when the server sent `charged: false` (true, null, absent and a
 *    non-boolean like "false" say nothing either way: rule 5);
 *  - a Retry offered for a fix on our side (the provider account, the model's setup: the same press meets the same failure), or
 *    withheld from a failure that clears by itself;
 *  - a model id, a vendor's model name or a provider's name reaching a customer's screen;
 *  - a double press on Retry sending the stored message twice (two vendor calls, two reserves);
 *  - a Retry of a turn the server took sending the words again as a new message instead of 0199's p_retry;
 *  - the meter not following the quota the database re-read (a forgiven turn still shown as used);
 *  - chat_model_failing (the person's ceiling on forgiven failures) offering a Retry that meets the same ceiling.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { FAILURE_CODES } from "@/lib/brain/failure";
import { CHAT_MODELS } from "@/lib/server/brain/llm";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
type Reply = { status: number; body: unknown };
const f = {
  plan: { used: 3, limit: 15 as number | null, trial_left: null as number | null, max_input_chars: 2000 },
  turn: { status: 200, body: {} } as Reply,
  next: null as Reply | null,
  hold: null as Promise<void> | null,
};

const turnBodies = () => (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls
  .filter((c) => c[0] === "/api/brain/turn").map((c) => JSON.parse(String(c[1].body)) as Record<string, unknown>);

beforeEach(() => {
  f.plan = { used: 3, limit: 15, trial_left: null, max_input_chars: 2000 };
  f.turn = { status: 200, body: {} };
  f.next = null;
  f.hold = null;
  window.history.replaceState(null, "", "/chronos/studio");
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (url.startsWith("/api/brain/history")) return json(200, { sessions: [], next_before: null });
    if (url.startsWith("/api/brain/turn")) {
      const reply = f.turn;
      if (f.next) f.turn = f.next;
      if (f.hold) await f.hold;
      return json(reply.status, reply.body);
    }
    return json(200, { plan: f.plan, model: "available", canEdit: true, canRun: true, session: null });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(locale: Locale) {
  return render(
    <I18nProvider locale={locale}>
      <NightshiftAiPanel channelId="c1" channelSlug="chronos" greetingName="Aziz" fresh />
    </I18nProvider>,
  );
}
const box = () => document.getElementById("ns-ai-input") as HTMLTextAreaElement;
async function press(text = "A heist") {
  await waitFor(() => expect(box().disabled).toBe(false));
  fireEvent.change(box(), { target: { value: text } });
  await act(async () => fireEvent.keyDown(box(), { key: "Enter" }));
  return screen.findByRole("alert");
}

const CLASS_OF: Record<(typeof FAILURE_CODES)[number], "transient" | "timeout" | "operator" | "unknown"> = {
  vendor_auth: "operator", vendor_quota: "operator", vendor_rate_limited: "transient", vendor_unavailable: "transient", timeout: "timeout",
  model_not_found: "operator", vendor_region: "operator", vendor_error: "unknown", fake_vendor_unflagged: "operator",
};
const LOCALES: Locale[] = ["en", "ru", "uz"];
const CHARGED = [false, true, null, undefined, "false"] as const;

const matrix = LOCALES.flatMap((loc) => FAILURE_CODES.flatMap((code) => CHARGED.map((charged) => [loc, code, charged] as const)));

describe("a failed answer, every code × locale × verdict", () => {
  it.each(matrix)("%s %s charged=%j", async (loc, code, charged) => {
    const w = dictionaries[loc].aiChat;
    f.turn = { status: 502, body: { error: "model_failed", reason: code, ...(charged === undefined ? {} : { charged }), session: { id: S1 },
      quota: { used: 3, limit: 15, trial_left: null } } };
    mount(loc);
    const alert = await press();
    const cls = CLASS_OF[code];
    const want = charged === false ? `${w.failed[cls]} ${w.failed.notCharged}` : w.failed[cls];
    expect(within(alert).getByText(want)).toBeTruthy();
    // "Didn't use a turn" anywhere on the page only on the database's own `false`.
    expect(document.body.textContent!.includes(w.failed.notCharged)).toBe(charged === false);
    // Retry by class: never for our side's account or setup.
    const retry = within(alert).queryByRole("button", { name: w.retry });
    expect(!!retry).toBe(cls !== "operator");
    // The model and its provider never reach the page.
    const page = document.body.textContent!.toLowerCase();
    for (const [id, wire] of Object.entries(CHAT_MODELS)) {
      expect(page).not.toContain(id.toLowerCase());
      expect(page).not.toContain(wire.vendorModel.toLowerCase());
      expect(page).not.toMatch(new RegExp(`\\b${wire.provider}\\b`, "i"));
    }
    expect(page).not.toMatch(/anthropic|openai|gemini|google|claude|gpt/);
    // The raw code never reaches the page either.
    expect(page).not.toContain(code);
  });
});

describe("chat_model_failing, the person's ceiling on forgiven failures", () => {
  it.each(LOCALES)("%s: said by name, with no Retry", async (loc) => {
    const w = dictionaries[loc].aiChat;
    f.turn = { status: 503, body: { error: "chat_model_failing" } };
    mount(loc);
    const alert = await press();
    expect(within(alert).getByText(w.failed.model_failing)).toBeTruthy();
    expect(within(alert).queryByRole("button", { name: w.retry })).toBeNull();
  });
});

describe("Retry of a failed answer", () => {
  it("a double press sends the stored message once, as 0199's p_retry, never the words again", async () => {
    const w = dictionaries.en.aiChat;
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: false, session: { id: S1 },
      quota: { used: 3, limit: 15, trial_left: null } } };
    mount("en");
    const alert = await press("A desert heist");
    const retry = within(alert).getByRole("button", { name: w.retry });
    let release!: () => void;
    f.hold = new Promise((r) => { release = r; });
    f.turn = { status: 200, body: { session: { id: S1 }, reply: "Which length?", step: "asking", card: null, scenarios: [] } };
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
      fireEvent.doubleClick(retry);
    });
    await act(async () => { release(); });
    expect(await screen.findByText("Which length?")).toBeTruthy();
    const bodies = turnBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ action: "retry", session: S1 });
    expect(bodies[1].text).toBeUndefined();
  });

  it("a Retry that fails again is worded by its own verdict, not the first one's", async () => {
    const w = dictionaries.en.aiChat;
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_rate_limited", charged: false, session: { id: S1 }, quota: { used: 3, limit: 15, trial_left: null } } };
    mount("en");
    const alert = await press();
    expect(within(alert).getByText(`${w.failed.transient} ${w.failed.notCharged}`)).toBeTruthy();
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_quota", charged: null, session: { id: S1 }, quota: { used: 4, limit: 15, trial_left: null } } };
    await act(async () => fireEvent.click(within(alert).getByRole("button", { name: w.retry })));
    const again = await screen.findByText(w.failed.operator);
    expect(again).toBeTruthy();
    expect(document.body.textContent).not.toContain(w.failed.notCharged);
    expect(within(screen.getByRole("alert")).queryByRole("button", { name: w.retry })).toBeNull();
  });
});

describe("the meter follows the quota the database re-read", () => {
  it("a forgiven failure: the count the server re-read, not the reserve's", async () => {
    f.plan = { used: 3, limit: 15, trial_left: null, max_input_chars: 2000 };
    mount("en");
    expect(await screen.findByText("3 of 15 messages today (this workspace)")).toBeTruthy();
    f.turn = { status: 502, body: { error: "model_failed", reason: "timeout", charged: false, session: { id: S1 }, quota: { used: 3, limit: 15, trial_left: null } } };
    await press();
    expect(screen.getByText("3 of 15 messages today (this workspace)")).toBeTruthy();
  });

  it("a charged failure: the count goes up as the database counted it", async () => {
    mount("en");
    await screen.findByText("3 of 15 messages today (this workspace)");
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: true, session: { id: S1 }, quota: { used: 4, limit: 15, trial_left: null } } };
    await press();
    expect(await screen.findByText("4 of 15 messages today (this workspace)")).toBeTruthy();
  });
});

describe("Pixel on M1: every failure leaves a way on", () => {
  it.each(LOCALES)("%s: the ceiling says until when, in the app's own month names (never Intl's 'M12' for Uzbek)", async (loc) => {
    const w = dictionaries[loc].aiChat;
    const until = "2026-12-05T09:30:00Z";
    f.turn = { status: 503, body: { error: "chat_model_failing", failed: 5, in_flight: 0, limit: 5, until } };
    mount(loc);
    const alert = await press();
    const { formatDayTime } = await import("@/lib/date-format");
    const { fmt } = await import("@/lib/i18n");
    expect(alert.textContent).toContain(fmt(w.failed.model_failing_until, { time: formatDayTime(new Date(until), loc) }));
    expect(alert.textContent).not.toMatch(/\bM\d{1,2}\b/);
    if (loc === "uz") expect(alert.textContent).toMatch(/dek/);
  });

  it.each(["vendor_auth", "vendor_quota", "model_not_found", "vendor_region"])(
    "%s: no Retry, but a support link; and 'not counted' on the database's word", async (code) => {
      const w = dictionaries.en.aiChat;
      f.turn = { status: 502, body: { error: "model_failed", reason: code, charged: false, quota: { used: 3, limit: 15, trial_left: null } } };
      mount("en");
      const alert = await press();
      expect(within(alert).queryByRole("button", { name: w.retry })).toBeNull();
      expect(within(alert).getByRole("link", { name: w.gate.contact })).toBeTruthy();
      expect(alert.textContent).toContain(w.failed.notCharged);
    });

  it("a transient failure offers Retry and no support link", async () => {
    const w = dictionaries.en.aiChat;
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: false, quota: { used: 3, limit: 15, trial_left: null } } };
    mount("en");
    const alert = await press();
    expect(within(alert).getByRole("button", { name: w.retry })).toBeTruthy();
    expect(within(alert).queryByRole("link", { name: w.gate.contact })).toBeNull();
  });

  it("a session that ended (401) offers the sign-in link back to this page", async () => {
    const w = dictionaries.en.aiChat;
    f.turn = { status: 401, body: { error: "unauthorized" } };
    mount("en");
    const alert = await press();
    const link = within(alert).getByRole("link", { name: w.signIn });
    expect(link.getAttribute("href")).toBe(`/login?next=${encodeURIComponent("/chronos/studio")}`);
  });

  it("Retry puts focus in the message box, never on the page itself", async () => {
    const w = dictionaries.en.aiChat;
    f.turn = { status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: false, session: { id: S1 },
      quota: { used: 3, limit: 15, trial_left: null } } };
    f.next = { status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: false, session: { id: S1 },
      quota: { used: 3, limit: 15, trial_left: null } } };
    mount("en");
    const alert = await press();
    const retry = within(alert).getByRole("button", { name: w.retry });
    retry.focus();
    await act(async () => fireEvent.click(retry));
    expect(document.activeElement).toBe(box());
    await screen.findByRole("alert");
    expect(document.activeElement).toBe(box());
  });
});
