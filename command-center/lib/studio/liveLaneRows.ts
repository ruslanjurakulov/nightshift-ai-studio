/**
 * A live film's lane (lib/studio/liveLane.ts) as the rows the timeline strip draws (components/studio-canvas/LaneStrip). Pure and
 * client-safe: the words come in as arguments, so tests/live-lane-rows.test.ts holds every rule without a browser.
 *
 * Rule 5 is the reason for most of this file: a piece is "made" only when its file landed, an unknown state is "unknown" in words
 * (never done), a length keeps its basis all the way to the pill, and the master is "ready" only with a file to download.
 */
import type { LaneLength, LaneRow, LaneTone } from "@/lib/studio/lane";
import type { StoppedOn } from "@/lib/studio/liveGraph";
import { isTimelineRefusal, reasonRoute } from "@/lib/studio/filmReasons";
import { landedSince, type LanePiece, type LiveLane, type MasterPiece, type PieceState } from "@/lib/studio/liveLane";

export interface LaneRowWords {
  /** "Scene {n} · clip" for a one-shot scene. */
  clip: string;
  /** "Scene {n} · shot {k}" when a scene has more than one shot. */
  shot: string;
  voice: string;
  master: string;
  state: Record<PieceState, string>;
  /** "{state}: {reason}" for a failed piece. */
  failedWith: string;
  /** A stored error word as a sentence (the live view's own failure words). */
  failure: (code: string | null) => string;
  fmt: (s: string, v: Record<string, string | number>) => string;
}

const TONE: Record<PieceState, LaneTone> = {
  landed: "ok",
  working: "run",
  pending: "idle",
  // Waiting on its second attempt: not running yet, and not fine either.
  retried: "warn",
  failed: "fail",
  skipped: "idle",
  unknown: "warn",
};

export const pieceTone = (state: PieceState): LaneTone => TONE[state];

/** A piece's length on the strip, keeping its basis. The one place a basis is turned into what the strip draws. */
export function pieceLength(p: Pick<LanePiece, "length" | "lengthBasis">): LaneLength {
  if (p.length === null || !Number.isFinite(p.length) || p.length < 0 || p.lengthBasis === null) return null;
  return { seconds: p.length, basis: p.lengthBasis };
}

export function pieceWords(p: Pick<LanePiece, "state" | "error">, w: LaneRowWords): string {
  const word = w.state[p.state] ?? w.state.unknown;
  return p.state === "failed" ? w.fmt(w.failedWith, { state: word, reason: w.failure(p.error) }) : word;
}

function nameOf(p: LanePiece, shotsInScene: number, w: LaneRowWords): string {
  if (p.track === "video") return shotsInScene > 1 ? w.fmt(w.shot, { n: p.scene, k: p.shot }) : w.fmt(w.clip, { n: p.scene });
  return p.track === "audio" ? w.voice : w.master;
}

function rowOf(p: LanePiece, shotsInScene: number, w: LaneRowWords, thumbs: ReadonlyMap<string, string | null>): LaneRow {
  const made = p.state === "landed" && p.assetId !== null;
  return {
    id: p.id,
    track: p.track === "audio" ? "audio" : "video",
    name: nameOf(p, shotsInScene, w),
    tag: p.tag,
    // "landed" without a file cannot happen in liveLane; if it ever did, it is not drawn as done.
    status: p.state === "landed" && !made ? "warn" : pieceTone(p.state),
    statusWords: p.state === "landed" && !made ? w.state.unknown : pieceWords(p, w),
    length: pieceLength(p),
    // Only a landed piece's own picture: never a neighbour's, never a placeholder.
    thumb: made && p.assetId ? (thumbs.get(p.assetId) ?? null) : null,
    made,
  };
}

/** The video and audio pieces as rows, in play order (liveLane's order). The master is `masterRow`'s. */
export function laneRows(lane: LiveLane, w: LaneRowWords, thumbs: ReadonlyMap<string, string | null> = new Map()): LaneRow[] {
  const shots = new Map<string, number>();
  for (const p of lane.video) shots.set(p.sceneId, (shots.get(p.sceneId) ?? 0) + 1);
  return [...lane.video.map((p) => rowOf(p, shots.get(p.sceneId) ?? 1, w, thumbs)), ...lane.audio.map((p) => rowOf(p, 1, w, thumbs))];
}

/**
 * The master as the lane shows it. `ready` only with a recorded file; a landed master without one would be a "done" with nothing
 * to download, so it reads unknown.
 */
