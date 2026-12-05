"use client";

import { isResearchStarter, RESEARCH_STARTER_PARAM } from "@/lib/brain/research-starter";
import { clearResearchDraft, readResearchDraft, readResearchSend, researchSendId, saveResearchDraft, type ResearchDraftScope } from "@/lib/brain/research-draft";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Pencil, TriangleAlert } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { takeLandingIdea } from "@/lib/brain/handoff";
import { pluralText } from "@/lib/plural";
import { changeOptions, isInferable, readSlots, runLink, speechOf, type Brief, type BrainCard, type BrainSlots, type InferableSlot, type Scenario } from "@/lib/brain/logic";
import { CONTACT_HREF, LEGAL } from "@/lib/legal";
import { formatCredits } from "@/lib/credits";
import { ChatShell, type ChatTurn } from "@/components/chat/ChatShell";
import { ChatHistoryFrame, type ChatHistorySource, type HistoryResult } from "@/components/chat/ChatHistory";
import { channelPath } from "@/lib/channels";
import { RESEARCH_CARD_IDS, RESEARCH_CONVERSATION_PARAM } from "@/lib/research";
import { ResearchSourcesList } from "@/components/brain/ResearchSourcesList";
import { readResearchContext, type ResearchContext } from "@/lib/brain/research-context";
import { StateBlock } from "@/components/states/StateBlock";
// S2's Create (#905): the quote, the person's confirmation and the start route, with every refusal's remedy. Not redone here.
import { FilmCreateButton } from "@/components/studio-timeline/FilmCreateButton";
import { RefSheetsPanel } from "@/components/brain/RefSheetsPanel";
import { ScenarioChoice, type ScenarioOption } from "./ScenarioChoice";
import { StudioScenarioContext } from "@/components/studio-live/scenario-offer";
import { StudioReviewRegistration } from "@/components/studio-live/price-review";
import { StudioAiCollapseButton } from "@/components/brain/StudioAiDock";
import { coerceQuote, type FilmQuote } from "@/lib/studio/timeline";
import { pluralForm } from "@/lib/plural";
// The gate's client-safe vocabulary (#898): the codes and their remedies are the gate's own, never retyped here.
import { CHAT_GATE_REMEDY, isChatGateError, type ChatGateRemedy, type ChatGateVerdict } from "@/lib/brain/chat-gate";
import { failureClass, failureWords } from "@/lib/brain/failure";
import { formatDayTime } from "@/lib/date-format";
import { BrainStreamCut, readBrainAnswer, type BrainPhase, type BrainStreamEvent, type StreamWindowPart } from "@/lib/brain/stream-events";
import { clearBrainActivity, dispatchBrainCanvas } from "@/lib/brain/canvas-events";
import "./nightshift-ai-panel.css";

/**
 * Nightshift AI, docked on the left of the Studio canvas (docs/studio/NIGHTSHIFT_AI.md), drawn in the same shell as the owner's
 * (components/chat): the bare N, "Salom, {name}", the pill composer, Copy and the thumbs, the aurora while an answer is on its way,
 * and the person's own stored conversations (0199) in the history drawer. The shell draws; this file owns the route, the meter and
 * every refusal, as the owner's console does for its own.
 *
 * It talks only to /api/brain (the browser never reaches a vendor) and lists and opens conversations only through
 * /api/brain/history, which pins them to this workspace, this channel and this person. Its buttons ask questions, pick answers and
 * choose a scenario; the one that spends is the existing one:
 *   - long: a LINK to the Run now form, prefilled — that form's own priced button holds and starts (CLAUDE.md rule 3);
 *   - short: S2's FilmCreateButton (#905), given the draft and quote_film's answer: it asks the person to confirm that number and
 *     starts the film through the film route; this panel only records the handoff once it went through, and the board beside it
 *     turns to the film in place (`nightshift:brain-handoff` and `&film=` in the URL; no reload).
 * Every price shown is the server's; with none, no number is shown (rule 5). Every BRIEF change is announced to the canvas (S6b) with
 * the browser event `nightshift:brain-brief`.
 *
 * No Regenerate: the conversation is stored turn by turn and each turn moves the plan on, so an answer cannot be swapped for another
 * (asking again would store the question twice and answer it from the next step). Rename and delete are not offered either: 0199
 * has no function for them, and the panel shows nothing that does not work.
 */

/** `reserved` / `reserved_until` (0232): turns held by storyboards being written and when the last hold ends; held is not used. */
type Plan = { used: number | null; limit: number | null; trial_left: number | null; max_input_chars: number; reserved?: number; reserved_until?: string | null };
type Msg = { key: string; role: "user" | "assistant"; content: string; scenarios?: Scenario[]; factsState?: string; researchContext?: ResearchContext };
type State =
  | { state: "loading" }
  | { state: "hidden" }
  | { state: "failed" }
  | { state: "not_enabled" }
  | { state: "session_ended" }
  | { state: "ready"; plan: Plan; model: string; canEdit: boolean; canRun: boolean; gate: ChatGateVerdict | null };
/** The draft the plan priced: its id, quote_film's answer as S2 reads it (coerceQuote), and which outline it came from. */
/** `version`: the film's version after the character sheets were attached (its quote is then that version's), else absent. */
type FilmReady = { id: string; quote: FilmQuote | null; index: number; version?: number };
/** The age refusals (0192) are #900's state: its words, no Retry, and the way to Create's 18+ box or support (actionFor). They
 *  never reach the gate block too, before a press or after one, so the age state is said once. */
const AGE_CODES: ReadonlySet<string> = new Set(["adult_only_service", "adult_attestation_required"]);
type GateRemedy = Exclude<ChatGateRemedy, "confirm_age">;
/** The remedy of a refusal the model's gate gave (#898 lib/brain/chat-gate), or null when it is not the gate's or is an age one. */
const gateRemedy = (e: unknown): GateRemedy | null => {
  if (!isChatGateError(e) || AGE_CODES.has(e)) return null;
  const r = CHAT_GATE_REMEDY[e];
  return r === "confirm_age" ? null : r;
};
/** A refusal with its remedy: a Retry when another press could go differently, or a link to the place the fix is made. */
type Problem = { text: string; retry: (() => void) | null; code?: string; action?: { href: string; label: string } | null;
                 /** The press's own words when they are not "Try again" ("Check again": nothing is re-sent but a question). */
                 retryLabel?: string } | null;
/** A streamed press so far: the last real phase, the plan's size once begun, and every part of every window that passed its checks. */
type LivePlan = { phase: BrainPhase | null; chapters: number; windows: number; byWindow: ReadonlyMap<number, StreamWindowPart[]> };
const NO_LIVE: LivePlan = { phase: null, chapters: 0, windows: 0, byWindow: new Map() };
/** The chapters whose every part has arrived, in story order: a chapter split across two windows is written once both are. */
function writtenChapters(l: LivePlan): { n: number; title: string; scenes: StreamWindowPart["scenes"] }[] {
  const by = new Map<number, StreamWindowPart[]>();
  for (const parts of l.byWindow.values()) {
    for (const p of parts) by.set(p.chapter_n, [...(by.get(p.chapter_n) ?? []), p]);
  }
  return [...by.entries()].sort(([a], [b]) => a - b).flatMap(([n, parts]) => {
    const ordered = parts.sort((a, b) => a.part - b.part);
    if (ordered.some((p, i) => p.parts !== ordered.length || p.part !== i + 1)) return [];
    return [{ n, title: ordered[0].title, scenes: ordered.flatMap((p) => p.scenes) }];
  });
}
/** The server's choice of models for the draft (app/api/brain/turn `models`), by name; a role with none on sale is null. */
type FilmModels = { clip: { id: string; name: string } | null; keyframe: { id: string; name: string } | null };
function readModels(v: unknown): FilmModels | null {
  if (!v || typeof v !== "object") return null;
  const one = (x: unknown) => {
    const o = x && typeof x === "object" ? (x as { id?: unknown; name?: unknown }) : null;
    return o && typeof o.id === "string" && typeof o.name === "string" && o.name ? { id: o.id, name: o.name.slice(0, 80) } : null;
  };
  const m = v as { clip?: unknown; keyframe?: unknown };
  return { clip: one(m.clip), keyframe: one(m.keyframe) };
}
/** A failed plan's reasons a new attempt cannot change (Lens L7): the outline cannot fit, the model is not set up or not allowed. */
const NO_RETRY_REASONS = new Set(["not_plannable", "vendor_auth", "not_configured", "prompt_too_long", "content_refused", "plan_over_cap",
  "plan_superseded",
  // 0275: every other failure whose fix is on our side (lib/brain/failure.ts, class operator).
  "vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged"]);
/** A film's id as the server sends it: only one of these is ever put into a link. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 0211's lease, as the history read says it (lib/server/brain/conversation.ts planState). `until` is when a running one ends. */
type PlanLease = { state: "running" | "failed" | "done" | "unknown"; reason: string | null; until: number; index: number | null; proposal: number | null };
function readLease(v: unknown): PlanLease | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { state?: unknown; reason?: unknown; expires_at?: unknown; scenario_index?: unknown; proposal_id?: unknown };
  const state = o.state === "running" || o.state === "failed" || o.state === "done" ? o.state : "unknown";
  const until = typeof o.expires_at === "string" ? Date.parse(o.expires_at) : NaN;
  return { state, reason: typeof o.reason === "string" ? o.reason : null, until: Number.isFinite(until) ? until : 0,
           index: typeof o.scenario_index === "number" ? o.scenario_index : null, proposal: typeof o.proposal_id === "number" ? o.proposal_id : null };
}
/** The history route's answer, with whether the same request could go differently a moment later (a 503, a dropped connection). */
type HistoryRead<T> = { ok: true; value: T } | { ok: false; gone?: boolean; notEnabled?: boolean; message: string; retry: boolean };
/** Refusals a Retry cannot change: the same press would meet the same answer. */
const NO_RETRY = [
  "chat_daily_cap", "chat_plan_required", "message_too_long", "session_closed", "short_not_available", "channel_required", "nothing_to_choose",
  "forbidden", "content_refused", "output_too_long", "brief_too_large", "not_a_member",
  // 0275: the person's ceiling on failed answers today; another press meets the same ceiling.
  "chat_model_failing",
  // The plan step's refusals another press cannot change (lib/server/brain/plan, 0211's lease).
  "plan_over_cap", "plan_running", "plan_unavailable", "plan_superseded", "proposal_outdated",
  // A project's own storyboard conversation (lib/server/brain/film-plan): it is continued in the project, never here.
  "film_conversation",
  // A scene over the models' prompt limit was already asked again once: another press spends turns on the same outline.
  "prompt_too_long",
  // The outline's looks cannot fit any shot's prompt: the same press meets the same outline (a new proposal is the remedy).
  "looks_too_long",
  // A stored storyboard that speaks where only a wordless film can be made: choosing it again meets the same refusal.
  "speech_not_available",
  // The account's own 18+ answer (0192): a Retry would meet the same refusal; the remedy is where the age is answered (Pixel on #900).
  "adult_only_service", "adult_attestation_required",
  // The gate's other refusals whose remedy is not "retry": the same press meets the same region or support case.
  ...Object.keys(CHAT_GATE_REMEDY).filter((k) => !AGE_CODES.has(k) && gateRemedy(k) !== "retry"),
];
/** One id per press, kept on that press's retries: the server answers a repeat of it as a duplicate, never a second message. */
/** The one chip-change card on screen (a chip's aria-controls). */
const CHANGE_CARD_ID = "ns-ai-change-card";
const pressId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
/**
 * A short plan is written on the server in up to a few minutes, each call a turn (lib/server/brain/plan.ts). Its press id is kept
 * in this tab's sessionStorage until the answer arrives: after a refresh the panel waits for that plan instead of offering a second
 * press, which would take the turns again. The route's own limit (maxDuration 300 s) bounds the wait.
 */
