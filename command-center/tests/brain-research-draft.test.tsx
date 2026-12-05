// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { I18nProvider } from "@/lib/i18n/context";
import { clearAllResearchDrafts, readResearchDraft, researchSendId, saveResearchDraft, type ResearchDraftScope } from "@/lib/brain/research-draft";
import { BRAIN_STREAM_CONTENT_TYPE } from "@/lib/brain/stream-events";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/chronos/studio" }));

const scope = { userId: "user-1", orgId: "org-1", channelId: "channel-1", starter: "audience-themes" } satisfies ResearchDraftScope;
const SID = "aaaaaaaa-0000-4000-8000-000000000001";
const starterUrl = "/chronos/studio?ai=new&starter=audience-themes";
const requests: Record<string, unknown>[] = [];
let failSend = false;
let sendGate: Promise<void> | null = null;
let loseResponse: false | "network" | "stream" | "gateway" | "empty" = false;
let acceptedBeforeReload = false;
let savedReply = false;
const historyReads: string[] = [];
const attemptReads: string[] = [];
let attemptState: "not_found" | "answered" | "pending" | "unanswered" = "not_found";
let attemptGate: Promise<void> | null = null;
let attemptError: "unavailable" | "not_enabled" | null = null;
/** 0275: why an unanswered first send has no answer, and whether it was charged (absent before 0275). */
let attemptExtra: Record<string, unknown> = {};
let listReads = 0;
const box = () => screen.getByRole("textbox", { name: "Your message to Nightshift AI" }) as HTMLTextAreaElement;
const send = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;

function openDraft() {
  window.history.replaceState(null, "", starterUrl);
  return render(<I18nProvider locale="en">
    <NightshiftAiPanel channelId="channel-1" channelSlug="chronos" fresh initialPrompt="Outline three videos."
      researchDraftScope={scope} researchPreview={<p>Scoped research preview</p>} />
  </I18nProvider>);
}

