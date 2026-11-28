"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Captions as CaptionsIcon, Download, FileUp, Merge, Plus, Scissors, Trash2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { MAX_CUES, formatTime, type EditorAsset, type EditorModel } from "@/lib/editor";
import {
  addCueAfter,
  CAPTION_LANGUAGES,
  CAPTION_PRESETS,
  DEFAULT_PRESET,
  buildSrt,
  buildVtt,
  captionFileName,
  captionParams,
  captionsFromTrack,
  captionsOf,
  coerceCaptionJobs,
  coerceTrack,
  coerceTrackSummary,
  cueWarnings,
  defaultCaptionLanguage,
  mergeWithNext,
  playedClips,
  presetMatching,
  recordingProblem,
  removeCue,
  replaceInCues,
  setCaptionStyle,
  setCaptions,
  splitCue,
  styleFor,
  updateCue,
  type CaptionJob,
  type CaptionLanguage,
  type CaptionPresetId,
  type CaptionTrack,
  type CaptionTrackSummary,
} from "@/lib/captions";
import { IMPORT_MAX_BYTES, addCue, captionsFromImport, parseCaptionFile } from "@/lib/captionCues";
import { isCaptionStyleId } from "@/lib/captionStyleTable";
import { CaptionStylesPicker } from "./CaptionStylesPicker";
import { creativeReceiptModel, creativeReceiptName, creativeReceiptParams, rememberCreativeStart, useCreativeStartReceipt } from "@/lib/creative/start-receipt";
import {
  apiErrorMessage,
  asCreativeError,
  errorAction,
  failureReason,
  newIdempotencyKey,
  isActiveStatus,
  type QuoteState,
} from "@/lib/creative/studio";

const QUOTE_DELAY_MS = 400;
const POLL_MS = 3000;
type CaptionIntent = {
  scope: string;
  receiptName: string | null;
  order: {
    org_id: string;
    capability: "captions";
    model: string;
    params: Record<string, string>;
    idempotency_key: string;
    max_credits: number;
  };
};
/** The cue list shows this many at a time: a half-hour talk has hundreds. */
const CUES_SHOWN = 40;

const fieldClass =
  "pill w-full border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-2 text-base text-[var(--color-fg)] outline-none focus:border-[var(--color-primary)] sm:text-[13px]";
const quietBtn =
  "btn-sky is-quiet pill inline-flex items-center gap-1.5 px-3 py-1.5 text-xs";

/** One transcription model a member may be sold (sellable_models, 0035). */
export interface CaptionModelOption {
  id: string;
  displayName: string;
  /** The spoken languages it was proven and priced for (spec.languages). */
  languages: string[];
}

interface Recording {
  id: string;
  name: string | null;
  durationS: number | null;
  kind: "video" | "audio" | "image";
  /** Some clip of the timeline plays this recording's sound. */
  heard: boolean;
  /** A clip plays it with a speed curve or backwards: words cannot be laid on such a clip. */
  curved: boolean;
}

/** The recordings the timeline uses: videos (heard only when a clip's sound is on) and sounds. */
export function recordingsOf(model: EditorModel, assets: Record<string, EditorAsset>): Recording[] {
  const ids: string[] = [];
  for (const c of model.clips) if (!ids.includes(c.asset_id)) ids.push(c.asset_id);
  for (const s of model.sounds) if (!ids.includes(s.asset_id)) ids.push(s.asset_id);
  const out: Recording[] = [];
  for (const id of ids) {
    const a = assets[id];
    if (a && a.kind === "image") continue;
    out.push({
      id,
      name: a?.name ?? null,
      durationS: a?.durationS ?? null,
      kind: a?.kind ?? "video",
      heard: playedClips(model, id).length > 0,
      curved: model.clips.some((c) => c.asset_id === id && Boolean(c.speed_curve || c.reverse)),
    });
  }
  return out;
}

