// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { StudioSplit } from "@/components/studio-live/StudioSplit";
import { PlanColumn } from "@/components/studio-live/PlanColumn";
import { NightshiftAiPanel } from "@/components/brain/NightshiftAiPanel";
import { BRAIN_ACTIVITY_EVENT, BRAIN_BRIEF_EVENT } from "@/lib/brain/canvas-events";
import type { BrainStreamEvent } from "@/lib/brain/stream-events";
import { VIEW_MEMORY_KEY } from "@/lib/studio/planBoard";

vi.mock("@/lib/legal", () => ({ LEGAL: { contactEmail: "help@example.test" }, CONTACT_HREF: "/terms#contact-details", supportHref: () => "mailto:help@example.test" }));
const replace = vi.hoisted(() => vi.fn());
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace }),
  usePathname: () => "/chronos/studio", useSearchParams: () => search }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (path: string) => `/chronos${path}` }));

/**
 * The panel reading POST /api/brain/turn's stream (docs/studio/LIVE_CREATION_PLAN.md §3.1, §3.5). What would break without these: a
 * progress line made up by a timer instead of counted from the chapters the server really finished; a window's text shown unlabelled,
 * as if it were the chosen plan; Choose pressable before `end`; the canvas not told what the stream said; a server with the stream off
 * (plain JSON) no longer understood; a stream cut by a proxy said as a failure, or pressed again, instead of followed via the lease.
 */

const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const S2 = "aaaaaaaa-0000-4000-8000-000000000002";
const outline = (title: string) => ({ title, idea: `idea ${title}`, target_seconds: 120, characters: [{ id: "c1" }], scenes: [],
  chapters: [{ id: "ch1", title: "Dawn", seconds: 60, beats: [] }, { id: "ch2", title: "Dusk", seconds: 60, beats: [] }] });
const DONE_BODY = {
  brief: { version: 1, kind: "short", title: "Alpha", idea: "idea Alpha", target_seconds: 120, voice: { mode: "off" }, music: { mode: "off" },
           scenes: [{ id: "s1" }], characters: [], price: { state: "priced", total_credits: 40, spendable: 100, fits: true, shorter: null } },
  film: { id: "film-1", version: 2 }, models: { clip: { id: "minimax-h3", name: "MiniMax H3" }, keyframe: null },
};
const scene = (title: string, seconds: number) => ({ title, seconds, visual_prompt: `prompt of ${title}`,
  character_ids: [], location_id: null, prop_ids: [] });
const part = (n: number, title: string, p = 1, of = 1) => ({ chapter_id: `ch${n}`, chapter_n: n, title, part: p, parts: of, scenes: [scene(`${title}-${p}`, 60 / of)] });

let sent: Record<string, unknown>[] = [];
/** What the turn route answers: a live stream the test writes into, or today's JSON. */
let answer: { kind: "stream" } | { kind: "json"; status: number; body: unknown } = { kind: "stream" };
let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
const enc = new TextEncoder();
const send = async (e: BrainStreamEvent | Record<string, unknown>) => {
  await act(async () => {
    ctl!.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
    await new Promise((r) => setTimeout(r, 0));
  });
};
let savedBrief: unknown;
let phone = false;
const emptyBrief = { kind: "short", status: "drafting", title: "Alpha", scenes: [] };
/** A brand-new chat: the panel holds no conversation yet, so its first send is a start (no session id until the server makes one). */
let noSession = false;
let proposeOnSend = false;

