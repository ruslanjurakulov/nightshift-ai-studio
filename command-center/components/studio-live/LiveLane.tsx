"use client";

/** The shared preview, timeline and assembly result for a film’s current workspace. */
import { LiveFilmProgress } from "./LiveFilmProgress";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { AssetDownloads } from "@/components/media/AssetDownloads";
import { LiveCutPanel } from "./LiveCutPanel";
import { FilmEditorHandoff } from "./FilmEditorHandoff";
import { NewProjectLinks } from "./NewProjectLinks";
import { filmEditorChannelMatches, type FilmEditorScope } from "@/lib/studio/filmEditor";
import { liveSceneStills } from "@/lib/studio/liveCut";
import { useMediaUrls } from "@/components/studio-timeline/useTimelineData";
import { liveLane, type LiveLane as Lane } from "@/lib/studio/liveLane";
import {
  assemblyReasonText,
  filmLength,
  flightIds,
  landedSeconds,
  laneRows,
  masterCell,
  masterRow,
  stopReasonText,
  takeFailureText,
  type LaneRowWords,
  type MasterCell,
  type MasterWords,
  type RecoveryOffer,
} from "@/lib/studio/liveLaneRows";
import { timecode } from "@/lib/studio/timeline";
import type { LiveLoad } from "./useLiveGraph";
import { sceneNodeId, type FilmReading } from "@/lib/studio/liveGraph";

const NO_SCENES: ReadonlyMap<string, number> = new Map();
import "./live-lane.css";

const PHONE = "(max-width: 767px)";
const NO_DURATIONS: ReadonlyMap<string, number> = new Map();
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const reduced = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function usePhone(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(PHONE);
    setPhone(m.matches);
    const on = () => setPhone(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return phone;
}

/**
 * The board's card a piece belongs to (liveGraph's filmGraph names them): a scene's clip, the voice, and for the master the final
 * video, or the assembly step when the assembly failed (that is where its reason and credits are). A scene's cards are keyed by
 * the scene's position (sceneNodeId), so a clip piece (`v:<film_scenes id>:<shot>`) is found through `sceneNo`, the lane's own
 * scene id to position; a scene the lane does not place has no card to name.
 */
export function nodeOfPiece(id: string, master: MasterCell | null = null, sceneNo: ReadonlyMap<string, number> = NO_SCENES): string | null {
  const v = /^v:(.+):\d+$/.exec(id);
  if (v) {
    const n = sceneNo.get(v[1]);
    return n ? sceneNodeId(n, "clip") : null;
  }
  if (id === "a:narration") return "voice";
  if (id === "m:master") return master?.state === "failed" ? "assembly" : "final";
  return null;
}

/** A pill (or the master) by its piece id, compared as data: no selector string to escape. */
function pillEl(id: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-lane-seg], [data-lane-master]")).find((e) => e.dataset.laneSeg === id || e.dataset.laneMaster === id);
}

interface LiveLaneProps {
  load: LiveLoad;
  initialSceneId?: string | null;
  /** The plan on screen: a reading of another plan (one render after a switch) is not drawn. */
  planKey: string | null;
  stale: boolean;
  /** The board's selected step, and how to select one: a press on a piece opens its step. */
  selected: string | null;
  onOpen: (nodeId: string | null) => void;
  /** useLiveGraph's own "read again now" (a GET of the read-only route). */
  retry: () => void;
  editorScope?: FilmEditorScope | null;
  /** Whether LiveView mounts the recovery panel for this reader (the failed assembly's remedy points at it, or at an admin). */
  recovery?: RecoveryOffer;
}

