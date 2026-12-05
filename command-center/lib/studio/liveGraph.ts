/**
 * The Studio's live view of one plan as a graph of steps (item 5): a short film (0166/0171) or a long channel video (the bot's Run
 * now pipeline). Pure: the reading in, the nodes and their lamps out. Every status comes from a row the database (or the pipeline's
 * own event log) wrote; a step with no row says so. A missing reading is "unknown", never "done" (CLAUDE.md rule 5), and nothing
 * here ever starts, retries or prices anything (rule 3): the view only reads.
 */
import { parseFilmId } from "@/lib/films";
import { chosenClip, chosenKeyframe, chosenShots, coerceTimelineFilm, narrationTake, type TakeMedia, type TimelineFilm } from "@/lib/studio/timeline";
import { coerceMasterSound, type MasterSound } from "@/lib/studio/masterSound";

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const oneOf = <T extends string>(v: unknown, xs: readonly T[]): T | null => (typeof v === "string" && (xs as readonly string[]).includes(v) ? (v as T) : null);

/**
 * - waiting: in the plan, not started yet (a planned or queued row, or no row while the project has not reached it)
 * - working: a row says it is running now
 * - done / failed / skipped: a row says so
 * - retried: its first attempt failed and the retry (attempt + 1) is queued but has not begun
 * - stopped: it was running when the whole run ended without finishing it
 * - unknown: what it is cannot be read (a missing table, an unreadable answer, a run whose events are not here)
 * - none: not part of this plan (no music chosen, no voice asked for)
 * - draft: planned in the conversation, before Create: nothing runs, no lamp (the brief, not the database)
 */
export type LiveStatus = "draft" | "waiting" | "retried" | "working" | "done" | "failed" | "skipped" | "stopped" | "unknown" | "none";

export type FilmNodeKind = "idea" | "script" | "keyframe" | "clip" | "voice" | "music" | "assembly" | "final" | "character" | "location" | "prop";
export type RunNodeKind = "topic" | "research" | "script" | "voice" | "visuals" | "render" | "gate" | "upload";
export type LiveNodeKind = FilmNodeKind | RunNodeKind;

/** Credits a step held and was charged, as stored: null is "not recorded", never 0. */
export interface LiveCredits {
  held: number | null;
  charged: number | null;
}

export interface LiveNode {
  id: string;
  kind: LiveNodeKind;
  status: LiveStatus;
  /** 1-based scene number for keyframe and clip nodes. */
  scene?: number;
  /** Saved film scene, stable when the storyboard is reordered. Brief-only scenes have no id yet. */
  sceneId?: string;
  sceneTitle?: string;
  /** The file this step made (a picture, a clip, the narration, the final video). */
  assetId?: string | null;
  /** Words this step stands for (the idea, a scene's narration). */
  text?: string | null;
  credits?: LiveCredits | null;
  /** The stored error word (film_takes.error_code, an assembly or run error), mapped to a reason by the UI. */
  error?: string | null;
  /** assembly: the run stopped before (or without) an assembly failure; `error` then holds films.pause_reason (null: not recorded). */
  stoppedOn?: StoppedOn;
  /** upload: the privacy the uploader recorded (video.published metadata), or null when it was not recorded. */
  privacy?: string | null;
  /** final: what the finished file records about its sound (lib/studio/masterSound.ts); unknown when not recorded. */
  sound?: MasterSound;
  /** final: this very file names its own captions file (S4 G3), so its subtitles can be offered; absent otherwise or unknown. */
  captions?: true;
  /** Draft nodes: the price the backend already gave for this step, or null (no number is guessed). */
  price?: number | null;
  /** Draft reference nodes: the generated reference picture, once there is one. */
  /** When the step's last event was recorded (runs only). */
  at?: string | null;
  /** A scene's characters, place and props, by the names the brief gave them, from the scene's own ids (never its position). */
  cast?: string[];
  /** A scene's length in seconds, as the brief planned it; absent when it gave none. */
  seconds?: number | null;
  /** Column and row on the board. */
  col: number;
  row: number;
}

export interface LiveEdge {
  from: string;
  to: string;
}

export interface LiveGraph {
  nodes: LiveNode[];
  edges: LiveEdge[];
  /** What happened, in order: the plan's own event log (film_events, or the run's system_events). Undefined = not read. */
  activity?: Activity | null;
  /** A run's own failure code (render_jobs.error's code), shown for the whole run: many failures belong to no stage (Lens M4). */
  runError?: string | null;
  /** Every step is done, failed, skipped, stopped or not in the plan: polling can stop. */
  settled: boolean;
  /** A film's films.status, so a failed step's remedy is one that works on it (a paused film cannot be tried again). */
  filmStatus?: string;
  /** A channel run's live facts next to its (possibly lagging) stages: undefined = not asked, null = asked and not known. */
  workflow?: WorkflowStatus | null;
  hold?: HoldStatus | null;
  /** The video this run made (lib/server/run-video.ts): its page holds "Publish to platforms". null = none readable yet. */
  video?: RunVideoRef | null;
}

export type RunVideoRef = { id: string; state: "held" | "uploaded" };

/** GitHub's status of a dispatched Run now's job (lib/server/github-runs.ts), as the route answers it. */
export type WorkflowStatus =
  | { state: "not_seen" | "queued" | "in_progress" }
  | { state: "completed"; conclusion: "success" | "failure" | "cancelled" | "timed_out" | "skipped" | "other" };
/** The run's credit hold (lib/server/run-hold.ts). */
export type HoldStatus = { state: "open" | "captured" | "released"; amount: number | null; captured: number | null };

const TERMINAL: ReadonlySet<LiveStatus> = new Set(["done", "failed", "skipped", "stopped", "none"]);

/* ------------------------------------------------------------------ films ----------------------------------------------------- */

/** One funding segment's assembly as film_segments (0171) stores it. */
export interface LiveSegment {
  id: string;
  status: string;
  assemblyStatus: string | null;
  assemblyAssetId: string | null;
  confirmedCredits: number | null;
  chargedCredits: number | null;
  assemblyConfirmedCredits: number | null;
  assemblyChargedCredits: number | null;
  createdAt: string | null;
  /** 0246: the running assembly's measured percent (0..100); null = not known (not reported, or 0246 not applied). */
  assemblyProgress?: number | null;
  assemblyProgressAt?: string | null;
}

/** 0246: what a running take's vendor last said, as film_takes stores it. Every field null = not known, never 0. */
export interface TakeProgress {
  /** The vendor's own percent (0..100), or null. */
  progress: number | null;
  /** The vendor's own status word (queued, running, ...), or null. */
  vendorState: string | null;
  /** When either was written. */
  at: string | null;
}