function CueRow({
  n,
  text,
  start,
  end,
  warning,
  onText,
  onTimes,
  onDelete,
  onMerge,
  onSplit,
  onAddAfter,
}: {
  n: number;
  text: string;
  start: number;
  end: number;
  warning: "empty" | "too_long" | null;
  onText: (v: string) => void;
  onTimes: (s: number, e: number) => void;
  onDelete: () => void;
  /** null = this is the last caption, there is nothing to join it with. */
  onMerge: (() => void) | null;
  onSplit: () => void;
  onAddAfter: () => void;
}) {
  const { t, fmt } = useI18n();
  const tc = t.captions;
  // Typed numbers are committed on blur or Enter: a half-typed "1." must not
  // be clamped into the neighbouring cue while the person is still typing.
  // The words too: one undo step per edited caption, not one per keystroke.
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const [s, setS] = useState(String(start));
  const [e, setE] = useState(String(end));
  useEffect(() => setS(String(start)), [start]);
  useEffect(() => setE(String(end)), [end]);
  const commit = () => {
    const ns = Number(s);
    const ne = Number(e);
    // A cleared field is an unfinished edit, not an explicitly typed zero.
    const complete = s.trim() !== "" && e.trim() !== "";
    if (complete && Number.isFinite(ns) && Number.isFinite(ne)) onTimes(ns, ne);
    else {
      setS(String(start));
      setE(String(end));
    }
  };
  // A row's buttons say which caption they act on (a list of identical "Split" buttons is unusable by ear).
  const where = (template: string) => fmt(template, { n: String(n), time: formatTime(start) });
  const key = (ev: React.KeyboardEvent) => {
    if (ev.key === "Enter") commit();
  };
  return (
    <li className="flex flex-col gap-1.5 border-t border-[var(--color-border)] pt-2 first:border-t-0 first:pt-0">
      <div className="flex items-start gap-2">
        <textarea
          value={draft}
          rows={2}
          maxLength={500}
          aria-label={tc.cueText.replace("{n}", String(n))}
          onChange={(ev) => setDraft(ev.target.value)}
          onBlur={() => {
            if (draft !== text) onText(draft);
          }}
          onKeyDown={(ev) => {
            // Ctrl/Cmd+S here would save the model WITHOUT the words typed so
            // far: commit them first and let the next press save.
            if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
              ev.preventDefault();
              ev.stopPropagation();
              if (draft !== text) onText(draft);
            }
          }}
          className={`${fieldClass} min-w-0 flex-1 resize-y`}
        />
        <button type="button" onClick={onDelete} aria-label={where(tc.deleteCueN)} className={quietBtn}>
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          {tc.cueStart}
          <input
            inputMode="decimal"
            value={s}
            onChange={(ev) => setS(ev.target.value)}
            onBlur={commit}
            onKeyDown={key}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          {tc.cueEnd}
          <input
            inputMode="decimal"
            value={e}
            onChange={(ev) => setE(ev.target.value)}
            onBlur={commit}
            onKeyDown={key}
            className={fieldClass}
          />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onSplit} aria-label={where(tc.splitCueN)} className={quietBtn}>
          <Scissors className="size-3.5" aria-hidden />
          {tc.splitCue}
        </button>
        {onMerge ? (
          <button type="button" onClick={onMerge} aria-label={where(tc.mergeCueN)} className={quietBtn}>
            <Merge className="size-3.5" aria-hidden />
            {tc.mergeCue}
          </button>
        ) : null}
        <button type="button" onClick={onAddAfter} aria-label={where(tc.addCueAfterN)} className={quietBtn}>
          <Plus className="size-3.5" aria-hidden />
          {tc.addCueAfter}
        </button>
      </div>
      {warning === "empty" ? (
        <p role="alert" className="m-0 text-xs text-[var(--color-fail)]">
          {tc.cueEmpty}
        </p>
      ) : null}
    </li>
  );
}

/** A file's text (older browsers have no Blob.text). */
function readText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