/** Resolve the current cut once for playback, timing, and the Plan column's thumbnails. */
export function useLiveLaneMedia(reading: FilmReading | null) {
  const stills = useMemo(() => reading ? liveSceneStills(reading) : new Map<string, string>(), [reading]);
  const musicId = reading && !reading.film.musicMissing ? reading.film.musicAssetId : null;
  // States and assets do not depend on lengths: one pass without them names the files to ask the library about.
  const base = useMemo(() => (reading ? liveLane(reading, NO_DURATIONS) : null), [reading]);
  const assetIds = useMemo(() => [
    ...stills.values(),
    ...(musicId ? [musicId] : []),
    ...(base ? [...base.video, ...base.audio, ...(base.master ? [base.master] : [])].flatMap((p) => p.assetId ? [p.assetId] : []) : []),
  ], [base, musicId, stills]);
  const { urls, durations, refresh, refreshThumbnail } = useMediaUrls(assetIds, 6);
  const currentUrls = useMemo(() => {
    const ids = new Set(assetIds);
    return new Map([...urls].filter(([id]) => ids.has(id)));
  }, [assetIds, urls]);
  const lane = useMemo(() => (reading ? liveLane(reading, durations) : null), [reading, durations]);
  return { reading, stills, musicId, base, urls: currentUrls, refresh, refreshThumbnail, lane };
}

/** The standalone live page owns its reader. In the Plan column, its reader also feeds the board. */
export function LiveLane(props: LiveLaneProps) {
  const { load, planKey } = props;
  const media = useLiveLaneMedia(load.state === "ready" && load.key === planKey ? load.film : null);
  return <LiveLaneWithMedia {...props} media={media} />;
}