function stub() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (url.startsWith("/api/brain/session/")) {
      return json(200, { brief: url.endsWith(S1) ? savedBrief : { ...emptyBrief, title: "Workspace B" } });
    }
    if (url.startsWith("/api/brain/history")) {
      const sid = new URL(url, "https://studio.test").searchParams.get("session");
      if (sid) {
        return json(200, { session: { id: sid, step: "proposing" }, card: null, brief: { version: 1, kind: "short" }, plan: null,
          messages: [{ id: 1, role: "assistant", content: "Pick one", payload: { scenarios: [outline("Alpha"), outline("Beta")] } }] });
      }
      return json(200, { sessions: [], next_before: null });
    }
    if (url.startsWith("/api/brain/turn")) {
      const press = JSON.parse(String(init?.body));
      sent.push(press);
      if (proposeOnSend && press.action === "start") {
        return json(200, { session: { id: S1 }, reply: "Choose a scenario", step: "proposing", brief: emptyBrief,
          scenarios: [{ ...outline("Alpha"), plan_turns: { about: 2, at_most: 4 } }, outline("Beta")] });
      }
      if (answer.kind === "json") return json(answer.status, answer.body);
      const body = new ReadableStream<Uint8Array>({ start(c) { ctl = c; } });
      return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return json(200, { plan: { used: 0, limit: 30, trial_left: null, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: true,
                       session: noSession ? null : { id: S1 }, gate: null });
  }));
}

const activity: unknown[] = [];
const briefs: unknown[] = [];
const onActivity = (e: Event) => activity.push((e as CustomEvent).detail);
const onBrief = (e: Event) => briefs.push((e as CustomEvent).detail);

beforeEach(() => {
  sent = [];
  ctl = null;
  search = new URLSearchParams();
  savedBrief = emptyBrief;
  phone = false;
  noSession = false;
  proposeOnSend = false;
  answer = { kind: "stream" };
  activity.length = 0;
  briefs.length = 0;
  window.history.replaceState(null, "", "/chronos/studio");
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("1023px") ? phone : query.includes("max-width"), media: query, addEventListener() {}, removeEventListener() {},
  }));
  Element.prototype.scrollIntoView = vi.fn();
  window.addEventListener(BRAIN_ACTIVITY_EVENT, onActivity);
  window.addEventListener(BRAIN_BRIEF_EVENT, onBrief);
  stub();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.removeEventListener(BRAIN_ACTIVITY_EVENT, onActivity);
  window.removeEventListener(BRAIN_BRIEF_EVENT, onBrief);
});

const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
const chooseAlpha = (words = dictionaries.en.aiChat) => within(screen.getByTestId("nightshift-ai-panel"))
  .getByRole("button", { name: words.chooseThisNamed.replace("{title}", "Alpha") });

async function openAndChoose(locale: "en" | "ru" | "uz" = "en") {
  render(<I18nProvider locale={locale}><NightshiftAiPanel channelId="c1" channelSlug="chronos" /></I18nProvider>);
  await screen.findByText("Alpha");
  await act(async () => fireEvent.click(chooseAlpha(dictionaries[locale].aiChat)));
  await waitFor(() => expect(sent).toHaveLength(1));
}