const PLAN_WAIT_MS = 310_000;
// A first turn can take up to the turn route's 300-second budget.
const RESEARCH_WATCH_MS = 300_000;
const RESEARCH_CHECK_MS = 5_000;
type ResearchAttemptRead = HistoryRead<Record<string, unknown>>;
type ResearchRecovery = {
  attempt: NonNullable<ReturnType<typeof readResearchSend>>;
  resend?: () => void;
};
type PendingPlan = { rid: string; index: number; title: string; at: number };
const planKey = (sid: string) => `nightshift-ai-plan:${sid}`;
function pendingPlan(sid: string): PendingPlan | null {
  try {
    const v = JSON.parse(window.sessionStorage.getItem(planKey(sid)) ?? "null") as PendingPlan | null;
    return v && typeof v.rid === "string" && typeof v.index === "number" && typeof v.title === "string" && typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}
function keepPlan(sid: string, p: PendingPlan | null) {
  try {
    if (p) window.sessionStorage.setItem(planKey(sid), JSON.stringify(p));
    else window.sessionStorage.removeItem(planKey(sid));
  } catch {
    // No storage (private mode): the press still works; only a refresh mid-plan loses the wait.
  }
}
const HISTORY_ROUTE = "/api/brain/history";
const INPUT_ID = "ns-ai-input";

type StoredMessage = { id: number; role: "user" | "assistant"; content: string; payload?: { scenarios?: Scenario[]; factsState?: string; researchContext?: ResearchContext } | null };
type PairedTurn = { key: string; q: string; a: string; msg: Msg | null };

/**
 * A choice of an outline, as the plan step stores it (the outline's title as the person's message, lib/server/brain/plan.ts): it is
 * the person's press, not a question waiting for an answer, so it is never drawn as "no saved answer" (Lens M5). While the plan runs
 * the panel draws it once (`asking`); afterwards the plan card carries the title.
 */
/**
 * A short digest of the BRIEF's characters (their looks and stages): the sheets panel is keyed on it, so a plan chosen again with
 * other characters or looks starts the panel fresh (no confirm box, no quote of the old cast left on screen; Lens M4).
 */
export function charactersKey(brief: Pick<Brief, "characters">): string {
  const text = JSON.stringify((brief.characters ?? []).map((c) => [c.id, c.name, c.look ?? null, c.age_stages ?? null]));
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function withoutChoices(messages: Msg[]): Msg[] {
  return messages.filter((m, i) => {
    if (m.role !== "user") return true;
    const prev = messages.slice(0, i).reverse().find((x) => x.role === "assistant");
    return !prev?.scenarios?.some((s) => s.title === m.content);
  });
}

/** The stored messages as the shell's question-and-answer turns. A conversation can open with the assistant (no question above it),
 *  and a question whose answer was never stored keeps a line saying so, rather than vanishing or borrowing the next answer. */
export function pairTurns(messages: Msg[], noAnswer: string): PairedTurn[] {
  const out: PairedTurn[] = [];
  let q: Msg | null = null;
  for (const m of withoutChoices(messages)) {
    if (m.role === "user") {
      if (q) out.push({ key: `${q.key}-none`, q: q.content, a: noAnswer, msg: null });
      q = m;
    } else {
      out.push({ key: m.key, q: q?.content ?? "", a: m.content, msg: m });
      q = null;
    }
  }
  if (q) out.push({ key: `${q.key}-none`, q: q.content, a: noAnswer, msg: null });
  return out;
}

export function NightshiftAiPanel({ channelId, channelSlug, greetingName = null, initialSession, initialPrompt, researchDraftScope = null, researchPreview, fresh = false, takeIdea = false }: {
  channelId: string | null;
  channelSlug: string;
  /** The first name the greeting uses (lib/owner-console/greeting.ts firstNameOf); none: a plain hello, never an address. */
  greetingName?: string | null;
  initialSession?: string | null;
  initialPrompt?: string | null;
  researchDraftScope?: ResearchDraftScope | null;
  researchPreview?: ReactNode;
  fresh?: boolean;
  takeIdea?: boolean;
}) {
  const { t, fmt, locale } = useI18n();
  const c = t.aiChat;
  const setOffer = useContext(StudioScenarioContext)?.setOffer;
  const [load, setLoad] = useState<State>({ state: "loading" });
  const [retryingRead, setRetryingRead] = useState(false);
  const restoreReadFocus = useRef(false);
  const [session, setSessionState] = useState<string | null>(null);
  const registerReview = useContext(StudioReviewRegistration);
  const reportReview = useCallback((element: HTMLElement | null, priced: boolean) => {
    registerReview?.(element && session ? { sessionId: session, element, priced } : null);
  }, [session, registerReview]);
  // A mirror of `session` for the closures a Retry keeps: one made before a Start returned its id must still continue that chat.
  const sessionRef = useRef<string | null>(null);
  const setSession = useCallback((sid: string | null) => {
    sessionRef.current = sid;
    setSessionState(sid);
  }, []);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [card, setCard] = useState<BrainCard | null>(null);
  /** The slots as the server stored them: the inferred ones are drawn as chips the person can change. */
  const [slots, setSlots] = useState<BrainSlots>({});
  /** The inferred slot whose chip was pressed: its card of the server's own options (or the box, for the audience). */
  const [changing, setChanging] = useState<InferableSlot | null>(null);
  const chipRefs = useRef<Partial<Record<InferableSlot, HTMLButtonElement | null>>>({});
  const changeCardRef = useRef<HTMLFieldSetElement | null>(null);
  /** Close a chip's card; `refocus`: back to the chip that opened it (Escape, Keep it), never to <body> (Pixel M1). */
  const closeChange = (refocus: boolean) => {
    const opener = changing;
    setChanging(null);
    if (refocus && opener) setTimeout(() => chipRefs.current[opener]?.focus(), 0);
  };
  // On open, focus goes into the card (its first option, or Keep it), and the card is scrolled into view, never below the fold.
  useEffect(() => {
    if (!changing) return;
    const card = changeCardRef.current;
    if (!card) return;
    card.scrollIntoView?.({ block: "nearest" });
    (card.querySelector("button") as HTMLButtonElement | null)?.focus();
  }, [changing]);
  /** An option as the person reads it, in the app's language; the value sent is always the server's own (Pixel m1, m4). */
  const optionLabel = (k: InferableSlot, v: string) =>
    k === "language" ? (c.languageNames as Record<string, string>)[v] ?? v : k === "aspect" ? (c.aspectNames as Record<string, string>)[v] ?? v : v;
  const [brief, setBrief] = useState<Brief | null>(null);
  const [step, setStep] = useState<string>("asking");
  const [film, setFilm] = useState<FilmReady | null>(null);
  // The models the server chose for the draft (the choose answer), named on the card; null = not chosen yet on this screen.
  const [models, setModels] = useState<FilmModels | null>(null);
  const [prefill, setPrefill] = useState<string | null>(initialPrompt ?? null);
  const [activeResearchDraft, setActiveResearchDraft] = useState(researchDraftScope);
  const [watchedFirstSend, setWatchedFirstSend] = useState<ResearchRecovery | null>(null);
  const [composerVersion, setComposerVersion] = useState(0);
  const [consumedDraft, setConsumedDraft] = useState<string | null>(null);
  const researchDraft = useMemo(() => activeResearchDraft ? {
    read: () => readResearchDraft(activeResearchDraft),
    write: (text: string) => saveResearchDraft(activeResearchDraft, text),
  } : null, [activeResearchDraft]);

  const leaveResearchDraft = useCallback((options: { sent?: string; discard?: boolean } = {}) => {
    if (!activeResearchDraft) return;
    // Opening recovered history can remount the composer before the storage-backed field has rendered.
    const followUp = options.sent !== undefined ? readResearchDraft(activeResearchDraft) : null;
    if (options.discard || options.sent !== undefined) clearResearchDraft(activeResearchDraft);
    if (options.sent !== undefined) setConsumedDraft(options.sent);
    else setComposerVersion((version) => version + 1);
    setActiveResearchDraft(null);
    setWatchedFirstSend(null);
    setPrefill(followUp?.trim() !== options.sent ? followUp : null);
  }, [activeResearchDraft]);
  const [busy, setBusy] = useState(false);
  /** The words in flight, or the ones whose turn failed: drawn as the person's bubble under the thread until answered. */
  const [asking, setAsking] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [capped, setCapped] = useState(false);
  // The storyboard is being written (a short outline was chosen): its own status, never a bare "thinking".
  const [planning, setPlanning] = useState(false);
  /** The plan being waited on is another tab's (0211's plan_running), said in its own words rather than "writing". */
  const [planOther, setPlanOther] = useState(false);
  /** What a streamed press has delivered so far (LIVE_CREATION_PLAN §3.5): real phases and checked windows only, dropped at `end`. */
  const [live, setLiveState] = useState<LivePlan | null>(null);
  const liveRef = useRef<LivePlan | null>(null);
  /** The stream was cut and the plan is followed through its lease: the last live view stays, with words that say so. */
  const [streamCut, setStreamCut] = useState(false);
  const setLive = useCallback((l: LivePlan | null) => {
    liveRef.current = l;
    setLiveState(l);
  }, []);
  /** Aborted when the panel unmounts: a wait started by a press (choose) stops with it, never polls a closed panel (Lens M2). */
  const life = useRef<AbortController | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    life.current = ctl;
    return () => ctl.abort();
  }, []);
  useEffect(() => () => clearBrainActivity(), []);
  // A URL handover can start before the scoped history read returns the next session.
  const selectedSession = useRef({ id: initialSession ?? null, fresh });
  if (selectedSession.current.id !== (initialSession ?? null) || selectedSession.current.fresh !== fresh) {
    selectedSession.current = { id: initialSession ?? null, fresh };
  }
  const [lease, setLease] = useState<PlanLease | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [opening, setOpening] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const openingRequest = useRef<symbol | null>(null);
  // Opening another chat invalidates any older background response, even if the new read has already finished.
  const historyReadVersion = useRef(0);
  const beginOpen = useCallback((silent = false) => {
    const request = Symbol();
    const scope = selectedSession.current;
    const signal = life.current?.signal;
    historyReadVersion.current++;
    openingRequest.current = request;
    if (!silent) setOpening(true);
    return {
      current: () => openingRequest.current === request && selectedSession.current === scope && !signal?.aborted,
      finish: () => {
        if (openingRequest.current !== request) return;
        openingRequest.current = null;
        if (!silent && !signal?.aborted) setOpening(false);
      },
    };
  }, []);
  // A ref, not state: two presses before the re-render must not both pass (each would be a turn on the meter).
  const inFlight = useRef(false);
  /** A replayed start records each film once, including a confirmation that arrives after switching conversations. */
  const handedOff = useRef(new Set<string>());
  /** The film started from this page, in place: its Create stays on screen with its note after the conversation closes. */
  const [startedHere, setStartedHere] = useState<string | null>(null);
  /** A started film this conversation could not record (the handoff POST failed): said, with a retry, never swallowed (Lens M4). */
  const [handoffFailed, setHandoffFailed] = useState<string | null>(null);
  const keySeq = useRef(0);
  const localKey = (p: string) => `${p}${Date.now().toString(36)}-${++keySeq.current}`;
  // The shell's ids are numbers, stable per message: a thumb given to one answer stays on that answer, never on the next chat's.
  const turnIds = useRef(new Map<string, number>());
  const idFor = (key: string) => {
    let id = turnIds.current.get(key);
    if (id === undefined) {
      id = turnIds.current.size + 1;
      turnIds.current.set(key, id);
    }
    return id;
  };

  const announce = useCallback((sid: string, b: Brief | null, submittedText?: string) => {
    if (typeof window === "undefined") return;
    dispatchBrainCanvas({ kind: "brief", detail: { session_id: sid, updated_at: new Date().toISOString() } });
    const u = new URL(window.location.href);
    const newSession = u.searchParams.get("brain") !== sid;
    if (newSession || u.searchParams.has("ai")) {
      u.searchParams.set("brain", sid);
      if (newSession) u.searchParams.delete("film");
      u.searchParams.delete("ai");
      if (isResearchStarter(u.searchParams.get(RESEARCH_STARTER_PARAM))) {
        u.searchParams.delete(RESEARCH_STARTER_PARAM);
        setPrefill(null);
        leaveResearchDraft({ sent: submittedText });
      }
      window.history.replaceState(null, "", u.toString());
    }
    if (b) setBrief(b);
  }, [leaveResearchDraft]);

  // A ref: the router's identity is not a reason to read the conversation again.
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  // Set when the panel itself took a gone conversation off the URL: the page comes back into the fresh AI view, with no reason to
  // read again (that would open the latest conversation in place of the new chat the person was left with).
  const dropped = useRef(false);

  /** Back to a new chat, the state only (the URL is the caller's). */
  const clear = useCallback(() => {
    historyReadVersion.current++;
    setWatchedFirstSend(null);
    setRestoreFailed(false);
    setOffer?.(null);
    setSession(null);
    setMessages([]);
    setCard(null);
    setSlots({});
    setChanging(null);
    setBrief(null);
    setFilm(null);
    setStartedHere(null);
    setHandoffFailed(null);
    setModels(null);
    setLease(null);
    setStep("asking");
    setProblem(null);
    setAsking(null);
    setLive(null);
    setStreamCut(false);
  }, [setLive, setOffer, setSession]);

  /** A conversation that is not this person's here (gone): never continued, and taken off the URL. The canvas draws ?brain= from the
   *  page (LiveView), so it is a router replace, not history.replaceState: otherwise the canvas would keep drawing a conversation the
   *  panel is not showing. A replace, so Back does not return to it. */
  const forget = useCallback(
    (sid: string) => {
      if (sessionRef.current === sid) clear();
      if (typeof window === "undefined") return;
      const u = new URL(window.location.href);
      if (u.searchParams.get("brain") !== sid) return;
      u.searchParams.delete("brain");
      u.searchParams.delete("film");
      const view = u.searchParams.get("view");
      if (view !== "live" && view !== "timeline") u.searchParams.set("ai", "new");
      // Only a page that was drawn with ?brain= comes back with different props; otherwise there is no re-read to skip.
      if (initialSession) dropped.current = true;
      routerRef.current.replace(`${u.pathname}${u.search}${u.hash}`, { scroll: false });
    },
    [clear, initialSession],
  );

  const historyUrl = useCallback(
    (extra: string) => `${HISTORY_ROUTE}?${[channelId ? `channel=${encodeURIComponent(channelId)}` : "", extra].filter(Boolean).join("&")}`,
    [channelId],
  );

  const historyCall = useCallback(
    // `failed` is what a passing failure is called: opening one chat, or (the list's own words) loading the chats.
    async <T,>(url: string, read: (b: Record<string, unknown>) => T, failed: string = c.history.failed, signal?: AbortSignal): Promise<HistoryRead<T>> => {
      try {
        const res = await fetch(url, { cache: "no-store", signal });
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (res.ok && body) return { ok: true, value: read(body) };
        const err = typeof body?.error === "string" ? body.error : "";
        if (err === "gone") return { ok: false, gone: true, message: c.history.gone, retry: false };
        // A refusal that the same request would meet again is said without "try again", and offers no Retry.
        if (res.status === 401) return { ok: false, message: c.errors.session_ended, retry: false };
        if (err === "not_enabled") return { ok: false, notEnabled: true, message: c.errors.not_enabled, retry: false };
        if (res.status === 403) return { ok: false, message: c.history.forbidden, retry: false };
        if (res.status === 400) return { ok: false, message: c.history.badRequest, retry: false };
        if (res.status === 404) return { ok: false, message: c.history.notHere, retry: false };
        return { ok: false, message: failed, retry: true };
      } catch {
        return { ok: false, message: c.history.network, retry: true };
      }
    },
    [c],
  );

  /** One of this person's conversations here, through the scoped history route; switching to another clears the last one's film. */
  const loadSession = useCallback(
    async (sid: string, current: () => boolean = () => true): Promise<HistoryRead<{ hasAnswer: boolean }>> => {
      const r = await historyCall(historyUrl(`session=${encodeURIComponent(sid)}`), (b) => b);
      if (!current()) return { ok: false, message: c.history.busy, retry: false };
      if (!r.ok) return r;
      setRestoreFailed(false);
      const d = r.value as { session?: { step?: string }; card?: BrainCard | null; brief?: Brief | null; messages?: StoredMessage[]; plan?: unknown };
      if (sessionRef.current !== sid) {
        setFilm(null);
        setModels(null);
        setLive(null);
        setStreamCut(false);
      }
      // The plan's lease as the database keeps it (0211): what the wait below follows, across tabs and refreshes (Lens M1).
      setLease(readLease(d.plan));
      setSession(sid);
      setStep(d.session?.step ?? "asking");
      setCard(d.card ?? null);
      setSlots(readSlots((d.session as { slots?: unknown } | undefined)?.slots));
      setChanging(null);
      setBrief(d.brief && d.brief.version === 1 ? d.brief : null);
      setMessages((d.messages ?? []).map((m) => ({
        key: `m${m.id}`, role: m.role, content: m.content, scenarios: m.payload?.scenarios, factsState: m.payload?.factsState, researchContext: m.payload?.researchContext,
      })));
      return { ok: true, value: { hasAnswer: (d.messages ?? []).some((m) => m.role === "assistant") } };
    },
    [c.history.busy, historyCall, historyUrl, setLive, setSession],
  );

  /** Retry under the same history guard as a first open. */
  const reopen = useRef<(sid: string, submittedResearch?: string) => Promise<void>>(async () => {});
  /** A Retry of a stored, unanswered message (set below, beside `run`): read at the press, so it is never an older render's. */
  const retryTurn = useRef<(sid: string) => void>(() => {});
  const awaitResearchAnswer = (sid: string, submitted: string) => {
    setAsking(null);
    setRestoreFailed(true);
    setProblem({ text: c.researchAnswerPending, retryLabel: c.checkAgain, retry: () => void reopen.current(sid, submitted) });
  };
  reopen.current = async (sid: string, submittedResearch?: string) => {
    if (inFlight.current || openingRequest.current) return;
    const restore = beginOpen();
    setProblem(null);
    try {
      const r = await loadSession(sid, restore.current);
      if (!restore.current()) return;
      if (r.ok) {
        if (submittedResearch !== undefined) {
          if (!r.value.hasAnswer) return awaitResearchAnswer(sid, submittedResearch);
          announce(sid, null, submittedResearch);
        }
        setAsking(null);
        return;
      }
      if (r.gone) {
        setRestoreFailed(false);
        forget(sid);
        setReloadKey((k) => k + 1);
      }
      setProblem({ text: r.message, retryLabel: submittedResearch !== undefined ? c.checkAgain : undefined,
        retry: r.retry ? () => void reopen.current(sid, submittedResearch) : null });
    } finally {
      restore.finish();
    }
  };

  // Refreshing or losing a reply never retries a write. Discover an accepted first send through scoped history.
  const readFirstSend = useCallback((requestId: string, signal?: AbortSignal) =>
    historyCall(historyUrl(`attempt=${encodeURIComponent(requestId)}`), (body) => body, c.history.failed, signal),
  [historyCall, historyUrl, c.history.failed]);
  const recoverFirstSend = useRef<(current: () => boolean, recovery?: ResearchRecovery, known?: ResearchAttemptRead) => Promise<void>>(async () => {});
  async function checkFirstSend(recovery?: ResearchRecovery, known?: ResearchAttemptRead) {
    if (inFlight.current || openingRequest.current) return;
    // A periodic read proving the answer is still pending should leave the composer and focus alone.
    const restore = beginOpen(known?.ok === true && known.value.state === "pending");
    try {
      await recoverFirstSend.current(restore.current, recovery, known);
    } finally {
      restore.finish();
    }
  }
  const checkFirstSendRef = useRef(checkFirstSend);
  checkFirstSendRef.current = checkFirstSend;
  recoverFirstSend.current = async (current, recovery, known) => {
    if (!activeResearchDraft) return;
    const attempt = recovery?.attempt ?? readResearchSend(activeResearchDraft);
    if (!attempt) return;
    const request = recovery ?? { attempt };
    const retry = () => void checkFirstSend(request);
    const watch = () => setWatchedFirstSend((previous) => previous?.attempt.requestId === attempt.requestId ? previous : request);
    const showPending = () => {
      watch();
      setRestoreFailed(true);
      setProblem((previous) => previous?.code === "research_pending"
        ? previous : { text: c.researchAnswerPending, code: "research_pending", retryLabel: c.checkAgain, retry });
    };
    const r = known ?? await readFirstSend(attempt.requestId);
    if (!current()) return;
    // Before 0261, keep the explicit same-ID retry. When the read actually failed, retry the read first.
    if ((r.ok && r.value.state === "not_found") || (!r.ok && r.notEnabled)) {
      setWatchedFirstSend(null);
      setProblem(recovery?.resend ? { text: c.errors.unavailable, retry: recovery.resend } : null);
      setRestoreFailed(false);
      return;
    }
    if (!r.ok) {
      setRestoreFailed(true);
      if (r.retry) watch();
      else setWatchedFirstSend(null);
      setProblem((previous) => r.retry && previous?.code === "research_pending" ? previous : {
        text: r.message, code: r.retry ? "research_unconfirmed" : undefined, retryLabel: c.checkAgain, retry: r.retry ? retry : null,
      });
      return;
    }
    const { state, session: sid } = r.value;
    if ((state !== "pending" && state !== "answered" && state !== "unanswered")
      || typeof sid !== "string" || !UUID_RE.test(sid)) return;
    if (state === "pending") {
      showPending();
      return;
    }
    const chat = await loadSession(sid, current);
    if (!current()) return;
    if (!chat.ok) {
      setRestoreFailed(true);
      if (chat.retry) watch();
      else setWatchedFirstSend(null);
      setProblem({ text: chat.message, retryLabel: c.checkAgain, retry: chat.retry ? retry : null });
      return;
    }
    if (state === "answered" && !chat.value.hasAnswer) {
      showPending();
      return;
    }
    announce(sid, null, attempt.text);
    setReloadKey((key) => key + 1);
    setAsking(null);
    if (chat.value.hasAnswer) {
      setProblem(null);
      return;
    }
    // 0275: why the first send has no answer, and whether it was charged. With a reason the panel names the remedy and offers the
    // turn's own Retry (the message is stored and unanswered: 0199's p_retry, never a second copy) unless the fix is on our side.
    // Without one (before 0275) it says what it said before.
    const why = typeof r.value.reason === "string" ? r.value.reason : null;
    if (!why) {
      setProblem({ text: c.researchAnswerUnavailable, retry: null });
      return;
    }
    const words = failureWords({ ...c.failed, refused: c.errors.content_refused, too_large: c.errors.brief_too_large }, why, r.value.charged);
    setRestoreFailed(false);
    setProblem({ text: words.text, code: `failed_${words.cls}`, retry: words.retry ? () => retryTurn.current(sid) : null,
                 action: actionFor("model_failed", { reason: why }) });
  };

  useEffect(() => {
    if (!watchedFirstSend) return;
    const recovery = watchedFirstSend;
    const { requestId } = recovery.attempt;
    const controller = new AbortController();
    const scope = selectedSession.current;
    const until = Date.now() + RESEARCH_WATCH_MS;
    const canWatch = () => !controller.signal.aborted && selectedSession.current === scope && Date.now() < until
      && document.visibilityState !== "hidden" && navigator.onLine !== false;
    let timer: ReturnType<typeof setTimeout>;
    let checking = false;

    function expire() {
      controller.abort();
      clearTimeout(timer);
      setWatchedFirstSend((current) => current === recovery ? null : current);
    }

    function schedule() {
      if (canWatch()) timer = setTimeout(() => void check(), RESEARCH_CHECK_MS);
    }

    async function check() {
      if (checking) return;
      clearTimeout(timer);
      if (!canWatch()) return;
      if (inFlight.current || openingRequest.current) return schedule();
      checking = true;
      try {
        const version = historyReadVersion.current;
        const result = await readFirstSend(requestId, controller.signal);
        if (!canWatch() || historyReadVersion.current !== version) return;
        if (result.ok || !result.retry) {
          await checkFirstSendRef.current(recovery, result);
        }
      } finally {
        checking = false;
        schedule();
      }
    }

    // Wake immediately on reconnect or return to this tab, rather than running intervals in the background.
    const resume = () => void check();
    const expiry = setTimeout(expire, RESEARCH_WATCH_MS);
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    schedule();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(expiry);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [readFirstSend, watchedFirstSend]);

  const read = useCallback(async () => {
    const restore = beginOpen();
    setLoad({ state: "loading" });
    try {
      const res = await fetch(`/api/brain${channelId ? `?channel=${encodeURIComponent(channelId)}` : ""}`, { cache: "no-store" });
      if (!restore.current()) return;
      if (res.status === 404) return setLoad({ state: "hidden" });
      // An expired sign-in is said as such, with the way back; a Retry would only meet the same 401.
      if (res.status === 401) return setLoad({ state: "session_ended" });
      const d = await res.json().catch(() => ({}));
      if (!restore.current()) return;
      if (res.status === 503 && d.error === "not_enabled") return setLoad({ state: "not_enabled" });
      if (!res.ok) return setLoad({ state: "failed" });
      // GET /api/brain's `gate` (#898): read-only, the same check a turn runs. Only a verdict in the gate's own vocabulary is taken;
      // anything else is no verdict, and the turn's own gate still refuses after a press.
      const g = d.gate && typeof d.gate === "object" ? (d.gate as { code?: unknown }) : null;
      const gate: ChatGateVerdict | null = g && isChatGateError(g.code) ? { code: g.code, remedy: CHAT_GATE_REMEDY[g.code] } : null;
      setLoad({ state: "ready", plan: d.plan, model: d.model, canEdit: d.canEdit === true, canRun: d.canRun === true, gate });
      setCapped(d.plan?.limit !== null && typeof d.plan?.used === "number" && d.plan.used >= d.plan.limit);
      const sid = initialSession || (fresh ? null : d.session?.id) || null;
      if (!sid || sessionRef.current !== sid) clear();
      if (!sid) {
        if (fresh) await recoverFirstSend.current(restore.current);
        return;
      }
      const r = await loadSession(sid, restore.current);
      if (!restore.current() || r.ok) return;
      // A link to a conversation that is not this person's here (another workspace or channel) opens nothing: a new chat.
      if (r.gone) forget(sid);
      else {
        setRestoreFailed(true);
        setProblem({ text: r.message, retry: r.retry ? () => void reopen.current(sid) : null });
      }
    } catch {
      if (restore.current()) setLoad({ state: "failed" });
    } finally {
      restore.finish();
    }
  }, [channelId, initialSession, fresh, loadSession, forget, beginOpen, clear]);

  // The panel writes its own session URL after a turn. Reading that same chat again remounts the composer through the loading state.
  const readWith = useRef<{ initialSession: string | null; channelId: string | null } | null>(null);
  useEffect(() => {
    const prev = readWith.current;
    readWith.current = { initialSession: initialSession ?? null, channelId };
    if (prev?.channelId === channelId && initialSession && prev.initialSession !== initialSession && initialSession === sessionRef.current) return;
    if (dropped.current && prev?.initialSession && !initialSession) {
      dropped.current = false;
      return;
    }
    void read();
  }, [read, initialSession, channelId]);

  // The landing page's idea: put in the box once, for the person to send (or not). Nothing is sent on their behalf.
  useEffect(() => {
    if (!takeIdea || typeof window === "undefined") return;
    let store: Storage | null = null;
    try {
      store = window.localStorage;
    } catch {
      store = null;
    }
    const idea = takeLandingIdea(store);
    if (idea) setPrefill(idea);
    const u = new URL(window.location.href);
    u.searchParams.delete("idea");
    window.history.replaceState(null, "", u.toString());
  }, [takeIdea]);

  /** One wording per remedy, before a press (GET's gate) and after one (a turn's refusal) alike; never the vendor's name. */
  const gateWords = (r: GateRemedy): string =>
    r === "contact_support" ? (LEGAL.contactEmail ? fmt(c.gate.contact_support, { email: LEGAL.contactEmail }) : c.gate.contact_support_no_email)
      : r === "check_connection" ? (LEGAL.contactEmail ? fmt(c.gate.check_connection, { email: LEGAL.contactEmail }) : c.gate.check_connection_no_email)
        : c.gate[r];
  /** S5's shared state for the gate's non-age refusals: one line and the one way on the remedy names (Retry, or support). */
  const gateBlock = (r: GateRemedy, code: string, onRetry: (() => void) | null): ReactNode => (
    <StateBlock role="alert" tone={r === "retry" ? "warn" : "fail"} compact data-gate={code} data-remedy={r}
      actions={r === "retry" && onRetry
        ? <button type="button" className="btn-quiet min-h-11 px-3 text-sm" onClick={onRetry} disabled={busy}>{c.retry}</button>
        : r === "contact_support" || r === "check_connection"
          // No support address configured: the site's own contact block (lib/legal CONTACT_HREF), never no way on (Pixel P1).
          ? <a className="btn-quiet inline-flex min-h-11 items-center px-3 text-sm" href={LEGAL.contactEmail ? `mailto:${LEGAL.contactEmail}` : CONTACT_HREF}>{c.gate.contact}</a>
          : undefined}>
      {gateWords(r)}
    </StateBlock>
  );
  /** An ISO time from the server as this person's clock ("14:05"), or null when there is none to say (never a made-up time). */
  const clockOf = (v: unknown): string | null => {
    const at = typeof v === "string" ? Date.parse(v) : Number.NaN;
    return Number.isFinite(at) ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at) : null;
  };
  const explain = (status: number, d: Record<string, unknown>): string => {
    const e = typeof d.error === "string" ? d.error : "";
    if (status === 401) return c.errors.session_ended;
    if (e === "chat_daily_cap") {
      return typeof d.used === "number" && typeof d.limit === "number" ? fmt(c.errors.chat_daily_cap, { used: d.used, limit: d.limit }) : c.errors.chat_daily_cap_plain;
    }
    // 0232: the rest is only held by a storyboard being written; it comes back by `until` (minutes), never "in 24 hours".
    if (e === "chat_reserved") {
      const at = clockOf(d.until);
      // The person's own daily limit, held by their own storyboard being written: said as theirs, with how many it holds.
      if (d.scope === "person") {
        return at && typeof d.reserved === "number" ? fmt(c.errors.chat_reserved_person, { n: d.reserved, time: at }) : c.errors.chat_reserved_person_plain;
      }
      return at ? fmt(c.errors.chat_reserved, { time: at }) : c.errors.chat_reserved_plain;
    }
    // More turns than the film's own bound (0232): its length changed while the plan was being set up. Check again re-reads it.
    if (e === "plan_too_long") return c.errors.plan_too_long;
    if (e === "chat_plan_required") return c.planLocked;
    if (e === "message_too_long") return fmt(c.errors.message_too_long, { max: load.state === "ready" ? load.plan.max_input_chars : 2000 });
    if (e === "short_not_available") return c.shortNotAvailable;
    if (e === "channel_required") return c.errors.channel_required;
    if (e === "content_refused") return c.errors.content_refused;
    if (e === "output_too_long") return c.errors.output_too_long;
    if (e === "brief_too_large") return c.errors.brief_too_large;
    if (e === "invalid_film_link") return c.errors.invalid_film_link;
    if (e === "nothing_to_choose") return c.errors.nothing_to_choose;
    if (e === "film_refused") return c.errors.film_refused;
    if (e === "not_enabled") return c.errors.not_enabled;
    // Support is a link either way (actionFor): the address, or the site's contact block when none is configured.
    if (e === "adult_only_service") return c.errors.adult_only_service;
    if (e === "adult_attestation_required") return c.errors.adult_attestation_required;
    if (e === "session_closed") return c.errors.session_closed;
    if (e === "not_a_member") return c.errors.not_a_member;
    if (e === "card_changed") return c.errors.card_changed;
    // A film editor's storyboard conversation opened here (a link, the history): its own words and a link to that project.
    if (e === "film_conversation") return c.errors.film_conversation;
    // The gate's other refusals are worded by their REMEDY, the same words as before a press.
    const remedy = gateRemedy(e);
    if (remedy) return gateWords(remedy);
    // Which chapter failed is the server's count, not the model's words; nothing was priced either way.
    const step = d.step && typeof d.step === "object" ? (d.step as { chapter?: unknown; chapters?: unknown }) : null;
    const at = step && typeof step.chapter === "number" && typeof step.chapters === "number" ? { n: step.chapter, total: step.chapters } : null;
    // The turns this press used are the server's count; never a "nothing was charged" after turns were spent (Lens M1).
    if (e === "story_arc_invalid") return fmt(c.errors.story_arc_invalid, { messages: pluralText(c.messageCount, typeof d.used === "number" ? d.used : 1, locale) });
    if (e === "speech_not_available") return c.errors.speech_not_available;
    if (e === "plan_failed" && d.reason === "speech_not_available") return c.errors.speech_not_available;
    if (e === "looks_too_long") {
      return typeof d.length === "number" && typeof d.limit === "number" && typeof d.in_frame === "number"
        ? fmt(c.errors.looks_too_long, { n: d.in_frame, length: d.length, limit: d.limit }) : c.errors.looks_too_long_plain;
    }
    // Its own words on every path, the lease's read-back included (plan_failed with the reason): never the generic failure (Pixel M4).
    if (e === "narration_too_long" || (e === "plan_failed" && d.reason === "narration_too_long")) {
      const chapter = typeof d.chapter === "number" ? d.chapter : at?.n;
      return typeof chapter === "number" ? fmt(c.errors.narration_too_long, { chapter }) : c.errors.narration_too_long_plain;
    }
    if (e === "plan_failed" && d.reason === "shot_rules") return c.errors.plan_shot_rules;
    // A fix on our side (failure class operator): no Retry is offered, so the words never say "Try again" (Probe on M1).
    if (e === "plan_failed" && failureClass(d.reason) === "operator") return c.errors.plan_failed_setup;
    if (e === "plan_failed") return at ? fmt(c.errors.plan_failed, at) : c.errors.plan_failed_plain;
    if (e === "plan_length_mismatch") return at ? fmt(c.errors.plan_length_mismatch, at) : c.errors.plan_length_mismatch_plain;
    if (e === "plan_over_cap" && typeof d.needed === "number" && typeof d.left === "number") {
      // Each count with its own plural (Probe M3: "1 are left").
      const words = fmt(c.errors.plan_over_cap, { needed: pluralText(c.messageCount, d.needed, locale), left: pluralText(c.messagesLeft, d.left, locale) });
      // The Free trial has no "tomorrow": its remedy is a plan, said in its own words.
      if (d.scope === "trial") {
        return fmt(c.errors.plan_over_cap_trial, { needed: pluralText(c.messageCount, d.needed, locale), left: pluralText(c.messagesLeft, d.left, locale) });
      }
      return d.scope === "person" ? `${words} ${c.errors.plan_over_cap_person}` : words;
    }
    // 0211's lease and the plan's own refusals, each in its own words (a tab waiting, an older proposal, an edit that won).
    if (e === "plan_running") return c.errors.plan_running;
    if (e === "plan_unavailable") return c.errors.plan_unavailable;
    if (e === "plan_superseded") return c.errors.plan_superseded;
    if (e === "proposal_outdated") return c.errors.proposal_outdated;
    // A scene the film's models cannot take whole (S9, 0218): its number and the limit as the server measured them, never cut.
    if (e === "prompt_too_long" && typeof d.limit === "number") {
      if (typeof d.chapter === "number") return fmt(c.errors.prompt_too_long_chapter, { chapter: d.chapter, limit: d.limit });
      if (typeof d.scene === "number") return fmt(c.errors.prompt_too_long, { scene: d.scene, limit: d.limit });
    }
    // 0275: a failed answer by its remedy class (the model and its provider stay hidden), and "this message wasn't counted" only on the
    // database's word (`charged: false`).
    if (e === "model_failed") return failureWords({ ...c.failed, refused: c.errors.content_refused, too_large: c.errors.brief_too_large }, d.reason, d.charged).text;
    // 0275: when the person's ceiling clears (the oldest counted call a day old), with the day: it can be tomorrow (Lens L-M2).
    if (e === "chat_model_failing") {
      const at = typeof d.until === "string" ? Date.parse(d.until) : Number.NaN;
      return Number.isFinite(at)
        // The app's own month table: stock Intl prints "M12" for Uzbek (Pixel on M1).
        ? fmt(c.failed.model_failing_until, { time: formatDayTime(new Date(at), locale) })
        : c.failed.model_failing;
    }
    // The model is the owner's choice and hidden from customers: an unavailable model reads as "unavailable right now".
    if (e === "model_unavailable" || e === "model_answer_invalid") return c.errors.assistant_unavailable;
    return c.errors.unavailable;
  };

  const loginHref = () =>
    `/login?next=${encodeURIComponent(typeof window === "undefined" ? `/${channelSlug}/studio` : window.location.pathname + window.location.search)}`;

  /** Where a refusal is fixed, when that is a place in the app (or the support address) rather than another press. */
  const actionFor = (e: string, d?: Record<string, unknown>, status?: number): NonNullable<Problem>["action"] => {
    const plans = `/${encodeURIComponent(channelSlug)}/credits#plans`;
    // The session ended: "Sign in again" is a way back only with the key to it (Pixel on M1), returning here after.
    if (status === 401) return { href: loginHref(), label: c.signIn };
    if (e === "chat_plan_required") return { href: plans, label: c.upgrade };
    if (e === "chat_daily_cap") return { href: plans, label: c.seePlans };
    // The 18+ question is asked once, on Create (AgeGate, 0192); an "under 18" answer is not changed in the app: support is.
    if (e === "adult_attestation_required") return { href: `/${encodeURIComponent(channelSlug)}/create`, label: c.confirmAge };
    if (e === "adult_only_service") return { href: LEGAL.contactEmail ? `mailto:${LEGAL.contactEmail}` : CONTACT_HREF, label: t.age.contact };
    // A model failure whose fix is on our side has no Retry: support is the way on, never a dead end (Pixel on M1).
    if (e === "model_failed" && failureClass(d?.reason) === "operator") {
      return { href: LEGAL.contactEmail ? `mailto:${LEGAL.contactEmail}` : CONTACT_HREF, label: c.gate.contact };
    }
    // The plan needs more of today's messages than are left: a larger plan has more (Pixel minor). Not when the cap is the person's
    // own (0199's per_user_daily, one global setting): no plan raises it, so a "See plans" key would name a remedy that is not one
    // (Lens round 3). The words say to wait instead.
    if (e === "plan_over_cap") return d?.scope === "person" ? null : { href: plans, label: c.seePlans };
    if (e === "film_conversation" && typeof d?.film_id === "string" && UUID_RE.test(d.film_id)) return { href: editorHref(d.film_id), label: c.openFilm };
    return null;
  };

  /** #900's refusal block: the words, a Retry when one can help, and the link to where the fix is made. */
  const problemBlock = (p: NonNullable<Problem>, bare = false): ReactNode => (
    <div className={bare ? "ns-ai-problem ns-ai-problem--bare" : "ns-ai-problem"} role="alert" data-problem={p.code || undefined}>
      <p className="m-0 flex items-start gap-2">
        <TriangleAlert aria-hidden size={16} className="ns-ai-problem-ic" />
        <span>{watchedFirstSend && p.code === "research_pending" ? c.researchWatching
          : watchedFirstSend && p.code === "research_unconfirmed" ? c.researchCheckingOnReconnect : p.text}</span>
      </p>
      {(p.retry || p.action) && (
        <div className="flex flex-wrap gap-2">
          {p.retry && <button type="button" className="btn-quiet min-h-11 px-3 text-sm" onClick={() => {
            // The key goes with the problem it answers: focus is put in the message box first, never dropped to the page (Pixel on M1).
            document.getElementById(INPUT_ID)?.focus();
            p.retry?.();
          }} disabled={busy}>{p.retryLabel ?? c.retry}</button>}
          {p.action &&
            (p.action.href.startsWith("mailto:") ? (
              <a className="btn-quiet inline-flex min-h-11 items-center px-3 text-sm" href={p.action.href}>{p.action.label}</a>
            ) : (
              <Link className="btn-quiet inline-flex min-h-11 items-center px-3 text-sm" href={p.action.href}>{p.action.label}</Link>
            ))}
        </div>
      )}
    </div>
  );

  /** A press may finish after Next replaces this conversation or this workspace. Keep its events on the original board. */
  const pressScope = () => {
    const signal = life.current?.signal;
    const selected = selectedSession.current;
    return (sid: string | null) => !!signal && !signal.aborted && sessionRef.current === sid && selectedSession.current === selected;
  };

  /** Relay verified windows to the board alongside the panel. Provisional text never becomes a saved brief or quote. */
  const relay = (e: BrainStreamEvent, sid: string | null) => {
    const cur = liveRef.current ?? NO_LIVE;
    let next: LivePlan;
    if (e.type === "phase") next = { ...cur, phase: e.phase };
    else if (e.type === "plan.begun") next = { ...NO_LIVE, phase: "planning", chapters: e.chapters, windows: e.windows };
    else if (e.type === "plan.window" || (e.type === "retract" && e.what === "plan.window")) {
      const byWindow = new Map(cur.byWindow);
      if (e.type === "plan.window") byWindow.set(e.index, e.parts);
      else if (e.index === null) byWindow.clear();
      else byWindow.delete(e.index);
      next = { ...cur, byWindow };
    } else return;
    setLive(next);
    // The button already announces thinking/planning on both JSON and stream. The stream supplies measured progress from here on.
    if (!sid || !next.phase || next.phase === "thinking" || (next.phase === "planning" && e.type === "phase")) return;
    const chapters = writtenChapters(next);
    const preview = chapters.flatMap((chapter) => chapter.scenes.map(({ title, seconds, visual_prompt, character_ids, location_id, prop_ids }) =>
      ({ title, seconds, visual_prompt, character_ids, location_id, prop_ids })));
    dispatchBrainCanvas({ kind: "activity", detail: { session_id: sid, phase: next.phase,
      ...(next.windows ? { plan: { windows: next.byWindow.size, of: next.windows, chapters_written: chapters.length, chapters: next.chapters } } : {}),
      ...(preview.length ? { preview } : {}) } });
  };

  const post = async (body: Record<string, unknown>, current: (sid: string | null) => boolean, sid: string | null) => {
    // Every press asks for the stream; a server with it off answers today's JSON. A handoff only records the confirmed start.
    const raw = await fetch("/api/brain/turn", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body.action === "handoff" ? body : { ...body, stream: true }) });
    const a = await readBrainAnswer(raw, (e) => {
      if (current(sid)) relay(e, sid);
    });
    const res = { ok: a.ok, status: a.status };
    const d = a.body;
    // A confirmed film still records its originating chat after navigation. Only its acknowledgement is used there.
    if (!current(sid)) return body.action === "handoff" ? { res, d } : null;
    if (d.quota && typeof d.quota === "object") {
      const q = d.quota as { used: number; limit: number | null; trial_left?: number | null; reserved?: unknown };
      // A turn's own answer says what is held now (0232); without it, what the panel last read stays.
      setLoad((cur) => (cur.state === "ready" ? { ...cur, plan: { ...cur.plan, used: q.used, limit: q.limit, trial_left: q.trial_left ?? null,
        ...(typeof q.reserved === "number" ? { reserved: Math.max(0, q.reserved) } : {}) } } : cur));
    }
    return { res, d };
  };

  // A chooser or Create button is disabled for its turn, which drops focus to <body>: it goes to the box once the turn is over, and
  // only then (focus a person put elsewhere on the page stays there).
  const refocus = () => {
    if (typeof document === "undefined" || document.activeElement !== document.body) return;
    (document.getElementById(INPUT_ID) as HTMLTextAreaElement | null)?.focus();
  };

  /** The stored, unanswered message of a conversation asked again (0199's p_retry), through this render's own `run`. */
  retryTurn.current = (sid: string) => void run("", { action: "retry", session: sid });

  /** One turn. `label` is the person's words for it (their message, the option they picked); it stays on screen if the turn fails. */
  const run = async (label: string, body: Record<string, unknown>): Promise<boolean> => {
    if (inFlight.current || openingRequest.current || restoreFailed) return false;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    setAsking(label || null);
    // Whether this press opened with a null "thinking": only that one may be closed by a null "end" (#989's rule).
    let finishedSession = sessionRef.current;
    const openedNull = finishedSession === null;
    const current = pressScope();
    const researchStart = openedNull && activeResearchDraft && body.action === "start" && typeof body.request_id === "string"
      ? { text: label, requestId: body.request_id } : null;
    // Use the request already in memory here, including when the browser has blocked sessionStorage.
    const recoverInterruptedStart = async () => {
      if (!researchStart || !current(finishedSession)) return false;
      const restore = beginOpen();
      try {
        await recoverFirstSend.current(restore.current, { attempt: researchStart, resend: () => void run(label, body) });
        if (restore.current()) finishedSession = sessionRef.current;
      } finally {
        restore.finish();
      }
      return false;
    };
    dispatchBrainCanvas({ kind: "activity", detail: { session_id: finishedSession, phase: "thinking" } });
    try {
      const answer = await post(body, current, finishedSession);
      if (!answer) return false;
      const { res, d } = answer;
      const sid = (d.session as { id?: string } | undefined)?.id ?? finishedSession;
      // A truncated success or an unstructured gateway error did not tell us whether the server took the turn.
      if (researchStart && !sid && (res.ok || (res.status >= 500 && typeof d.error !== "string"))) {
        return await recoverInterruptedStart();
      }
      if (res.status === 409 && d.error === "duplicate_request") {
        // That press already went through (a network retry): show what the server has, add nothing.
        const prior = finishedSession;
        const r = sid ? await loadSession(sid, () => current(prior)) : null;
        if (r?.ok) finishedSession = sid;
        if (!current(finishedSession)) return false;
        if (researchStart && sid && r?.ok && !r.value.hasAnswer) {
          awaitResearchAnswer(sid, label);
          return false;
        }
        if (researchStart && !sid) {
          return await recoverInterruptedStart();
        }
        if (!sid || !r || r.ok) {
          if (sid) announce(sid, null, label);
          setAsking(null);
          return true;
        }
        // Stored, but it could not be shown: the words stay (in the box and under the thread) until the conversation opens, and the
        // Retry reads it again rather than sending them twice.
        if (r.gone) {
          forget(sid);
          setReloadKey((k) => k + 1);
        }
        if (researchStart && r.retry) setRestoreFailed(true);
        setProblem({ text: r.message, retryLabel: researchStart ? c.checkAgain : undefined,
          retry: r.retry ? () => void reopen.current(sid, researchStart ? label : undefined) : null });
        return false;
      }
      // A chat the server just created is listed straight away.
      const isNew = !!sid && sid !== sessionRef.current;
      if (isNew) {
        setSession(sid);
        finishedSession = sid;
        setReloadKey((k) => k + 1);
      }
      if (!res.ok) {
        if (d.error === "chat_daily_cap") setCapped(true);
        // The model's gate refused this turn: the box closes as it would have before the press (Pixel minor).
        const refusedBy = d.error;
        // A "retry" remedy (age_unavailable: the attestation could not be read) is not a closed gate: its Retry must find the box
        // open once it succeeds, and nothing here would reopen it (Lens round 3).
        if (isChatGateError(refusedBy) && CHAT_GATE_REMEDY[refusedBy] !== "retry") {
          setLoad((cur) => (cur.state === "ready" ? { ...cur, gate: { code: refusedBy, remedy: CHAT_GATE_REMEDY[refusedBy] } } : cur));
        }
        // 0275: a model failure whose fix is on our side (the provider account, the model's setup) offers no Retry.
        const retryable = res.status !== 401 && !NO_RETRY.includes(String(d.error))
          && !(d.error === "model_failed" && !failureWords({ ...c.failed, refused: c.errors.content_refused, too_large: c.errors.brief_too_large }, d.reason, d.charged).retry);
        // A turn that was taken (the server reports its quota) already stored the message: retry it as it is, never a second copy.
        // One that was not is sent again with the same press id: a press that did land is answered as a duplicate.
        const taken = !!d.quota && !!sid;
        setProblem({
          text: explain(res.status, d),
          // A project's conversation is said in words only: its code is never put on the page, not even as a data attribute.
          code: d.error === "film_conversation" ? "" : String(d.error ?? ""),
          retry: retryable ? (taken ? () => void run(label, { action: "retry", session: sid }) : () => void run(label, body)) : null,
          action: actionFor(String(d.error), d, res.status),
        });
        return false;
      }
      if (d.reply && sid) {
        setStep(String(d.step ?? "asking"));
        setCard((d.card as BrainCard | null) ?? null);
        if (d.slots && typeof d.slots === "object") setSlots(readSlots(d.slots));
        setChanging(null);
        setMessages((m) => [
          ...m,
          ...(label ? [{ key: localKey("u"), role: "user" as const, content: label }] : []),
          { key: localKey("a"), role: "assistant" as const, content: String(d.reply ?? ""), scenarios: (d.scenarios as Scenario[]) ?? [], factsState: d.factsState as string, researchContext: readResearchContext(d.researchContext) },
        ]);
        announce(sid, (d.brief as Brief) ?? null, label);
      } else if (sid) announce(sid, null, label);
      setAsking(null);
      return true;
    } catch {
      if (researchStart) return await recoverInterruptedStart();
      if (current(finishedSession)) setProblem({ text: c.errors.unavailable, retry: () => void run(label, body) });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
      if (current(finishedSession)) {
        setLive(null);
        if (finishedSession) dispatchBrainCanvas({ kind: "activity", detail: { session_id: finishedSession, phase: "end" } });
        else if (openedNull) dispatchBrainCanvas({ kind: "activity", detail: { session_id: null, phase: "end", reason: "failed" } });
        setTimeout(refocus, 0);
      }
    }
  };

  const answer = (choice: number | null, ownWords = ""): Promise<boolean> => {
    if (!card || !session) return Promise.resolve(false);
    const label = choice ? card.options[choice - 1] : ownWords.trim();
    if (!label) return Promise.resolve(false);
    return run(label, { action: "answer", session, card: card.id, request_id: pressId(), ...(choice ? { choice } : { own: label }) });
  };
  /** A chip's change: one of the server's own options, or (the audience) the person's own words. A turn like any answer. */
  const change = async (slot: InferableSlot, choice: number | null, ownWords = ""): Promise<boolean> => {
    if (!session) return false;
    const value = choice ? changeOptions(slot)[choice - 1] : ownWords.trim();
    if (!value) return false;
    const ok = await run(`${c.slotNames[slot]}: ${optionLabel(slot, value)}`, { action: "change", session, slot, request_id: pressId(), ...(choice ? { choice } : { own: value }) });
    // A change that failed closes its card: the refusal below says why, and the chip still shows the value that stands (Pixel m7).
    if (!ok) closeChange(false);
    return ok;
  };
  const send = (raw: string): Promise<boolean> => {
    const words = raw.trim();
    if (!words || capped) return Promise.resolve(false);
    // The box answers an open chip only when that slot takes free text (the audience). For a shape or a language, a typed message is
    // an ordinary turn, and the card closes (Pixel M2: "make it funnier" was sent as the shape).
    if (changing === "audience" && session) return change(changing, null, words);
    if (changing) closeChange(false);
    // While a question card is open the box is its "own answer" (the card's options are buttons above it).
    if (card && step === "asking" && session) return answer(null, words);
    const request_id = activeResearchDraft && !session ? researchSendId(activeResearchDraft, words, pressId) : pressId();
    return run(words, session ? { action: "turn", session, text: words, request_id } : { action: "start", channel: channelId, prompt: words, request_id });
  };
  /**
   * Wait for a plan this tab did not see finish (a refresh mid-plan, another tab, a repeated press), never start a second one. It
   * ends when 0211's lease says so (Lens M1): done → the conversation is read again (the storyboard and its price); failed → said at
   * once with its reason; still running at its end → failed. `until` is the lease's own end when it is known.
   */
  const waitForPlan = async (sid: string, w: { title: string; index: number; until: number; other?: boolean }, signal: AbortSignal) => {
    if (inFlight.current) return;
    const current = pressScope();
    inFlight.current = true;
    setBusy(true);
    setPlanning(true);
    setPlanOther(!!w.other);
    dispatchBrainCanvas({ kind: "activity", detail: { session_id: sid, phase: "planning" } });
    setProblem(null);
    setAsking(w.title);
    let failed: string | null = null;
    try {
      while (Date.now() < w.until) {
        await new Promise((r) => setTimeout(r, 5_000));
        if (signal.aborted || !current(sid)) return;
        const r = await historyCall(historyUrl(`session=${encodeURIComponent(sid)}`),
          (b) => b as { session?: { step?: string }; brief?: Brief | null; plan?: PlanLease | null });
        if (signal.aborted || !current(sid)) return;
        const lease = r.ok ? readLease(r.value.plan) : null;
        const b = r.ok ? r.value.brief : null;
        if (lease?.state === "failed") {
          failed = lease.reason ?? "unavailable";
          break;
        }
        if (lease?.state === "done" || (r.ok && r.value.session?.step === "ready" && b?.version === 1 && b.title === w.title && b.scenes?.length)) {
          keepPlan(sid, null);
          setAsking(null);
          const opened = await loadSession(sid, () => !signal.aborted && current(sid));
          if (opened.ok && current(sid)) announce(sid, null);
          return;
        }
      }
      if (signal.aborted || !current(sid)) return;
      // Failed, or the route's time is over and nothing was stored: a new press is safe now.
      keepPlan(sid, null);
      const reason = failed ?? "expired";
      setProblem({ text: explain(502, { error: "plan_failed", reason }), code: "plan_failed",
                   retry: NO_RETRY_REASONS.has(reason) ? null : () => void chooseRef.current(w.index) });
    } finally {
      inFlight.current = false;
      if (current(sid)) dispatchBrainCanvas({ kind: "activity", detail: { session_id: sid, phase: "end" } });
      if (!signal.aborted) {
        // The followed plan is over (read again, or failed): the view kept from a cut stream goes with it.
        setLive(null);
        setStreamCut(false);
        setPlanning(false);
        setBusy(false);
      }
    }
  };
  const waitRef = useRef(waitForPlan);
  const chooseRef = useRef<(index: number, rid?: string, expected?: { sessionId: string; messageKey: string }) => Promise<void>>(async () => {});
  // A plan to follow on this conversation: this tab's own press (sessionStorage), or the database's lease (another tab, a refresh).
  useEffect(() => {
    waitRef.current = waitForPlan;
  });
  useEffect(() => {
    if (!session || typeof window === "undefined") return;
    const ctl = new AbortController();
    const outlines = [...messages].reverse().find((m) => m.role === "assistant")?.scenarios ?? [];
    const p = pendingPlan(session);
    if (p && Date.now() - p.at < PLAN_WAIT_MS) {
      void waitRef.current(session, { title: p.title, index: p.index, until: p.at + PLAN_WAIT_MS }, ctl.signal);
    } else {
      if (p) keepPlan(session, null);
      if (lease?.state === "running" && lease.until > Date.now()) {
        const index = lease.index ?? 0;
        void waitRef.current(session, { title: outlines[index]?.title ?? "", index, until: lease.until, other: true }, ctl.signal);
      } else if (lease?.state === "failed" && step === "proposing" && !inFlight.current
                 // Only for the proposal on screen: an older one's failure is not news once new scenarios were asked for.
                 && (lease.proposal === null || [...messages].reverse().find((m) => m.role === "assistant")?.key === `m${lease.proposal}`)) {
        // A plan that failed while this tab was not looking: said at once, with its reason, never a silent empty choice.
        const reason = lease.reason ?? "unavailable";
        setProblem({ text: explain(502, { error: "plan_failed", reason }), code: "plan_failed",
                     retry: NO_RETRY_REASONS.has(reason) ? null : () => void chooseRef.current(lease.index ?? 0) });
      }
    }
    return () => ctl.abort();
    // Only a new conversation or a new lease reading starts (or stops) a wait; a message added meanwhile does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, lease]);

  // `rid` is kept only when the last press's answer never arrived (the network): the server answers its repeat as a duplicate.
  const choose = async (index: number, rid: string = pressId(), expected?: { sessionId: string; messageKey: string }) => {
    const current = pressScope();
    if (!session || inFlight.current || openingRequest.current || !current(session)) return;
    if (expected && (expected.sessionId !== session || expected.messageKey !== lastAssistant?.key || step !== "proposing" || disabled)) return;
    const outline = lastAssistant?.scenarios?.[index];
    if (expected && !outline) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    setLive(null);
    setStreamCut(false);
    // Only a short outline with no storyboard yet is written now (lib/server/brain/plan.ts); anything else answers at once.
    const writes = brief?.kind !== "long" && !!outline && !outline.scenes?.length;
    dispatchBrainCanvas({ kind: "activity", detail: { session_id: session, phase: writes ? "planning" : "thinking", action: "choose" } });
    if (writes && outline) {
      setPlanning(true);
      // The server stores this choice as the person's message: it is drawn as theirs while the storyboard is written.
      setAsking(outline.title);
      keepPlan(session, { rid, index, title: outline.title, at: Date.now() });
    }
    let waiting: { title: string; index: number; until: number; other?: boolean } | null = null;
    try {
      const answer = await post({ action: "choose", session, index, request_id: rid }, current, session);
      if (!answer) return;
      const { res, d } = answer;
      // Another copy of this choice is being written (this press again, another tab: 0211's plan_running): wait for it, spend
      // nothing more.
      if (res.status === 409 && (d.error === "duplicate_request" || d.error === "plan_running")) {
        const until = typeof d.expires_at === "string" ? Date.parse(d.expires_at) : NaN;
        const p = pendingPlan(session);
        waiting = Number.isFinite(until) ? { title: outline?.title ?? "", index, until, other: d.error === "plan_running" }
          : p ? { title: p.title, index: p.index, until: p.at + PLAN_WAIT_MS } : null;
        if (!waiting) {
          const opened = await loadSession(session, () => current(session));
          if (opened.ok && current(session)) announce(session, null);
        }
        return;
      }
      keepPlan(session, null);
      if (!res.ok) {
        // A failed plan's calls were recorded under this press's ids: a Retry is a new press (a new id), never refused as a repeat.
        // A failure no new attempt can change (the outline cannot fit, the model is not set up here) offers none (Lens L7).
        const noRetry = res.status === 401 || NO_RETRY.includes(String(d.error)) || (d.error === "plan_failed" && NO_RETRY_REASONS.has(String(d.reason)));
        const checkAgain = d.error === "plan_unavailable";
        setProblem({ text: explain(res.status, d), code: d.error === "film_conversation" ? "" : String(d.error ?? ""),
                     retry: checkAgain ? () => void choose(index) : noRetry ? null : () => void choose(index),
                     retryLabel: checkAgain ? c.checkAgain : undefined,
                     action: d.error === "plan_superseded" && typeof d.film_id === "string"
                       ? { href: editorHref(d.film_id), label: c.openProject } : actionFor(String(d.error), d, res.status) });
        return;
      }
      setAsking(null);
      setStep("ready");
      setFilm(d.film ? { id: (d.film as { id: string }).id, quote: coerceQuote(d.film_quote), index } : null);
      setModels(readModels(d.models));
      announce(session, d.brief as Brief);
    } catch (e) {
      // The stream was cut before its `end` (a proxy, a phone that slept): the plan goes on on the server (§3.2), so this tab
      // follows it the way a refresh does, through 0211's lease, instead of saying it failed or pressing again.
      if (!current(session)) return;
      const p = e instanceof BrainStreamCut ? pendingPlan(session) : null;
      if (p) {
        waiting = { title: p.title, index: p.index, until: p.at + PLAN_WAIT_MS };
        setStreamCut(true);
      } else setProblem({ text: c.errors.unavailable, retry: () => void choose(index, rid) });
    } finally {
      inFlight.current = false;
      // A cut stream keeps its last view while the plan is followed (Pixel): what was shown is still true, only the socket went.
      setPlanning(false);
      setBusy(false);
      if (current(session)) {
        const cut = !!waiting && liveRef.current !== null;
        if (!cut) setLive(null);
        dispatchBrainCanvas({ kind: "activity", detail: { session_id: session, phase: "end" } });
        setTimeout(refocus, 0);
        if (waiting && life.current) void waitForPlan(session, waiting, life.current.signal);
      }
    }
  };
  useLayoutEffect(() => {
    chooseRef.current = choose;
  });
  /** A start went through (S2's button): the conversation records which film it became, once, and the live view opens. A replay
   *  (this press already counted) is the same start: recorded once all the same. */
  /** The server's record of the handoff. Recorded: the conversation closes, as a reload of it would show. Not recorded: said. */
  const recordHandoff = async (filmId: string, sid: string, current = pressScope()) => {
    if (handedOff.current.has(filmId)) return;
    handedOff.current.add(filmId);
    if (current(sid)) setHandoffFailed(null);
    const ok = await post({ action: "handoff", session: sid, handoff: { kind: "film", film_id: filmId } }, current, sid)
      .then((r) => r?.res.ok ?? false, () => false);
    if (!ok) handedOff.current.delete(filmId);
    if (!current(sid)) return;
    if (ok) setStep("created");
    else setHandoffFailed(filmId);
  };
  const filmScope = pressScope();
  const filmStarted = async (filmId: string) => {
    if (!filmScope(session)) {
      if (session) await recordHandoff(filmId, session, filmScope);
      return;
    }
    // Without a conversation the board beside the panel has nothing to follow: the live page, as before.
    if (!session) return window.location.assign(liveHref(filmId));
    // In place, not a reload (measured: 0.35 s of no page, then a page without this panel): the board hears the film now, and the
    // URL keeps it for a refresh; the server's handoff below stays the truth.
    dispatchBrainCanvas({ kind: "handoff", detail: { session_id: session, film_id: filmId } });
    setStartedHere(filmId);
    const u = new URL(window.location.href);
    if (u.searchParams.get("film") !== filmId || u.searchParams.get("brain") !== session) {
      u.searchParams.set("brain", session);
      u.searchParams.set("film", filmId);
      window.history.replaceState(null, "", u.toString());
    }
    await recordHandoff(filmId, session, filmScope);
  };
  const liveHref = (filmId: string) => `/${encodeURIComponent(channelSlug)}/studio?view=live&film=${encodeURIComponent(filmId)}`;
  /** The film's project editor (/{channel}/create/projects/{id}), where a model is set or a storyboard edited: S2's Create links
   *  there for every refusal the person fixes in the project (fixHref), and plan_superseded opens it. */
  const editorHref = (filmId: string) => `/${encodeURIComponent(channelSlug)}/create/projects/${encodeURIComponent(filmId)}`;
  const newChat = () => {
    if (openingRequest.current || inFlight.current) return;
    clear();
    dispatchBrainCanvas({ kind: "reset", detail: null });
    if (typeof window === "undefined") return;
    const u = new URL(window.location.href);
    const previous = u.href;
    const wasFresh = u.searchParams.get("ai") === "new" && !u.searchParams.has("brain") && !u.searchParams.has("film");
    const researchEntry = isResearchStarter(u.searchParams.get(RESEARCH_STARTER_PARAM));
    if (researchEntry) {
      leaveResearchDraft({ discard: true });
      u.searchParams.delete(RESEARCH_STARTER_PARAM);
    }
    // A failed history load may have left text the person can only recover by starting fresh.
    if (!restoreFailed && (!activeResearchDraft || !researchEntry)) {
      setPrefill(null);
      setComposerVersion((version) => version + 1);
    }
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(INPUT_ID)?.focus();
    });
    u.searchParams.delete("film");
    // Refresh the server props so the plan drops the old conversation too.
    u.searchParams.delete("brain");
    u.searchParams.delete("prompt");
    u.searchParams.delete("idea");
    u.searchParams.set("ai", "new");
    if (u.href === previous) return;
    if (wasFresh) {
      window.history.replaceState(null, "", u.toString());
      return;
    }
    if (initialSession && load.state === "ready") dropped.current = true;
    routerRef.current.replace(`${u.pathname}${u.search}${u.hash}`, { scroll: false });
  };

  const source = useMemo<ChatHistorySource>(
    () => ({
      // A list that failed says so in the list's words ("Couldn't load your chats"), never as a chat that would not open.
      list: (before) =>
        historyCall(
          historyUrl(before ? `before=${encodeURIComponent(before)}` : ""),
          (b) => ({
            items: (Array.isArray(b.sessions) ? (b.sessions as { id: string; title: string; updated_at: string }[]) : []).map((r) => ({
              id: r.id,
              title: r.title,
              updatedAt: r.updated_at,
            })),
            nextBefore: typeof b.next_before === "string" ? b.next_before : null,
          }),
          c.history.error,
        ),
    }),
    [historyCall, historyUrl, c],
  );

  async function openSession(id: string): Promise<HistoryResult<null>> {
    // An answer on its way belongs to the chat on screen: the pick is refused and said, never taken as opened.
    if (inFlight.current || openingRequest.current) return { ok: false, message: c.history.busy };
    const read = beginOpen();
    try {
      const r = await loadSession(id, read.current);
      if (!read.current()) return { ok: false, message: c.history.busy };
      if (!r.ok) {
        if (r.gone) forget(id);
        return r;
      }
      setProblem(null);
      setAsking(null);
      announce(id, null);
      return { ok: true, value: null };
    } finally {
      read.finish();
    }
  }

  // On a phone the canvas's dock and the keyboard cover the bottom of the screen: the box and Send are brought into view when the
  // box takes focus, and again once the keyboard has resized the viewport (Pixel on #900, 390x500 with the keyboard up). The room
  // kept under them is the composer's scroll-margin (nightshift-ai-panel.css), so "nearest" stops above the dock, not under it.
  const watch = useRef<(() => void) | null>(null);
  const revealComposer = (e: FocusEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.id !== INPUT_ID) return;
    const composer = target.closest<HTMLElement>(".chat-composer");
    const reveal = () => composer?.scrollIntoView?.({ block: "nearest" });
    reveal();
    const vv = typeof window === "undefined" ? null : window.visualViewport;
    if (!vv || watch.current) return;
    vv.addEventListener("resize", reveal);
    watch.current = () => vv.removeEventListener("resize", reveal);
  };
  const hideComposerWatch = (e: FocusEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).id !== INPUT_ID) return;
    watch.current?.();
    watch.current = null;
  };
  useEffect(() => () => watch.current?.(), []);

  const lengthLabel = useCallback((s: number) =>
    s >= 60 ? fmt(c.minutes, { n: Math.round((s / 60) * 10) / 10 }) : fmt(c.seconds, { n: s }), [c.minutes, c.seconds, fmt]);
  const ready = load.state === "ready";
  // No Brain on this plan: the lifetime trial while it lasts, then the upgrade.
  const trial = ready && load.plan.limit === null && (load.plan.trial_left ?? 0) > 0 ? load.plan.trial_left : null;
  // A plan whose price could not be read, or a short plan with no film on screen (a reload): its scenarios come back to choose
  // again. That replays the same draft (its key is the session, proposal and outline) and prices it as it is now; a draft that has
  // scenes is never written over (the route, Lens H1).
  const rechoose = step === "ready" && (brief?.price?.state === "failed" || (brief?.kind === "short" && !film));
  const noBrain = ready && load.plan.limit === null && trial === null;
  const down = ready && load.model !== "available";
  const viewer = ready && !load.canEdit;
  const closed = step === "created";
  // Started here, in place: the Create and its "being made beside this chat" note stay; nothing in it can be pressed again.
  const createdHere = closed && !!film && startedHere === film.id;
  // The box cannot be used at all: the status above it says why and what to do.
  // The model's gate said before any press that this person cannot use it (#898 GET /api/brain `gate`): the box, the card's answers
  // and choosing are closed up front, with the remedy, instead of a press that could only be refused.
  const gated = ready ? load.gate : null;
  const blocked = !ready || capped || noBrain || down || viewer || closed || !!gated;
  const disabled = busy || blocked || opening;
  const plansHref = `/${encodeURIComponent(channelSlug)}/credits#plans`;
  const maxChars = ready ? load.plan.max_input_chars : 2000;

  const plan = ready ? load.plan : null;
  const heldRaw = Math.max(0, plan?.reserved ?? 0);
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant") ?? null;
  const outlines = lastAssistant?.scenarios;
  const options = useMemo(() => outlines?.map((s): ScenarioOption => {
    const len = lengthLabel(s.target_seconds);
    const characters = s.characters?.length ?? 0;
    const facts = s.scenes?.length
      ? fmt(c.scenarioFacts, { len, scenes: s.scenes.length, characters })
      : fmt(c.outlineFacts, { len, chapters: s.chapters?.length ?? 0, characters });
    const turns = s.plan_turns;
    let cost: ScenarioOption["cost"] = null;
    if (turns && plan) {
      const { about, at_most } = turns;
      const { limit, used, trial_left } = plan;
      const text = limit !== null && used !== null
        ? fmt(c.planCost, { about, at_most, limit, left: pluralText(c.messagesLeft, Math.max(0, limit - used - heldRaw), locale) })
        : limit === null && trial_left !== null
          ? fmt(c.planCostTrial, { about, at_most, left: Math.max(0, trial_left - heldRaw) })
          : fmt(c.planCostPlain, { about, at_most });
      cost = { text, messages: about };
    }
    return { title: s.title, idea: s.idea, conflict: s.story?.conflict, facts, cost };
  }), [c, fmt, heldRaw, lengthLabel, locale, outlines, plan]);
  const messageKey = lastAssistant?.key;
  const hasOffer = ready && step === "proposing" && !!options?.length;
  useLayoutEffect(() => {
    if (!setOffer) return;
    if (hasOffer && session && messageKey && options) {
      setOffer({
        sessionId: session, messageKey, options, disabled,
        choose: (index) => void chooseRef.current(index, undefined, { sessionId: session, messageKey }),
      });
      return () => setOffer(null);
    }
  }, [disabled, hasOffer, messageKey, options, session, setOffer]);

  useLayoutEffect(() => {
    if (!restoreReadFocus.current || retryingRead || opening) return;
    restoreReadFocus.current = false;
    if (load.state !== "ready" || document.activeElement !== document.body) return;
    const input = document.getElementById(INPUT_ID) as HTMLTextAreaElement | null;
    // A read-only conversation still has a reachable thread when the input is disabled.
    const target = input?.disabled ? input.closest(".chat-shell")?.querySelector<HTMLElement>(".chat-thread") : input;
    target?.focus();
  }, [load.state, opening, retryingRead]);

  if (load.state === "hidden") return null;

  const showReadRecovery = load.state === "failed" || (load.state === "loading" && retryingRead);
  const status: ReactNode = (() => {
    if (showReadRecovery)
      return (
        <div role={retryingRead ? "status" : "alert"} className="flex flex-wrap items-center gap-2">
          <p>{retryingRead ? c.loading : c.errors.unavailable}</p>
          <button
            type="button"
            className="btn-quiet min-h-11 px-3 text-sm aria-disabled:opacity-60"
            aria-disabled={retryingRead || undefined}
            aria-busy={retryingRead || undefined}
            onClick={async (event) => {
              if (retryingRead) return;
              restoreReadFocus.current = event.currentTarget === document.activeElement;
              setRetryingRead(true);
              try {
                await read();
              } finally {
                setRetryingRead(false);
              }
            }}
          >
            {c.retry}
          </button>
        </div>
      );
    if (load.state === "loading" || opening) return <p role="status" aria-busy="true">{c.loading}</p>;
    // "Check back later": the press that checks is here, a fresh read of the same state (nothing is sent or spent).
    if (load.state === "not_enabled") return <StatusWithAction text={c.errors.not_enabled} label={c.checkAgain} onPress={() => void read()} />;
    if (load.state === "session_ended")
      return (
        <div role="alert" className="flex flex-col gap-2">
          <p>{c.errors.session_ended}</p>
          <Link className="btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm"
                href={loginHref()}>{c.signIn}</Link>
        </div>
      );
    if (noBrain)
      return (
        <div role="note" className="flex flex-col gap-2">
          <p>{c.planLocked}</p>
          <Link className="btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm" href={plansHref}>{c.upgrade}</Link>
        </div>
      );
    // The turn's own refusal already says it in the thread: once is enough.
    // The cap is a rolling 24 hours and the server reports no reset time, so none is shown; a larger plan has a larger cap.
    if (capped && !problem)
      return (
        <div role="status" className="flex flex-col gap-2">
          <p>{load.plan.limit !== null ? fmt(c.errors.chat_daily_cap, { used: load.plan.used ?? load.plan.limit, limit: load.plan.limit }) : c.errors.chat_daily_cap_plain}</p>
          <Link className="btn-quiet inline-flex min-h-11 items-center justify-center self-start px-4 text-sm" href={plansHref}>{c.seePlans}</Link>
        </div>
      );
    if (down) return <StatusWithAction text={c.errors.assistant_unavailable} label={c.checkAgain} onPress={() => void read()} />;
    if (viewer) return <p role="status">{c.viewerOnly}</p>;
    if (closed) return <p role="status">{c.errors.session_closed}</p>;
    // A retry here asks the gate again (GET /api/brain): it reads the answer anew, and spends nothing.
    // An age answer (0192) before a press reads exactly as the same refusal after one: #900's words and link, no Retry.
    if (gated && !problem && AGE_CODES.has(gated.code))
      return problemBlock({ text: explain(403, { error: gated.code }), retry: null, code: gated.code, action: actionFor(gated.code) }, true);
    if (gated && !problem) {
      const r = gateRemedy(gated.code);
      return r ? gateBlock(r, gated.code, () => void read()) : null;
    }
    return null;
  })();

  // What storyboards being written hold (0232), shown as held, never as used; never more than what was left to hold.
  const held = ready && load.plan.limit !== null && load.plan.used !== null ? Math.min(heldRaw, Math.max(0, load.plan.limit - load.plan.used)) : heldRaw;
  const heldUntil = ready ? clockOf(load.plan.reserved_until) : null;
  const meter: ReactNode = ready && ((load.plan.limit !== null && load.plan.used !== null) || trial !== null) ? (
    <p className="chat-meter" data-capped={load.plan.limit !== null && load.plan.used !== null && load.plan.used + held >= load.plan.limit ? "" : undefined}>
      {load.plan.limit !== null && load.plan.used !== null && (held > 0
        ? fmt(heldUntil ? c.quotaReserved : c.quotaReservedPlain, { used: load.plan.used, limit: load.plan.limit, reserved: held, time: heldUntil ?? "" })
        : fmt(c.quota, { used: load.plan.used, limit: load.plan.limit }))}
      {trial !== null && (
        <>
          {pluralText(c.trialLeft, Math.max(0, trial - heldRaw), locale)}{" "}
          <Link className="chat-meter-link" href={plansHref}>{c.upgrade}</Link>
        </>
      )}
    </p>
  ) : null;

  const paired = pairTurns(messages, c.history.noAnswer);
  // The newest ANSWER's outlines, even with the person's choice stored after it (the plan step's first turn): a failed plan must
  // still offer them again, after a reload too.
  const isLast = (m: Msg | null) => !!m && m === lastAssistant;

  // Under the newest answer: its question card, or the plan with its price and its one way on.
  const inferred = (slots.inferred ?? []).filter(isInferable).filter((k) => slots[k] !== undefined);
  const chipValue = (k: InferableSlot) => (k === "language" ? optionLabel(k, String(slots[k] ?? "")) : String(slots[k] ?? ""));
  const tail: ReactNode = (
    <>
      {inferred.length > 0 && step !== "ready" && step !== "created" && (
        <div className="flex flex-wrap items-center gap-2" data-testid="inferred-chips">
          <span className="text-xs text-[var(--color-muted)]">{c.inferredHeading}</span>
          {inferred.map((k) => (
            <Fragment key={k}>
              <button ref={(el) => { chipRefs.current[k] = el; }} type="button" className="btn-quiet inline-flex min-h-11 items-center gap-1 px-3 text-xs"
                data-slot={k} disabled={disabled} aria-expanded={changing === k} aria-controls={changing === k ? CHANGE_CARD_ID : undefined}
                aria-label={fmt(c.inferredChipLabel, { slot: c.slotNames[k], value: chipValue(k) })}
                onClick={() => (changing === k ? closeChange(true) : setChanging(k))}>
                {fmt(c.inferredChip, { slot: c.slotNames[k], value: chipValue(k) })}
                <Pencil aria-hidden size={12} />
              </button>
              {/* Right after the chip that opened it (Pixel M1): Tab from the chip reaches the card, not the next chip. */}
              {changing === k && (
                <fieldset id={CHANGE_CARD_ID} ref={changeCardRef} className="studio-field flex w-full min-w-0 flex-col gap-2 p-3" disabled={disabled}
                  data-testid="change-card" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); closeChange(true); } }}>
                  <legend className="text-sm font-semibold">{fmt(c.changeQuestion, { slot: c.slotNames[k] })}</legend>
                  {changeOptions(k).map((o, i) => (
                    <button key={o} type="button" className="btn-quiet flex min-h-11 items-center !justify-start gap-2 px-3 text-left text-sm" onClick={() => void change(k, i + 1)}>
                      <span className="font-semibold">{i + 1}</span> <span className="break-words">{optionLabel(k, o)}</span>
                    </button>
                  ))}
                  {changeOptions(k).length === 0 && <p className="text-xs text-[var(--color-muted)]">{fmt(c.changeOwn, { slot: c.slotNames[k].toLowerCase() })}</p>}
                  <button type="button" className="btn-quiet min-h-11 self-start px-3 text-sm" onClick={() => closeChange(true)}>{c.changeCancel}</button>
                </fieldset>
              )}
            </Fragment>
          ))}
        </div>
      )}
      {card && step === "asking" && (
        <fieldset className="studio-field flex min-w-0 flex-col gap-2 p-3" disabled={disabled}>
          {card.thread_title && <legend className="studio-label">{card.thread_title}</legend>}
          <p className="text-sm font-semibold">{card.question || c.slotQuestions[card.slot]}</p>
          {card.options.map((o, i) => (
            <button key={i} type="button" className="btn-quiet flex min-h-11 !items-start !justify-start gap-2 px-3 text-left text-sm" onClick={() => void answer(i + 1)}>
              <span className="font-semibold">{i + 1}</span> <span className="break-words">{o}</span>
            </button>
          ))}
          {card.slot === "target_seconds" && brief?.kind === "short" && <p className="text-xs text-[var(--color-muted)]">{c.shortMinNote}</p>}
        </fieldset>
      )}
      {(step === "ready" || createdHere) && brief && (
        <ReadyBlock brief={brief} film={film} models={models} channelSlug={channelSlug} lengthLabel={lengthLabel} canRun={ready && load.canRun}
          fixHref={film ? editorHref(film.id) : undefined} onWordless={busy || createdHere ? undefined : () => void send(c.wordlessAskText)}
          sheets={!createdHere && brief.kind === "short" && film && session && (brief.characters?.length ?? 0) > 0 ? (
            // Character sheets (lib/brain/ref-sheets): their own route and their own confirm; attaching them re-prices the film,
            // and the Create below is remounted with that quote.
            <RefSheetsPanel key={`${session}:${film.id}:${charactersKey(brief)}`} brief={brief} sessionId={session} filmId={film.id} channelSlug={channelSlug}
              onNewChat={newChat}
              onFilmQuote={(q, version) => setFilm((f) => (f && f.id === film.id ? { ...f, quote: coerceQuote(q), version } : f))} />
          ) : null}
          create={brief.kind === "short" && film ? (
            // Requote the saved film; use its own model picker when the earlier choice is unavailable.
            <>
              <FilmCreateButton key={`${film.id}:${film.version ?? 0}`} filmId={film.id} quote={film.quote} onStarted={() => void filmStarted(film.id)}
                progressHref={liveHref(film.id)} inPlace={!!session} fixHref={editorHref(film.id)} modelSettingsHref={editorHref(film.id) + "?panel=models"} onReviewTarget={registerReview ? reportReview : undefined} />
              {handoffFailed === film.id && session ? (
                <p role="alert" className="text-sm" data-testid="brain-handoff-failed">
                  {c.handoffFailed}{" "}
                  <button type="button" className="btn-quiet min-h-11 px-3 text-sm" onClick={() => void recordHandoff(film.id, session)}>
                    {c.handoffRetry}
                  </button>
                </p>
              ) : null}
            </>
          ) : null} />
      )}
    </>
  );
  // The chips of what was guessed stay under the newest answer until a plan is chosen, with or without a card.
  const hasTail = (card && step === "asking") || ((step === "ready" || createdHere) && brief) || (inferred.length > 0 && step !== "ready" && step !== "created");

  const turns: ChatTurn[] = paired.map((p, i) => {
    const m = p.msg;
    const last = i === paired.length - 1;
    const scenarios = m && isLast(m) && (step === "proposing" || rechoose) ? (options ?? []) : [];
    const facts = m && m.scenarios?.length ? (m.factsState === "none" ? c.factsNone : m.factsState === "unknown" ? c.factsUnknown : null) : null;
    const research = m?.researchContext;
    const extra = facts || research || scenarios.length > 0 || (last && hasTail) ? (
      <>
        {facts && !research && <p className="chat-note">{facts}</p>}
        {research && (
          <details className="chat-note">
            <summary className="cursor-pointer min-h-11 content-center">{c.researchContext.title}</summary>
            <ResearchSourcesList context={research} labels={c.researchContext} locale={locale} renderLink={channelId && session ? (kind) => (
              <a
                href={channelPath(channelSlug, `/research?${RESEARCH_CONVERSATION_PARAM}=${encodeURIComponent(session)}#${RESEARCH_CARD_IDS[kind]}`)}
                target="_blank"
                rel="noopener noreferrer"
                className="chat-meter-link"
              >
                {c.researchContext.openCurrent}<span className="sr-only"> {fmt(c.researchContext.openCurrentContext, { category: c.researchContext[kind] })}</span>
              </a>
            ) : undefined} />
          </details>
        )}
        {scenarios.length > 0 && (
          <div className="ns-ai-proposals grid gap-2">
            {scenarios.map((option, k) => (
              <ScenarioChoice key={k} option={option} disabled={disabled} onChoose={() => void choose(k)} />
            ))}
          </div>
        )}
        {last && hasTail && tail}
      </>
    ) : undefined;
    return { id: idFor(p.key), q: p.q, a: p.a, extra };
  });

  /** The storyboard as the stream delivered it: the real chapter count, and each chapter's checked scenes once all its parts
   *  arrived, labelled "Written" (never a model's raw text, §3.5). Nothing here is chosen or priced: that is `end`'s. */
  /** The one line the planning status region says: swapped in place, so a screen reader hears each change once (Pixel). */
  const planLine = (): string => {
    if (planOther) return c.errors.plan_running;
    if (streamCut) return c.planConnectionLost;
    const l = live;
    if (!l) return c.planWriting;
    const done = writtenChapters(l).length;
    return l.phase === "pricing" ? c.planPricing
      : l.phase === "saving" ? c.planSaving
      : l.chapters > 0 && done >= l.chapters ? fmt(c.planAllWritten, { total: l.chapters })
      : l.chapters > 0 ? fmt(c.planProgress, { n: done, total: l.chapters })
      : c.planWriting;
  };
  const livePlan = (l: LivePlan) => {
    const done = writtenChapters(l);
    if (!done.length) return null;
    return (
      <div className="flex flex-col gap-2" data-live-plan="">
        {done.map((ch) => (
          <section key={ch.n} className="flex min-w-0 flex-col gap-1" aria-label={fmt(c.planChapter, { n: ch.n, title: ch.title })}>
            <p className="min-w-0 text-xs [overflow-wrap:anywhere]">
              <span className="font-semibold uppercase tracking-wide text-[var(--color-muted)]">{c.planWritten}</span>{" "}
              {fmt(c.planChapter, { n: ch.n, title: ch.title })}
            </p>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-xs">
              {ch.scenes.map((s, i) => (
                <li key={i}>
                  {s.title && <span className="font-medium">{s.title}: </span>}
                  <span className="line-clamp-2 font-mono text-[var(--color-muted)] [overflow-wrap:anywhere]" title={s.visual_prompt}>{s.visual_prompt}</span>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>
    );
  };

  const notice: ReactNode = problem || planning || (hasTail && turns.length === 0) ? (
    <>
      {hasTail && turns.length === 0 && tail}
      {/* The chapters first, the one status line under them: the count stays in view under the list at 360 px (Pixel). */}
      {planning && !planOther && live && livePlan(live)}
      {planning && <p className="chat-note" role="status">{planLine()}</p>}
      {/* After a press: the same block as before one (gateBlock). No ProviderUnavailable: its words name a provider and offer
          another model. */}
      {problem && gateRemedy(problem.code) && gateBlock(gateRemedy(problem.code)!, String(problem.code), problem.retry)}
      {problem && !gateRemedy(problem.code) && problemBlock(problem)}
    </>
  ) : undefined;
  const composerStatus = showReadRecovery ? null : status;

  const chat = (lead?: ReactNode) => (
    <ChatShell
      key={composerVersion}
      lead={lead}
      headerAction={<StudioAiCollapseButton />}
      contained
      titleAs="h2"
      labels={{
        title: c.title,
        newChat: c.shell.newChat,
        greeting: greetingName ? fmt(c.shell.greeting, { name: greetingName }) : c.shell.greetingNoName,
        greetingSub: c.shell.greetingSub,
        label: c.shell.label,
        placeholder: (card && step === "asking") || changing === "audience" ? c.shell.ownAnswer : c.shell.placeholder,
        send: c.send,
        sending: c.sending,
        you: c.you,
        ai: c.ai,
        copy: c.shell.copy,
        copied: c.shell.copied,
        copyFailed: c.shell.copyFailed,
        good: c.shell.good,
        bad: c.shell.bad,
        keys: c.shell.keys,
        counter: c.shell.counter,
        disclaimer: c.shell.disclaimer,
      }}
      turns={turns}
      pending={busy}
      pendingQuestion={asking}
      notice={showReadRecovery ? <div className="chat-status">{status}</div> : notice}
      maxLength={maxChars}
      // The limit is shown before it is applied, never applied silently (Lens on 0199).
      counterFrom={Math.floor(maxChars * 0.9)}
      inputId={INPUT_ID}
      onSend={send}
      onNewChat={newChat}
      disabled={blocked}
      switchingSession={opening}
      sendBlocked={restoreFailed}
      hasConversation={Boolean(session || initialSession)}
      status={activeResearchDraft && !viewer && researchPreview ? <>{composerStatus}{researchPreview}</> : composerStatus}
      meter={meter}
      prefill={prefill}
      draft={researchDraft}
      consumedDraft={consumedDraft}
      starters={!opening && !session ? {
        label: c.shell.starters,
        items: [
          { title: c.shell.productDemo, starter: c.shell.productBrief },
          t.home.formats.explainer,
          t.home.formats.story,
        ],
      } : undefined}
    />
  );

  return (
    <div className="ns-ai-dock" data-testid="nightshift-ai-panel" onFocus={revealComposer} onBlur={hideComposerWatch}>
      {ready ? (
        // The side panel is narrow: the history is the drawer at every width (a 268px column would leave no room for the chat).
        <ChatHistoryFrame
          variant="drawer"
          labels={c.history}
          source={source}
          storageKey="ns.studio-ai.history-collapsed"
          activeId={session}
          busy={busy || opening}
          reloadKey={reloadKey}
          onSelect={openSession}
          onNewChat={newChat}
          onRemoved={(id) => {
            if (sessionRef.current === id) newChat();
          }}
          renderChat={chat}
          // The drawer closes on a pick: its refusal is said here, in the chat, not inside the closed drawer (#900's leftover).
          onPickMessage={(text) => setProblem({ text, retry: null })}
        />
      ) : load.state === "loading" ? (
        // The history's menu button arrives with the ready state: its place is kept, so the title does not jump sideways.
        chat(<span className="chat-act ns-ai-lead-slot" aria-hidden />)
      ) : (
        chat()
      )}
    </div>
  );
}

/** A state line with the one press that can change it. */
function StatusWithAction({ text, label, onPress }: { text: string; label: string; onPress: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-2">
      <p>{text}</p>
      <button type="button" className="btn-quiet min-h-11 self-start px-4 text-sm" onClick={onPress}>{label}</button>
    </div>
  );
}

function ReadyBlock({ brief, film, models, channelSlug, lengthLabel, canRun, create, sheets, fixHref, onWordless }: {
  brief: Brief; film: FilmReady | null; models: FilmModels | null; channelSlug: string; lengthLabel: (s: number) => string; canRun: boolean;
  /** The film's editor, where its saved storyboard is, when Create is not offered. */
  fixHref?: string;
  /** Asks, as an ordinary turn, for a version of the story that can be made today (without spoken words). */
  onWordless?: () => void;
  /** S2's Create for a short film's draft; its own states say a short film's credits, blocks and refusals. */
  create: ReactNode;
  /** The character sheets of a short film's draft (RefSheetsPanel), shown above its Create. */
  sheets?: ReactNode;
}) {
  const { t, fmt, locale } = useI18n();
  const c = t.aiChat;
  const p = brief.price;
  const slots: BrainSlots = { kind: brief.kind ?? undefined };
  const speech = new Set((brief.scenes ?? []).map(speechOf));
  const meantWords = (brief.speech_intent !== undefined && brief.speech_intent !== "none")
    || (brief.scenes ?? []).some((s) => s.speech_intent !== undefined && s.speech_intent !== "none");
  // What stops this film at Create today, by name (lib/brain/logic speechBlocks): no Create is offered then, never a silent film.
  const blocked = brief.kind === "short" && film ? brief.voice?.blocked ?? [] : [];
  // The number printed the way every price in the app is (lib/credits formatCredits), with its own plural word.
  const credits = (n: number) => fmt(pluralForm(c.price, n, locale), { n: formatCredits(n, locale) });
  return (
    <section className="studio-field flex flex-col gap-2 p-3" aria-label={c.planReady}>
      <h3 className="text-sm font-semibold text-[var(--color-fg)]">{brief.title}</h3>
      <p className="text-sm">{brief.idea}</p>
      <p className="text-xs text-[var(--color-muted)]">{fmt(c.scenarioFacts, { len: lengthLabel(brief.target_seconds ?? 0), scenes: brief.scenes?.length ?? 0, characters: brief.characters?.length ?? 0 })}</p>
      {/* Planned wordless where the format meant words (speechAllowed today): said plainly, so the missing voice is no surprise. */}
      {brief.kind === "short" && meantWords && !speech.has("voice_over") && !speech.has("in_clip") && <p className="text-xs" data-note="planned-wordless">{c.plannedWordless}</p>}
      {brief.kind === "short" && speech.has("voice_over") && <p className="text-xs text-[var(--color-muted)]">{c.voiceOverNote}</p>}
      {brief.kind === "short" && speech.has("in_clip") && <p className="text-xs text-[var(--color-muted)]">{c.inClipNote}</p>}
      {brief.kind === "short" && !meantWords && (brief.scenes?.length ?? 0) > 0 && speech.size === 1 && speech.has("none") && <p className="text-xs text-[var(--color-muted)]">{c.wordlessNote}</p>}
      {(brief.text_layers?.length ?? 0) > 0 && <p className="text-xs text-[var(--color-muted)]">{pluralText(c.textLayersNote, brief.text_layers!.length, locale)}</p>}
      {/* What the film is made with, as the server chose it (lib/brain/film-models): said, never hidden behind the price. A role
          with no model on sale shows no line; the quote's own "choose a model" says what to do. */}
      {brief.kind === "short" && film && models?.clip && <p className="text-xs" data-model="clip">{fmt(c.modelVideo, { name: models.clip.name })}</p>}
      {brief.kind === "short" && film && models?.keyframe && <p className="text-xs" data-model="keyframe">{fmt(c.modelPictures, { name: models.keyframe.name })}</p>}
      {/* A short film that has a draft is priced by S2's Create alone (Pixel P3): one price on the card, never two. */}
      {!(brief.kind === "short" && film) && (
        <>
          <p className="text-sm font-semibold">
            {p?.state === "priced" && credits(p.total_credits)}
            {p?.state === "exempt" && c.priceExempt}
            {p?.state === "unpriced" && c.priceUnpriced}
            {p?.state === "failed" && c.priceFailed}
            {!p && c.priceUnpriced}
          </p>
          {p?.state === "priced" && p.spendable === "unknown" && <p className="text-xs">{c.balanceUnknown}</p>}
        </>
      )}
      {/* A short film's credits are said by S2's Create below (its InsufficientCredits), never twice. */}
      {p?.state === "priced" && !p.fits && typeof p.spendable === "number" && slots.kind === "long" && (
        <div className="flex flex-col gap-2" role="note">
          <p className="text-sm">{fmt(c.insufficient, { len: lengthLabel(brief.target_seconds ?? 0), need: formatCredits(p.total_credits, locale), have: formatCredits(p.spendable, locale) })}</p>
          {p.shorter && (
            <Link className="btn-quiet inline-flex min-h-11 items-center px-4 text-sm" href={runLink(channelSlug, { ...brief, target_seconds: p.shorter.target_seconds })}>
              {fmt(c.useShorter, { len: lengthLabel(p.shorter.target_seconds), credits: formatCredits(p.shorter.credits, locale) })}
            </Link>
          )}
          {!p.shorter && <p className="text-sm">{c.noneFits}</p>}
          <div className="flex flex-wrap gap-2">
            <Link className="btn-quiet inline-flex min-h-11 items-center px-4 text-sm" href={`/${encodeURIComponent(channelSlug)}/credits#plans`}>{c.upgrade}</Link>
            <Link className="btn-quiet inline-flex min-h-11 items-center px-4 text-sm" href={`/${encodeURIComponent(channelSlug)}/credits#topups`}>{c.topUp}</Link>
          </div>
        </div>
      )}
      {brief.kind === "long" && (p?.state !== "priced" || p.fits || typeof p.spendable !== "number") && (
        <>
          <Link className="btn-primary inline-flex min-h-11 items-center justify-center px-4 text-sm" href={runLink(channelSlug, brief)}>{c.openRunNow}</Link>
          <p className="text-xs text-[var(--color-muted)]">{canRun ? c.useHint : c.adminRuns}</p>
        </>
      )}
      {brief.kind === "short" && !film && <p className="text-sm">{c.chooseAgain}</p>}
      {sheets}
      {/* A defence since the fix round: a speaking plan is no longer made (speechAllowed), so this shows only for a storyboard saved
          before it. No dead Create: the reasons, said once that nothing was priced, and the one press that can make it today. */}
      {blocked.length > 0 ? (
        <div className="flex flex-col gap-2" role="note" data-speech-blocked={blocked.join(" ")}>
          {blocked.map((b) => <p key={b} className="text-sm">{c.speechBlocked[b]}</p>)}
          <p className="text-sm">{c.blockedSaved}</p>
          <div className="flex flex-wrap gap-2">
            {onWordless && <button type="button" className="btn-primary min-h-11 px-4 text-sm" onClick={onWordless}>{c.wordlessAsk}</button>}
            {fixHref && <Link className="btn-quiet inline-flex min-h-11 items-center px-4 text-sm" href={fixHref}>{c.seeStoryboard}</Link>}
          </div>
        </div>
      ) : create}
    </section>
  );
}