export function LiveLaneWithMedia({
  load, stale, selected, onOpen, retry, editorScope = null, media, initialSceneId, recovery = null,
}: LiveLaneProps & { media: ReturnType<typeof useLiveLaneMedia> }) {
  const { t, locale } = useI18n();
  const c = t.studioLive;
  const w = c.lane;
  const phone = usePhone();
  const path = useChannelPath();
  const { reading, stills, musicId, base, urls, refresh, lane } = media;
  const scenes = reading?.film.view.scenes;
  const titles = useMemo(() => new Map((scenes ?? []).map((scene) => [scene.id, scene.title])), [scenes]);

  // What landed since the previous reading of this film, worked out while rendering the new reading (one commit per poll, not a
  // second one from an effect). The first reading, a refresh and a film switch fly nothing: landedSince has no previous lane, or
  // one of another film. `at` is when this reading arrived, for "last reading HH:MM".
  const [fly, setFly] = useState<{ of: Lane | null; ids: string[]; at: number | null }>({ of: null, ids: [], at: null });
  if (base && fly.of !== base) setFly({ of: base, ids: flightIds(fly.of, base), at: Date.now() });

  const filmStatus = reading?.film.view.film.status ?? null;
  const failure = useCallback(
    // The live view's own failure words (LiveView's failureText, for a film step): a known word's sentence, else the code as stored.
    // On a paused project, the cause alone: its "Try again" would be false there, and the stop note above says what works.
    (code: string | null) => takeFailureText(code, filmStatus, { ...c, fmt, assembly: c.lane.assembly }).reason,
    [c, filmStatus],
  );
  const rowWords = useMemo<LaneRowWords>(
    () => ({ clip: c.kinds.clip, shot: w.shot, voice: c.kinds.voice, master: w.master.name, state: w.state, failedWith: w.failedWith, failure, fmt }),
    [c, w, failure],
  );
  const masterWords = useMemo<MasterWords>(() => ({ ...w.master, failed: w.state.failed, failedWith: w.failedWith, fmt, assembly: w.assembly }), [w]);
  const thumbs = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const [id, u] of urls) m.set(id, u.failed || u.unavailable ? null : u.thumb);
    return m;
  }, [urls]);
  const rows = useMemo(() => (lane ? laneRows(lane, rowWords, thumbs) : []), [lane, rowWords, thumbs]);
  const master = lane ? masterRow(lane.master, masterWords, lane.master?.assetId ? (thumbs.get(lane.master.assetId) ?? null) : null) : null;
  const cell = lane ? masterCell(lane.master) : null;
  const sceneNo = useMemo(() => new Map((lane?.video ?? []).map((p) => [p.sceneId, p.scene] as const)), [lane]);

  // Progress rows and timeline pieces open the same inspector. On close, return to the control that opened it if still present.
  const opened = useRef<{ trigger: HTMLElement | undefined; node: string; scroll: boolean } | null>(null);
  const laneRef = useRef<HTMLElement>(null);
  const inspect = useCallback((node: string, trigger: HTMLElement | undefined, scroll = true) => {
    opened.current = { trigger, node, scroll };
    onOpen(node);
    if (scroll) requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-testid=live-details]")?.scrollIntoView?.({ block: "nearest", behavior: reduced() ? "auto" : "smooth" }));
  }, [onOpen]);
  const pick = useCallback(
    (id: string, scroll: boolean, trigger?: HTMLElement) => {
      const node = nodeOfPiece(id, cell, sceneNo);
      if (!node) return;
      inspect(node, trigger ?? pillEl(id), scroll);
    },
    [inspect, cell, sceneNo],
  );
  const lastSelected = useRef(selected);
  useEffect(() => {
    const was = lastSelected.current;
    lastSelected.current = selected;
    const from = opened.current;
    if (!from) return;
    if (selected === null && was === from.node) {
      opened.current = null;
      if (from.trigger?.isConnected) {
        from.trigger.focus({ preventScroll: true });
        if (from.scroll) from.trigger.scrollIntoView?.({ block: "nearest" });
      }
      else if (document.activeElement === document.body) laneRef.current?.focus({ preventScroll: true });
    } else if (selected && (document.activeElement?.hasAttribute("data-inspect-scene") || document.activeElement?.getAttribute("data-inspect-stage") === selected)) {
      // Changing the inspected scene or media inside this panel keeps the same return point.
      from.node = selected;
    } else if (selected !== from.node) opened.current = null;
  }, [selected]);
  if (!reading || !lane) {
    if (load.state === "loading" || (load.state === "ready" && !reading)) {
      // LiveView announces the loading; this is only its shape, marked busy.
      return (
        <section className="ll-root" aria-label={w.heading} aria-busy="true" data-testid="live-lane">
          <div className="ll-skeleton" data-testid="live-lane-loading" aria-hidden>
            <i />
            <i />
          </div>
        </section>
      );
    }
    if (load.state === "error") {
      // LiveView says it as an alert; here only the line and a way on.
      return (
        <section className="ll-root" aria-label={w.heading} data-testid="live-lane">
          <div className="ll-error">
            <p className="ll-note" data-testid="live-lane-error">{w.error}</p>
            <button type="button" className="cv-kbtn" onClick={retry} data-testid="live-lane-retry">
              {w.tryNow}
            </button>
          </div>
        </section>
      );
    }
    // Not found, signed out, switched off: the view above says so, with its way on.
    return null;
  }

  const film = reading.film.view.film;
  const empty = reading.film.view.scenes.length === 0;
  const landed = landedSeconds(lane);
  const length = filmLength(lane);
  const status = has(w.film, film.status) ? w.film[film.status] : w.filmUnknown;
  const landedText = landed ? `${landed.basis === "requested" ? "~" : ""}${timecode(landed.seconds)}` : "?";
  const lengthText = length ? timecode(length.seconds) : "?";
  const clockWords = landed
    ? fmt(w.clock, {
        t: `${landedText}${landed.basis === "planned" ? ` (${w.planTag})` : ""}`,
        total: length ? `${lengthText}${length.basis === "planned" ? ` (${w.planTag})` : ""}` : w.totalUnknown,
      })
    : w.clockUnknown;
  const names = new Map([...rows, ...(master ? [master] : [])].map((r) => [r.id, r.name]));
  const announce = fly.of === base && fly.ids.length ? fmt(w.landedSr, { names: fly.ids.map((id) => names.get(id) ?? id).join(", ") }) : "";
  const staleAt = fly.at !== null ? new Date(fly.at).toLocaleTimeString(locale === "uz" ? "uz-Latn-UZ" : locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

  return (
    <section ref={laneRef} tabIndex={-1} className={`ll-root${phone ? " is-phone" : ""}`} aria-labelledby={`live-lane-h-${film.id}`} data-testid="live-lane" data-stale={stale ? "true" : undefined}>
      <h2 className="sr-only" id={`live-lane-h-${film.id}`}>
        {w.heading}
      </h2>
      <p className="sr-only" aria-live="polite" data-testid="live-lane-announce">
        {announce}
      </p>
      <div className="ll-transport" aria-label={w.progress} data-testid="live-lane-transport">
        {empty ? null : (
          <>
            <span className="ds-t-label ll-tag">{w.madeTag}</span>
            <span className="ds-timecode ll-tc" data-testid="live-lane-clock" data-landed={landed ? landed.basis : "unknown"}>
              <span aria-hidden>
                {landedText}
                {landed?.basis === "planned" ? <span className="ll-plan">{w.planTag}</span> : null}
                <span data-part="total" className="ll-tc-total" data-testid="live-lane-total" data-basis={length ? length.basis : "unknown"}>
                  {" / "}
                  {lengthText}
                  {length?.basis === "planned" ? <span className="ll-plan">{w.planTag}</span> : null}
                </span>
              </span>
              <span className="sr-only">{clockWords}</span>
            </span>
          </>
        )}
        <span className="ll-status" data-testid="live-lane-status" data-status={film.status}>
          {status}
        </span>
        {empty ? null : (
          <span className="ll-made" data-testid="live-lane-made">
            {fmt(w.made, { n: lane.landed, m: lane.total })}
          </span>
        )}
        {stale ? (
          <span className="ll-stale" data-testid="live-lane-stale">
            {fmt(w.stale, { time: staleAt })}
          </span>
        ) : null}
        <span className="ll-grow" />
      </div>
      <LiveFilmProgress reading={reading} stale={stale} onInspect={inspect} />
      {lane.stop ? (
        (() => {
          // Why a run stopped short of a failed assembly (that one says it on the master); words only, never a key (rule 3).
          const why = stopReasonText(lane.stop.reason, lane.stop.on, w.assembly, recovery);
          return (
            <div className="ll-stop" role="status" data-testid="live-lane-stop" data-on={lane.stop.on}>
              <p className="ll-note" data-testid="live-lane-stop-reason">{why.text}</p>
              <p className="ll-note" data-testid="live-lane-stop-remedy">{why.remedy}</p>
              {why.remedy === w.assembly.remedyNewProject ? <NewProjectLinks filmId={film.id} testIdPrefix="live-lane-stop" /> : null}
            </div>
          );
        })()
      ) : null}
      {empty ? (
        <p className="ll-note ll-empty" data-testid="live-lane-empty">
          {w.empty}{" "}
          <Link href={path(`/studio?view=timeline&film=${encodeURIComponent(film.id)}`)} data-testid="live-lane-editor">
            {w.emptyLink}
          </Link>
        </p>
      ) : (
        <LiveCutPanel key={film.id} initialSceneId={initialSceneId} lane={lane} rows={rows} master={master} aspect={film.aspect} stale={stale} urls={urls}
          musicId={musicId} hasNarration={!!scenes?.some((scene) => scene.narration.trim())}
          stills={stills} titles={titles} landedIds={fly.of === base ? fly.ids : []} onPick={pick} onError={refresh}
          masterAction={
            cell?.state === "ready" ? (
              <>
                <div data-testid="live-lane-download">
                  {/* Subtitles only when the reading's master is this very file and names its own captions file (S4 G3). */}
                  <AssetDownloads assetId={cell.assetId} preview="ready" compact
                    captions={reading?.master?.assetId === cell.assetId && reading.master.captions ? "film" : false} />
                </div>
                {!stale && film.status === "ready" && editorScope?.orgId === film.orgId && filmEditorChannelMatches(film.channelId, editorScope.channelId) ? (
                  <FilmEditorHandoff key={`${editorScope.userId}:${film.id}:${cell.assetId}:${editorScope.channel}`}
                    scope={editorScope} filmId={film.id} masterId={cell.assetId} />
                ) : null}
              </>
            ) : cell?.state === "failed" ? (
              // Words only (rule 3): where the recovery panel is offered, it is the one place that asks the server whether to retry.
              <>
                <p className="ll-note" data-testid="live-lane-remedy">{assemblyReasonText(cell.reason, w.assembly, recovery).remedy}</p>
                {assemblyReasonText(cell.reason, w.assembly, recovery).remedy === w.assembly.remedyNewProject
                  ? <NewProjectLinks filmId={film.id} testIdPrefix="live-lane" /> : null}
              </>
            ) : cell?.state === "unknown" ? (
              <p className="ll-note" data-testid="live-lane-unknown">{w.master.unknownNote}</p>
            ) : cell?.state === "pending" || cell?.state === "assembling" ? (
              <p className="ll-note" data-testid="live-lane-nofile">{w.master.noFile}</p>
            ) : null
          }
        />
      )}
    </section>
  );
}
