import { FILM } from "@/lib/brain/logic";
import { BRAIN_PHASES, type BrainPhase, type StreamWindowPart } from "@/lib/brain/stream-events";

export { BRAIN_PHASES };
export type { BrainPhase };

/** Browser events shared by Nightshift AI and the board beside it. */
export const BRAIN_BRIEF_EVENT = "nightshift:brain-brief";
export const BRAIN_ACTIVITY_EVENT = "nightshift:brain-activity";
export const BRAIN_RESET_EVENT = "nightshift:brain-reset";

/** While a storyboard is written: windows arrived of all, and chapters complete of all. */
export type BrainActivityPlan = { windows: number; of: number; chapters_written: number; chapters: number };

/** Only the checked scene fields that the board can draw. The saved brief supplies final ids and prices. */
export type BrainPreviewScene = Pick<StreamWindowPart["scenes"][number],
  "title" | "seconds" | "visual_prompt" | "character_ids" | "location_id" | "prop_ids">;

/**
 * What the server is doing for one conversation. session_id is null ONLY for "thinking" on a conversation's first send, before the
 * server has made the session (Atlas, 28 Nov): every other phase names a real session. No "" sentinel: an empty string reads as an id.
 * An explicit Choose lets the board follow a restored session. Progress and lease polls leave the current view alone.
 */
export type BrainActivity =
  | { session_id: string; phase: BrainPhase | "end"; action?: "choose"; plan?: BrainActivityPlan; preview?: readonly BrainPreviewScene[] }
  | { session_id: null; phase: "thinking"; reason?: never; action?: never; plan?: never; preview?: never }
  /** A first send that made no session ended without an answer (Atlas, 28 Nov): only after a null "thinking", never with a plan. */
  | { session_id: null; phase: "end"; reason: "failed"; action?: never; plan?: never; preview?: never };

/** The confirmed film has started. The board reads details from the film's live route. */
export const BRAIN_HANDOFF_EVENT = "nightshift:brain-handoff";
export type BrainHandoff = { session_id: string; film_id: string };

export type BrainCanvasEvent =
  | { kind: "brief"; detail: { session_id: string; updated_at: string } }
  | { kind: "activity"; detail: BrainActivity }
  | { kind: "handoff"; detail: BrainHandoff }
  | { kind: "reset"; detail: null };

const FILM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The handoff's runtime guard: a real session and a film id that is a UUID (films.id), nothing else read. */
export function isBrainHandoff(d: unknown): d is BrainHandoff {
  if (!d || typeof d !== "object" || Array.isArray(d)) return false;
  const h = d as Record<string, unknown>;
  return typeof h.session_id === "string" && h.session_id.length > 0 && typeof h.film_id === "string" && FILM_UUID.test(h.film_id);
}

const PHASES: ReadonlySet<string> = new Set([...BRAIN_PHASES, "end"]);

/**
 * The runtime half of the contract, for the sender and for any listener (S3's canvas): a detail that breaks it is not an activity.
 * A null session is allowed only on "thinking" (a first send) and on "end" with reason "failed" (that send made no session); an
 * empty id, an unknown phase, or a plan with a null session are all refused.
 */
export function isBrainActivity(d: unknown): d is BrainActivity {
  if (!d || typeof d !== "object") return false;
  const a = d as Record<string, unknown>;
  if (typeof a.phase !== "string" || !PHASES.has(a.phase)) return false;
  if (a.action !== undefined && (a.action !== "choose" || typeof a.session_id !== "string"
    || (a.phase !== "planning" && a.phase !== "thinking"))) return false;
  if (a.session_id === null) {
    if (a.plan !== undefined || a.preview !== undefined) return false;
    return (a.phase === "thinking" && a.reason === undefined) || (a.phase === "end" && a.reason === "failed");
  }
  return typeof a.session_id === "string" && a.session_id.length > 0;
}

/** Dispatches one canvas event; an activity that breaks the contract is never sent (false), so a listener never sees one. */
export function dispatchBrainCanvas(e: BrainCanvasEvent): boolean {
  if (typeof window === "undefined") return false;
  if (e.kind === "activity" && !isBrainActivity(e.detail)) return false;
  if (e.kind === "brief" && !(typeof e.detail.session_id === "string" && e.detail.session_id.length > 0)) return false;
  if (e.kind === "handoff" && !isBrainHandoff(e.detail)) return false;
  // Remember active work for a listener that mounts late.
  if (e.kind === "activity") lastByWindow.set(window, e.detail);
  if (e.kind === "reset") clearBrainActivity();
  const name = {
    brief: BRAIN_BRIEF_EVENT,
    activity: BRAIN_ACTIVITY_EVENT,
    handoff: BRAIN_HANDOFF_EVENT,
    reset: BRAIN_RESET_EVENT,
  }[e.kind];
  window.dispatchEvent(new CustomEvent(name, { detail: e.detail }));
  return true;
}