describe("Nightshift AI panel: the stream", () => {
  it("asks for the stream on a press, counts chapters the server finished, labels their checked text Written, and allows Choose only after end", async () => {
    const en = dictionaries.en.aiChat;
    await openAndChoose();
    expect(sent[0]).toMatchObject({ action: "choose", index: 0, stream: true });
    await waitFor(() => expect(ctl).not.toBeNull());
    // Before plan.begun there is no count to show: the plan's own words only, never a made-up "1 of ?".
    const region = screen.getByText(en.planWriting);
    expect(region.getAttribute("role")).toBe("status");
    expect(screen.queryByText(/Chapters written/)).toBeNull();

    await send({ type: "phase", phase: "planning" });
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    expect(await screen.findByText(fmt(en.planProgress, { n: 0, total: 2 }))).toBeTruthy();
    // One status region, kept mounted, its words swapped (Pixel): the plan note gives way to the count, never two lines at once.
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe(fmt(en.planProgress, { n: 0, total: 2 }));
    expect(screen.queryByText(en.planWriting)).toBeNull();
    // A newer server's event the panel does not know is skipped, never a crash.
    await send({ type: "plan.scene", n: 1 });
    await send({ type: "ping" });

    await send({ type: "plan.window", index: 1, n: 2, of: 2, parts: [part(2, "Dusk")] });
    expect(await screen.findByText(fmt(en.planProgress, { n: 1, total: 2 }))).toBeTruthy();
    const written = screen.getByRole("region", { name: fmt(en.planChapter, { n: 2, title: "Dusk" }) });
    expect(written.textContent).toContain(en.planWritten);
    expect(written.textContent).toContain("prompt of Dusk-1");
    // The count sits under the chapter list, so it stays in view at 360 px.
    expect(written.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Choosing again is closed while the stream runs (busy): only `end` decides.
    expect((chooseAlpha() as HTMLButtonElement).disabled).toBe(true);

    await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
    expect(await screen.findByText(fmt(en.planAllWritten, { total: 2 }))).toBeTruthy();
    await send({ type: "phase", phase: "saving" });
    expect(await screen.findByText(en.planSaving)).toBeTruthy();
    await send({ type: "phase", phase: "pricing" });
    expect(await screen.findByText(en.planPricing)).toBeTruthy();

    await send({ type: "end", status: 200, body: DONE_BODY });
    await act(async () => { ctl!.close(); });
    expect(await screen.findByText(en.modelVideo.replace("{name}", "MiniMax H3"))).toBeTruthy();
    // The live plan is gone with `end`: what stands is the saved plan.
    expect(document.querySelector("[data-live-plan]")).toBeNull();
    expect(screen.queryByText(en.planWriting)).toBeNull();

    // The canvas heard the same real events, for this conversation, then the end and the brief.
    expect(activity).toEqual([
      { session_id: S1, phase: "planning", action: "choose" },
      { session_id: S1, phase: "planning", plan: { windows: 0, of: 2, chapters_written: 0, chapters: 2 } },
      { session_id: S1, phase: "planning", plan: { windows: 1, of: 2, chapters_written: 1, chapters: 2 }, preview: [scene("Dusk-1", 60)] },
      ...(["planning", "saving", "pricing"] as const).map((phase) => ({
        session_id: S1, phase, plan: { windows: 2, of: 2, chapters_written: 2, chapters: 2 },
        preview: [scene("Dawn-1", 60), scene("Dusk-1", 60)],
      })),
      { session_id: S1, phase: "end" },
    ]);
    expect(briefs.at(-1)).toMatchObject({ session_id: S1 });
  });

  it("a chapter split across two windows counts as written only once both parts arrived", async () => {
    const en = dictionaries.en.aiChat;
    await openAndChoose();
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "plan.begun", windows: 3, chapters: 2, at_most: 6, about: 3 });
    await send({ type: "plan.window", index: 0, n: 1, of: 3, parts: [part(1, "Dawn", 1, 2)] });
    expect(await screen.findByText(fmt(en.planProgress, { n: 0, total: 2 }))).toBeTruthy();
    expect(screen.queryByRole("region", { name: fmt(en.planChapter, { n: 1, title: "Dawn" }) })).toBeNull();
    await send({ type: "plan.window", index: 1, n: 2, of: 3, parts: [part(1, "Dawn", 2, 2)] });
    const ch = await screen.findByRole("region", { name: fmt(en.planChapter, { n: 1, title: "Dawn" }) });
    expect(ch.querySelectorAll("li")).toHaveLength(2);
    expect(screen.getByText(fmt(en.planProgress, { n: 1, total: 2 }))).toBeTruthy();
  });

  it("a failure in end is today's refusal, and what the stream had shown is dropped", async () => {
    const en = dictionaries.en.aiChat;
    await openAndChoose();
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
    await send({ type: "end", status: 502, body: { error: "plan_failed", reason: "vendor_error", step: { window: 2, windows: 2, chapter: 2, chapters: 2 } } });
    await act(async () => { ctl!.close(); });
    expect(await screen.findByRole("button", { name: en.retry })).toBeTruthy();
    expect(document.querySelector("[data-live-plan]")).toBeNull();
    expect(screen.queryByText("prompt of Dawn-1")).toBeNull();
  });

  it("a stream cut before end follows the plan through its lease (waitForPlan), never says it failed and never presses again", async () => {
    const en = dictionaries.en.aiChat;
    await openAndChoose();
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
    await act(async () => { ctl!.close(); await new Promise((r) => setTimeout(r, 0)); });
    // Still waiting for the plan that runs on the server: its words, no error, no Retry, no second press.
    expect(await screen.findByText(en.planConnectionLost)).toBeTruthy();
    // The last live view stays while the plan is followed: the chapter already written is still on screen.
    expect(screen.getByRole("region", { name: fmt(en.planChapter, { n: 1, title: "Dawn" }) })).toBeTruthy();
    expect(screen.queryByRole("button", { name: en.retry })).toBeNull();
    expect(screen.queryByText(en.errors.unavailable)).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("a network error mid-stream (read() rejects) is the same cut: waitForPlan, never 'unavailable' (Lens M1)", async () => {
    const en = dictionaries.en.aiChat;
    await openAndChoose();
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    await act(async () => { ctl!.error(new TypeError("network")); await new Promise((r) => setTimeout(r, 0)); });
    expect(await screen.findByText(en.planConnectionLost)).toBeTruthy();
    expect(screen.queryByText(en.errors.unavailable)).toBeNull();
    expect(screen.queryByRole("button", { name: en.retry })).toBeNull();
    expect(sent).toHaveLength(1);
  });


  it("a first send that fails before any session exists tells the canvas a null thinking, then closes it with a null end (S3)", async () => {
    noSession = true;
    render(<I18nProvider locale="en"><NightshiftAiPanel channelId="c1" channelSlug="chronos" /></I18nProvider>);
    await waitFor(() => expect(screen.getAllByRole("textbox").some((b) => !(b as HTMLTextAreaElement).disabled)).toBe(true));
    const box = screen.getAllByRole("textbox").find((b) => !(b as HTMLTextAreaElement).disabled)!;
    await act(async () => fireEvent.change(box, { target: { value: "a touching film about a father far away" } }));
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ action: "start", stream: true });
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "phase", phase: "thinking" });
    await send({ type: "end", status: 409, body: { error: "model_unavailable" } });
    await act(async () => { ctl!.close(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(activity).toContainEqual({ session_id: null, phase: "end", reason: "failed" }));
    expect(activity).toEqual([{ session_id: null, phase: "thinking" }, { session_id: null, phase: "end", reason: "failed" }]);
  });

  it("a server with the stream off answers JSON, and the panel reads it as before", async () => {
    answer = { kind: "json", status: 200, body: DONE_BODY };
    await openAndChoose();
    expect(await screen.findByText(dictionaries.en.aiChat.modelVideo.replace("{name}", "MiniMax H3"))).toBeTruthy();
    expect(activity).toEqual([{ session_id: S1, phase: "planning", action: "choose" }, { session_id: S1, phase: "end" }]);
  });

  it.each(["en", "ru", "uz"] as const)("says the progress, the Written label and the chapter in %s", async (locale) => {
    const w = dictionaries[locale].aiChat;
    await openAndChoose(locale);
    await waitFor(() => expect(ctl).not.toBeNull());
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    expect(await screen.findByText(fmt(w.planProgress, { n: 0, total: 2 }))).toBeTruthy();
    await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
    const region = await screen.findByRole("region", { name: fmt(w.planChapter, { n: 1, title: "Dawn" }) });
    expect(region.textContent).toContain(w.planWritten);
    await send({ type: "phase", phase: "saving" });
    expect(await screen.findByText(w.planSaving)).toBeTruthy();
  });
});