function download(name: string, mime: string, body: string): void {
  const url = URL.createObjectURL(new Blob([body], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Auto-captions in the editor (migration 0072).
 *
 *   1. pick a recording of the timeline and the language spoken in it;
 *   2. the database prices the transcript (/api/creative/quote); the price is
 *      on the button and pressing it — and nothing else — makes a job, with
 *      that price as `max_credits` and one idempotency key per press;
 *   3. the finished transcript (words with times) is read back; a transcript
 *      already made is free to use again;
 *   4. cues are made from it IN THE BROWSER (language- and look-aware), laid
 *      on the timeline through the clips' own trims and speeds, and are then
 *      ordinary editor data: edit, restyle, delete — all free, all saved only
 *      when the project is;
 *   5. SRT / WebVTT files download from the same cues.
 *
 * Nothing here publishes, re-renders or spends by itself.
 */
export function CaptionsPanel({
  orgId,
  userId,
  projectId,
  projectTitle,
  model,
  assets,
  models,
  modelsStatus = "ok",
  pictureEnd,
  onChange,
  preselect = null,
}: {
  orgId: string;
  userId?: string;
  projectId?: string;
  projectTitle: string;
  model: EditorModel;
  assets: Record<string, EditorAsset>;
  models: readonly CaptionModelOption[];
  /**
   * Why `models` may be empty: "ok" = the list was read (empty = no transcription
   * is set up and priced here), "not_enabled" = the database has no captions yet,
   * "error" = the list could not be read just now (not the same as "not set up").
   */
  modelsStatus?: "ok" | "not_enabled" | "error";
  pictureEnd: number;
  /** `group`: the changes of one gesture (a slider drag) are one undo step. */
  onChange: (next: EditorModel, group?: string) => void;
  /** "Improve with AI" → Captions on a clip: that clip's recording is the one picked (a new nonce re-picks). */
  preselect?: { id: string; nonce: number } | null;
}) {
  const { t, fmt, locale } = useI18n();
  const tc = t.captions;
  const path = useChannelPath();

  const recordings = useMemo(() => recordingsOf(model, assets), [model, assets]);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const preselectNonce = preselect?.nonce;
  const preselectId = preselect?.id;
  useEffect(() => {
    if (preselectId && recordings.some((r) => r.id === preselectId)) setSourceId(preselectId);
    // only when the request changes, not whenever the timeline does
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselectNonce, preselectId]);
  const picked = recordings.find((r) => r.id === sourceId) ?? recordings.find((r) => recordingProblem(r) === null) ?? recordings[0] ?? null;
  const [language, setLanguage] = useState<CaptionLanguage | "detect">(() => defaultCaptionLanguage(locale));
  const [modelId, setModelId] = useState("");
  const [preset, setPreset] = useState<CaptionPresetId>(
    () => presetMatching(captionsOf(model)?.style, model.width, model.height) ?? DEFAULT_PRESET,
  );
  const [observedQuote, setQuote] = useState<QuoteState>({ status: "idle" });
  const [requote, setRequote] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const pressing = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlyMap<string, CaptionIntent>>(() => new Map());
  const [job, setJob] = useState<CaptionJob | null>(null);
  // Captions being made in this organization for recordings that are not in this project:
  // found here too, so a started job is never a job nobody can see or stop.
  const [others, setOthers] = useState<CaptionJob[]>([]);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [tracks, setTracks] = useState<CaptionTrackSummary[] | null>(null);
  const [tracksError, setTracksError] = useState(false);
  const [track, setTrack] = useState<CaptionTrack | null>(null);
  const [loadingTrack, setLoadingTrack] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // What adding or importing a caption by hand answered (those need no transcription).
  const [cueNotice, setCueNotice] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [shown, setShown] = useState(CUES_SHOWN);
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");

  const chosen = models.find((m) => m.id === modelId) ?? models[0] ?? null;
  // A language the picked model was not proven for is not offered: back to "detect it".
  const spoken: CaptionLanguage | null = language !== "detect" && chosen?.languages.includes(language) ? language : null;
  const problem = picked ? recordingProblem(picked) : "unknown";
  // Caption times use a clip's constant forward speed: not offered on a curve or backwards.
  const curved = Boolean(picked?.curved);
  const canQuote = Boolean(picked && chosen && problem === null && orgId && !curved);
  const paramsKey = picked ? JSON.stringify(captionParams(picked.id, spoken)) : "";
  const intentScope = JSON.stringify([userId, orgId, projectId, "captions", modelId, picked?.id, language]);
  const receiptName = userId && orgId && projectId && canQuote ? creativeReceiptName(intentScope) : null;
  const { receipt, forget } = useCreativeStartReceipt(receiptName);
  const scopeRef = useRef(intentScope);
  scopeRef.current = intentScope;
  const restoredIntent = receipt && receiptName && chosen && picked && receipt.modelHash === creativeReceiptModel(receiptName, chosen.id)
    && receipt.paramsHash === creativeReceiptParams(receiptName, captionParams(picked.id, spoken))
    ? makeIntent(receipt.ceiling, receipt.key)
    : null;
  const retryIntent = unconfirmed.get(intentScope) ?? restoredIntent;
  const unresolvedReceipt = Boolean(receipt && !retryIntent);
  const quote: QuoteState = retryIntent ? { status: "ready", credits: retryIntent.order.max_credits } : observedQuote;

  function makeIntent(ceiling: number, key: string): CaptionIntent | null {
    if (!chosen || !picked) return null;
    return {
      scope: intentScope,
      receiptName,
      order: {
        org_id: orgId,
        capability: "captions",
        model: chosen.id,
        params: captionParams(picked.id, spoken),
        idempotency_key: key,
        max_credits: ceiling,
      },
    };
  }

  // ── the price (asked of the database; nothing is held) ──────────────────────
  useEffect(() => {
    if (!canQuote || !chosen || !paramsKey) {
      setQuote({ status: "idle" });
      return;
    }
    setQuote({ status: "quoting" });
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/creative/quote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ org_id: orgId, capability: "captions", model: chosen.id, params: JSON.parse(paramsKey) }),
          signal: ctrl.signal,
        });
        const body = (await res.json().catch(() => ({}))) as { quote?: { credits?: unknown }; error?: unknown };
        const credits = body.quote?.credits;
        if (res.ok && typeof credits === "number" && Number.isFinite(credits)) setQuote({ status: "ready", credits });
        else setQuote({ status: "error", code: asCreativeError(body.error) });
      } catch {
        if (!ctrl.signal.aborted) setQuote({ status: "error", code: "failed" });
      }
    }, QUOTE_DELAY_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [canQuote, chosen, paramsKey, orgId, requote]);

  // ── transcripts already made for this recording (free to read) ───────────────
  const loadTracks = useCallback(async (assetId: string, signal?: AbortSignal, stillCurrent?: () => boolean) => {
    try {
      const res = await fetch(`/api/captions/tracks?asset_id=${encodeURIComponent(assetId)}`, { signal, cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { tracks?: unknown };
      if (signal?.aborted || stillCurrent?.() === false) return;
      if (!res.ok) {
        setTracksError(true);
        setTracks([]);
        return;
      }
      setTracksError(false);
      setTracks((Array.isArray(body.tracks) ? body.tracks : []).flatMap((r) => coerceTrackSummary(r) ?? []));
    } catch {
      if (!signal?.aborted && stillCurrent?.() !== false) {
        setTracksError(true);
        setTracks([]);
      }
    }
  }, []);

  const pickedId = picked?.id ?? null;
  useEffect(() => {
    // Without an organization (or a model to be sold) the feature is not on here: stay silent.
    if (!pickedId || !orgId) return;
    setTracks(null);
    setTrack(null);
    const ctrl = new AbortController();
    void loadTracks(pickedId, ctrl.signal);
    return () => ctrl.abort();
  }, [pickedId, orgId, loadTracks]);

  async function pickTrack(id: string, stillCurrent?: () => boolean) {
    setLoadingTrack(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/captions/tracks/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { track?: unknown };
      if (stillCurrent?.() === false) return;
      const next = res.ok ? coerceTrack(body.track) : null;
      if (next) setTrack(next);
      else setNotice(tc.transcriptFailed);
    } catch {
      if (stillCurrent?.() !== false) setNotice(tc.transcriptFailed);
    } finally {
      setLoadingTrack((cur) => cur === id ? null : cur);
    }
  }

  async function removeTrack(id: string) {
    if (!window.confirm(tc.removeConfirm)) return;
    const res = await fetch(`/api/captions/tracks/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) {
      setTracks((l) => (l ? l.filter((x) => x.id !== id) : l));
      setTrack((cur) => (cur?.id === id ? null : cur));
      setNotice(tc.transcriptRemoved);
    } else {
      setNotice(tc.transcriptFailed);
    }
  }

  // ── a job on its way: found again after a refresh, polled until it ends ──────
  const ids = useRef(new Set<string>());
  ids.current = new Set(recordings.map((r) => r.id));
  useEffect(() => {
    if (!orgId) return;
    const ctrl = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`/api/creative/jobs?org_id=${encodeURIComponent(orgId)}`, { signal: ctrl.signal, cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { jobs?: unknown };
        if (!res.ok) return;
        const active = coerceCaptionJobs(body.jobs).filter((j) => isActiveStatus(j.status));
        const mine = active.find((j) => j.sourceAssetId !== null && ids.current.has(j.sourceAssetId));
        if (mine) {
          setJob(mine);
          if (mine.sourceAssetId) setSourceId(mine.sourceAssetId);
        }
        setOthers(active.filter((j) => j !== mine && !(j.sourceAssetId !== null && ids.current.has(j.sourceAssetId))));
      } catch {
        /* the panel works without it: a refresh just does not find a running job */
      }
    })();
    return () => ctrl.abort();
  }, [orgId]);

  const jobId = job?.id ?? null;
  const jobActive = job ? isActiveStatus(job.status) : false;
  useEffect(() => {
    if (!jobId || !jobActive) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/creative/jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as { job?: unknown };
        if (stopped || !res.ok) return;
        const next = coerceCaptionJobs([body.job])[0];
        if (!next) return;
        setJob(next);
        if (!isActiveStatus(next.status)) {
          if (next.status === "completed" && next.trackId) {
            if (next.sourceAssetId) await loadTracks(next.sourceAssetId);
            await pickTrack(next.trackId);
          }
        }
      } catch {
        /* the next tick asks again */
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // pickTrack and loadTracks only set state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, jobActive]);

  // ── cancelling a job the provider has not started: the database releases the hold ──
  async function cancel(id: string) {
    if (cancelling) return;
    setCancelling(id);
    setNotice(null);
    try {
      const res = await fetch(`/api/creative/jobs/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
      const body = (await res.json().catch(() => ({}))) as { job?: unknown; error?: unknown };
      const ended = res.ok ? coerceCaptionJobs([body.job])[0] : undefined;
      if (ended) {
        setJob((cur) => (cur?.id === id ? ended : cur));
        setOthers((l) => l.filter((j) => j.id !== id));
        setNotice(tc.cancelled);
      } else if (body.error === "not_cancellable") {
        setNotice(tc.notCancellable);
      } else {
        setErrorCode(asCreativeError(body.error));
      }
    } catch {
      setErrorCode("failed");
    } finally {
      setCancelling(null);
    }
  }

  // ── the priced press: the only thing here that spends ────────────────────────
  async function start() {
    if (quote.status !== "ready" || pressing.current || jobActive || unresolvedReceipt || !chosen || !picked || !canQuote) return;
    const intent = retryIntent ?? makeIntent(quote.credits, newIdempotencyKey());
    if (!intent) return;
    const { order } = intent;
    const wasUnconfirmed = retryIntent?.order.idempotency_key === order.idempotency_key;
    const stillCurrent = () => scopeRef.current === intent.scope;
    const noAnswer = () => setUnconfirmed((prev) => new Map(prev).set(intent.scope, intent));
    const answered = () => {
      forget(intent.receiptName, order.idempotency_key);
      setUnconfirmed((prev) => {
        if (prev.get(intent.scope)?.order.idempotency_key !== order.idempotency_key) return prev;
        const next = new Map(prev);
        next.delete(intent.scope);
        return next;
      });
    };
    pressing.current = true;
    setSubmitting(true);
    setErrorCode(null);
    setNotice(null);
    rememberCreativeStart(intent.receiptName, order.idempotency_key, order.max_credits, order.model, order.params);
    try {
      const res = await fetch("/api/creative/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(order),
      });
      const body = (await res.json().catch(() => ({}))) as { job?: unknown; error?: unknown };
      const made = res.status === 200 || res.status === 201 ? coerceCaptionJobs([body?.job])[0] : undefined;
      const code = asCreativeError(body?.error);
      if (made) {
        answered();
        if (!stillCurrent()) return;
        setJob(made);
        // Replay can be terminal already, so the active-job poll would never open this transcript.
        if (made.status === "completed" && made.trackId) {
          const trackId = made.trackId;
          void loadTracks(picked.id, undefined, stillCurrent);
          void pickTrack(trackId, stillCurrent);
        }
      } else if (res.ok || (res.status >= 500 && code !== "model_temporarily_off") || res.status === 408 || !body || typeof body.error !== "string") {
        noAnswer();
      } else {
        if (!wasUnconfirmed || code === "price_changed" || code === "insufficient_credits" || code === "model_temporarily_off") {
          answered();
        }
        if (!stillCurrent()) return;
        setErrorCode(code);
        if (code === "price_changed") setRequote((n) => n + 1);
      }
    } catch {
      noAnswer();
    } finally {
      pressing.current = false;
      setSubmitting(false);
    }
  }

  // ── the captions on the timeline (free) ───────────────────────────────────────
  const current = captionsOf(model);
  const cues = current?.cues ?? [];
  const warnings = cueWarnings(cues);
  const activeTrack = track;

  function put() {
    if (!activeTrack || !picked) return;
    if (curved) {
      setNotice(t.editor.fx.speed.captionsOff);
      return;
    }
    const made = captionsFromTrack(model, activeTrack, picked.id, preset, pictureEnd);
    if (!made) {
      setNotice(tc.nothingHeard);
      return;
    }
    setArmed(false);
    setShown(CUES_SHOWN);
    // New words under the animated style the person already chose: the style stays.
    const keep = current && isCaptionStyleId(current.style.preset) ? current.style : made.style;
    onChange(setCaptions(model, { ...made, style: keep }));
    setNotice(fmt(tc.added, { n: made.cues.length }));
  }

  function choosePreset(id: CaptionPresetId) {
    setPreset(id);
    // An existing set of captions only changes its look: the person's edits to the words stay.
    if (current) onChange(setCaptionStyle(model, styleFor(id, model.width, model.height)));
  }

  function addAfter(afterId: string | null) {
    // Unchanged for two reasons: the project holds as many captions as it may, or there is no time.
    if (cues.length >= MAX_CUES) {
      setCueNotice(tc.cueLimit);
      return;
    }
    const next = addCueAfter(model, afterId, pictureEnd);
    if (next === model) setCueNotice(tc.noRoomForCue);
    else {
      setCueNotice(null);
      onChange(next);
    }
  }

  function replaceAll() {
    const out = replaceInCues(model, find, replacement);
    const left = out.skipped ? ` ${fmt(tc.replaceSkipped, { n: out.skipped })}` : "";
    setCueNotice(out.changed ? `${fmt(tc.replaced, { n: out.changed })}${left}` : out.skipped ? fmt(tc.replaceSkipped, { n: out.skipped }) : tc.nothingToReplace);
    if (out.changed) onChange(out.model);
  }

  // ── typed and imported captions (free, local) ───────────────────────────────
  const fileInput = useRef<HTMLInputElement>(null);

  function addTyped() {
    const next = addCue(model, tc.newCueText, pictureEnd);
    if (!next) {
      setCueNotice(tc.addNoRoom);
      return;
    }
    setCueNotice(null);
    onChange(next);
  }

  async function importFile(file: File | undefined) {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    if (file.size > IMPORT_MAX_BYTES) {
      setCueNotice(tc.importTooBig);
      return;
    }
    let text = "";
    try {
      text = await readText(file);
    } catch {
      setCueNotice(tc.importFailed);
      return;
    }
    const parsed = parseCaptionFile(text);
    const made = captionsFromImport(model, parsed, pictureEnd);
    if (!made) {
      setCueNotice(parsed.cues.length ? tc.importOutside : tc.importNone);
      return;
    }
    if (cues.length > 0 && !window.confirm(tc.importReplace)) return;
    setShown(CUES_SHOWN);
    onChange(setCaptions(model, made));
    setCueNotice(
      parsed.cues.length > made.cues.length || parsed.skipped > 0
        ? fmt(tc.importedSome, { n: made.cues.length, skipped: parsed.skipped + parsed.cues.length - made.cues.length })
        : fmt(tc.imported, { n: made.cues.length }),
    );
  }

  const downloadLanguage = activeTrack?.language ?? spoken ?? "und";
  const fileTitle = projectTitle.trim() || tc.defaultFile;
  const burnedLook = presetMatching(current?.style, model.width, model.height);

  const status = job
    ? isActiveStatus(job.status)
      ? "working"
      : job.status === "completed"
        ? "ready"
        : "failed"
    : null;
  // The same plain sentences the Studio uses: a refused recording, a busy service and "no speech" read differently.
  const failReason = job && status === "failed" ? failureReason(t, { status: job.status, error_code: job.errorCode }) : null;
  const priceLabel =
    quote.status === "quoting"
      ? tc.quoting
      : quote.status === "ready"
        ? fmt(tc.makePriced, { n: String(quote.credits) })
        : tc.make;
  const quoteErrorCode = errorCode ?? (quote.status === "error" ? quote.code : null);
  const action = quoteErrorCode ? errorAction(quoteErrorCode) : null;

  return (
    <section aria-labelledby="captions-heading" tabIndex={-1} data-captions-panel="" className="panel flex flex-col gap-3 p-5 sm:p-6 outline-none">
      <div className="flex items-center gap-2">
        <CaptionsIcon className="size-4 text-[var(--color-primary)]" aria-hidden />
        <h2 id="captions-heading" className="m-0 text-[15px] font-semibold">
          {tc.heading}
        </h2>
      </div>
      <p className="m-0 text-xs text-[var(--color-muted)]">{tc.intro}</p>

      {others.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="m-0 text-sm font-semibold">{tc.othersHeading}</h3>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {others.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
                <span className="min-w-0 flex-1">{tc.otherRunning}</span>
                <button type="button" onClick={() => void cancel(j.id)} disabled={cancelling === j.id} className={quietBtn}>
                  {tc.cancel}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {models.length === 0 ? (
        <p role={modelsStatus === "error" ? "alert" : undefined} className="m-0 text-sm text-[var(--color-muted)]">
          {modelsStatus === "not_enabled" ? tc.notEnabled : modelsStatus === "error" ? tc.modelsError : tc.noModels}
        </p>
      ) : recordings.length === 0 ? (
        <p className="m-0 text-sm text-[var(--color-muted)]">{tc.noRecordings}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
              {tc.sourceLabel}
              <select
                value={picked?.id ?? ""}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setJob(null);
                  setErrorCode(null);
                }}
                className={fieldClass}
              >
                {recordings.map((r) => (
                  <option key={r.id} value={r.id}>
                    {fmt(tc.sourceOption, { name: r.name ?? tc.untitledRecording, length: formatTime(r.durationS ?? 0) })}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
              {tc.languageLabel}
              <select value={spoken ?? "detect"} onChange={(e) => setLanguage(e.target.value as CaptionLanguage | "detect")} className={fieldClass}>
                {CAPTION_LANGUAGES.filter((l) => chosen?.languages.includes(l)).map((l) => (
                  <option key={l} value={l}>
                    {tc.languages[l]}
                  </option>
                ))}
                <option value="detect">{tc.detect}</option>
              </select>
            </label>
            {models.length > 1 ? (
              <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
                {tc.modelLabel}
                <select value={chosen?.id ?? ""} onChange={(e) => setModelId(e.target.value)} className={fieldClass}>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          {picked && !picked.heard && picked.kind === "video" ? (
            <p className="m-0 text-xs text-[var(--color-muted)]">{tc.muted}</p>
          ) : null}
          {curved ? (
            <p data-testid="captions-curved" className="m-0 text-xs text-[var(--color-warn)]">
              {t.editor.fx.speed.captionsOff}
            </p>
          ) : null}
          {problem === "too_long" ? <p role="alert" className="m-0 text-xs text-[var(--color-fail)]">{tc.tooLong}</p> : null}
          {problem === "unknown" || problem === "not_recording" ? (
            <p role="alert" className="m-0 text-xs text-[var(--color-fail)]">{tc.unknownLength}</p>
          ) : null}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => void start()}
              disabled={quote.status !== "ready" || submitting || jobActive || unresolvedReceipt}
              aria-busy={submitting || quote.status === "quoting"}
              className="btn-sky is-solid pill self-start px-4 py-2 text-sm"
            >
              {submitting ? tc.starting : priceLabel}
            </button>
            <p className="m-0 text-xs text-[var(--color-muted)]">{tc.priceNote}</p>
            {unresolvedReceipt ? (
              <p role="status" className="text-sm text-[var(--color-warn)]">{t.creative.startUnconfirmedUnavailable}</p>
            ) : retryIntent && !submitting ? (
              <p role="status" className="text-sm text-[var(--color-warn)]">
                {quoteErrorCode === "unauthorized" || quoteErrorCode === "forbidden" ? `${apiErrorMessage(t, quoteErrorCode)} ` : ""}
                {t.creative.startUnconfirmed}
              </p>
            ) : quoteErrorCode ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-[var(--color-fail)]">
                <span>{apiErrorMessage(t, quoteErrorCode)}</span>
                {action === "credits" ? (
                  <Link href={path("/credits")} className="text-[var(--color-primary)] underline-offset-4 hover:underline">
                    {tc.addCredits}
                  </Link>
                ) : null}
                {action === "requote" || quoteErrorCode === "failed" ? (
                  <button type="button" onClick={() => { setErrorCode(null); setRequote((n) => n + 1); }} className={quietBtn}>
                    {tc.retry}
                  </button>
                ) : null}
              </div>
            ) : null}
            <div aria-live="polite" className="text-sm">
              {status === "working" ? (
                <span className="inline-flex flex-wrap items-center gap-2 text-[var(--color-warn)]">
                  {tc.working}
                  {job ? (
                    <button type="button" onClick={() => void cancel(job.id)} disabled={cancelling === job.id} className={quietBtn}>
                      {tc.cancel}
                    </button>
                  ) : null}
                </span>
              ) : status === "ready" && activeTrack ? (
                <span className="text-[var(--color-ok)]">
                  {fmt(tc.ready, { words: activeTrack.wordCount, lang: tc.languages[activeTrack.language as CaptionLanguage] ?? tc.lang.und })}
                </span>
              ) : status === "failed" ? (
                <span className="text-[var(--color-fail)]">
                  {tc.failed} {failReason}
                </span>
              ) : null}
            </div>
          </div>

          {/* transcripts already made: free to use again */}
          <div className="flex flex-col gap-2">
            <h3 className="m-0 text-sm font-semibold">{tc.earlier}</h3>
            {tracks === null ? (
              <p className="m-0 text-xs text-[var(--color-muted)]" role="status">…</p>
            ) : tracksError ? (
              <p className="m-0 text-xs text-[var(--color-fail)]">{tc.transcriptFailed}</p>
            ) : tracks.length === 0 ? null : (
              <>
                <p className="m-0 text-xs text-[var(--color-muted)]">{tc.earlierNote}</p>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {tracks.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="min-w-0 flex-1 text-[var(--color-fg)]">
                        {fmt(tc.transcriptMeta, {
                          lang: tc.languages[x.language as CaptionLanguage] ?? tc.lang.und,
                          words: x.wordCount,
                          when: x.createdAt ? new Date(x.createdAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" }) : "",
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={() => void pickTrack(x.id)}
                        disabled={loadingTrack === x.id}
                        aria-pressed={activeTrack?.id === x.id}
                        className={quietBtn}
                      >
                        {tc.useTranscript}
                      </button>
                      <button type="button" onClick={() => void removeTrack(x.id)} className={quietBtn} aria-label={tc.removeTranscript}>
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          {/* the look and the captions on the video: free */}
          <div className="flex flex-col gap-2">
            <h3 className="m-0 text-sm font-semibold">{tc.lookHeading}</h3>
            <div role="radiogroup" aria-label={tc.lookHeading} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {CAPTION_PRESETS.map((p) => {
                const on = (current ? burnedLook : preset) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => choosePreset(p.id)}
                    className={`flex flex-col gap-0.5 rounded-xl border p-2 text-left text-xs ${
                      on ? "border-[var(--color-primary)]" : "border-[var(--color-border)]"
                    }`}
                  >
                    <span className="font-semibold" style={{ color: p.style.color, textShadow: "0 0 2px #000, 0 0 3px #000" }}>
                      {tc.presets[p.id]}
                    </span>
                    <span className="text-xs text-[var(--color-muted)]">{tc.presetNotes[p.id]}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {armed ? (
                <>
                  <span className="text-xs text-[var(--color-muted)]">{tc.rebuildWarn}</span>
                  <button type="button" onClick={put} className="btn-sky is-solid pill px-3 py-1.5 text-xs">
                    {tc.rebuild}
                  </button>
                  <button type="button" onClick={() => setArmed(false)} className={quietBtn}>
                    {t.editor.close}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => (current ? setArmed(true) : put())}
                  disabled={!activeTrack}
                  className="btn-sky is-solid pill px-3 py-1.5 text-xs"
                >
                  {current ? tc.rebuild : tc.put}
                </button>
              )}
            </div>
            {notice ? (
              <p role="status" className="m-0 text-xs text-[var(--color-muted)]">
                {notice}
              </p>
            ) : null}
          </div>
        </>
      )}

      {/* typed or imported captions need no transcription: always here, free */}
      <div className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-semibold">{fmt(tc.cuesHeading, { n: cues.length })}</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={addTyped} className={quietBtn + " min-h-11"}>
            <Plus className="size-3.5" aria-hidden />
            {tc.addCue}
          </button>
          <button type="button" onClick={() => fileInput.current?.click()} className={quietBtn + " min-h-11"}>
            <FileUp className="size-3.5" aria-hidden />
            {tc.importFile}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".srt,.vtt,text/vtt,application/x-subrip,text/plain"
            aria-label={tc.importFile}
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => void importFile(e.target.files?.[0])}
          />
        </div>
        <p className="m-0 text-xs text-[var(--color-muted)]">{tc.importNote}</p>
        {cueNotice ? (
          <p role="status" className="m-0 text-xs text-[var(--color-muted)]">
            {cueNotice}
          </p>
        ) : null}
        <CaptionStylesPicker model={model} onChange={onChange} />
        {cues.length === 0 ? (
          <p className="m-0 text-xs text-[var(--color-muted)]">{models.length === 0 ? tc.noCuesManual : tc.noCues}</p>
        ) : (
          <>
            <p className="m-0 text-xs text-[var(--color-muted)]">{tc.burnedNote}</p>
            <ul className="m-0 flex max-h-[420px] list-none flex-col gap-2 overflow-y-auto p-0 pr-1">
              {cues.slice(0, shown).map((c, i) => (
                <CueRow
                  key={c.id}
                  n={i + 1}
                  text={c.text}
                  start={c.start_s}
                  end={c.end_s}
                  warning={warnings[c.id] === "empty" || warnings[c.id] === "too_long" ? warnings[c.id] : null}
                  onText={(v) => onChange(updateCue(model, c.id, { text: v }))}
                  onTimes={(s, e) => onChange(updateCue(model, c.id, { start_s: s, end_s: e }))}
                  onDelete={() => onChange(removeCue(model, c.id))}
                  onMerge={
                    i + 1 < cues.length
                      ? () => {
                          const next = mergeWithNext(model, c.id);
                          // The only refusal here is length: the two together would not fit one caption.
                          if (next === model) setCueNotice(tc.cannotJoin);
                          else onChange(next);
                        }
                      : null
                  }
                  onSplit={() => {
                    if (cues.length >= MAX_CUES) {
                      setCueNotice(tc.cueLimit);
                      return;
                    }
                    const next = splitCue(model, c.id);
                    if (next === model) setCueNotice(tc.cannotSplit);
                    else onChange(next);
                  }}
                  onAddAfter={() => addAfter(c.id)}
                />
              ))}
            </ul>
            <div className="flex flex-col gap-1.5">
              <h3 className="m-0 text-sm font-semibold">{tc.replaceHeading}</h3>
              <p className="m-0 text-xs text-[var(--color-muted)]">{tc.replaceNote}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  value={find}
                  onChange={(ev) => setFind(ev.target.value)}
                  maxLength={100}
                  aria-label={tc.findLabel}
                  placeholder={tc.findLabel}
                  className={fieldClass}
                />
                <input
                  value={replacement}
                  onChange={(ev) => setReplacement(ev.target.value)}
                  maxLength={100}
                  aria-label={tc.replaceLabel}
                  placeholder={tc.replaceLabel}
                  className={fieldClass}
                />
              </div>
              <button type="button" onClick={replaceAll} disabled={!find.trim()} className={`${quietBtn} self-start`}>
                {tc.replaceAll}
              </button>
            </div>
            {cues.length > shown ? (
              <button type="button" onClick={() => setShown((n) => n + CUES_SHOWN)} className={`${quietBtn} self-start`}>
                +{Math.min(CUES_SHOWN, cues.length - shown)}
              </button>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <h3 className="m-0 text-sm font-semibold">{tc.downloadHeading}</h3>
              <p className="m-0 text-xs text-[var(--color-muted)]">{tc.downloadNote}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => download(captionFileName(fileTitle, downloadLanguage, "srt"), "application/x-subrip", buildSrt(cues))}
                  className={quietBtn}
                >
                  <Download className="size-3.5" aria-hidden />
                  {tc.downloadSrt}
                </button>
                <button
                  type="button"
                  onClick={() => download(captionFileName(fileTitle, downloadLanguage, "vtt"), "text/vtt", buildVtt(cues))}
                  className={quietBtn}
                >
                  <Download className="size-3.5" aria-hidden />
                  {tc.downloadVtt}
                </button>
                <button type="button" onClick={() => onChange(setCaptions(model, null))} className={quietBtn}>
                  <Trash2 className="size-3.5" aria-hidden />
                  {tc.clear}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