/** What the board hears: an activity, marked when it is a replay to a late listener (what is in flight, never a new act: Lens H2). */
export type HeardActivity = BrainActivity & { replayed?: boolean };

const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Older phase names still accepted by existing event producers. */
const OLD: Record<string, BrainActivity["phase"]> = { storyboard: "planning", idle: "end" };
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Counts that contradict themselves are no counts: the board then says only "writing", never a wrong number (rule 5). */
function sanePlan(v: unknown): BrainActivityPlan | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const p = v as Record<string, unknown>;
  if (!count(p.windows) || !count(p.of) || !count(p.chapters_written) || !count(p.chapters)) return undefined;
  if (p.windows > p.of || p.chapters_written > p.chapters || p.chapters === 0) return undefined;
  return { windows: p.windows, of: p.of, chapters_written: p.chapters_written, chapters: p.chapters };
}

/**
 * A detail as the board reads it, or null when it is not one: the legacy words mapped, then the runtime guard, then
 * the counts checked and kept on "planning" only. A malformed detail is ignored, never read as "end".
 */
export function parseBrainActivity(detail: unknown): BrainActivity | null {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const mapped = typeof d.phase === "string" && Object.hasOwn(OLD, d.phase) ? { ...d, phase: OLD[d.phase] } : d;
  if (!isBrainActivity(mapped)) return null;
  if (mapped.session_id === null) return mapped.phase === "end" ? { session_id: null, phase: "end", reason: "failed" } : { session_id: null, phase: "thinking" };
  // The board reads the conversation by its id from the URL: one that is not a conversation id is not one it can read.
  if (!SESSION.test(mapped.session_id)) return null;
  const plan = mapped.phase === "planning" ? sanePlan(mapped.plan) : undefined;
  const preview = mapped.phase === "planning" || mapped.phase === "saving" || mapped.phase === "pricing"
    ? (Array.isArray(mapped.preview) ? mapped.preview.slice(0, FILM.maxScenes).filter((scene) =>
        scene && typeof scene === "object" && typeof scene.visual_prompt === "string") : undefined)
    : undefined;
  return { session_id: mapped.session_id, phase: mapped.phase, ...(mapped.action && { action: mapped.action }),
    ...(plan && { plan }), ...(preview?.length && { preview }) };
}

/**
 * The last activity this page sent, per window, so a listener that mounts late (a refresh mid-storyboard: the panel re-emits from
 * its own mount, before the board beside it subscribes) still learns what is in flight. Only "planning" is replayed: it runs for
 * minutes, while a "thinking" left behind would make a fresh column adopt another conversation (Lens H2).
 */
const lastByWindow = new WeakMap<object, BrainActivity>();

/** Calls `handler` with a replay of an in-flight storyboard (if any), then with every new well-formed activity; returns the unsubscribe. */
export function onBrainActivity(handler: (a: HeardActivity) => void, { replay = true }: { replay?: boolean } = {}): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window;
  const on = (e: Event) => {
    const a = parseBrainActivity((e as CustomEvent<unknown>).detail);
    if (a) handler(a);
  };
  w.addEventListener(BRAIN_ACTIVITY_EVENT, on);
  const last = lastByWindow.get(w);
  const again = last ? parseBrainActivity(last) : null;
  if (replay && again && again.phase === "planning") handler({ ...again, replayed: true });
  return () => w.removeEventListener(BRAIN_ACTIVITY_EVENT, on);
}

/** Forget the last activity (the panel unmounts, or starts a new chat): nothing is left behind for a later listener. */
export function clearBrainActivity(): void {
  if (typeof window === "undefined") return;
  lastByWindow.delete(window);
}

/**
 * Calls `handler` with every well-formed handoff (a conversation id the board can read, a film UUID); returns the unsubscribe. No
 * replay: a board that mounts after the event is a page that was loaded, and a loaded page has `&film=` in its URL or the handoff
 * in the conversation's brief.
 */
export function onBrainHandoff(handler: (h: BrainHandoff) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const on = (e: Event) => {
    const d = (e as CustomEvent<unknown>).detail;
    if (isBrainHandoff(d) && SESSION.test(d.session_id)) handler({ session_id: d.session_id, film_id: d.film_id.toLowerCase() });
  };
  window.addEventListener(BRAIN_HANDOFF_EVENT, on);
  return () => window.removeEventListener(BRAIN_HANDOFF_EVENT, on);
}