describe("the stream's words", () => {
  it("exist in en, ru and uz, are not English in ru and uz, and keep their placeholders", () => {
    const keys = ["planProgress", "planAllWritten", "planConnectionLost", "planSaving", "planPricing", "planWritten", "planChapter"] as const;
    for (const k of keys) {
      const en = dictionaries.en.aiChat[k];
      for (const l of ["ru", "uz"] as const) {
        const v = dictionaries[l].aiChat[k];
        expect(typeof v === "string" && v.length > 0, `${l}.${k}`).toBe(true);
        expect(v, `${l}.${k}`).not.toBe(en);
        expect((v.match(/\{\w+\}/g) ?? []).sort(), `${l}.${k}`).toEqual((en.match(/\{\w+\}/g) ?? []).sort());
      }
    }
  });
});

const studio = (scope: string, session: string | null) => (
  <I18nProvider locale="en">
    <StudioSplit key={scope} dockScope={scope} dockEntry={session} initialSession={session}
      chat={<NightshiftAiPanel channelId={scope} channelSlug={scope} initialSession={session} />}
      column={<PlanColumn initialSession={session}>My canvas</PlanColumn>} />
  </I18nProvider>
);

async function startBoardStream({ explicitSession = true } = {}) {
  if (explicitSession) search.set("brain", S1);
  const view = render(studio("workspace-a", explicitSession ? S1 : null));
  const button = await waitFor(() => {
    const options = screen.queryByTestId("plan-scenarios");
    return (options && within(options).queryByRole("button", { name: "Choose this one: Alpha" })) ?? chooseAlpha();
  });
  if (!explicitSession && !phone) expect(screen.getByTestId("studio-plan-column").dataset.view).toBe("canvas");
  await act(async () => fireEvent.click(button));
  await waitFor(() => expect(ctl).not.toBeNull());
  await send({ type: "phase", phase: "planning" });
  await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 2, about: 2 });
  return view;
}