/**
 * 0248: how long a completed take of a model usually takes (Atlas's rule, #985). `basis`:
 * - "yours": this workspace's own median over its last (up to 20) takes, with n >= 3;
 * - "nightshift": the operator workspace's own median (3 takes at least), never another customer's; no n is given, by design;
 * - null: neither, and no duration: show elapsed time only.
 * Seconds are whole.
 */
export type TypicalSeconds =
  | { model: string; capability: string; basis: "yours"; medianS: number; n: number }
  | { model: string; capability: string; basis: "nightshift"; medianS: number }
  | { model: string; capability: string; basis: null };

/** Per take id, the money columns 0171 added to film_takes. */
export type TakeMoney = ReadonlyMap<string, LiveCredits>;

/** Per take id, its stored error word. */
export type TakeErrors = ReadonlyMap<string, string>;

/** Per take id, film_takes.charge_basis (0171), when the route could read it. */
export type TakeBases = ReadonlyMap<string, string>;

export interface FilmReading {
  film: TimelineFilm;
  /** The authenticated reader, used to scope this tab’s pending recovery confirmation. */
  viewerId?: string | null;
  /** Null: film_segments could not be read (0171 not applied, or the read failed), so the assembly is unknown. */
  segments: LiveSegment[] | null;
  money: TakeMoney;
  errors: TakeErrors;
  /** film_takes.charge_basis per take; absent when the column could not be read (then a superseded sibling is read as 0171's retry). */
  bases?: TakeBases | null;
  /** films.pause_reason: where the worker records why a segment's assembly failed (S6's contract). */
  pauseReason?: string | null;
  /** The newest master's sound record (the live route's `master`), for the final node. Undefined or null: unknown. */
  master?: { assetId: string; sound: MasterSound; captions?: true } | null;
  /** film_json's events (0166 film_events, the newest 50) as raw rows: filmGraph numbers their scenes. */
  rawEvents?: { rows: Record<string, unknown>[]; total: number | null } | null;
  /** 0246 per take id; null when the columns could not be read (not known, never "no progress"). */
  progress?: ReadonlyMap<string, TakeProgress> | null;
  /** 0248's medians; null when they could not be read. */
  typical?: TypicalSeconds[] | null;
}

const VENDOR_WORD = /^[a-z][a-z0-9_]{0,31}$/;
/** A percent the view may show: a number in [0, 100]; anything else is not known (null), never clamped. */
function percent(v: unknown): number | null {
  const n = num(v);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}