export type MasterCell =
  | { state: "ready"; assetId: string }
  | { state: "assembling" }
  | { state: "pending" }
  | { state: "failed"; reason: string | null }
  | { state: "skipped" }
  | { state: "unknown" };

export function masterCell(m: MasterPiece | null): MasterCell | null {
  if (!m) return null;
  switch (m.state) {
    case "landed":
      return m.assetId ? { state: "ready", assetId: m.assetId } : { state: "unknown" };
    case "working":
      return { state: "assembling" };
    case "pending":
    case "retried":
      return { state: "pending" };
    case "failed":
      return { state: "failed", reason: m.error };
    case "skipped":
      return { state: "skipped" };
    default:
      return { state: "unknown" };
  }
}

export interface AssemblyReasonWords {
  reasons: Record<string, string>;
  /** An assembly failed with a word this build does not know. */
  generic: string;
  /** A run stopped before its assembly with a word this build does not know, or none recorded. */
  stoppedGeneric: string;
  /** Paused, where this page did not say whether the reader may recover it: an owner or admin continues it from the panel. */
  remedyPaused: string;
  /** Paused by a cause no retry or resume can change (filmReasons "new_project"): only a new project, with the cause changed. */
  remedyNewProject: string;
  /** The sentence of every film_timeline refusal that has none of its own: the cut could not be built from what was made. */
  timelineRefusal: string;
  /** Back to draft (nothing was charged): Start works again, so fixing what is named and starting again is real. */
  remedyDraft: string;
  /** A cause on our side, or a switch only a platform owner or admin moves: contact support. */
  remedyOurs: string;
  /** A cause on our side that charged nothing: the draft can be started again, and support if it repeats. */
  remedyOursDraft: string;
  /** A draft whose reason this build does not know (or none was recorded): nothing is named, so only "start again, then support". */
  remedyDraftUnknown: string;
  /** film_studio_off on a draft: nothing was made, and only support can switch it back on. */
  remedyOffDraft: string;
  /** The recovery panel is on this page for this reader: its quote says whether a retry is possible. */
  remedyPanel: string;
  /** A paused film this reader may not recover (the panel is for owners and admins only). */
  remedyAskAdmin: string;
  /** This reader may recover it, from the project's Live view (this page has no panel). */
  remedyLiveView: string;
  /** Paused, but its run is still being settled: no panel yet, and recovery comes once it has. */
  remedySettling: string;
}

/**
 * Whether recovery is offered for this film, for this reader: `offered` when this page mounts the recovery panel for them,
 * `offered_elsewhere` when they may recover it but the panel is on the project's Live view (the Studio's plan column has none),
 * `admin_only` when the film is recoverable but the reader is not an owner or admin of its open workspace, `settling` when it is
 * paused but its newest segment has not settled yet (no panel until it has), null otherwise (not paused, or not known). Pointing a
 * person at a panel they cannot see, or saying "contact support" for a run that will be recoverable in a moment, is a remedy with
 * no way to act on it (rule 6; Pixel on #1284).
 */
export type RecoveryOffer = "offered" | "offered_elsewhere" | "admin_only" | "settling" | null;

/**
 * The offer for a film, from its status, its newest segment and whether the route named this reader as the open workspace's owner or
 * admin (`viewer`). `panelHere`: this page mounts FilmRecovery (LiveView) or not (PlanColumn). One rule for both, so the lane, the
 * details and the panel never disagree.
 */
export function recoveryOfferFor(filmStatus: string | null | undefined, newest: { status: string } | null | undefined, viewer: unknown, panelHere: boolean): RecoveryOffer {
  if (filmStatus !== "paused" || !newest) return null;
  if (newest.status !== "settled" && newest.status !== "released") return "settling";
  if (!viewer) return "admin_only";
  return panelHere ? "offered" : "offered_elsewhere";
}