const board = () => within(screen.getByTestId("plan-board-pane"));
const shot = "plan-card-scene#1";
const checkDawn = async () => {
  await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
  expect((await board().findByTestId(shot)).textContent).toContain("Dawn-1");
};

describe("the Studio board reading actual streamed plan windows", () => {
  it.each([
    { priced: true, collapsed: false },
    { priced: true, collapsed: true },
    { priced: false, collapsed: false },
  ])("takes the phone Plan tab to its existing chat review ($priced/$collapsed) without submitting", async ({ priced, collapsed }) => {
    phone = true;
    await startBoardStream();
    fireEvent.click(screen.getByTestId("studio-tab-plan"));
    expect(screen.queryByTestId("plan-review-chat")).toBeNull();
    savedBrief = { ...DONE_BODY.brief, status: "ready" };
    await send({ type: "end", status: 200, body: { ...DONE_BODY, brief: savedBrief,
      film_quote: priced
        ? { priced: true, quote_id: "fq-2-" + "a".repeat(32), total: 40, may_start: true, startable: true }
        : { priced: false, total: null, refusals: [{ reason: "model_not_set" }], may_start: true, startable: false },
    } });
    await act(async () => ctl!.close());
    const target = await screen.findByTestId(priced ? "film-create-key" : "film-create");
    expect(target.closest("[hidden]")).not.toBeNull();
    if (collapsed) {
      fireEvent.click(screen.getByTestId("studio-tab-chat"));
      fireEvent.click(screen.getByRole("button", { name: dictionaries.en.aiChat.shell.collapse }));
      expect(screen.queryByTestId("studio-tab-chat")).toBeNull();
    }
    const jump = await screen.findByRole("button", {
      name: priced ? dictionaries.en.studioLive.plan.reviewPrice : dictionaries.en.studioLive.plan.openChat,
    });
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(jump);
    expect(target.closest("[hidden]")).toBeNull();
    expect(document.activeElement).toBe(target);
    expect(screen.queryByTestId("film-create-confirm")).toBeNull();
    expect(vi.mocked(fetch).mock.calls).toHaveLength(calls);
    expect(screen.getAllByTestId("film-create-key")).toHaveLength(1);
  });

  it("shows a checked scene before end, retracts it, and draws only the saved brief on success", async () => {
    await startBoardStream();
    await checkDawn();
    expect(screen.getByTestId("plan-board-pane").dataset.stage).toBe("planning");
    const note = board().getByTestId("plan-storyboard").textContent;
    expect(note).toContain(dictionaries.en.studioLive.plan.storyboardStreamNote);
    expect(note).not.toContain(dictionaries.en.studioLive.plan.storyboardNote);
    expect((chooseAlpha() as HTMLButtonElement).disabled).toBe(true);

    await send({ type: "retract", what: "plan.window", index: 0 });
    await waitFor(() => expect(board().queryByTestId(shot)).toBeNull());

    await checkDawn();
    savedBrief = { ...emptyBrief, status: "ready", scenes: [{ id: "s1", n: 1, title: "Saved scene", duration_s: 60 }] };
    await send({ type: "end", status: 200, body: { ...DONE_BODY, brief: savedBrief } });
    await act(async () => ctl!.close());
    await waitFor(() => expect(board().getByTestId(shot).textContent).toContain("Saved scene"));
    expect(board().queryByText("Dawn-1")).toBeNull();
    expect(screen.getByTestId("plan-board-pane").dataset.stage).toBe("ready");
    expect(sent).toHaveLength(1);
  });

  it.each(["refused", "disconnected"] as const)("drops previews after a %s plan without resubmitting", async (outcome) => {
    await startBoardStream();
    await checkDawn();

    if (outcome === "refused") await send({ type: "end", status: 502, body: { error: "plan_failed", reason: "vendor_error" } });
    await act(async () => ctl!.close());
    await waitFor(() => expect(board().queryByTestId(shot)).toBeNull());
    expect(sent).toHaveLength(1);
  });

  it.each(["desktop", "phone"] as const)("keeps one live turn while the %s dock is collapsed and reopened", async (viewport) => {
    phone = viewport === "phone";
    await startBoardStream({ explicitSession: false });
    const labels = dictionaries.en.aiChat.shell;
    const textbox = screen.getByRole("textbox", { name: labels.label });
    fireEvent.click(screen.getByRole("button", { name: labels.collapse }));
    const restore = screen.getByRole("button", { name: labels.expand });
    expect(document.activeElement).toBe(restore);
    expect(screen.queryByRole("textbox", { name: labels.label })).toBeNull();
    if (phone) expect(screen.getByTestId("studio-split").dataset.tab).toBe("plan");
    await checkDawn();
    expect(board().getByRole("heading", { name: "Alpha", level: 2 })).toBeTruthy();

    fireEvent.click(restore);
    expect(screen.getByRole("textbox", { name: labels.label })).toBe(textbox);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: labels.collapse }));
    if (phone) expect(screen.getByTestId("studio-split").dataset.tab).toBe("chat");
    await send({ type: "end", status: 200, body: DONE_BODY });
    await act(async () => ctl!.close());
    expect(sent).toHaveLength(1);
  });

  it.each([S1, S2])("only keeps an intentional My Canvas choice for the restored conversation (%s)", async (pinnedSession) => {
    window.localStorage.setItem(VIEW_MEMORY_KEY, JSON.stringify({ session: pinnedSession, view: "canvas" }));
    await startBoardStream({ explicitSession: false });
    expect(new URL(window.location.href).searchParams.get("brain")).toBeNull();
    await send({ type: "plan.window", index: 0, n: 1, of: 2, parts: [part(1, "Dawn")] });
    if (pinnedSession === S1) {
      expect(screen.getByTestId("studio-plan-column").dataset.view).toBe("canvas");
      expect(screen.queryByTestId("plan-board-pane")).toBeNull();
      fireEvent.click(screen.getByTestId("plan-switch-plan"));
    }
    expect((await board().findByTestId(shot)).textContent).toContain("Dawn-1");
    expect(sent).toHaveLength(1);
    await send({ type: "end", status: 200, body: DONE_BODY });
    await act(async () => ctl!.close());
  });

  it.each(["workspace", "conversation"] as const)("drops old previews and ignores late windows after switching %s", async (scope) => {
    const view = await startBoardStream();
    await checkDawn();

    search = new URLSearchParams({ brain: S2 });
    view.rerender(studio(scope === "workspace" ? "workspace-b" : "workspace-a", S2));
    await waitFor(() => expect(board().getByRole("heading", { name: "Workspace B" })).toBeTruthy());
    expect(board().queryByTestId(shot)).toBeNull();
    if (scope === "conversation") {
      search = new URLSearchParams({ brain: S1 });
      view.rerender(studio("workspace-a", S1));
      await waitFor(() => expect(board().getByRole("heading", { name: "Alpha", level: 2 })).toBeTruthy());
      expect(board().queryByTestId(shot)).toBeNull();
    }
    const before = activity.length;
    await send({ type: "plan.window", index: 1, n: 2, of: 2, parts: [part(2, "Dusk")] });
    await send({ type: "end", status: 200, body: DONE_BODY });
    await act(async () => ctl!.close());
    expect(activity).toHaveLength(before);
    expect(board().queryByTestId(shot)).toBeNull();
    expect(sent).toHaveLength(1);
  });
});