function coerceTypical(raw: unknown): TypicalSeconds[] | null {
  if (!Array.isArray(raw)) return null;
  const out: TypicalSeconds[] = [];
  for (const x of raw) {
    const o = rec(x);
    const model = o && str(o.model);
    const capability = o && str(o.capability);
    if (!o || !model || !capability) continue;
    const medianS = num(o.median_s);
    const seconds = medianS !== null && medianS > 0 && Number.isInteger(medianS) ? medianS : null;
    if (o.basis === "yours") {
      const n = num(o.n);
      // "yours" needs its own n of 3 or more behind it; anything else is not shown as a figure.
      if (seconds !== null && n !== null && Number.isInteger(n) && n >= 3) out.push({ model, capability, basis: "yours", medianS: seconds, n });
      else out.push({ model, capability, basis: null });
    } else if (o.basis === "nightshift" && seconds !== null) {
      out.push({ model, capability, basis: "nightshift", medianS: seconds });
    } else {
      out.push({ model, capability, basis: null });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ activity --------------------------------------------------- */

/**
 * One line of the Activity panel: an event word the plan's own log recorded, when, and for which scene. `detail` is never shown as
 * text (film_json sends it, with credits and a basis, and the panel never renders it): only a take's kind is kept, when it is a
 * plain word. An event the view has no sentence for is shown as its code, never re-worded.
 */
export interface ActivityItem {
  id: string;
  at: string;
  word: string;
  scene: number | null;
  /** keyframe | clip | narration | ... (film takes), or null. */
  kind: string | null;
}
export interface Activity {
  /** Oldest first. */
  items: ActivityItem[];
  /** How many events the log holds in all, when it says (film_json's events_total); null = not said. */
  total: number | null;
  /** The reader stopped at its limit, so the newest events of a run may be missing (the run routes' events_cut). */
  cut?: boolean;
}

const KIND_WORD = /^[a-z][a-z_]{0,30}$/;

/**
 * Two film_events lines recorded in the same instant, in the order the database wrote them: `f:<id>` compared as numbers (the id is
 * a bigserial, and as strings f:1000 sorts before f:999), any other key as a string after them. The Activity panel and the live
 * lane's log (lib/studio/liveLane.ts) both sort with this, so they never disagree on the order.
 */
export function compareEventIds(a: string, b: string): number {
  const na = /^f:\d{1,15}$/.test(a) ? Number(a.slice(2)) : null;
  const nb = /^f:\d{1,15}$/.test(b) ? Number(b.slice(2)) : null;
  if (na !== null && nb !== null) return na - nb;
  if (na !== null) return -1;
  if (nb !== null) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function filmActivity(raw: { rows: Record<string, unknown>[]; total: number | null }, sceneNo: Map<string, number>): Activity {
  const items: ActivityItem[] = [];
  for (const e of raw.rows) {
    const id = typeof e.id === "number" || typeof e.id === "string" ? String(e.id) : null;
    const word = str(e.event);
    const at = str(e.created_at);
    if (!id || !word || !at || !Number.isFinite(Date.parse(at))) continue;
    const d = rec(e.detail);
    const kind = d && typeof d.kind === "string" && KIND_WORD.test(d.kind) ? d.kind : null;
    const sceneId = str(e.scene_id);
    items.push({ id: `f:${id}`, at, word, scene: sceneId ? sceneNo.get(sceneId) ?? null : null, kind });
  }
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || compareEventIds(a.id, b.id));
  return { items, total: raw.total };
}

/**
 * A run's events as Activity lines. system_events carry no id, so a line's key is its time, word and agent, with a count only among
 * identical ones: an event that syncs late with an earlier time must not shift every later key (Lens). The run routes answer the
 * whole window each time, so a run's lines are replaced, not gathered.
 */
export function runActivity(events: RunEvent[] | null, cut = false): Activity | null {
  if (events === null) return null;
  const seen = new Map<string, number>();
  const items = [...events]
    .sort((a, b) => a.ts.localeCompare(b.ts))
    .map((e) => {
      const base = `${e.ts}|${e.event}|${e.agent ?? ""}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { id: `r:${base}|${n}`, at: e.ts, word: e.event, scene: null, kind: null };
    });
  return { items, total: null, cut };
}

/**
 * GET /api/films/[id]/live's answer as the graph reads it, or null when the film itself is not a film_json (the caller says so).
 * `segments` or `takes` null in the answer stay "not known": null segments, and no money or error words.
 */
export function coerceFilmLive(raw: unknown): FilmReading | null {
  const r = rec(raw);
  if (!r) return null;
  const film = coerceTimelineFilm(r.film);
  if (!film) return null;
  const segments = Array.isArray(r.segments)
    ? r.segments
        .map(rec)
        .filter((s): s is Record<string, unknown> => !!s && !!str(s.id))
        .map((s) => ({
          id: str(s.id)!,
          status: str(s.status) ?? "unknown",
          assemblyStatus: str(s.assembly_status),
          assemblyAssetId: str(s.assembly_asset_id),
          confirmedCredits: num(s.confirmed_credits),
          chargedCredits: num(s.captured_credits),
          assemblyConfirmedCredits: num(s.assembly_confirmed_credits),
          assemblyChargedCredits: num(s.assembly_charged_credits),
          createdAt: str(s.created_at),
          // Only a running assembly has a percent: a failed one keeps its last figure in the row (0246), which is not "how far".
          assemblyProgress: s.assembly_status === "running" ? percent(s.assembly_progress) : null,
          assemblyProgressAt: s.assembly_status === "running" ? str(s.assembly_progress_at) : null,
        }))
    : null;
  const money = new Map<string, LiveCredits>();
  const errors = new Map<string, string>();
  const bases = new Map<string, string>();
  let basesRead = false;
  const progress = new Map<string, TakeProgress>();
  let progressRead = false;
  for (const t of Array.isArray(r.takes) ? r.takes : []) {
    const o = rec(t);
    const id = o && str(o.id);
    if (!o || !id) continue;
    const err = str(o.error_code);
    if (err) errors.set(id, err);
    if ("confirmed_credits" in o || "charged_credits" in o) money.set(id, { held: num(o.confirmed_credits), charged: num(o.charged_credits) });
    if ("charge_basis" in o) {
      basesRead = true;
      const b = str(o.charge_basis);
      if (b) bases.set(id, b);
    }
    if ("progress" in o || "vendor_state" in o) {
      progressRead = true;
      const word = str(o.vendor_state);
      // Only a running take has a vendor figure: a finished one keeps its last in the row (0246), which is not "how far".
      const running = o.status === "running";
      progress.set(id, running
        ? { progress: percent(o.progress), vendorState: word && VENDOR_WORD.test(word) ? word : null, at: str(o.progress_at) }
        : { progress: null, vendorState: null, at: null });
    }
  }
  const filmRow = rec(rec(r.film)?.film);
  const fj = rec(r.film);
  const rows = fj && Array.isArray(fj.events) ? (fj.events.map(rec).filter(Boolean) as Record<string, unknown>[]) : null;
  const total = fj ? num(fj.events_total) : null;
  return {
    film,
    viewerId: parseFilmId(r.viewer_id),
    segments,
    bases: basesRead ? bases : null,
    money,
    errors,
    pauseReason: filmRow ? str(filmRow.pause_reason) : null,
    master: (() => {
      const m = rec(r.master);
      const assetId = m ? str(m.asset_id) : null;
      if (!m || !assetId) return null;
      // Only a literal true: anything else (absent, "yes", 1) offers no subtitles key.
      return { assetId, sound: coerceMasterSound(m.mix_format, m.sound), ...(m.has_captions === true ? { captions: true as const } : {}) };
    })(),
    rawEvents: rows ? { rows, total } : null,
    progress: progressRead ? progress : null,
    typical: coerceTypical(r.typical),
  };
}

const BEFORE_WORK = new Set(["draft", "planning", "planned", "queued"]);

function takeStatus(status: string): LiveStatus {
  switch (status) {
    case "planned":
    case "queued":
      return "waiting";
    case "running":
      return "working";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    default:
      return "unknown";
  }
}

/**
 * Where a film is, for a step with no row or with a row that has not begun:
 * - before: not started (draft, planning, planned, queued);
 * - flight: running (running, draining, assembling, or paused with a funding segment still open: it resumes);
 * - over: nothing more will run (ready, failed, cancelled, archived, or paused once every segment settled).
 * A paused film whose segments cannot be read is in flight: "over" would be a guess.
 */
export type FilmPhase = "before" | "flight" | "over";
const OPEN_SEGMENT = new Set(["queued", "running", "draining"]);
export function filmPhase(filmStatus: string, segments: readonly { status: string }[] | null): FilmPhase {
  if (BEFORE_WORK.has(filmStatus)) return "before";
  if (filmStatus === "running" || filmStatus === "draining" || filmStatus === "assembling") return "flight";
  if (filmStatus === "paused") return segments === null || segments.some((s) => OPEN_SEGMENT.has(s.status)) ? "flight" : "over";
  return "over";
}

/** Film statuses a stop reason is shown on: `paused` (something was charged) or `draft` (0171 sent a run that charged nothing back). */
export type StoppedOn = "paused" | "draft";

/**
 * Why the film's run stopped, when no failed assembly already says it: films.pause_reason on a paused film, or on a draft that a
 * run went back to (a fresh draft has none). A film paused before its assembly (film_studio_off, deadline, takes_failed) otherwise
 * showed only "Not reached" steps, with no reason and no remedy (Probe, S4; rule 5). `reason` null is "not recorded", never a
 * cause. Null when the run did not stop, or when the assembly failed (that failure carries the reason).
 */
export function filmStop(filmStatus: string, pauseReason: string | null | undefined, assemblyFailed: boolean): { reason: string | null; on: StoppedOn } | null {
  if (assemblyFailed) return null;
  if (filmStatus === "paused") return { reason: pauseReason ?? null, on: "paused" };
  if (filmStatus === "draft" && pauseReason) return { reason: pauseReason, on: "draft" };
  return null;
}

/** One slot's reading (one kind and shot of a scene, or the narration), shared by the canvas (filmGraph) and the lane (liveLane). */
export interface SlotPick {
  /** The take the slot stands for now: the newest non-superseded row, or null. */
  take: TakeMedia | null;
  /** The superseded first attempt, while its retry (attempt + 1) is queued and has not begun: the slot is `retried`. */
  retriedFrom: TakeMedia | null;
  /** Only superseded rows and no sibling: a row this build cannot place (never a state to guess). */
  orphan: TakeMedia | null;
}

/**
 * The rule that picks a slot's take: the newest non-superseded row of that kind and shot, of the scene's current version when it is
 * set (no migration writes current_version yet, so null reads every version). The slot is `retried` while a superseded sibling of
 * the same version with attempt - 1 exists, its basis is 0171's `retried_not_charged` (or unread: 0171's retry is the only
 * superseding today), and the retry is still planned or queued.
 */
export function pickSlot(takes: readonly TakeMedia[], kind: string, shotIndex: number, version: number | null, bases?: TakeBases | null): SlotPick {
  const rows = takes.filter((t) => t.kind === kind && t.shotIndex === shotIndex && (version === null || t.version === version));
  const newestFirst = (a: TakeMedia, b: TakeMedia) => b.version - a.version || b.attempt - a.attempt;
  const take = rows.filter((t) => t.status !== "superseded").sort(newestFirst)[0] ?? null;
  if (!take) return { take: null, retriedFrom: null, orphan: [...rows].sort(newestFirst)[0] ?? null };
  const waiting = take.status === "planned" || take.status === "queued";
  const before = waiting
    ? (rows.find(
        (t) =>
          t.status === "superseded" &&
          t.version === take.version &&
          t.attempt === take.attempt - 1 &&
          (!bases || bases.get(t.id) === "retried_not_charged"),
      ) ?? null)
    : null;
  return { take, retriedFrom: before, orphan: null };
}

/** A slot's status on the board: pickSlot's reading, with a waiting or retried slot of a finished film read as skipped. */
export function slotStatus(pick: SlotPick, phase: FilmPhase, filmStatus: string): LiveStatus {
  if (!pick.take) return pick.orphan ? "unknown" : noRow(filmStatus, phase);
  const st = pick.retriedFrom ? "retried" : takeStatus(pick.take.status);
  // Nothing more will run: a step still waiting (or waiting to retry) will never be made.
  return phase === "over" && (st === "waiting" || st === "retried") ? "skipped" : st;
}

/** A step with no row yet: waiting while the project has not got there or is running; once it is over, stopped, or unknown. */
function noRow(filmStatus: string, phase: FilmPhase): LiveStatus {
  if (phase !== "over") return "waiting";
  if (filmStatus === "cancelled" || filmStatus === "failed" || filmStatus === "paused") return "stopped";
  return "unknown";
}

function sumCredits(list: readonly (LiveCredits | undefined)[]): LiveCredits | null {
  const rows = list.filter((c): c is LiveCredits => !!c);
  if (rows.length === 0) return null;
  const add = (k: keyof LiveCredits) => {
    const vals = rows.map((r) => r[k]).filter((v): v is number => typeof v === "number");
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  return { held: add("held"), charged: add("charged") };
}

/** Several takes as one step (a scene's shots): failed if any failed, working if any runs, done only when every shot is done. */
function combine(statuses: readonly LiveStatus[]): LiveStatus {
  if (statuses.length === 0) return "unknown";
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("working")) return "working";
  if (statuses.includes("retried")) return "retried";
  if (statuses.includes("unknown")) return "unknown";
  if (statuses.every((s) => s === "done")) return "done";
  if (statuses.every((s) => s === "skipped")) return "skipped";
  if (statuses.includes("stopped")) return "stopped";
  return "waiting";
}

function assemblyStatus(s: string | null): LiveStatus {
  switch (s) {
    case "planned":
      return "waiting";
    case "running":
      return "working";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    default:
      return "unknown";
  }
}

/**
 * A scene's card, keyed by the scene's place in the plan (1-based), never by a scene id. The brief's scene ids are the conversation's
 * ("s1", or the model's own words) and the film's are film_scenes uuids: keyed by id, every scene card was a different card after
 * Create, so the board re-mounted and re-animated the whole storyboard at the moment the person pressed it (LIVE_CREATION_PLAN §3.8).
 */
export function sceneNodeId(position: number, kind: "keyframe" | "clip"): string {
  return `scene#${position}:${kind}`;
}

export function filmGraph(r: FilmReading): LiveGraph {
  const { view } = r.film;
  const fs = view.film.status;
  const nodes: LiveNode[] = [];
  const edges: LiveEdge[] = [];
  const scenes = [...view.scenes].sort((a, b) => a.position - b.position);

  const ideaText = view.film.sourceText.trim();
  nodes.push({ id: "idea", kind: "idea", status: ideaText ? "done" : "unknown", text: ideaText || null, col: 0, row: 0 });

  // The script is the scene list: written once there are scenes, being written while the film is planning.
  const script: LiveStatus = scenes.length > 0 ? "done" : fs === "planning" ? "working" : fs === "draft" ? "waiting" : "unknown";
  nodes.push({ id: "script", kind: "script", status: script, text: scenes.map((s) => s.narration).filter(Boolean).join("\n\n") || null, col: 1, row: 0 });
  edges.push({ from: "idea", to: "script" });

  const sceneEnds: string[] = [];
  const phase = filmPhase(fs, r.segments);
  scenes.forEach((scene, i) => {
    const takes = r.film.sceneTakes.get(scene.id) ?? [];
    const version = scene.currentVersion;
    const kfPick = pickSlot(takes, "keyframe", 0, version, r.bases);
    const kf = kfPick.take;
    // Only a `keyframe` scene generates its first picture. `asset` starts from the person's own file (there, or gone from the
    // library); `previous` starts from the scene before's last frame, so no step runs for it.
    const kfStatus: LiveStatus =
      scene.firstFrame === "keyframe"
        ? slotStatus(kfPick, phase, fs)
        : scene.firstFrame === "asset"
          ? scene.firstFrameMissing
            ? "failed"
            : scene.firstFrameAssetId
              ? "done"
              : "unknown"
          : "none";
    const kfDone = scene.firstFrame === "asset" ? null : chosenKeyframe(scene, takes);
    const kfId = sceneNodeId(i + 1, "keyframe");
    nodes.push({
      id: kfId,
      kind: "keyframe",
      status: kfStatus,
      scene: i + 1,
      sceneId: scene.id,
      sceneTitle: scene.title,
      assetId: scene.firstFrame === "asset" ? (scene.firstFrameMissing ? null : scene.firstFrameAssetId) : (kfDone?.resultAssetId ?? kf?.resultAssetId ?? null),
      text: scene.visualPrompt || null,
      credits: kf && scene.firstFrame === "keyframe" ? (r.money.get(kf.id) ?? null) : null,
      error: scene.firstFrame === "asset" && scene.firstFrameMissing ? "first_frame_missing" : kf ? (r.errors.get(kf.id) ?? null) : null,
      col: 2,
      row: i,
    });
    edges.push({ from: "script", to: kfId });

    const picks = Array.from({ length: Math.max(1, scene.shotCount) }, (_, k) => pickSlot(takes, k === 0 ? "clip" : "extend", k + 1, version, r.bases));
    const shots: TakeMedia[] = picks.flatMap((p) => (p.take ? [p.take] : []));
    const shotStatuses = picks.map((p) => slotStatus(p, phase, fs));
    const clipStatus = chosenShots(scene, takes) ? "done" : combine(shotStatuses);
    const failedShot = shots.find((s) => s.status === "failed");
    const clipId = sceneNodeId(i + 1, "clip");
    nodes.push({
      id: clipId,
      kind: "clip",
      status: clipStatus,
      scene: i + 1,
      sceneId: scene.id,
      sceneTitle: scene.title,
      // film_scenes.current_version is never written by any migration yet (Lens M2): without it, the newest finished first shot.
      assetId: chosenClip(scene, takes)?.resultAssetId ?? shots.find((t) => t.shotIndex === 1 && t.status === "completed")?.resultAssetId ?? null,
      text: scene.narration || null,
      credits: sumCredits(shots.map((s) => r.money.get(s.id))),
      error: failedShot ? (r.errors.get(failedShot.id) ?? null) : null,
      col: 3,
      row: i,
    });
    edges.push({ from: kfId, to: clipId });
    sceneEnds.push(clipId);
  });

  const rows = Math.max(1, scenes.length);
  const mid = Math.floor((rows - 1) / 2);

  // Narration is one film-level take; a film with no voice take at all, once work has started, did not ask for one.
  const voicePick = pickSlot(r.film.filmTakes, "narration", 0, null, r.bases);
  const voiceRow = voicePick.take;
  const voiceStatus: LiveStatus =
    voiceRow || voicePick.orphan ? slotStatus(voicePick, phase, fs) : BEFORE_WORK.has(fs) ? "waiting" : fs === "running" ? "waiting" : "none";
  nodes.push({
    id: "voice",
    kind: "voice",
    status: voiceStatus,
    assetId: narrationTake(r.film)?.resultAssetId ?? null,
    credits: voiceRow ? (r.money.get(voiceRow.id) ?? null) : null,
    error: voiceRow ? (r.errors.get(voiceRow.id) ?? null) : null,
    col: 4,
    // Voice and music get their own lanes above and below the scenes: on a scene row, the clips' wires into the assembly read as
    // running through them (Pixel M4).
    row: -1,
  });
  edges.push({ from: "script", to: "voice" });

  // Music is a library file the person chose, not a step that runs: there, gone from the library, or not chosen.
  const music: LiveStatus = r.film.musicMissing ? "failed" : r.film.musicAssetId ? "done" : "none";
  nodes.push({ id: "music", kind: "music", status: music, assetId: r.film.musicMissing ? null : r.film.musicAssetId, error: r.film.musicMissing ? "music_missing" : null, col: 4, row: rows });

  const seg = r.segments === null ? null : ([...r.segments].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0] ?? null);
  const asm: LiveStatus = r.segments === null ? "unknown" : seg ? assemblyStatus(seg.assemblyStatus) : noRow(fs, phase);
  const stop = filmStop(fs, r.pauseReason, asm === "failed");
  nodes.push({
    id: "assembly",
    kind: "assembly",
    status: asm,
    credits: seg ? { held: seg.assemblyConfirmedCredits, charged: seg.assemblyChargedCredits } : null,
    error: asm === "failed" ? (r.pauseReason ?? "assembly_failed") : (stop?.reason ?? null),
    ...(stop ? { stoppedOn: stop.on } : {}),
    col: 5,
    row: mid,
  });
  for (const end of sceneEnds) edges.push({ from: end, to: "assembly" });
  edges.push({ from: "voice", to: "assembly" });
  if (music !== "none") edges.push({ from: "music", to: "assembly" });

  // The final video is the assembly's file: there only when the segment recorded one.
  const finalAsset = seg?.assemblyAssetId ?? null;
  const final: LiveStatus = r.segments === null ? "unknown" : finalAsset ? "done" : asm === "failed" || asm === "stopped" ? "stopped" : asm === "done" ? "unknown" : "waiting";
  // The route answers null for `master` when the read failed: a file is there and what it records could not be read (Pixel M2).
  const sound: MasterSound | undefined = finalAsset
    ? r.master && r.master.assetId === finalAsset
      ? r.master.sound
      : { state: "unknown", cause: "read_failed" }
    : undefined;
  // Subtitles only for this very file: the flag of an older master must not put a key on a newer one.
  const captions = finalAsset && r.master?.assetId === finalAsset && r.master.captions === true;
  nodes.push({
    id: "final", kind: "final", status: final, assetId: finalAsset, ...(sound ? { sound } : {}), ...(captions ? { captions: true as const } : {}),
    col: 6, row: mid,
  });
  edges.push({ from: "assembly", to: "final" });

  const settled = ["ready", "failed", "cancelled", "archived"].includes(fs) && nodes.every((n) => TERMINAL.has(n.status) || n.status === "unknown");
  const sceneNo = new Map(scenes.map((s, i) => [s.id, i + 1]));
  return { nodes, edges, settled, filmStatus: fs, activity: r.rawEvents ? filmActivity(r.rawEvents, sceneNo) : r.rawEvents === null ? null : undefined };
}

/* ------------------------------------------------------------------ runs ------------------------------------------------------ */

export interface RunEvent {
  ts: string;
  event: string;
  status: string | null;
  agent: string | null;
  /** Only the keys the view needs (privacy, url), never the whole metadata. */
  privacy?: string | null;
}

export interface RunJob {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

export interface RunReading {
  /** Null: the run's row could not be read (another backend, or not this person's channel): the stages are unknown. */
  job: RunJob | null;
  /**
   * The Actions backend has no row: the run is the channel's events since the moment it was dispatched (`since`), read at `now`.
   * Set instead of `job`; it ends at its upload, at a failed stage, or once the workflow's own time limit has passed with neither.
   */
  window?: { since: string; now: string } | null;
  /** Null: the events could not be read, so no stage is claimed either way. */
  events: RunEvent[] | null;
  workflow?: WorkflowStatus | null;
  hold?: HoldStatus | null;
  video?: RunVideoRef | null;
  /** The route stopped at its event limit (newest events may be missing). */
  eventsCut?: boolean;
}

function coerceVideo(v: unknown): RunVideoRef | null {
  const r = rec(v);
  const id = r ? str(r.id) : null;
  const state = r ? oneOf(r.state, ["held", "uploaded"] as const) : null;
  return id && id.length <= 128 && state ? { id, state } : null;
}

function coerceWorkflow(v: unknown): WorkflowStatus | null {
  const w = rec(v);
  if (!w) return null;
  if (w.state === "not_seen" || w.state === "queued" || w.state === "in_progress") return { state: w.state };
  if (w.state !== "completed") return null;
  const c = oneOf(w.conclusion, ["success", "failure", "cancelled", "timed_out", "skipped", "other"] as const);
  return { state: "completed", conclusion: c ?? "other" };
}

function coerceHold(v: unknown): HoldStatus | null {
  const h = rec(v);
  const state = h ? oneOf(h.state, ["open", "captured", "released"] as const) : null;
  return h && state ? { state, amount: num(h.amount), captured: num(h.captured) } : null;
}

/** GET /api/agent/runs/[id]'s answer as runGraph reads it. A missing or malformed job is null: every stage then reads unknown. */
export function coerceRunLive(raw: unknown): RunReading {
  const r = rec(raw);
  const j = r ? rec(r.job) : null;
  const w = r ? rec(r.window) : null;
  const window = w && str(w.since) && str(w.now) ? { since: str(w.since)!, now: str(w.now)! } : null;
  const job: RunJob | null = j && str(j.status) ? { status: str(j.status)!, startedAt: str(j.startedAt), finishedAt: str(j.finishedAt), error: str(j.error) } : null;
  const events = r && Array.isArray(r.events)
    ? r.events
        .map(rec)
        .filter((e): e is Record<string, unknown> => !!e && !!str(e.ts) && !!str(e.event))
        .map((e) => ({ ts: str(e.ts)!, event: str(e.event)!, status: str(e.status), agent: str(e.agent), privacy: str(e.privacy) }))
    : null;
  // Absent from the answer: not asked (an older route); present and unreadable: asked and not known.
  const workflow = r && "workflow" in r ? coerceWorkflow(r.workflow) : undefined;
  const hold = r && "hold" in r ? coerceHold(r.hold) : undefined;
  const video = r && "video" in r ? coerceVideo(r.video) : undefined;
  return { job, events, window, workflow, hold, video, ...(r?.events_cut === true ? { eventsCut: true } : {}) };
}

/** daily_video.yml's video job stops at 60 minutes; a dispatch can wait for a runner before that. Past this, a run with no last event ended. */
export const RUN_WINDOW_LIMIT_MS = 90 * 60 * 1000;

/** Which events speak for which stage, in pipeline order (main.py and modules/event_log.py name them). */
const RUN_STAGES: { kind: RunNodeKind; start: string[]; done: string[]; failAgents: string[]; failEvents: string[] }[] = [
  { kind: "topic", start: [], done: ["topic.selected"], failAgents: ["topic_manager"], failEvents: ["topic.rejected"] },
  { kind: "research", start: ["research.started"], done: ["research.completed"], failAgents: ["research_engine"], failEvents: [] },
  { kind: "script", start: ["script.started"], done: ["script.completed"], failAgents: ["script_engine", "storyboard"], failEvents: [] },
  { kind: "voice", start: ["voice.started"], done: ["voice.completed"], failAgents: ["voice_gate", "audio_mixer"], failEvents: [] },
  { kind: "visuals", start: ["media.started"], done: ["media.completed"], failAgents: ["media_fetcher", "image_providers", "minimax_broll", "media_preflight"], failEvents: [] },
  { kind: "render", start: ["render.started"], done: ["render.completed"], failAgents: ["compositor"], failEvents: ["render.failed"] },
  // The publish gate's verdict on the finished cut (main.py emits it after the render). It is the gate's, not only the fact-check's:
  // the view names it "Publish gate" and never claims a fact-check ran from it (Lens H1).
  { kind: "gate", start: [], done: ["publish.allowed"], failAgents: [], failEvents: ["publish.blocked"] },
  { kind: "upload", start: ["upload.started"], done: ["upload.completed", "video.published"], failAgents: ["youtube_uploader"], failEvents: ["upload.failed"] },
];

const JOB_TERMINAL = new Set(["completed", "failed", "cancelled", "canceled", "succeeded"]);

export function runGraph(r: RunReading): LiveGraph {
  const events = [...(r.events ?? [])].sort((a, b) => a.ts.localeCompare(b.ts));
  const win = !r.job && r.window ? r.window : null;
  const readable = (r.job !== null || win !== null) && r.events !== null;
  const stageFailed = events.some((e) => RUN_STAGES.some((st) => st.failEvents.includes(e.event) || (e.event === "agent.failed" && !!e.agent && st.failAgents.includes(e.agent))));
  const uploaded = events.some((e) => e.event === "video.published" || e.event === "upload.completed" || e.event === "publish.held");
  const timedOut = win ? Date.parse(win.now) - Date.parse(win.since) > RUN_WINDOW_LIMIT_MS : false;
  // GitHub saying the channel's job finished does NOT end the run here: its events can still be on their way (Lens). It only stops
  // the view from claiming a stage is waiting or working: such a stage is not known. The view keeps reading until an event ends
  // the run or the time limit passes.
  const wfDone = !!win && r.workflow?.state === "completed";
  const ended = r.job ? JOB_TERMINAL.has(r.job.status) : win ? stageFailed || uploaded || timedOut : false;
  const jobStatus = r.job ? r.job.status : win ? (stageFailed || timedOut ? (uploaded && !stageFailed ? "completed" : "failed") : uploaded ? "completed" : "running") : null;
  let reachedLater = false;
  const statuses: { kind: RunNodeKind; status: LiveStatus; at: string | null; privacy: string | null }[] = [];
  for (let i = RUN_STAGES.length - 1; i >= 0; i--) {
    const st = RUN_STAGES[i];
    const mine = events.filter(
      (e) => st.start.includes(e.event) || st.done.includes(e.event) || st.failEvents.includes(e.event) || (e.event === "agent.failed" && !!e.agent && st.failAgents.includes(e.agent)),
    );
    const last = mine[mine.length - 1];
    let status: LiveStatus;
    if (!readable || !jobStatus) status = "unknown";
    // Ended with no event at all: the events have not reached us (the pipeline's mirror runs later), so nothing is claimed (Lens B1).
    else if (ended && events.length === 0) status = "unknown";
    // A run that timed out with no last event did not tell us what happened after: the steps it never reached are not known.
    else if (!last) status = reachedLater || (wfDone && !ended) ? "unknown" : ended ? (jobStatus === "completed" || jobStatus === "succeeded" || (timedOut && !stageFailed) ? "unknown" : "skipped") : "waiting";
    else if (st.failEvents.includes(last.event) || last.event === "agent.failed") status = "failed";
    else if (st.done.includes(last.event)) status = "done";
    // A later stage has begun, so this one is past its start, but its end event may not be here yet: the events that prove a slot
    // was worked (render.completed, upload.completed, ...) reach Supabase only with the mirror, never live (modules/event_log.py).
    // Not known, never "working" or a guessed "done".
    else status = ended ? "stopped" : wfDone || reachedLater ? "unknown" : "working";
    if (last) reachedLater = true;
    const published = mine.filter((e) => e.event === "video.published").pop();
    statuses.unshift({ kind: st.kind, status, at: last?.ts ?? null, privacy: published?.privacy ?? null });
  }
  // A stage nobody reached before a failure did not run: "skipped" above reads as "not reached" in the UI.
  const nodes: LiveNode[] = statuses.map((s, i) => ({
    id: s.kind,
    kind: s.kind,
    status: s.status,
    at: s.at,
    privacy: s.kind === "upload" ? s.privacy : undefined,
    error: s.status === "failed" ? (r.job?.error ?? null) : null,
    col: i,
    row: 0,
  }));
  const edges: LiveEdge[] = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }));
  const runError = r.job && (jobStatus === "failed" || jobStatus === "cancelled") ? (r.job.error ?? null) : null;
  return {
    nodes,
    edges,
    runError,
    settled: ended && nodes.every((n) => TERMINAL.has(n.status) || n.status === "unknown"),
    ...(r.workflow !== undefined ? { workflow: r.workflow } : {}),
    ...(r.hold !== undefined ? { hold: r.hold } : {}),
    ...(r.video !== undefined ? { video: r.video } : {}),
    activity: runActivity(r.events, r.eventsCut === true),
  };
}

/* ------------------------------------------------------------------ the brief (before Create) ---------------------------------- */

/**
 * The plan as Nightshift AI's conversation has it so far: S5's BRIEF v1 (docs/studio/NIGHTSHIFT_AI.md), read from
 * GET /api/brain/session/<id>. Every field may still be missing: the graph draws what the person has answered and nothing more.
 * Only the fields the canvas draws are kept; anything else in the answer is ignored.
 */
export interface BriefRef {
  id: string;
  name: string;
  assetId: string | null;
}
export interface BriefScene {
  id: string;
  n: number;
  title: string | null;
  visualPrompt: string | null;
  characterIds: string[];
  locationId: string | null;
  propIds: string[];
  /** duration_s as the brief planned it, or null. */
  seconds: number | null;
}
export type BriefHandoff =
  | { kind: "film"; filmId: string }
  | { kind: "run"; channelId: string; dispatchedAt: string; creditRef?: string | null }
  | { kind: "run"; channelId: string; jobId: string };
export interface Brief {
  status: "drafting" | "ready" | "created" | null;
  kind: "long" | "short" | null;
  title: string | null;
  idea: string | null;
  logline: string | null;
  chapters: string[];
  characters: BriefRef[];
  locations: BriefRef[];
  props: BriefRef[];
  scenes: BriefScene[];
  voice: "off" | "clip_audio" | "pipeline" | null;
  music: "off" | "library" | null;
  /** brief.price.nodes, only when the server says the brief is priced: a number on a node is the backend's, never the model's. */
  prices: ReadonlyMap<string, number>;
  handoff: BriefHandoff | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []);

/** The handoff as a live target: where Create's result is read from. A malformed handoff is no handoff (the view stays a draft). */
function coerceHandoff(v: unknown): BriefHandoff | null {
  const h = rec(v);
  if (!h) return null;
  if (h.kind === "film") {
    const id = str(h.film_id);
    return id && UUID.test(id) ? { kind: "film", filmId: id } : null;
  }
  if (h.kind !== "run") return null;
  const channel = str(h.channel_id);
  // channels.channel_id is a slug (0001), not a uuid.
  if (!channel || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(channel)) return null;
  const job = typeof h.job_id === "number" ? String(h.job_id) : str(h.job_id);
  if (job && /^[1-9][0-9]{0,14}$/.test(job)) return { kind: "run", channelId: channel, jobId: job };
  const at = str(h.dispatched_at);
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  // The hold /api/agent/run answered (credit_ref): optional, and only in credit_reservations.job_id's own shape (0020).
  const ref = str(h.credit_ref);
  return { kind: "run", channelId: channel, dispatchedAt: at, ...(ref && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/.test(ref) ? { creditRef: ref } : {}) };
}

/** GET /api/brain/session/<id>'s brief, or null when it is not a brief at all (an answer that cannot be drawn is not drawn). */
export function coerceBrief(raw: unknown): Brief | null {
  const b = rec(raw);
  if (!b) return null;
  const refList = (v: unknown, withAsset: boolean): BriefRef[] =>
    (Array.isArray(v) ? v : [])
      .map(rec)
      .filter((r): r is Record<string, unknown> => !!r && !!str(r.id))
      .map((r) => ({ id: str(r.id) as string, name: str(r.name) ?? "", assetId: withAsset && str(r.asset_id) && UUID.test(str(r.asset_id) as string) ? (str(r.asset_id) as string) : null }));
  const scenes: BriefScene[] = (Array.isArray(b.scenes) ? b.scenes : [])
    .map(rec)
    .filter((r): r is Record<string, unknown> => !!r && !!str(r.id))
    .map((r, i) => ({
      id: str(r.id) as string,
      n: num(r.n) ?? i + 1,
      title: str(r.title),
      visualPrompt: str(r.visual_prompt),
      characterIds: strs(r.character_ids),
      locationId: str(r.location_id),
      propIds: strs(r.prop_ids),
      seconds: (() => {
        const v = num(r.duration_s);
        return v !== null && v > 0 ? v : null;
      })(),
    }));
  const price = rec(b.price);
  const prices = new Map<string, number>();
  if (price?.state === "priced")
    for (const [k, v] of Object.entries(rec(price.nodes) ?? {})) {
      const n = num(v);
      if (n !== null && n >= 0) prices.set(k, n);
    }
  const story = rec(b.story);
  return {
    status: oneOf(b.status, ["drafting", "ready", "created"] as const),
    kind: oneOf(b.kind, ["long", "short"] as const),
    title: str(b.title),
    idea: str(b.idea),
    logline: story ? str(story.logline) : null,
    chapters: (Array.isArray(b.chapters) ? b.chapters : []).map(rec).map((c) => (c ? str(c.title) : null)).filter((x): x is string => !!x),
    characters: refList(b.characters, true),
    locations: refList(b.locations, true),
    props: refList(b.props, false),
    scenes,
    voice: oneOf(rec(b.voice)?.mode, ["off", "clip_audio", "pipeline"] as const),
    music: oneOf(rec(b.music)?.mode, ["off", "library"] as const),
    prices,
    handoff: b.status === "created" ? coerceHandoff(b.handoff) : null,
  };
}

/**
 * The brief as a graph of DRAFT steps, in the same places the live graph will use. A long video is drawn as the channel run's own
 * stages (Create hands it to Run now); a short one, or one whose kind is not chosen yet, as a film.
 */
export function briefGraph(b: Brief): LiveGraph {
  const nodes: LiveNode[] = [];
  const edges: LiveEdge[] = [];
  const price = (id: string): number | null => b.prices.get(id) ?? null;
  const outline = [b.logline, ...b.chapters].filter(Boolean).join("\n") || null;

  if (b.kind === "long") {
    // Run now cuts its own scenes and picks its own topic from this brief: the stages are the pipeline's, nothing per scene.
    const kinds: RunNodeKind[] = ["topic", "research", "script", "voice", "visuals", "render", "gate", "upload"];
    kinds.forEach((kind, i) => {
      const text = kind === "topic" ? b.idea ?? b.title : kind === "script" ? outline : null;
      nodes.push({ id: kind, kind, status: "draft", text, price: price(kind), col: i, row: 0 });
      if (i > 0) edges.push({ from: kinds[i - 1], to: kind });
    });
    return { nodes, edges, settled: false };
  }

  nodes.push({ id: "idea", kind: "idea", status: "draft", text: b.idea ?? b.title, col: 0, row: 0 });
  nodes.push({ id: "script", kind: "script", status: "draft", text: outline, col: 1, row: 0 });
  edges.push({ from: "idea", to: "script" });
  const refs: { list: BriefRef[]; kind: "character" | "location" | "prop" }[] = [
    { list: b.characters, kind: "character" },
    { list: b.locations, kind: "location" },
    { list: b.props, kind: "prop" },
  ];
  let refRow = 0;
  // A reference's name by its id: a scene names its cast by id, and the card shows the names.
  const names = new Map<string, string>();
  for (const { list, kind } of refs) {
    for (const r of list) {
      const id = `ref:${r.id}`;
      // An unnamed reference is still in the scene: its chip says "Unnamed" (the UI's word), it is never dropped.
      names.set(r.id, r.name);
      // A reference picture that exists already (uploaded, or from the library) is real; one still to be made is a sketch. No wire
      // from the script: the card sits under it in the same column, so the wire looped backwards (Pixel L2).
      nodes.push({ id, kind, status: r.assetId ? "done" : "draft", sceneTitle: r.name || undefined, assetId: r.assetId, col: 1, row: ++refRow });
    }
  }
  b.scenes.forEach((s, i) => {
    const kf = sceneNodeId(i + 1, "keyframe");
    const clip = sceneNodeId(i + 1, "clip");
    // A character, place or prop made once and reused in every shot that names it is how the scenes stay consistent. It is carried
    // on the scene's own cards by name, from the scene's own ids, not as a wire from each reference to each scene that names it (on
    // the measured plan that was a bundle of 23 crossing wires per character: Pixel H2).
    const cast = [...s.characterIds, ...(s.locationId ? [s.locationId] : []), ...s.propIds].flatMap((r) => (names.has(r) ? [names.get(r) as string] : []));
    const story = { scene: s.n, sceneTitle: s.title ?? undefined, text: s.visualPrompt, cast, seconds: s.seconds };
    nodes.push({ id: kf, kind: "keyframe", status: "draft", ...story, col: 2, row: i });
    // brief.price.nodes is per scene: the scene's number sits on its clip, the step that costs it.
    nodes.push({ id: clip, kind: "clip", status: "draft", ...story, price: price(s.id), col: 3, row: i });
    edges.push({ from: "script", to: kf }, { from: kf, to: clip });
  });
  const rows = Math.max(1, b.scenes.length);
  const mid = Math.floor((rows - 1) / 2);
  // "off" and "clip_audio" are films with no narration take (with clip_audio the video model speaks the lines inside each clip):
  // the live graph draws the voice step "none", so the draft does too (Lens). Not asked yet is still a planned step.
  const voiced = b.voice !== "off" && b.voice !== "clip_audio";
  nodes.push({ id: "voice", kind: "voice", status: voiced ? "draft" : "none", price: price("voice"), col: 4, row: -1 });
  edges.push({ from: "script", to: "voice" });
  const music = b.music === "library";
  nodes.push({ id: "music", kind: "music", status: music ? "draft" : "none", price: price("music"), col: 4, row: rows });
  nodes.push({ id: "assembly", kind: "assembly", status: "draft", price: price("assembly"), col: 5, row: mid });
  b.scenes.forEach((_, i) => edges.push({ from: sceneNodeId(i + 1, "clip"), to: "assembly" }));
  if (voiced) edges.push({ from: "voice", to: "assembly" });
  if (music) edges.push({ from: "music", to: "assembly" });
  nodes.push({ id: "final", kind: "final", status: "draft", col: 6, row: mid });
  edges.push({ from: "assembly", to: "final" });
  return { nodes, edges, settled: false };
}

/** Where the live view reads a handed-off brief: the same URLs the Studio opens after Create (docs/studio/NIGHTSHIFT_AI.md, Handoff). */
export function handoffHref(h: BriefHandoff): string {
  if (h.kind === "film") return `?view=live&film=${encodeURIComponent(h.filmId)}`;
  if ("jobId" in h) return `?view=live&channel=${encodeURIComponent(h.channelId)}&run=${encodeURIComponent(h.jobId)}`;
  const hold = h.creditRef ? `&hold=${encodeURIComponent(h.creditRef)}` : "";
  return `?view=live&channel=${encodeURIComponent(h.channelId)}&since=${encodeURIComponent(h.dispatchedAt)}${hold}`;
}