/** The remedy a paused film's offer gives, or null when the page does not know (the caller's own fallback). */
function offerRemedy(recovery: RecoveryOffer, w: AssemblyReasonWords): string | null {
  switch (recovery) {
    case "offered": return w.remedyPanel;
    case "offered_elsewhere": return w.remedyLiveView;
    case "admin_only": return w.remedyAskAdmin;
    case "settling": return w.remedySettling;
    default: return null;
  }
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * The reasons whose cause is on our side (the server, its disk, storage, a worker, a deadline, a render below its quality floor):
 * the person's project is not what to change. docs/studio/NIGHTSHIFT_AI.md, "Film pause reasons and their remedies", is the table
 * this follows. Where recovery is offered on the page, its quote decides instead (film_assembly_retryable, #1008).
 */
const OUR_SIDE = new Set([
  "assembly_failed", "assembly_unavailable", "assembly_not_enabled", "assembly_crashed", "film_unavailable", "film_studio_off",
  "disk_low", "store_failed", "render_failed", "render_timed_out", "render_degraded", "output_mismatch", "sound_mix_failed", "mix_silent",
  "review_copy_missing", "review_copy_too_large", "captions_failed", "captions_unavailable", "asset_unprobed",
  "deadline", "incomplete", "worker_unavailable", "worker_lost", "hold_expired",
]);

/**
 * The remedy for a stop word on a film in `on`. Only a platform owner or admin switches Film Studio back on (0198), and a resume is
 * refused while it is off, so its remedy is support. A draft (nothing charged) is started again with Start. A paused film is
 * continued, or its assembly re-run, by an owner or admin from the recovery panel (0215's routes, #1008): `recovery` says whether this
 * reader has the panel ("offered"), must ask an admin ("admin_only"), or the page did not say (null: the generic pointer). A word a
 * re-run cannot cure (lib/studio/filmReasons.ts, the one list the doc's table is checked against) never points at the panel, whose
 * quote would only refuse it: it says new project, or support.
 */
function remedyFor(reason: string | null, on: StoppedOn, w: AssemblyReasonWords, recovery: RecoveryOffer = null): string {
  if (reason === "film_studio_off") return on === "draft" ? w.remedyOffDraft : w.remedyOurs;
  const ours = reason !== null && OUR_SIDE.has(reason);
  if (on === "draft") return reason === null ? w.remedyDraftUnknown : ours ? w.remedyOursDraft : w.remedyDraft;
  const route = reasonRoute(reason);
  if (route === "new_project") return w.remedyNewProject;
  if (route === "support") return w.remedyOurs;
  // Every other word on a paused film is the recovery's to decide (its quote), so it follows the offer; with none known, the generic
  // pointer to the owners and admins, never "contact support" for a run that may be recoverable (Pixel on #1284).
  return offerRemedy(recovery, w) ?? w.remedyPaused;
}

/** The live view's take-failure words: `errors` (cause and remedy) and `errorCauses` (cause only), keyed by film_takes.error_code. */
export interface TakeFailureWords {
  errors: Record<string, string>;
  errorCauses: Record<string, string>;
  failedGeneric: string;
  failedNoCode: string;
  remedyGeneric: string;
  fmt: (s: string, v: Record<string, string | number>) => string;
  assembly: AssemblyReasonWords;
}

/**
 * A failed step's reason and remedy on a film in `filmStatus`. `errors` carry their own remedy ("Try again", "start again", "pick
 * another voice"), which is true while the project can still be edited and started. A PAUSED project can be neither (start_film and
 * save_film refuse it): it is resumed from the recovery panel by an owner or admin, which makes the failed takes again (Lens on
 * #1284). So there the cause stands alone and the remedy is the panel, an admin, or support for a switch only a platform admin
 * moves. Unknown codes are named as stored, never guessed (rule 5).
 */
export function takeFailureText(code: string | null, filmStatus: string | null | undefined, w: TakeFailureWords, recovery: RecoveryOffer = null): { reason: string; remedy: string | null } {
  const unknown = code ? w.fmt(w.failedGeneric, { code }) : w.failedNoCode;
  if (filmStatus === "paused") {
    const cause = code !== null && has(w.errorCauses, code) ? w.errorCauses[code] : unknown;
    const a = w.assembly;
    const remedy = code === "film_studio_off" ? a.remedyOurs : offerRemedy(recovery, a) ?? a.remedyPaused;
    return { reason: cause, remedy };
  }
  if (code !== null && has(w.errors, code)) return { reason: w.errors[code], remedy: null };
  return { reason: unknown, remedy: w.remedyGeneric };
}

/**
 * Why an assembly failed, in words, with what to do. The stored reason (films.pause_reason) is a code and is never shown: a word the
 * contract names (docs/studio/NIGHTSHIFT_AI.md, "Film pause reasons and their remedies") gets its sentence, any other the generic
 * line. A failed assembly leaves the film paused (its takes were charged). The remedy is text only (rule 3).
 */
export function assemblyReasonText(reason: string | null, w: AssemblyReasonWords, recovery: RecoveryOffer = null): { text: string; remedy: string } {
  const known = sentenceOf(reason, w);
  return { text: known ?? w.generic, remedy: remedyFor(known !== null ? reason : null, "paused", w, recovery) };
}

/**
 * A word's sentence: its own, or for a film_timeline refusal without one, the family's (the cut could not be built from what was
 * made; the worker's detail names the scene). Null for a word this build does not know, which is never echoed (rule 5).
 */
function sentenceOf(reason: string | null, w: AssemblyReasonWords): string | null {
  if (reason === null) return null;
  if (has(w.reasons, reason)) return w.reasons[reason];
  return isTimelineRefusal(reason) ? w.timelineRefusal : null;
}

/**
 * Why a run stopped before (or without) a failed assembly: films.pause_reason on a paused film, or on a draft a run sent back at 0
 * (Probe, S4: such a film showed only "Not reached" steps and no reason). Unknown or unrecorded reads as such, never a guess (rule 5).
 * `recovery` is LiveView's offer for this reader, as for a failed assembly: a paused film points at the panel, or at an admin.
 */
export function stopReasonText(reason: string | null, on: StoppedOn, w: AssemblyReasonWords, recovery: RecoveryOffer = null): { text: string; remedy: string } {
  const known = sentenceOf(reason, w);
  return { text: known ?? w.stoppedGeneric, remedy: remedyFor(known !== null ? reason : null, on, w, recovery) };
}

export interface MasterWords {
  name: string;
  ready: string;
  assembling: string;
  pending: string;
  skipped: string;
  unknown: string;
  /** "Failed", before the reason. */
  failed: string;
  failedWith: string;
  fmt: (s: string, v: Record<string, string | number>) => string;
  assembly: AssemblyReasonWords;
}

const MASTER_TONE: Record<MasterCell["state"], LaneTone> = { ready: "ok", assembling: "run", pending: "idle", failed: "fail", skipped: "idle", unknown: "warn" };

/** The strip's master slot. Its length is the file's, measured, or nothing: a master has no plan to stand in for it. */
export function masterRow(m: MasterPiece | null, w: MasterWords, thumb: string | null = null): LaneRow | null {
  const cell = masterCell(m);
  if (!m || !cell) return null;
  const ready = cell.state === "ready";
  return {
    id: m.id,
    track: "video",
    name: w.name,
    tag: m.tag,
    status: MASTER_TONE[cell.state],
    statusWords: cell.state === "failed" ? w.fmt(w.failedWith, { state: w.failed, reason: assemblyReasonText(cell.reason, w.assembly).text }) : w[cell.state],
    length: ready && m.lengthBasis === "measured" ? pieceLength(m) : null,
    thumb: ready ? thumb : null,
    made: ready,
  };
}

/** The ids that landed since the previous reading of the same film: the strip's flights. None on a first reading or a switch. */
export function flightIds(prev: LiveLane | null, next: LiveLane): string[] {
  return landedSince(prev, next).map((p) => p.id);
}

/**
 * How much footage has landed, for the transport clock: the landed video pieces' lengths. Null when any landed piece has no
 * length (a sum without it would be a smaller number, not a measurement); `measured` only when every one of them was measured.
 */
export type Basis = "measured" | "requested" | "planned";
const WEAKER: Record<Basis, number> = { measured: 0, requested: 1, planned: 2 };

export function landedSeconds(lane: LiveLane): { seconds: number; basis: Basis } | null {
  let seconds = 0;
  let basis: Basis = "measured";
  for (const p of lane.video) {
    if (p.state !== "landed") continue;
    const len = pieceLength(p);
    if (!len) return null;
    seconds += len.seconds;
    // The sum is only as sure as its least sure part.
    if (WEAKER[len.basis] > WEAKER[basis]) basis = len.basis;
  }
  return { seconds, basis };
}

/**
 * The film's length for the transport: the master's own measured length once it is ready (the film that exists), otherwise the
 * plan's total, said to be the plan; null when neither is known.
 */
export function filmLength(lane: LiveLane): { seconds: number; basis: "measured" | "planned" } | null {
  const m = lane.master;
  if (m && m.state === "landed" && m.assetId && m.lengthBasis === "measured" && m.length !== null && m.length > 0) return { seconds: m.length, basis: "measured" };
  return lane.planned !== null ? { seconds: lane.planned, basis: "planned" } : null;
}

