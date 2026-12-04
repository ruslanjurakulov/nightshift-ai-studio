/**
 * A live film's lane (lib/studio/liveLane.ts) as the rows the timeline strip draws (components/studio-canvas/LaneStrip). Pure and
 * client-safe: the words come in as arguments, so tests/live-lane-rows.test.ts holds every rule without a browser.
 *
 * Rule 5 is the reason for most of this file: a piece is "made" only when its file landed, an unknown state is "unknown" in words
 * (never done), a length keeps its basis all the way to the pill, and the master is "ready" only with a file to download.
 */
import type { LaneLength, LaneRow, LaneTone } from "@/lib/studio/lane";
import type { StoppedOn } from "@/lib/studio/liveGraph";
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
  /** Paused (something was charged): nothing in the Studio continues or assembles it yet, so the way that works is a new project. */
  remedyPaused: string;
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
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * The reasons whose cause is on our side (the server, its disk, storage, a worker, a deadline, a render below its quality floor):
 * the person's project is not what to change. docs/studio/NIGHTSHIFT_AI.md, "Film pause reasons and their remedies", is the table
 * this follows; a word missing here reads as a cause in the project, which never claims a fix we would have to make.
 */
const OUR_SIDE = new Set([
  "assembly_failed", "assembly_unavailable", "assembly_not_enabled", "assembly_crashed", "film_unavailable", "film_studio_off",
  "disk_low", "store_failed", "render_failed", "render_timed_out", "render_degraded", "output_mismatch", "sound_mix_failed", "mix_silent",
  "review_copy_missing", "review_copy_too_large", "captions_failed", "captions_unavailable", "asset_unprobed",
  "deadline", "incomplete", "worker_unavailable", "worker_lost", "hold_expired",
]);

/**
 * The remedy for a stop word on a film in `on`. Only a platform owner or admin switches Film Studio back on (0198), so its remedy is
 * support on every status. Otherwise a paused film cannot be started, resumed or re-assembled from the Studio yet (0215's resume and
 * re-run have no route), so "start again" is offered only on a draft, where Start works.
 */
function remedyFor(reason: string | null, on: StoppedOn, w: AssemblyReasonWords): string {
  if (reason === "film_studio_off") return on === "draft" ? w.remedyOffDraft : w.remedyOurs;
  const ours = reason !== null && OUR_SIDE.has(reason);
  if (on === "draft") return reason === null ? w.remedyDraftUnknown : ours ? w.remedyOursDraft : w.remedyDraft;
  return ours ? w.remedyOurs : w.remedyPaused;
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

/** Take error codes whose cause is on our side: on a paused project the remedy is support, not a new project. */
const TAKE_OURS = new Set(["auth", "worker_lost", "film_studio_off", "assembly_unavailable", "assembly_failed"]);

/**
 * A failed step's reason and remedy on a film in `filmStatus`. `errors` carry their own remedy ("Try again", "start again", "pick
 * another voice"), which is true while the project can still be edited and started. A PAUSED project can be neither (start_film and
 * save_film refuse it, and resume has no route yet), so there the cause stands alone and the remedy is what works today: a new
 * project, or support for a cause on our side (Lens on #1284). Unknown codes are named as stored, never guessed (rule 5).
 */
export function takeFailureText(code: string | null, filmStatus: string | null | undefined, w: TakeFailureWords): { reason: string; remedy: string | null } {
  const unknown = code ? w.fmt(w.failedGeneric, { code }) : w.failedNoCode;
  if (filmStatus === "paused") {
    const cause = code !== null && has(w.errorCauses, code) ? w.errorCauses[code] : unknown;
    return { reason: cause, remedy: code !== null && TAKE_OURS.has(code) ? w.assembly.remedyOurs : w.assembly.remedyPaused };
  }
  if (code !== null && has(w.errors, code)) return { reason: w.errors[code], remedy: null };
  return { reason: unknown, remedy: w.remedyGeneric };
}

/**
 * Why an assembly failed, in words, with what to do. The stored reason (films.pause_reason) is a code and is never shown: a word the
 * contract names (docs/studio/NIGHTSHIFT_AI.md, "Film pause reasons and their remedies") gets its sentence, any other the generic
 * line. A failed assembly leaves the film paused (its takes were charged). The remedy is text only (rule 3).
 */
export function assemblyReasonText(reason: string | null, w: AssemblyReasonWords): { text: string; remedy: string } {
  const known = reason !== null && has(w.reasons, reason) ? w.reasons[reason] : null;
  return { text: known ?? w.generic, remedy: remedyFor(known !== null ? reason : null, "paused", w) };
}

/**
 * Why a run stopped before (or without) a failed assembly: films.pause_reason on a paused film, or on a draft a run sent back at 0
 * (Probe, S4: such a film showed only "Not reached" steps and no reason). Unknown or unrecorded reads as such, never a guess (rule 5).
 */
export function stopReasonText(reason: string | null, on: StoppedOn, w: AssemblyReasonWords): { text: string; remedy: string } {
  const known = reason !== null && has(w.reasons, reason) ? w.reasons[reason] : null;
  return { text: known ?? w.stoppedGeneric, remedy: remedyFor(known !== null ? reason : null, on, w) };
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

