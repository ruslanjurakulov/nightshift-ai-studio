// @vitest-environment jsdom
/**
 * Probe on Brain M1 (migration 0275): a research starter's first send recovered after a reload, now with the database's reason and
 * verdict. What would break, and which test says so:
 *  - a reload while the first answer is still being written shown as "interrupted" on the browser's own guess: it may say so only
 *    after the server's read says `unanswered` with reason `interrupted` (0275 answers that for a call pending past 600 s);
 *  - "This message wasn't counted" said without the server's `charged: false`;
 *  - Retry offered for our side's account or setup, or withheld for a transient failure, in any locale;
 *  - the research Retry sending the stored message twice on a double press, or sending the words as a new message;
 *  - a code reaching the page as text.
 * Every fetch is mocked.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";
import { FAILURE_CODES } from "@/lib/brain/failure";
import { researchSendId, type ResearchDraftScope } from "@/lib/brain/research-draft";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const scope = { userId: "user-1", orgId: "org-1", channelId: "channel-1", starter: "audience-themes" } satisfies ResearchDraftScope;
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const requests: Record<string, unknown>[] = [];
const attemptReads: string[] = [];
let attempt: Record<string, unknown> = { state: "not_found" };
let sendGate: Promise<void> | null = null;
let savedReply = false;

function openDraft(locale: Locale = "en") {
  window.history.replaceState(null, "", "/chronos/studio?ai=new&starter=audience-themes");
  return render(<I18nProvider locale={locale}>
    <NightshiftAiPanel channelId="channel-1" channelSlug="chronos" fresh initialPrompt="Outline three videos."
      researchDraftScope={scope} researchPreview={<p>Scoped research preview</p>} />
  </I18nProvider>);
}

beforeEach(() => {
  window.sessionStorage.clear();
  requests.length = 0;
  attemptReads.length = 0;
  attempt = { state: "not_found" };
  sendGate = null;
  savedReply = false;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/brain/turn") {
      requests.push(JSON.parse(String(options?.body)));
      if (sendGate) await sendGate;
      return json({ session: { id: SID }, step: "asking", reply: "Fixture answer" });
    }
    if (url.startsWith("/api/brain/history") && url.includes("attempt=")) {
      attemptReads.push(url);
      return json({ session: SID, ...attempt });
    }
    if (url.startsWith("/api/brain/history") && url.includes(`session=${SID}`)) {
      return json({ session: { id: SID, step: "asking" }, messages: [
        { id: 1, role: "user", content: "My first idea" },
        ...(savedReply ? [{ id: 2, role: "assistant", content: "Recovered answer" }] : []),
      ] });
    }
    if (url.startsWith("/api/brain/history")) return json({ sessions: [], next_before: null });
    return json({ plan: { used: 0, limit: 30, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: false, session: null });
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a reload mid-call", () => {
  it("says the answer is still coming while the server says pending, and 'interrupted' only once the server says so", async () => {
    const w = dictionaries.en.aiChat;
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "pending" };
    openDraft();
    await screen.findByText(/Your message is saved. An answer/);
    expect(document.body.textContent).not.toContain(w.failed.interrupted);
    expect(document.body.textContent).not.toContain(w.failed.notCharged);
    expect(screen.queryByRole("button", { name: w.retry })).toBeNull();
    expect(requests).toEqual([]);

    // The database's clock passed 600 s: the orphan reads unanswered, interrupted, not charged.
    attempt = { state: "unanswered", reason: "interrupted", charged: false };
    await act(async () => fireEvent.click(screen.getByRole("button", { name: w.checkAgain })));
    expect(await screen.findByText(`${w.failed.interrupted} ${w.failed.notCharged}`)).toBeTruthy();
    expect(attemptReads).toHaveLength(2);
    expect(requests).toEqual([]);
  });

  it("an unanswered read with no reason (before 0275) keeps the old words and never says interrupted", async () => {
    const w = dictionaries.en.aiChat;
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "unanswered", charged: false };
    openDraft();
    await screen.findByText(w.researchAnswerUnavailable);
    expect(document.body.textContent).not.toContain(w.failed.interrupted);
    // Without a reason the panel claims nothing about the charge either, even though `charged` came along.
    expect(document.body.textContent).not.toContain(w.failed.notCharged);
  });

  it("an answered read whose answer is saved shows the answer, not a failure", async () => {
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "answered" };
    savedReply = true;
    openDraft();
    expect(await screen.findByText("Recovered answer")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

const CLASS_OF: Record<string, "transient" | "timeout" | "operator" | "interrupted" | "unknown"> = {
  vendor_auth: "operator", vendor_quota: "operator", vendor_rate_limited: "transient", vendor_unavailable: "transient", timeout: "timeout",
  model_not_found: "operator", vendor_region: "operator", vendor_error: "unknown", fake_vendor_unflagged: "operator",
  interrupted: "interrupted", not_configured: "operator", invalid_output: "unknown",
};
const REASONS = [...FAILURE_CODES, "interrupted", "not_configured", "invalid_output"];
const LOCALES: Locale[] = ["en", "ru", "uz"];

describe("an unanswered first send, every reason × locale", () => {
  it.each(LOCALES.flatMap((loc) => REASONS.flatMap((reason) => [true, false].map((charged) => [loc, reason, charged] as const))))(
    "%s %s charged=%s", async (loc, reason, charged) => {
      const w = dictionaries[loc].aiChat;
      researchSendId(scope, "My first idea", () => "first-press");
      attempt = { state: "unanswered", reason, charged };
      openDraft(loc);
      const cls = CLASS_OF[reason];
      await screen.findByText(charged ? w.failed[cls] : `${w.failed[cls]} ${w.failed.notCharged}`);
      expect(document.body.textContent!.includes(w.failed.notCharged)).toBe(!charged);
      expect(!!screen.queryByRole("button", { name: w.retry })).toBe(cls !== "operator");
      // The code itself never reaches the page (a plain word like "interrupted" may be the copy's own, so only the snake_case ones).
      if (reason.includes("_")) expect(document.body.textContent).not.toContain(reason);
      expect(requests).toEqual([]);
    });

  it("a non-boolean verdict (\"false\" as text) says nothing about the charge", async () => {
    const w = dictionaries.en.aiChat;
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "unanswered", reason: "timeout", charged: "false" };
    openDraft();
    await screen.findByText(w.failed.timeout);
    expect(document.body.textContent).not.toContain(w.failed.notCharged);
  });
});

describe("the research Retry", () => {
  it("a double press asks the stored message once, as 0199's p_retry, with no words", async () => {
    const w = dictionaries.en.aiChat;
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "unanswered", reason: "vendor_unavailable", charged: false };
    openDraft();
    await screen.findByText(`${w.failed.transient} ${w.failed.notCharged}`);
    const retry = screen.getByRole("button", { name: w.retry });
    let release!: () => void;
    sendGate = new Promise((r) => { release = r; });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
      fireEvent.doubleClick(retry);
    });
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByText("Fixture answer")).toBeTruthy());
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ action: "retry", session: SID });
    expect(requests[0].text).toBeUndefined();
  });
});

describe("a first send the model refused", () => {
  // The turn route answers a safety refusal as content_refused, with no Retry (NO_RETRY): the same words meet the same refusal, and
  // on the Free trial each refusal is counted (0275 keeps vendor_refused and refused on the trial). The research lookup returns the
  // call's outcome as its reason; failureClass reads vendor_refused / refused as "refused": content_refused's words, no Retry.
  it.each(["vendor_refused", "refused"])("%s: no Retry, as the turn route's content_refused", async (reason) => {
    const w = dictionaries.en.aiChat;
    researchSendId(scope, "My first idea", () => "first-press");
    attempt = { state: "unanswered", reason, charged: false };
    openDraft();
    await screen.findByText(/My first idea/);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.queryByRole("button", { name: w.retry })).toBeNull();
  });
});