beforeEach(() => {
  window.sessionStorage.clear();
  requests.length = 0;
  failSend = false;
  sendGate = null;
  loseResponse = false;
  acceptedBeforeReload = false;
  savedReply = false;
  historyReads.length = 0;
  attemptReads.length = 0;
  attemptState = "not_found";
  attemptGate = null;
  attemptError = null;
  attemptExtra = {};
  listReads = 0;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url === "/api/brain/turn") {
      requests.push(JSON.parse(String(options?.body)));
      if (sendGate) await sendGate;
      if (loseResponse) {
        acceptedBeforeReload = true;
        if (loseResponse === "gateway") return new Response("Bad gateway", { status: 502 });
        if (loseResponse === "empty") return new Response(null, { status: 200 });
        if (loseResponse === "stream") return new Response('{"type":"phase","phase":"thinking"}\n', {
          headers: { "content-type": BRAIN_STREAM_CONTENT_TYPE },
        });
        throw new Error("connection interrupted");
      }
      if (acceptedBeforeReload) return json({ error: "duplicate_request", session: { id: SID } }, 409);
      if (failSend) return json({ error: "unavailable" }, 503);
      return json({ session: { id: SID }, step: "asking", reply: "Fixture answer" });
    }
    if (url.startsWith("/api/brain/history") && url.includes("attempt=")) {
      attemptReads.push(url);
      if (!navigator.onLine) throw new TypeError("Network unavailable");
      if (attemptGate) await attemptGate;
      if (attemptError) return json({ error: attemptError }, 503);
      return json({ state: attemptState, session: SID, ...attemptExtra });
    }
    if (url.startsWith("/api/brain/history") && url.includes(`session=${SID}`)) {
      historyReads.push(url);
      return json({ session: { id: SID, step: "asking" }, messages: [
        { id: 1, role: "user", content: "My first idea" },
        ...(savedReply ? [{ id: 2, role: "assistant", content: "Recovered answer" }] : []),
      ] });
    }
    if (url.startsWith("/api/brain/history")) {
      listReads++;
      return json({ sessions: [], next_before: null });
    }
    return json({ plan: { used: 0, limit: 30, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: false, session: null });
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("research draft storage", () => {
  it("reuses the same text's send ID and gives edited text or a different scope its own ID", () => {
    expect(researchSendId(scope, "First", () => "first-press")).toBe("first-press");
    expect(researchSendId(scope, "First", () => "unused-press")).toBe("first-press");
    expect(researchSendId(scope, "Edited", () => "edited-press")).toBe("edited-press");
    expect(researchSendId({ ...scope, orgId: "org-2" }, "Edited", () => "other-press")).toBe("other-press");
    clearAllResearchDrafts();
    expect(researchSendId(scope, "Edited", () => "new-press")).toBe("new-press");
  });
  it("keeps drafts separate by user, workspace, channel, and starter", () => {
    saveResearchDraft(scope, "First workspace");
    expect(readResearchDraft(scope)).toBe("First workspace");
    expect(readResearchDraft({ ...scope, userId: "user-2" })).toBeNull();
    expect(readResearchDraft({ ...scope, orgId: "org-2" })).toBeNull();
    expect(readResearchDraft({ ...scope, channelId: "channel-2" })).toBeNull();
    expect(readResearchDraft({ ...scope, starter: "competitor-research" })).toBeNull();
  });

  it("clears every research draft without removing other tab state", () => {
    saveResearchDraft(scope, "One");
    saveResearchDraft({ ...scope, orgId: "org-2" }, "");
    sessionStorage.setItem("layout", "canvas");
    clearAllResearchDrafts();
    expect(sessionStorage.length).toBe(1);
    expect(sessionStorage.getItem("layout")).toBe("canvas");
  });
});

describe("recovering an edited research starter", () => {
  it.each(["My unsent version", ""])("restores a deliberate edit after remount (%j) without sending", async (text) => {
    const first = openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: text } });
    first.unmount();
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(box().value).toBe(text);
    expect(requests).toEqual([]);
  });

  it("keeps edits after a refusal and clears the stored draft once sent", async () => {
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "My edited idea" } });
    failSend = true;
    fireEvent.click(send());
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(readResearchDraft(scope)).toBe("My edited idea");
    failSend = false;
    fireEvent.click(send());
    await screen.findByText("Fixture answer");
    expect(screen.queryByText("Scoped research preview")).toBeNull();
    expect(readResearchDraft(scope)).toBeNull();
    expect(box().value).toBe("");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ action: "start", channel: "channel-1", prompt: "My edited idea" });
    expect(location.search).toBe(`?brain=${SID}`);
  });

  it.each(["network", "stream", "gateway", "empty"] as const)("restores an interrupted first answer (%s) in the same tab without storage", async (failure) => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage blocked"); });
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "My first idea" } });
    loseResponse = failure;
    attemptState = "answered";
    savedReply = true;
    fireEvent.click(send());
    await screen.findByText("Recovered answer");
    await waitFor(() => expect(box().value).toBe(""));
    expect(screen.getAllByText("My first idea")).toHaveLength(1);
    expect(location.search).toBe(`?brain=${SID}`);
    expect(attemptReads).toHaveLength(1);
    expect(attemptReads[0]).toContain(`attempt=${requests[0].request_id}`);
    expect(historyReads).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });

  it("keeps checking the interrupted first send when the model is still answering", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    openDraft();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    fireEvent.change(box(), { target: { value: "My first idea" } });
    attemptState = "pending";
    loseResponse = "network";
    await act(async () => { fireEvent.click(send()); });
    expect(screen.getByText(/Studio checks for it/)).toBeTruthy();
    expect(send().disabled).toBe(true);
    expect(attemptReads).toHaveLength(1);

    attemptState = "answered";
    savedReply = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Recovered answer")).toBeTruthy();
    expect(listReads).toBe(2);
    expect(requests).toHaveLength(1);
    expect(attemptReads).toHaveLength(2);
  });

  it("offers another read when the interrupted first send cannot be checked", async () => {
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "My first idea" } });
    attemptError = "unavailable";
    loseResponse = "network";
    fireEvent.click(send());
    const check = await screen.findByRole("button", { name: "Check again" });
    expect(send().disabled).toBe(true);
    expect(box().value).toBe("My first idea");
    expect(requests).toHaveLength(1);
    attemptError = null;
    attemptState = "answered";
    savedReply = true;
    fireEvent.click(check);
    await screen.findByText("Recovered answer");
    expect(requests).toHaveLength(1);
    expect(attemptReads).toHaveLength(2);
  });

  it("wakes once on reconnect after an offline first send and follows a pending answer", async () => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    openDraft();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    fireEvent.change(box(), { target: { value: "My first idea" } });
    online.mockReturnValue(false);
    loseResponse = "network";
    await act(async () => { fireEvent.click(send()); });
    expect(screen.getByText(/when the connection is available/)).toBeTruthy();
    expect(screen.queryByText(/Your message is saved/)).toBeNull();
    expect(send().disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(attemptReads).toHaveLength(1);

    let release!: () => void;
    attemptGate = new Promise((resolve) => { release = resolve; });
    attemptState = "pending";
    online.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(attemptReads).toHaveLength(2);
    await act(async () => { release(); });
    expect(screen.getByText(/Studio checks for it/)).toBeTruthy();

    attemptState = "answered";
    savedReply = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Recovered answer")).toBeTruthy();
    expect(attemptReads).toHaveLength(3);
    expect(historyReads).toHaveLength(1);
    expect(requests).toHaveLength(1);
    expect(attemptReads.every((url) => url.includes(`attempt=${requests[0].request_id}`))).toBe(true);
  });

  it.each([null, "not_enabled"] as const)("keeps the explicit same-ID retry when status is missing (%j)", async (error) => {
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "My first idea" } });
    attemptError = error;
    loseResponse = "network";
    fireEvent.click(send());
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(requests).toHaveLength(1);
    expect(attemptReads).toHaveLength(1);
    expect(send().disabled).toBe(false);
    loseResponse = false;
    acceptedBeforeReload = false;
    fireEvent.click(retry);
    await screen.findByText("Fixture answer");
    expect(requests).toHaveLength(2);
    expect(requests[1].request_id).toBe(requests[0].request_id);
  });

  it("after reload reuses a lost first send and checks only history while the answer is missing", async () => {
    const first = openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "My first idea" } });
    loseResponse = "network";
    fireEvent.click(send());
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(requests).toHaveLength(1);
    first.unmount();
    loseResponse = false;
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(box().value).toBe("My first idea");
    fireEvent.click(send());
    await screen.findByText(/Your message is saved. An answer/);
    expect(historyReads).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ action: "start", prompt: "My first idea", request_id: requests[0].request_id });
    expect(location.search).toBe("?ai=new&starter=audience-themes");
    expect(readResearchDraft(scope)).toBe("My first idea");
    expect(send().disabled).toBe(true);

    savedReply = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("Recovered answer");
    expect(historyReads).toHaveLength(2);
    expect(requests).toHaveLength(2);
    expect(location.search).toBe(`?brain=${SID}`);
    expect(readResearchDraft(scope)).toBeNull();
    await waitFor(() => expect(box().value).toBe(""));
  });

  it("reads a pending send on reload and restores the saved answer without posting again", async () => {
    saveResearchDraft(scope, "My first idea");
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "pending";
    openDraft();
    await screen.findByText(/Your message is saved. An answer/);
    expect(attemptReads).toHaveLength(1);
    expect(attemptReads[0]).toContain("attempt=first-press");
    expect(historyReads).toEqual([]);
    expect(requests).toEqual([]);
    expect(send().disabled).toBe(true);

    attemptState = "answered";
    savedReply = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await screen.findByText("Recovered answer");
    expect(attemptReads).toHaveLength(2);
    expect(historyReads).toHaveLength(1);
    expect(requests).toEqual([]);
    expect(location.search).toBe(`?brain=${SID}`);
    await waitFor(() => expect(box().value).toBe(""));
  });

  it("checks a pending first send only while visible and online, then opens the answer without posting", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    saveResearchDraft(scope, "My first idea");
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "pending";
    openDraft();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByText(/Studio checks for it/)).toBeTruthy();
    expect(attemptReads).toHaveLength(1);

    attemptState = "answered";
    savedReply = true;
    visibility.mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    visibility.mockReturnValue("visible");
    online.mockReturnValue(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(attemptReads).toHaveLength(1);

    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(screen.getByText("Recovered answer")).toBeTruthy();
    expect(location.search).toBe(`?brain=${SID}`);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(attemptReads).toHaveLength(2);
    expect(historyReads).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  it("keeps a manual check after the automatic check expires", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    saveResearchDraft(scope, "My first idea");
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "pending";
    openDraft();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });

    visibility.mockReturnValue("visible");
    attemptState = "answered";
    savedReply = true;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(attemptReads).toHaveLength(1);
    expect(screen.queryByText(/Studio checks for it/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Check again" })); });
    expect(screen.getByText("Recovered answer")).toBeTruthy();
    expect(requests).toEqual([]);
  });

  it("discards an automatic response after starting another chat", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    saveResearchDraft(scope, "My first idea");
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "pending";
    openDraft();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    let finish!: () => void;
    attemptGate = new Promise((resolve) => { finish = resolve; });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(attemptReads).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "New chat" })[0]);
    attemptState = "answered";
    savedReply = true;
    await act(async () => { finish(); });
    expect(screen.queryByText("Recovered answer")).toBeNull();
    expect(location.search).toBe("?ai=new");
    expect(historyReads).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reopens an accepted but unanswered conversation without reusing the editor as a second send", async () => {
    saveResearchDraft(scope, "A later edit");
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "unanswered";
    openDraft();
    await screen.findByText(/The earlier message is saved/);
    expect(location.search).toBe(`?brain=${SID}`);
    expect(box().value).toBe("A later edit");
    expect(requests).toEqual([]);
  });

  // 0275 (BR on 0261): an unanswered first send used to dead-end with no cause and no way forward. With the database's reason the
  // panel names the remedy and offers the turn's own Retry (the stored message asked again, never a second copy).
  it("an interrupted first send says so, says it was not charged, and its Retry asks the stored message again", async () => {
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "unanswered";
    attemptExtra = { reason: "interrupted", charged: false };
    openDraft();
    const words = "The answer was interrupted before it was saved. Ask again. This message wasn’t counted.";
    await screen.findByText(words);
    expect(requests).toEqual([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ action: "retry", session: SID });
    expect(requests[0].text).toBeUndefined();
  });

  it("a first send that failed on our side's provider account names it and offers no Retry", async () => {
    researchSendId(scope, "My first idea", () => "first-press");
    attemptState = "unanswered";
    attemptExtra = { reason: "vendor_quota", charged: false };
    openDraft();
    await screen.findByText(/problem on our side/);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(requests).toEqual([]);
  });

  it("keeps a follow-up typed while the first answer is pending", async () => {
    let finish!: () => void;
    sendGate = new Promise((resolve) => { finish = resolve; });
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "Send this first" } });
    fireEvent.click(send());
    await waitFor(() => expect(requests).toHaveLength(1));
    fireEvent.change(box(), { target: { value: "Type the next question" } });
    finish();
    await screen.findByText("Fixture answer");
    expect(box().value).toBe("Type the next question");
    expect(readResearchDraft(scope)).toBeNull();
  });

  it("removes this draft and its starter query when the user starts a new chat", async () => {
    openDraft();
    await waitFor(() => expect(box().disabled).toBe(false));
    fireEvent.change(box(), { target: { value: "Discard this" } });
    expect(screen.getByText("Scoped research preview")).toBeTruthy();
    const actions = screen.getAllByRole("button", { name: "New chat" });
    fireEvent.click(actions[0]);
    expect(screen.queryByText("Scoped research preview")).toBeNull();
    expect(readResearchDraft(scope)).toBeNull();
    expect(box().value).toBe("");
    expect(location.search).toBe("?ai=new");
    expect(requests).toEqual([]);
  });
});