describe("server proposals on the Studio board", () => {
  it.each(["desktop", "phone"] as const)("reveals the returned options and chooses a checked scene with the %s dock collapsed", async (viewport) => {
    phone = viewport === "phone";
    noSession = true;
    proposeOnSend = true;
    render(studio("workspace-a", null));
    const labels = dictionaries.en.aiChat.shell;
    const textbox = await waitFor(() => {
      const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: labels.label });
      expect(input.disabled).toBe(false);
      return input;
    });
    expect(screen.queryByTestId("plan-scenarios")).toBeNull();
    fireEvent.change(textbox, { target: { value: "A kite over the old city" } });
    fireEvent.keyDown(textbox, { key: "Enter" });

    const options = await screen.findByTestId("plan-scenarios");
    expect(within(options).getByRole("heading", { name: "Alpha" })).toBeTruthy();
    expect(within(options).getByText("idea Alpha")).toBeTruthy();
    expect(within(options).getByRole("heading", { name: "Beta" })).toBeTruthy();
    expect(options.querySelector("[data-plan-turns='2']")?.textContent).toContain("2");
    expect(sent).toMatchObject([{ action: "start", prompt: "A kite over the old city" }]);

    if (phone) fireEvent.click(screen.getByTestId("studio-tab-chat"));
    fireEvent.click(screen.getByRole("button", { name: labels.collapse }));
    const pick = within(options).getByRole("button", { name: "Choose this one: Beta" });
    await act(async () => {
      fireEvent.click(pick);
      fireEvent.click(pick);
    });
    await waitFor(() => expect(ctl).not.toBeNull());
    expect(sent).toMatchObject([{ action: "start" }, { action: "choose", session: S1, index: 1 }]);
    expect(screen.queryByTestId("plan-scenarios")).toBeNull();
    expect(document.activeElement).toBe(board().getByRole("heading", { level: 2 }));
    await send({ type: "plan.begun", windows: 2, chapters: 2, at_most: 4, about: 2 });
    await checkDawn();

    fireEvent.click(screen.getByRole("button", { name: labels.expand }));
    expect(screen.getByRole("textbox", { name: labels.label })).toBe(textbox);
    expect(sent).toHaveLength(2);
    await send({ type: "end", status: 200, body: DONE_BODY });
    await act(async () => ctl!.close());
  });

  it("restores only the workspace's current offers from history", async () => {
    const first = render(studio("workspace-a", null));
    await waitFor(() => expect(chooseAlpha()).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-switch-plan"));
    expect(await screen.findByTestId("plan-scenarios")).toBeTruthy();
    first.unmount();
    const restored = render(studio("workspace-a", null));
    expect(await screen.findByTestId("plan-scenarios")).toBeTruthy();
    expect(sent).toHaveLength(0);

    noSession = true;
    restored.rerender(studio("workspace-b", null));
    fireEvent.click(screen.getByTestId("plan-switch-plan"));
    await waitFor(() => expect(screen.queryByTestId("plan-scenarios")).toBeNull());
    expect(sent).toHaveLength(0);
  });
});
