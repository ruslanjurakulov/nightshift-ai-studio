"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { filmSceneFromSearch, replaceFilmScene } from "@/lib/studio/workspaceNavigation";
import { createPortal } from "react-dom";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Activity, ArrowDownUp, ChevronDown, ChevronLeft, ChevronRight, Link2, Lock, Magnet, MousePointer2, Pause, Play, Repeat, Scissors, Search, SkipBack, SkipForward, SlidersHorizontal, ZoomIn } from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/Sheet";
import { TimecodeSeek } from "@/components/editor/TimecodeSeek";
import { TimelineMarkers, useTimelineMarkers, type TimelineMarkerScope } from "@/components/timeline/TimelineMarkers";
import { useI18n } from "@/lib/i18n/context";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import { useChannelPath } from "@/lib/channels-client";
import { BAR_SLOT_ID, ProjectBar } from "@/components/studio-canvas/StudioCanvas";
import { clock, scenesPatch, sceneToDraft, filmErrorFromResponse, type FilmScene } from "@/lib/films";
import {
  FPS,
  TRACKS,
  TRACK_BACKEND,
  chosenClip,
  chosenKeyframe,
  chosenShots,
  coerceTimelineFilm,
  keyAction,
  layoutTimeline,
  narrationTake,
  reorder,
  sceneAt,
  segmentAt,
  shortcutAllowed,
  timecode,
  type TimelineActor,
  type TimelineClip,
  type TimelineFilm,
  type TrackId,
} from "@/lib/studio/timeline";
import { StudioProjectPicker } from "@/components/studio-hub/StudioProjectPicker";
import { useMediaUrls, usePeaks, useTimelineFilm, type MediaUrls, type Peaks } from "./useTimelineData";
import { ScenePlanEdit } from "./ScenePlanEdit";
import { AssemblePanel } from "./AssemblePanel";
import "@/components/studio-canvas/studio-canvas.css";
import "./studio-timeline.css";

const ZOOMS = [8, 14, 22, 36, 60] as const;
const TRACK_TONE: Record<TrackId, string> = {
  V1: "var(--t-video)",
  A1: "var(--t-narr)",
  A2: "var(--t-music)",
  A3: "var(--t-sfx)",
  A4: "var(--t-amb)",
  C1: "var(--t-cap)",
};
/** Tracks whose sound the preview can play; A3/A4 have no backend, so their meters stay at rest. */
const METERED: readonly (TrackId | "main")[] = ["V1", "A1", "A2", "A3", "A4", "main"];
/** Tracks the preview really plays: only these have Mute/Solo. Only V1 has something to lock (dragging scenes). */
const AUDIBLE: readonly TrackId[] = ["V1", "A1", "A2"];
const NARROW = "(max-width: 760px)";
const NOTICE_MS = 3200;

function useMedia(query: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener?.("change", f);
    return () => mq.removeEventListener?.("change", f);
  }, [query]);
  return on;
}

/**
 * Nightshift Studio's Timeline (prototype docs/studio/prototype/studio-timeline-prototype.html): one project as an edit page.
 * Everything drawn is read: the scenes in their saved order (film_json); a scene whose every shot of the chosen version finished is as
 * long as the library measured its files, otherwise it is a dashed draft at its planned length; narration and music only when a file
 * exists; effects and ambience empty because nothing stores them. The browser edits only what a database function guards (scene order
 * and the project's music levels through save_film), and assembling is the server's quote → the person's confirmation → start_film.
 * No demo cursors, no sample clips, no client price.
 */
export function StudioTimeline({ filmStudio, filmId, actors, userId = null, initialSceneId = null }: { filmStudio: boolean; filmId: string | null; initialSceneId?: string | null; actors?: ReadonlyMap<string, TimelineActor[]>; userId?: string | null }) {
  const { t } = useI18n();
  const c = t.studioTimeline;
  const path = useChannelPath();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(BAR_SLOT_ID)), []);

  const { load, stale, reload, replace } = useTimelineFilm(filmStudio ? filmId : null);
  const film = load.state === "ready" && load.film.view.film.id === filmId ? load.film : null;
  const title = film?.view.film.title ?? c.timeline;
  const n = film?.view.scenes.length ?? 0;
  const sub = film ? `${n === 1 ? c.sceneCountOne : c.sceneCount.replace("{n}", String(n))} · ${film.view.film.aspect}` : c.label;
  const routeScene = filmSceneFromSearch(useSearchParams(), "timeline", filmId);
  const bar = <ProjectBar filmStudio={filmStudio} inline={!slot} view="timeline" title={title} sub={sub} filmId={filmId} />;
  const barEl = slot ? createPortal(bar, slot) : bar;
  const toPicker = (
    <Link className="cv-kbtn" href={path("/studio?view=timeline")}>
      {c.pickOpen}
    </Link>
  );

  let body: ReactNode;
  if (!filmStudio) body = <Empty title={c.closed} body={c.closedBody} testid="timeline-closed" />;
  else if (!filmId) body = <StudioProjectPicker view="timeline" />;
  else if (load.state === "loading" || (load.state === "ready" && load.film.view.film.id !== filmId)) body = <p className="cv-loading" role="status">{c.loading}</p>;
  else if (load.state === "missing") body = <Empty title={c.missing} body={c.missingBody} testid="timeline-missing" />;
  else if (load.state === "expired") body = <Empty title={c.sessionExpired} testid="timeline-expired" />;
  else if (load.state === "notFound") body = <Empty title={c.notFound} body={c.notFoundBody} testid="timeline-not-found" action={toPicker} />;
  else if (load.state === "error") body = <Empty title={c.readFailed} testid="timeline-error" action={<button type="button" className="cv-kbtn" onClick={() => void reload()}>{c.retry}</button>} />;
  else body = <Editor key={`${userId ?? ""}:${filmId}`} film={load.film} userId={userId} initialSceneId={routeScene === undefined ? initialSceneId : routeScene} stale={stale} onSaved={replace} onReload={() => void reload()} actors={actors} />;

  return (
    <div className="cv-root tl-root" data-studio-canvas="" data-studio-timeline="">
      {barEl}
      {body}
    </div>
  );
}

function Empty({ title, body, action, testid }: { title: string; body?: string; action?: ReactNode; testid: string }) {
  return (
    <div className="tl-empty" role="status" data-testid={testid}>
      <h1>{title}</h1>
      {body && <p>{body}</p>}
      {action}
    </div>
  );
}

// ── the edit page ─────────────────────────────────────────────────────────────

type Mix = Record<TrackId, { m: boolean; s: boolean; lock: boolean }>;
const MIX0: Mix = { V1: { m: false, s: false, lock: false }, A1: { m: false, s: false, lock: false }, A2: { m: false, s: false, lock: false }, A3: { m: false, s: false, lock: false }, A4: { m: false, s: false, lock: false }, C1: { m: false, s: false, lock: false } };

/** What a save to the project is doing: one at a time, so a level and a reorder never race on the same version (Lens M5). */
type Busy = null | "reorder" | "gain" | "scene";
type LevelKey = "music_gain_db" | "duck_db";
type LevelChanges = Partial<Record<LevelKey, number>>;
type MusicControls = {
  values: Record<LevelKey, number | null>;
  disabled: boolean;
  onChange: (key: LevelKey, db: number) => void;
};

function Editor({ film, userId, initialSceneId, stale, onSaved, onReload, actors }: { film: TimelineFilm; userId: string | null; initialSceneId: string | null; stale: boolean; onSaved: (raw: unknown) => void; onReload: () => void; actors?: ReadonlyMap<string, TimelineActor[]> }) {
  const path = useChannelPath();
  const { t, fmt, locale } = useI18n();
  const c = t.studioTimeline;
  const statusWord = (s: string) => (filmStudioStrings(locale).status as Record<string, string>)[s] ?? s;
  const view = film.view;
  const narrow = useMedia(NARROW);

  // Every asset the page may show: every chosen shot and key frame, the narration and the music.
  const assetIds = useMemo(() => {
    const ids: string[] = [];
    for (const s of view.scenes) {
      const takes = film.sceneTakes.get(s.id) ?? [];
      for (const shot of chosenShots(s, takes) ?? []) if (shot.resultAssetId) ids.push(shot.resultAssetId);
      const key = chosenKeyframe(s, takes);
      if (key?.resultAssetId) ids.push(key.resultAssetId);
    }
    const narr = narrationTake(film);
    if (narr?.resultAssetId) ids.push(narr.resultAssetId);
    if (film.musicAssetId && !film.musicMissing) ids.push(film.musicAssetId);
    return ids;
  }, [film, view.scenes]);
  const media = useMediaUrls(assetIds);
  const layout = useMemo(() => layoutTimeline(film, media.durations), [film, media.durations]);
  const { clips, duration } = layout;

  const [selected, setSelected] = useState<string | null>(null);
  const [zoom, setZoom] = useState(2);
  const [mix, setMix] = useState<Mix>(MIX0);
  const [notice, setNotice] = useState<string | null>(null);
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const id of all) window.clearTimeout(id);
      all.clear();
    };
  }, []);
  const say = useCallback((s: string) => {
    setNotice(s);
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      setNotice((n) => (n === s ? null : n));
    }, NOTICE_MS);
    timers.current.add(id);
  }, []);
  const [marks, setMarks] = useState<{ in: number | null; out: number | null }>({ in: null, out: null });
  const pps = ZOOMS[zoom];
  const scroller = useRef<HTMLDivElement>(null);
  const markerScope = useMemo<TimelineMarkerScope | null>(() => userId && view.film.orgId ? {
    kind: "film", projectId: view.film.id, orgId: view.film.orgId, userId,
  } : null, [userId, view.film.id, view.film.orgId]);
  const markerModel = useTimelineMarkers(markerScope, FPS, duration);

  const p = usePlayback({ clips, duration, film, media: media.urls, mix, onMediaError: media.refresh });
  const revealTime = useCallback((seconds: number, clipLength = 0) => {
    const el = scroller.current;
    if (!el || !el.clientWidth) return;
    const x = 8 + seconds * pps;
    const visibleClip = Math.min(clipLength * pps, el.clientWidth / 2);
    if (x < el.scrollLeft + 8 || x + visibleClip > el.scrollLeft + el.clientWidth - 8) {
      // Leave enough of the selected clip visible to identify it, even after a long-distance jump.
      el.scrollLeft = Math.max(0, x - Math.max(8, el.clientWidth / 5));
    }
  }, [pps]);
  const writtenScene = useRef<string | null | undefined>(undefined);
  function pinScene(id: string | null) {
    if (replaceFilmScene(path("/studio"), "timeline", view.film.id, id)) writtenScene.current = id;
  }
  const seekFromControl = (seconds: number) => {
    p.seek(seconds);
    pinScene(sceneAt(clips, Math.max(0, Math.min(duration, seconds)))?.sceneId ?? null);
  };
  const seekAndReveal = (seconds: number) => {
    seekFromControl(seconds);
    revealTime(seconds);
  };
  const seekPrecisely = (seconds: number) => {
    p.pause();
    seekAndReveal(seconds);
  };
  const seek = p.seek;
  const showClip = useCallback((clip: TimelineClip) => {
    setSelected(clip.id);
    seek(clip.start);
    revealTime(clip.start, clip.length);
  }, [seek, revealTime]);

  const lastHandoff = useRef<string | null>(null);
  useLayoutEffect(() => {
    // The editor mounts only after its project is loaded. Polling must never move someone away from a later manual choice.
    if (initialSceneId === lastHandoff.current) return;
    lastHandoff.current = initialSceneId;
    const local = writtenScene.current;
    writtenScene.current = undefined;
    // A manual selection already placed the viewer, possibly mid-scene. Do not seek back to its first frame.
    if (!initialSceneId || initialSceneId === local) return;
    const target = clips.find((clip) => clip.track === "V1" && clip.sceneId === initialSceneId);
    if (target) showClip(target);
  }, [initialSceneId, clips, showClip]);

  const sel = clips.find((x) => x.id === selected) ?? null;
  const cur = sceneAt(clips, p.t);
  const vClips = clips.filter((x) => x.track === "V1");
  const curIndex = cur ? vClips.indexOf(cur) : -1;

  // Keyboard: only on the page or the timeline's own surfaces, never while typing, on a button or in the inspector.
  const inspectorRef = useRef<HTMLElement>(null);
  const pRef = useRef(p);
  pRef.current = p;
  const manualSeek = useRef(seekFromControl);
  manualSeek.current = seekFromControl;
  const addMarker = useRef(markerModel.add);
  addMarker.current = markerModel.add;
  // Added in the commit that draws the page (a layout effect), so a key pressed the moment it is on screen is heard: as a passive
  // effect it could be added after that press (the CI flakes on #824).
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const a = keyAction(e);
      if (!a) return;
      // Scrubbing or committing a timecode leaves focus on its control. M can mark that position directly.
      const markingPosition = a === "addMarker" && e.target instanceof Element && e.target.matches(".tl-ruler, .tl-tc [data-timecode-trigger]");
      if (!markingPosition && !shortcutAllowed(e.target, inspectorRef.current)) return;
      if (a === "addMarker" && (e.repeat || !markerScope || duration <= 0)) return;
      e.preventDefault();
      const p = pRef.current;
      if (a === "toggle") p.toggle();
      else if (a === "pause") p.pause();
      else if (a === "forward") p.play();
      else if (a === "back") manualSeek.current(p.tRef.current - 1);
      else if (a === "prevFrame") manualSeek.current(p.tRef.current - 1 / FPS);
      else if (a === "nextFrame") manualSeek.current(p.tRef.current + 1 / FPS);
      else if (a === "markIn") setMarks((m) => ({ ...m, in: p.tRef.current }));
      else if (a === "markOut") setMarks((m) => ({ ...m, out: p.tRef.current }));
      else if (a === "addMarker") addMarker.current(p.tRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [markerScope, duration]);

  const [busy, setBusy] = useState<Busy>(null);
  const busyRef = useRef<Busy>(null);
  const claim = (b: Exclude<Busy, null>) => {
    if (busyRef.current) return false;
    busyRef.current = b;
    setBusy(b);
    return true;
  };
  const release = () => {
    busyRef.current = null;
    setBusy(null);
  };

  const patchFilm = useCallback(
    async (patch: Record<string, unknown>, version = view.film.version) => {
      const res = await fetch(`/api/films/${encodeURIComponent(view.film.id)}`, {
        method: "PATCH",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, patch }),
      });
      const json: unknown = await res.json().catch(() => null);
      return { res, json };
    },
    [view.film.id, view.film.version],
  );

  // Reorder: save_film with the whole ordered list (0166 checks the editor role and the version; a stale version is refused).
  const reorderable = view.editable && !mix.V1.lock && busy === null;
  const moveScene = useCallback(
    async (from: number, to: number) => {
      if (!view.editable) {
        say(fmt(c.reorderLocked, { status: statusWord(view.film.status) }));
        return;
      }
      if (from === to || to < 0 || to >= view.scenes.length || !claim("reorder")) return;
      const order = reorder(view.scenes, from, to);
      const saved = new Map<string, FilmScene>(view.scenes.map((s) => [s.id, s]));
      try {
        const { res, json } = await patchFilm({ scenes: scenesPatch(order.map(sceneToDraft), saved) });
        if (res.ok) {
          onSaved((json as { film?: unknown } | null)?.film);
          say(c.moved);
        } else {
          const e = filmErrorFromResponse(res.status, json);
          if (e.error === "film_changed") {
            say(c.changedElsewhere);
            onReload();
          } else say(e.detail ? `${c.moveFailed}: ${e.detail}` : c.moveFailed);
        }
      } catch {
        say(c.moveFailed);
      } finally {
        release();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, patchFilm, onSaved, onReload, say, c],
  );

  // Keep pending levels in the editor. The inspector can unmount its sliders while the project stays open.
  const [pendingLevels, setPendingLevels] = useState<LevelChanges | null>(null);
  const queueLevel = (key: LevelKey, db: number) =>
    setPendingLevels((changes) => ({ ...changes, [key]: db }));
  const saveLevels = async (levels: LevelChanges) => {
    if (!view.editable) return;
    const patch = { ...levels };
    if (patch.music_gain_db === film.musicGainDb) delete patch.music_gain_db;
    if (patch.duck_db === film.duckDb) delete patch.duck_db;
    if (Object.keys(patch).length === 0) return;

    if (!claim("gain")) {
      say(c.levelBusy);
      return;
    }
    try {
      const { res, json } = await patchFilm(patch);
      if (res.ok) {
        const raw = (json as { film?: unknown } | null)?.film;
        const saved = coerceTimelineFilm(raw);
        if (saved?.view.film.id === view.film.id
          && (patch.music_gain_db === undefined || saved.musicGainDb === patch.music_gain_db)
          && (patch.duck_db === undefined || saved.duckDb === patch.duck_db)) {
          onSaved(raw);
          say(c.levelSaved);
          return;
        }
        onReload();
      } else if (filmErrorFromResponse(res.status, json).error === "film_changed") onReload();
      say(c.levelSaveFailed);
    } catch {
      say(c.levelSaveFailed);
    } finally {
      release();
    }
  };
  const saveLevelsRef = useRef(saveLevels);
  saveLevelsRef.current = saveLevels;
  useEffect(() => {
    if (!pendingLevels) return;
    const timer = window.setTimeout(() => {
      void saveLevelsRef.current(pendingLevels).finally(() => {
        setPendingLevels((current) => current === pendingLevels ? null : current);
      });
    }, LEVEL_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [pendingLevels]);

  const musicControls: MusicControls = {
    values: { music_gain_db: pendingLevels?.music_gain_db ?? film.musicGainDb, duck_db: pendingLevels?.duck_db ?? film.duckDb },
    disabled: !view.editable || busy !== null,
    onChange: queueLevel,
  };
  const audioStatus = pendingLevels ? c.levelSaving
    : notice === c.levelSaved || notice === c.levelSaveFailed || notice === c.levelBusy ? notice
    : null;

  const seg = segmentAt(cur, p.t);
  const curUrls = seg ? media.urls.get(seg.assetId) : undefined;
  const curScene = cur?.sceneId ? view.scenes.find((s) => s.id === cur.sceneId) : undefined;
  const curThumb = thumbSource(curScene, film, media.urls);
  const caption = clips.find((x) => x.track === "C1" && cur && x.sceneId === cur.sceneId)?.label ?? null;
  const selIndex = sel?.track === "V1" ? vClips.indexOf(sel) : -1;

  const pickClip = (clip: TimelineClip) => {
    showClip(clip);
    pinScene(clip.sceneId ?? null);
  };
  const library = { film, clips, media: media.urls, selected, onPick: pickClip, onThumbError: media.refreshThumbnail };
  const scenePosition = curIndex >= 0 ? fmt(c.sceneOf, { n: pad(curIndex + 1), m: pad(vClips.length) }) : c.noScenes;

  const transport = (
    <div className="tl-trans" role="group" aria-label={c.viewer}>
      <button type="button" className="tl-tkey" onClick={() => seekAndReveal(0)} aria-label={c.start} title={c.start}>
        <SkipBack aria-hidden className="size-4" />
      </button>
      <button type="button" className="tl-tkey is-play" onClick={p.toggle} aria-label={p.playing ? c.pause : c.play} aria-pressed={p.playing} data-testid="play" disabled={duration <= 0}>
        {p.playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}
      </button>
      <button type="button" className="tl-tkey" onClick={() => p.setLoop(!p.loop)} aria-pressed={p.loop} aria-label={c.loop} title={c.loop}>
        <Repeat aria-hidden className="size-4" />
      </button>
      <button type="button" className="tl-tkey" onClick={() => seekAndReveal(duration)} aria-label={c.end} title={c.end}>
        <SkipForward aria-hidden className="size-4" />
      </button>
    </div>
  );

  const soon = () => say(c.notAvailable);
  // One Assemble panel: in the inspector's footer on a desk, in the bottom bar on a phone (Lens: it was mounted twice).
  const assemble = <AssemblePanel compact={narrow} filmId={view.film.id} orgId={view.film.orgId} version={view.film.version} editable={view.editable} status={view.film.status} voice={view.film.voice} onStarted={onReload} />;

  return (
    <div className="tl-page">
      <p className="sr-only" role="status" aria-live="polite">
        {notice}
      </p>
      {notice && <p className="cv-toast">{notice}</p>}
      <div className="tl-upper">
        {!narrow && <LibraryPanel {...library} />}
        <section className="tl-viewer" aria-label={c.viewer} data-tl-surface="">
          <div className="tl-monitor-stage">
            <div className="tl-screen" data-empty={!curUrls?.play && !curThumb ? "" : undefined} style={{ "--tl-frame-ratio": view.film.aspect.replace(":", " / ") } as CSSProperties} data-testid="viewer">
              <video ref={p.videoRef} className="tl-video" playsInline preload="auto" hidden={!curUrls?.play} onError={() => seg && media.refresh(seg.assetId)} />
              {/* A signed, short-lived link to the project's own file: nothing for next/image to optimise or cache. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {!curUrls?.play && curThumb && <img className="tl-still" src={curThumb.url} alt="" onError={() => media.refreshThumbnail(curThumb.assetId, curThumb.url)} />}
              {/* A shot scene whose file cannot be shown here is said so; it is never called a draft. */}
              {!curUrls?.play && !curThumb && cur && !cur.draft && (
                <div className="tl-draftscreen is-shot" data-testid="viewer-unavailable">
                  <b>{curUrls?.failed ? c.previewFailed : curUrls?.unavailable ? c.previewUnavailable : c.previewLoading}</b>
                </div>
              )}
              {!curUrls?.play && !curThumb && (!cur || cur.draft) && (
                <div className="tl-draftscreen" data-testid="viewer-draft">
                  <b>{vClips.length === 0 ? c.noScenes : c.draftScreen}</b>
                  {vClips.length > 0 && <span>{c.draftScreenBody}</span>}
                </div>
              )}
              {cur && <span className="tl-sc">{cur.label}</span>}
              {caption && <span className="tl-cap">{caption}</span>}
            </div>
          </div>
          <div className="tl-vmeta" data-testid="viewer-meta">
            <span>{timecode(p.t)}</span>
            <span>{view.film.aspect}</span>
            {narrow && vClips.length > 0
              ? <MobileScenePicker library={library} position={scenePosition} currentClip={cur?.id} />
              : <span>{scenePosition}</span>}
            <ScenePlanEdit view={view} scene={curScene} busy={busy !== null} stale={stale}
              pause={p.pause} reload={onReload} save={async (id, version, changes) => {
                if (view.film.version !== version || !view.scenes.some(s => s.id === id)) return { error: "film_changed" };
                if (!claim("scene")) return { error: "failed" };
                try {
                  // save_film takes all scene IDs in order; missing fields on an existing scene keep their stored values.
                  const scenes = view.scenes.map(s => s.id === id ? { id, ...changes } : { id: s.id });
                  const { res, json } = await patchFilm({ scenes }, version);
                  if (!res.ok) return filmErrorFromResponse(res.status, json);
                  const raw = (json as { film?: unknown } | null)?.film;
                  const updated = coerceTimelineFilm(raw);
                  if (updated?.view.film.id !== view.film.id || updated.view.film.version <= version) {
                    onReload();
                    return { error: "failed" };
                  }
                  onSaved(raw);
                  say(c.sceneEdit.saved);
                  return null;
                } finally {
                  release();
                }
              }} />
            {cur?.sceneId && (
              <Link className="tl-live-scene" href={path(`/studio?view=live&film=${view.film.id}&scene=${cur.sceneId}`)}
                aria-label={fmt(c.sceneInLive, { scene: cur.label })} title={fmt(c.sceneInLive, { scene: cur.label })}>
                <Activity aria-hidden size={16} />{t.studioLive.label}
              </Link>
            )}
          </div>
          {transport}
        </section>
        {!narrow && <Inspector refEl={inspectorRef} film={film} clip={sel} musicControls={musicControls} statusWord={statusWord} footer={assemble} />}
      </div>

      <div className="tl-trow">
        <div className="tl-tc" data-testid="timecode">
          <TimecodeSeek value={p.t} total={duration} fps={FPS} onSeek={seekPrecisely} />
        </div>
        <div className="tl-tools" role="toolbar" aria-label={c.tools}>
          <ToolKey label={c.toolSelect} pressed onClick={() => undefined}>
            <MousePointer2 aria-hidden className="size-4" />
          </ToolKey>
          <ToolKey label={`${c.toolBlade} · ${c.notAvailable}`} soon onClick={soon}>
            <Scissors aria-hidden className="size-4" />
          </ToolKey>
          <ToolKey label={`${c.toolSnap} · ${c.notAvailable}`} soon onClick={soon}>
            <Magnet aria-hidden className="size-4" />
          </ToolKey>
          <ToolKey label={`${c.toolLink} · ${c.notAvailable}`} soon onClick={soon}>
            <Link2 aria-hidden className="size-4" />
          </ToolKey>
          <TimelineMarkers model={markerModel} locale={locale} position={p.t} onSeek={seekPrecisely} />
          <ToolKey label={c.toolZoom} onClick={() => setZoom((z) => (z + 1) % ZOOMS.length)}>
            <ZoomIn aria-hidden className="size-4" />
          </ToolKey>
          {/* Reordering without dragging (WCAG 2.5.7), and the only way on a touch screen, where a swipe scrolls. */}
          {selIndex >= 0 && (
            <span className="tl-move" role="group" aria-label={c.reorderHint}>
              <ToolKey label={c.moveEarlier} disabled={!reorderable || selIndex === 0} onClick={() => void moveScene(selIndex, selIndex - 1)} testid="move-earlier">
                <ChevronLeft aria-hidden className="size-4" />
              </ToolKey>
              <ToolKey label={c.moveLater} disabled={!reorderable || selIndex === vClips.length - 1} onClick={() => void moveScene(selIndex, selIndex + 1)} testid="move-later">
                <ChevronRight aria-hidden className="size-4" />
              </ToolKey>
            </span>
          )}
        </div>
        <span className="tl-chip" data-testid="planned-chip">{fmt(c.plannedChip, { t: clock(layout.planned) })}</span>
      </div>

      <div className="tl-lower">
        <div className="tl-hdrs" role="rowgroup" aria-label={c.tracks}>
          <div className="tl-hgap">{c.tracks}</div>
          {TRACKS.map((id) => {
            const audible = AUDIBLE.includes(id);
            const soonLabel = (s: string) => `${s} · ${c.notAvailable}`;
            return (
              <div key={id} className="tl-th" style={{ "--c": TRACK_TONE[id] } as CSSProperties}>
                <span className="tl-id">{id}</span>
                <span className="tl-tn">{c.track[id]}</span>
                <span className="tl-ms">
                  <button type="button" className={mix[id].m ? "on-m" : ""} aria-pressed={mix[id].m} disabled={!audible} title={audible ? undefined : soonLabel(c.notAvailable)} aria-label={audible ? fmt(c.muteTrack, { t: c.track[id] }) : soonLabel(fmt(c.muteTrack, { t: c.track[id] }))} onClick={() => setMix((m) => ({ ...m, [id]: { ...m[id], m: !m[id].m } }))}>M</button>
                  <button type="button" className={mix[id].s ? "on-s" : ""} aria-pressed={mix[id].s} disabled={!audible} title={audible ? undefined : soonLabel(c.notAvailable)} aria-label={audible ? fmt(c.soloTrack, { t: c.track[id] }) : soonLabel(fmt(c.soloTrack, { t: c.track[id] }))} onClick={() => setMix((m) => ({ ...m, [id]: { ...m[id], s: !m[id].s } }))}>S</button>
                  <button type="button" className={mix[id].lock ? "on-l" : ""} aria-pressed={mix[id].lock} disabled={id !== "V1"} aria-label={id === "V1" ? fmt(c.lockTrack, { t: c.track[id] }) : soonLabel(fmt(c.lockTrack, { t: c.track[id] }))} onClick={() => setMix((m) => ({ ...m, [id]: { ...m[id], lock: !m[id].lock } }))}>
                    <Lock aria-hidden className="size-3" />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
        <Lanes
          clips={clips}
          duration={duration}
          pps={pps}
          t={p.t}
          marks={marks}
          pointMarkers={markerModel.markers}
          scroller={scroller}
          selected={selected}
          media={media.urls}
          film={film}
          reorderable={reorderable}
          onSelect={setSelected}
          onActivate={(clip) => {
            if (clip.sceneId) pickClip(clip);
            else setSelected(clip.id);
          }}
          onSeek={seekFromControl}
          onMove={(from, to) => void moveScene(from, to)}
          onLocked={() => say(fmt(c.reorderLocked, { status: statusWord(view.film.status) }))}
          onThumbError={media.refreshThumbnail}
          actors={actors}
        />
        <Mixer levels={p.levels} film={film} />
      </div>

      <div className="tl-phonebar">
        {narrow && <MobileAudioSettings film={film} controls={musicControls} status={audioStatus} statusWord={statusWord} />}
        {transport}
        {narrow ? assemble : null}
      </div>
      {stale && <span className="tl-stale" role="status">{c.readFailed}</span>}
    </div>
  );
}

/** play() is a promise in browsers and undefined in some test DOMs; a refused autoplay is not an error to show. */
function safePlay(el: HTMLMediaElement) {
  try {
    const p = el.play() as Promise<void> | undefined;
    p?.catch(() => undefined);
  } catch {
    // Not playable here.
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The thumbnail a scene shows, and the asset it comes from: the clip's, else the keyframe's. One choice for both, so a broken
 * picture refreshes the link of the asset actually shown (Lens round 4: a keyframe thumb used to refresh the clip instead).
 */
function thumbSource(scene: FilmScene | undefined, film: TimelineFilm, urls: ReadonlyMap<string, MediaUrls>): { assetId: string; url: string } | null {
  if (!scene) return null;
  const takes = film.sceneTakes.get(scene.id) ?? [];
  for (const take of [chosenClip(scene, takes), chosenKeyframe(scene, takes)]) {
    const url = take?.resultAssetId ? urls.get(take.resultAssetId)?.thumb : null;
    if (take?.resultAssetId && url) return { assetId: take.resultAssetId, url };
  }
  return null;
}

function ToolKey({ label, pressed, soon, disabled, onClick, testid, children }: { label: string; pressed?: boolean; soon?: boolean; disabled?: boolean; onClick: () => void; testid?: string; children: ReactNode }) {
  return (
    <button type="button" className={soon ? "tl-tool is-soon" : "tl-tool"} aria-pressed={pressed} aria-disabled={soon || undefined} disabled={disabled} title={label} aria-label={label} onClick={onClick} data-testid={testid}>
      {children}
    </button>
  );
}

// ── playback ─────────────────────────────────────────────────────────────────

/**
 * The preview clock. Where a scene's shots were measured by the library, the playing shot's own currentTime drives the playhead and
 * the next shot follows; elsewhere (a draft, or a shot scene whose lengths are not known) real time does, so the clock never jumps at a
 * block's end. Narration and music play from their own files, kept at the playhead. Meters read the real signal through an
 * AnalyserNode once the person pressed play (an AudioContext needs that gesture), and rest at zero when nothing plays.
 */
function usePlayback({ clips, duration, film, media, mix, onMediaError }: { clips: TimelineClip[]; duration: number; film: TimelineFilm; media: ReadonlyMap<string, MediaUrls>; mix: Mix; onMediaError: (id: string) => void }) {
  const [t, setT] = useState(0);
  const tRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  const [loop, setLoop] = useState(false);
  const loopRef = useRef(false);
  loopRef.current = loop;
  const videoRef = useRef<HTMLVideoElement>(null);
  const narrEl = useRef<HTMLAudioElement | null>(null);
  const musicEl = useRef<HTMLAudioElement | null>(null);
  const [levels, setLevels] = useState<Record<string, number>>({});
  const graph = useRef<{ ctx: AudioContext; an: Record<string, AnalyserNode> } | null>(null);

  const narr = clips.find((x) => x.track === "A1");
  const music = clips.find((x) => x.track === "A2");
  const narrUrl = narr?.assetId ? (media.get(narr.assetId)?.play ?? null) : null;
  const musicUrl = music?.assetId ? (media.get(music.assetId)?.play ?? null) : null;

  // The audio elements live outside React's tree (no markup to lay out); one each, so a MediaElementSource is made once.
  useEffect(() => {
    narrEl.current ??= new Audio();
    musicEl.current ??= new Audio();
    const a = narrEl.current;
    const m = musicEl.current;
    if (narrUrl && a.src !== new URL(narrUrl, location.href).href) a.src = narrUrl;
    if (!narrUrl) a.removeAttribute("src");
    if (musicUrl && m.src !== new URL(musicUrl, location.href).href) m.src = musicUrl;
    if (!musicUrl) m.removeAttribute("src");
    const errN = () => narr?.assetId && onMediaError(narr.assetId);
    const errM = () => music?.assetId && onMediaError(music.assetId);
    a.addEventListener("error", errN);
    m.addEventListener("error", errM);
    return () => {
      a.removeEventListener("error", errN);
      m.removeEventListener("error", errM);
    };
  }, [narrUrl, musicUrl, narr?.assetId, music?.assetId, onMediaError]);

  // What a person hears: solo wins over mute; the project's music level (films.music_gain_db) is applied to the music.
  const anySolo = TRACKS.some((id) => mix[id].s);
  const audible = (id: TrackId) => (anySolo ? mix[id].s : !mix[id].m);
  const musicVol = film.musicGainDb === null ? 1 : Math.pow(10, film.musicGainDb / 20);
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = !audible("V1");
    if (narrEl.current) narrEl.current.muted = !audible("A1");
    if (musicEl.current) {
      musicEl.current.muted = !audible("A2");
      musicEl.current.volume = Math.min(1, Math.max(0, musicVol));
    }
  });

  const curSeg = segmentAt(sceneAt(clips, t), t);
  const curUrl = curSeg ? (media.get(curSeg.assetId)?.play ?? null) : null;

  const syncMedia = useCallback(
    (at: number, play: boolean, precise = !play) => {
      const v = videoRef.current;
      const seg = segmentAt(sceneAt(clips, at), at);
      const url = seg ? (media.get(seg.assetId)?.play ?? null) : null;
      if (v) {
        if (url && seg) {
          const abs = new URL(url, location.href).href;
          if (v.src !== abs) v.src = url;
          if (Math.abs(v.currentTime - seg.offset) > (precise ? 1e-6 : 0.25)) {
            try {
              v.currentTime = seg.offset;
            } catch {
              // Not seekable yet; the clock goes on by real time until it is.
            }
          }
          if (play) safePlay(v);
          else v.pause();
        } else {
          v.pause();
        }
      }
      for (const [el, clip] of [
        [narrEl.current, narr],
        [musicEl.current, music],
      ] as const) {
        if (!el || !el.src || !clip) continue;
        const local = at - clip.start;
        if (local < 0 || local >= clip.length) {
          el.pause();
          continue;
        }
        if (Math.abs(el.currentTime - local) > (precise ? 1e-6 : 0.3)) {
          try {
            el.currentTime = local;
          } catch {
            /* not seekable yet */
          }
        }
        if (play) safePlay(el);
        else el.pause();
      }
    },
    [clips, media, narr, music],
  );

  const ensureGraph = useCallback(() => {
    if (graph.current || typeof window === "undefined") return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    try {
      const ctx = new Ctx();
      const main = ctx.createAnalyser();
      main.fftSize = 512;
      main.connect(ctx.destination);
      const an: Record<string, AnalyserNode> = { main };
      const wire = (el: HTMLMediaElement | null, id: TrackId) => {
        if (!el) return;
        const node = ctx.createAnalyser();
        node.fftSize = 512;
        ctx.createMediaElementSource(el).connect(node);
        node.connect(main);
        an[id] = node;
      };
      wire(videoRef.current, "V1");
      wire(narrEl.current, "A1");
      wire(musicEl.current, "A2");
      graph.current = { ctx, an };
    } catch {
      // No metering in this browser: the meters stay at rest, the preview still plays.
    }
  }, []);

  const seek = useCallback(
    (to: number) => {
      const at = Math.min(Math.max(0, to), Math.max(0, duration));
      tRef.current = at;
      setT(at);
      syncMedia(at, playingRef.current, true);
    },
    [duration, syncMedia],
  );

  const play = useCallback(() => {
    if (duration <= 0) return;
    ensureGraph();
    void graph.current?.ctx.resume().catch(() => undefined);
    if (tRef.current >= duration) tRef.current = 0;
    playingRef.current = true;
    setPlaying(true);
    syncMedia(tRef.current, true);
  }, [duration, ensureGraph, syncMedia]);

  const pause = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    syncMedia(tRef.current, false);
  }, [syncMedia]);

  const toggle = useCallback(() => (playingRef.current ? pause() : play()), [play, pause]);

  useLayoutEffect(() => {
    // A refreshed project can remove the scene currently under the playhead.
    if (tRef.current <= duration && (duration > 0 || !playingRef.current)) return;
    if (playingRef.current) pause();
    seek(duration);
  }, [duration, pause, seek]);

  // The clock.
  const segKey = useRef<string | null>(null);
  useEffect(() => {
    if (!playing) {
      setLevels({});
      return;
    }
    let raf = 0;
    let last = performance.now();
    const buf = new Uint8Array(512);
    const frame = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const seg = segmentAt(sceneAt(clips, tRef.current), tRef.current);
      const v = videoRef.current;
      let next = tRef.current + dt;
      // Only a MEASURED shot may drive the clock: its file's length is known, so its end is the next shot's start (Lens H1).
      if (seg?.measured && seg.segment && v && !v.paused && v.readyState >= 2 && v.src) {
        // The piece shown is [inPoint, inPoint + length) of its file: past its out-point the next piece (or scene) starts.
        const sg = seg.segment;
        next = v.ended || v.currentTime >= sg.inPoint + sg.length - 0.02 ? sg.start + sg.length : sg.start + Math.max(0, v.currentTime - sg.inPoint);
      }
      if (next >= duration) {
        if (loopRef.current) next = 0;
        else {
          tRef.current = duration;
          setT(duration);
          pause();
          return;
        }
      }
      tRef.current = next;
      setT(next);
      const nowSeg = segmentAt(sceneAt(clips, next), next);
      const k = nowSeg ? `${nowSeg.assetId}@${nowSeg.segment?.start ?? sceneAt(clips, next)?.id}` : null;
      if (k !== segKey.current) {
        segKey.current = k;
        syncMedia(next, true);
      }
      const g = graph.current;
      if (g) {
        const out: Record<string, number> = {};
        for (const [key, node] of Object.entries(g.an)) {
          node.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const x = (buf[i] - 128) / 128;
            sum += x * x;
          }
          out[key] = Math.min(1, Math.sqrt(sum / buf.length) * 2.2);
        }
        setLevels(out);
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, clips, duration, pause, syncMedia]);

  // A newly signed link for the shot under the playhead: load it at the playhead.
  useEffect(() => {
    syncMedia(tRef.current, playingRef.current);
    const video = videoRef.current;
    const onReady = () => { if (!playingRef.current) syncMedia(tRef.current, false); };
    video?.addEventListener("loadedmetadata", onReady);
    return () => video?.removeEventListener("loadedmetadata", onReady);
  }, [curUrl, narrUrl, musicUrl, syncMedia]);

  useEffect(
    () => () => {
      narrEl.current?.pause();
      musicEl.current?.pause();
      void graph.current?.ctx.close().catch(() => undefined);
    },
    [],
  );

  return { t, tRef, playing, loop, setLoop, play, pause, toggle, seek, videoRef, levels };
}

// ── library ──────────────────────────────────────────────────────────────────

type LibraryProps = {
  film: TimelineFilm;
  clips: TimelineClip[];
  media: ReadonlyMap<string, MediaUrls>;
  selected: string | null;
  onPick: (clip: TimelineClip) => void;
  onThumbError: (assetId: string, url: string) => void;
};

function MobileScenePicker({ library, position, currentClip }: { library: LibraryProps; position: string; currentClip?: string }) {
  const { t } = useI18n();
  const c = t.studioTimeline;
  const [open, setOpen] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button className="tl-scene-trigger" type="button" aria-label={`${c.jumpToScene} · ${position}`}>
          {position}<ChevronDown size={15} aria-hidden />
        </button>
      </SheetTrigger>
      <SheetContent ref={sheet} side="bottom" className="tl-scene-dialog" closeLabel={t.studioCanvas.inspector.close} aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          const row = sheet.current?.querySelector<HTMLButtonElement>('.tl-libitem[aria-current="true"]');
          if (row) {
            event.preventDefault();
            row.focus();
          }
        }}>
        <SheetTitle>{c.jumpToScene}</SheetTitle>
        <LibraryPanel {...library} scenesOnly selected={currentClip ?? null} onPick={(clip) => {
          library.onPick(clip);
          setOpen(false);
        }} />
      </SheetContent>
    </Sheet>
  );
}

function LibraryPanel({ film, clips, media, selected, onPick, onThumbError, scenesOnly = false }: LibraryProps & { scenesOnly?: boolean }) {
  const { t, fmt, locale } = useI18n();
  const c = t.studioTimeline;
  const [tab, setTab] = useState<"library" | "effects" | "sound">("library");
  const [q, setQ] = useState("");
  const [byName, setByName] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const words = q.trim().normalize("NFC").toLocaleLowerCase(locale);
  const ordinal = /^\d+$/.test(words) ? Number(words) : null;
  const scenes = new Map(film.view.scenes.map((s) => [s.id, s]));
  const sceneTitle = (clip: TimelineClip) => (clip.sceneId && scenes.get(clip.sceneId)?.title) || clip.label;
  const matches = (value: string) => value.normalize("NFC").toLocaleLowerCase(locale).includes(words);
  const v1 = clips.filter((x) => x.track === "V1")
    .filter((clip, index) => {
      const scene = scenes.get(clip.sceneId ?? "");
      if (index + 1 === ordinal || matches(sceneTitle(clip))) return true;
      return ordinal === null && scene && (matches(scene.narration) || matches(scene.visualPrompt));
    });
  if (byName) v1.sort((a, b) => sceneTitle(a).localeCompare(sceneTitle(b), locale));
  const narr = clips.find((x) => x.track === "A1");
  const music = clips.find((x) => x.track === "A2");

  const Container = scenesOnly ? "section" : "aside";
  return (
    <Container className={scenesOnly ? "tl-scene-library" : "tl-lib"} aria-label={scenesOnly ? c.track.V1 : c.tabLibrary}>
      {!scenesOnly && <div className="tl-tabs" role="tablist">
        {(["library", "effects", "sound"] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            {k === "library" ? c.tabLibrary : k === "effects" ? c.tabEffects : c.tabSound}
          </button>
        ))}
      </div>}
      {tab === "library" ? (
        <>
          <div className="tl-libtools">
            <label className="tl-search">
              <Search aria-hidden className="size-4" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={scenesOnly ? c.findScene : c.search} aria-label={scenesOnly ? c.findScene : c.search}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || !v1.length) return;
                  if (e.key === "Enter" && words && v1.length === 1) {
                    e.preventDefault();
                    onPick(v1[0]);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    listRef.current?.querySelector("button")?.focus();
                  }
                }} />
            </label>
            <button type="button" className="cv-kbtn tl-sq" aria-pressed={byName} onClick={() => setByName((b) => !b)} aria-label={`${c.sort}: ${byName ? c.sortName : c.sortOrder}`} title={byName ? c.sortName : c.sortOrder}>
              <ArrowDownUp aria-hidden className="size-4" />
            </button>
          </div>
          <ul className="tl-liblist" ref={listRef}>
            {!scenesOnly && <li className="tl-gh">{c.groupClips}</li>}
            {v1.length === 0 && <li className="tl-libnone">{c.noMatches}</li>}
            {v1.map((x) => {
              const s = x.sceneId ? scenes.get(x.sceneId) : undefined;
              const thumb = s ? thumbSource(s, film, media) : null;
              const take = s ? chosenClip(s, film.sceneTakes.get(s.id) ?? []) : null;
              const matchingText = words && [s?.narration, s?.visualPrompt].find(text => text && matches(text));
              const clipSummary = scenesOnly ? timecode(x.start) : x.draft ? fmt(c.draftKind, { s: clock(x.length) }) : fmt(c.clipKind, { v: take?.version ?? "" });
              const len = x.measured ? clock(x.length) : fmt(c.plannedLength, { t: clock(x.length) });
              return (
                <li key={x.id}>
                  <button type="button" className="tl-libitem" aria-current={selected === x.id || undefined} onClick={() => onPick(x)} style={{ "--c": "var(--t-video)" } as CSSProperties}>
                    <span className={x.draft ? "tl-lth is-draft" : "tl-lth"}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {thumb && <img src={thumb.url} alt="" onError={() => onThumbError(thumb.assetId, thumb.url)} />}
                    </span>
                    <span className="tl-lnm">
                      <b>{x.label}</b>
                      <small>{matchingText || clipSummary}</small>
                    </span>
                    <span className="tl-ldu">{len}</span>
                  </button>
                </li>
              );
            })}
            {!scenesOnly && <>
              <li className="tl-gh">{c.groupVoice}</li>
              {narr ? (
                <li>
                  <button type="button" className="tl-libitem" onClick={() => onPick(narr)} style={{ "--c": "var(--t-narr)" } as CSSProperties}>
                    <span className="tl-lth" />
                    <span className="tl-lnm"><b>{c.track.A1}</b><small>{c.narrationKind}</small></span>
                    <span className="tl-ldu">{narr.measured ? clock(narr.length) : ""}</span>
                  </button>
                </li>
              ) : (
                <li className="tl-libnone" data-testid="lib-no-voice">{c.noVoice}</li>
              )}
              <li className="tl-gh">{c.groupMusic}</li>
              {music ? (
                <li>
                  <button type="button" className="tl-libitem" onClick={() => onPick(music)} style={{ "--c": "var(--t-music)" } as CSSProperties}>
                    <span className="tl-lth" />
                    <span className="tl-lnm"><b>{c.track.A2}</b><small>{c.musicKind}</small></span>
                    <span className="tl-ldu" />
                  </button>
                </li>
              ) : (
                <li className="tl-libnone">{film.musicMissing ? c.musicMissing : film.musicAssetId ? c.noScenes : c.noMusic}</li>
              )}
              <li className="tl-gh">{c.groupEffects}</li>
              <li className="tl-libnone">{c.effectsSoon}</li>
            </>}
          </ul>
        </>
      ) : (
        <div className="tl-libsoon" data-testid="lib-effects-soon">
          <b>{c.effectsSoon}</b>
          <p>{c.effectsSoonBody}</p>
        </div>
      )}
    </Container>
  );
}

// ── inspector ────────────────────────────────────────────────────────────────

function Inspector({
  refEl,
  film,
  clip,
  musicControls,
  statusWord,
  footer,
}: {
  refEl: React.RefObject<HTMLElement | null>;
  film: TimelineFilm;
  clip: TimelineClip | null;
  musicControls: MusicControls;
  statusWord: (s: string) => string;
  footer: ReactNode;
}) {
  const { t, fmt, locale } = useI18n();
  const c = t.studioTimeline;
  const [tab, setTab] = useState<"video" | "audio" | "effects">("audio");
  const scene = clip?.sceneId ? film.view.scenes.find((s) => s.id === clip.sceneId) : undefined;
  const take = scene ? chosenClip(scene, film.sceneTakes.get(scene.id) ?? []) : null;
  const music = clip?.track === "A2";
  const editable = film.view.editable;
  const sceneStatus = scene ? ((filmStudioStrings(locale).sceneStatus as Record<string, string>)[scene.status] ?? scene.status) : c.unknown;

  return (
    <section className="tl-insp" aria-label={c.inspector} ref={refEl} data-testid="inspector">
      <div className="tl-ih">
        <span className="tl-ik">{clip ? (clip.track === "V1" ? c.sceneClip : `${c.track[clip.track]} · ${clip.track}`) : c.inspector}</span>
        <h2>{clip ? clip.label || c.track[clip.track] : c.nothingSelected}</h2>
        <div className="tl-tabs" role="tablist">
          {(["video", "audio", "effects"] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
              {k === "video" ? c.tabVideo : k === "audio" ? c.tabAudio : c.tabEffectsInsp}
            </button>
          ))}
        </div>
      </div>
      <div className="tl-ib">
        {tab === "video" && (
          <dl className="tl-facts">
            <dt>{c.planned}</dt>
            <dd>{scene ? clock(scene.plannedSeconds) : "—"}</dd>
            <dt>{c.measured}</dt>
            <dd data-testid="inspector-measured">{clip?.short ? c.footageShort : clip?.trim ? c.footageTrim : clip?.measured ? clock(clip.length) : c.unknown}</dd>
            <dt>{c.take}</dt>
            <dd>{take ? `v${take.version}` : c.noTake}</dd>
            <dt>{c.status}</dt>
            <dd>{sceneStatus}</dd>
          </dl>
        )}
        {tab === "audio" && (
          <>
            {music ? (
              <MusicLevel setting="music_gain_db" controls={musicControls} />
            ) : (
              <OffRow label={c.level} note={c.notAvailable} />
            )}
            <OffRow label={c.fadeIn} note={c.notAvailable} />
            <OffRow label={c.fadeOut} note={c.notAvailable} />
            <Toggle label={c.mute} note={c.notAvailable} />
            {music ? (
              <MusicLevel setting="duck_db" controls={musicControls} />
            ) : (
              <Toggle label={c.duck} note={c.notAvailable} />
            )}
            {!music && <p className="tl-insp-note">{c.perClipNote}</p>}
            {music && !editable && <p className="tl-insp-note">{fmt(c.notEditable, { status: statusWord(film.view.film.status) })}</p>}
          </>
        )}
        {tab === "effects" && <p className="tl-insp-note">{c.effectsNote}</p>}
      </div>
      {footer && <div className="tl-if">{footer}</div>}
    </section>
  );
}

export const LEVEL_DEBOUNCE_MS = 400;

function MobileAudioSettings({ film, controls, status, statusWord }: {
  film: TimelineFilm;
  controls: MusicControls;
  status: string | null;
  statusWord: (status: string) => string;
}) {
  const { t, fmt } = useI18n();
  const c = t.studioTimeline;
  const hasMusic = film.musicAssetId && !film.musicMissing;
  return (
    <Sheet>
      <SheetTrigger asChild>
        <button type="button" className="tl-audio-trigger" aria-label={c.tabAudio} title={c.tabAudio}>
          <SlidersHorizontal size={16} aria-hidden />
          <span>{c.tabAudio}</span>
        </button>
      </SheetTrigger>
      <SheetContent side="bottom" className="cv-tok tl-audio-sheet" closeLabel={t.studioCanvas.inspector.close} aria-describedby={undefined}>
        <SheetTitle>{c.tabAudio}</SheetTitle>
        {hasMusic ? (
          <>
            <MusicLevel setting="music_gain_db" controls={controls} />
            <MusicLevel setting="duck_db" controls={controls} />
            {!film.view.editable && <p>{fmt(c.notEditable, { status: statusWord(film.view.film.status) })}</p>}
            <p className="tl-audio-status" role="status">{status}</p>
          </>
        ) : <p>{film.musicMissing ? c.musicMissing : c.noMusic}</p>}
      </SheetContent>
    </Sheet>
  );
}

function MusicLevel({ setting, controls }: { setting: LevelKey; controls: MusicControls }) {
  const { t, fmt } = useI18n();
  const c = t.studioTimeline;
  const value = controls.values[setting];
  const db = value === null ? c.notSet : fmt(c.db, { n: value.toFixed(1) });
  const label = setting === "duck_db" ? c.duck : c.level;
  const testid = setting === "duck_db" ? "duck-level" : "music-level";
  return (
    <label className={controls.disabled ? "tl-row is-off" : "tl-row"} data-testid={testid}>
      <span>{label}</span>
      <output>{db}</output>
      <input
        type="range"
        min={-40}
        max={0}
        step={0.5}
        value={value ?? -40}
        disabled={controls.disabled}
        aria-label={label}
        aria-valuetext={db}
        onChange={(event) => controls.onChange(setting, Number(event.target.value))}
      />
    </label>
  );
}

function OffRow({ label, note }: { label: string; note: string }) {
  return (
    <div className="tl-row is-off" aria-disabled="true">
      <span>{label}</span>
      <output>{note}</output>
      <input type="range" min={-40} max={0} value={-40} disabled aria-label={`${label} · ${note}`} readOnly />
    </div>
  );
}

function Toggle({ label, note }: { label: string; note: string }) {
  return (
    <div className="tl-tog is-off" aria-disabled="true">
      <span>
        {label}
        <small>{note}</small>
      </span>
      <span className="tl-sw" aria-hidden />
    </div>
  );
}

// ── lanes ────────────────────────────────────────────────────────────────────

function Lanes({
  clips,
  duration,
  pps,
  t,
  marks,
  pointMarkers,
  scroller,
  selected,
  media,
  film,
  reorderable,
  onSelect,
  onActivate,
  onSeek,
  onMove,
  onLocked,
  onThumbError,
  actors,
}: {
  clips: TimelineClip[];
  duration: number;
  pps: number;
  t: number;
  marks: { in: number | null; out: number | null };
  pointMarkers: ReadonlyArray<{ frame: number; seconds: number; inRange: boolean }>;
  scroller: RefObject<HTMLDivElement | null>;
  selected: string | null;
  media: ReadonlyMap<string, MediaUrls>;
  film: TimelineFilm;
  reorderable: boolean;
  onSelect: (id: string) => void;
  onActivate: (clip: TimelineClip) => void;
  onSeek: (t: number) => void;
  onMove: (from: number, to: number) => void;
  onLocked: () => void;
  onThumbError: (assetId: string, url: string) => void;
  actors?: ReadonlyMap<string, TimelineActor[]>;
}) {
  const { t: tr, fmt } = useI18n();
  const c = tr.studioTimeline;
  const width = Math.max(duration * pps + 120, 600);
  const tickEvery = pps >= 36 ? 1 : pps >= 14 ? 5 : 10;
  const ticks: number[] = [];
  for (let s = 0; s <= duration + tickEvery; s += tickEvery) ticks.push(s);

  const timeAt = (clientX: number) => {
    const el = scroller.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return (clientX - r.left + el.scrollLeft - 8) / pps;
  };
  const scrub = (e: ReactPointerEvent<HTMLDivElement>) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    onSeek(timeAt(e.clientX));
  };
  const rulerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 5 : 1;
    if (e.key === "ArrowLeft") onSeek(t - step);
    else if (e.key === "ArrowRight") onSeek(t + step);
    else if (e.key === "Home") onSeek(0);
    else if (e.key === "End") onSeek(duration);
    else return;
    e.preventDefault();
  };

  // V1 drag to reorder, with a mouse or a pen only: on a touch screen a swipe scrolls the timeline (Lens H3), and the Move earlier /
  // Move later keys reorder instead. A press that moves more than 4 px is a drag; on release the block lands before the block whose
  // middle it passed.
  const [drag, setDrag] = useState<{ id: string; from: number; x0: number; dx: number } | null>(null);
  const suppressedClick = useRef<string | null>(null);
  const v1 = clips.filter((x) => x.track === "V1");
  const dropIndex = (d: { from: number; dx: number }) => {
    const moved = v1[d.from];
    const centre = moved.start * pps + (moved.length * pps) / 2 + d.dx;
    let to = 0;
    v1.forEach((x, i) => {
      if (i !== d.from && centre > x.start * pps + (x.length * pps) / 2) to = i < d.from ? i + 1 : i;
    });
    return Math.min(Math.max(0, to), v1.length - 1);
  };

  const a1 = clips.find((x) => x.track === "A1");
  const a2 = clips.find((x) => x.track === "A2");
  const urlOf = (id: string | null | undefined) => (id ? (media.get(id)?.play ?? null) : null);
  const durOf = (id: string | null | undefined) => (id ? (media.get(id)?.durationS ?? null) : null);
  const narrPeaks = usePeaks(a1?.assetId ?? null, urlOf(a1?.assetId), durOf(a1?.assetId));
  const musicPeaks = usePeaks(a2?.assetId ?? null, urlOf(a2?.assetId), durOf(a2?.assetId));
  const scenes = new Map(film.view.scenes.map((s) => [s.id, s]));
  const emptyText = (id: Exclude<TrackId, "V1">) => {
    if (id === "A2" && film.musicMissing) return c.musicMissing;
    if (id === "A2" && film.musicAssetId && v1.length === 0) return c.noScenes;
    return c.laneEmpty[id];
  };

  return (
    <div className="tl-lanes" ref={scroller} data-testid="lanes" data-tl-surface="">
      <div className="tl-lanes-in" style={{ width }}>
        <div
          className="tl-ruler"
          onPointerDown={scrub}
          onPointerMove={(e) => e.buttons === 1 && onSeek(timeAt(e.clientX))}
          onKeyDown={rulerKey}
          role="slider"
          aria-label={c.ruler}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(t)}
          aria-valuetext={timecode(t)}
          tabIndex={0}
          data-testid="ruler"
        >
          {ticks.map((s) => (
            <span key={s} className="tl-tick" style={{ left: 8 + s * pps }}>
              <i>{clock(s)}</i>
            </span>
          ))}
          {marks.in !== null && <span className="tl-marker is-in" style={{ left: 8 + marks.in * pps }} title={c.markIn} />}
          {marks.out !== null && <span className="tl-marker is-out" style={{ left: 8 + marks.out * pps }} title={c.markOut} />}
          {pointMarkers.filter((mark) => mark.inRange).map((mark) => (
            <span key={mark.frame} className="tl-point-marker" data-personal-marker={mark.frame}
              aria-hidden="true" style={{ left: 8 + mark.seconds * pps }} title={`${c.toolMarker} · ${timecode(mark.seconds)}`} />
          ))}
        </div>
        {TRACKS.map((id) => {
          const lane = clips.filter((x) => x.track === id);
          const empty = lane.length === 0 && id !== "V1" ? emptyText(id as Exclude<TrackId, "V1">) : null;
          const peaks = id === "A1" ? narrPeaks : id === "A2" ? musicPeaks : null;
          return (
            <div key={id} className="tl-lane" data-track={id} data-testid={`lane-${id}`} data-backend={TRACK_BACKEND[id]} style={{ "--c": TRACK_TONE[id] } as CSSProperties}>
              {empty && (
                <span className="tl-lane-empty" data-testid={`lane-empty-${id}`}>
                  {empty}
                </span>
              )}
              {lane.map((x, i) => {
                const dragging = drag?.id === x.id;
                const s = x.sceneId ? scenes.get(x.sceneId) : undefined;
                const thumb = id === "V1" && s ? thumbSource(s, film, media) : null;
                const who = actors?.get(x.id) ?? [];
                const cls = ["tl-clip", `is-${id.toLowerCase()}`, x.draft ? "is-draft" : "", x.short || x.trim ? "is-short" : "", selected === x.id ? "is-sel" : "", dragging ? "is-drag" : "", who.length ? "has-actor" : ""].filter(Boolean).join(" ");
                const style = {
                  left: 8 + x.start * pps,
                  width: Math.max(id === "A3" || id === "A4" ? 56 : 6, x.length * pps - 2),
                  transform: dragging ? `translateX(${drag.dx}px)` : undefined,
                  "--actor": who[0]?.color,
                } as CSSProperties;
                return (
                  <div
                    key={x.id}
                    className={cls}
                    style={style}
                    role="button"
                    tabIndex={0}
                    aria-pressed={selected === x.id}
                    aria-label={x.draft ? `${x.label} · ${c.draftBlock}` : x.label || c.track[id]}
                    data-testid={`clip-${x.id}`}
                    data-draft={x.draft ? "" : undefined}
                    data-measured={x.measured ? "" : undefined}
                    data-short={x.short || x.trim ? "" : undefined}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onActivate(x);
                      } else if (id === "V1" && e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
                        e.preventDefault();
                        if (!reorderable) onLocked();
                        else onMove(i, e.key === "ArrowLeft" ? i - 1 : i + 1);
                      }
                    }}
                    onClick={(event) => {
                      // Pointer capture can deliver a click to the dragged block when it is released.
                      if (event.detail > 0 && suppressedClick.current === x.id) {
                        suppressedClick.current = null;
                        return;
                      }
                      onActivate(x);
                    }}
                    onPointerDown={(e) => {
                      suppressedClick.current = null;
                      // A touch may turn into a scroll. Select the clip only on the resulting tap.
                      if (e.button !== 0 || e.pointerType === "touch") return;
                      onSelect(x.id);
                      if (id === "V1") {
                        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                        setDrag({ id: x.id, from: i, x0: e.clientX, dx: 0 });
                      }
                    }}
                    onPointerMove={(e) => {
                      if (drag?.id === x.id) setDrag({ ...drag, dx: e.clientX - drag.x0 });
                    }}
                    onPointerUp={(e) => {
                      if (drag?.id !== x.id) return;
                      const d = { ...drag, dx: e.clientX - drag.x0 };
                      setDrag(null);
                      if (Math.abs(d.dx) <= 4) return;
                      suppressedClick.current = x.id;
                      if (!reorderable) {
                        onLocked();
                        return;
                      }
                      const to = dropIndex(d);
                      if (to !== d.from) onMove(d.from, to);
                    }}
                    onPointerCancel={() => {
                      suppressedClick.current = x.id;
                      setDrag(null);
                    }}
                  >
                    {id === "V1" && !x.draft && (
                      <span className="tl-thumbs">
                        {/* An <img>, not a CSS background, so an expired link reports its error and is fetched again. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {thumb && <img src={thumb.url} alt="" draggable={false} onError={() => onThumbError(thumb.assetId, thumb.url)} />}
                      </span>
                    )}
                    {peaks?.state === "ready" && <Wave peaks={peaks.peaks} />}
                    <span className="tl-lb">{x.label || c.track[id]}</span>
                    {id === "V1" && <span className="tl-dur">{x.short ? c.footageShort : x.trim ? c.footageTrim : x.measured ? clock(x.length) : fmt(c.plannedLength, { t: clock(x.length) })}</span>}
                    {peaks?.state === "skipped" && <span className="tl-dur">{c.waveSkipped}</span>}
                    {who.map((a) => (
                      <span key={a.id} className="tl-actor" style={{ background: a.color }}>
                        {a.doing ? `${a.name} · ${a.doing}` : a.name}
                      </span>
                    ))}
                  </div>
                );
              })}
            </div>
          );
        })}
        <div className="tl-playhead" style={{ left: 8 + t * pps }} aria-label={c.playhead} />
      </div>
    </div>
  );
}

/** The decoded file's own peaks, mirrored; nothing at all until they are known. */
function Wave({ peaks }: { peaks: number[] }) {
  if (peaks.length < 2) return null;
  const n = peaks.length;
  const top = peaks.map((p, i) => `${(i / (n - 1)) * 100},${50 - p * 48}`).join(" L");
  const bottom = [...peaks].reverse().map((p, i) => `${((n - 1 - i) / (n - 1)) * 100},${50 + p * 48}`).join(" L");
  return (
    <svg className="tl-wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
      <path d={`M${top} L${bottom} Z`} />
    </svg>
  );
}

export type { Peaks };

// ── mixer ────────────────────────────────────────────────────────────────────

function Mixer({ levels, film }: { levels: Record<string, number>; film: TimelineFilm }) {
  const { t, fmt } = useI18n();
  const c = t.studioTimeline;
  const db = (value: number | null) => value === null ? c.notSet : fmt(c.db, { n: value.toFixed(1) });
  return (
    <aside className="tl-mix" aria-label={c.mixer}>
      <div className="tl-mh">{c.mixer}</div>
      <div className="tl-strips">
        {METERED.map((k) => (
          <div key={k} className={k === "main" ? "tl-strip is-main" : "tl-strip"} data-testid={`meter-${k}`}>
            <span className="tl-meter">
              <i style={{ height: `${Math.round((levels[k] ?? 0) * 100)}%` }} data-level={levels[k] ?? 0} />
            </span>
            <span className="tl-sl">{k === "main" ? c.main : k}</span>
          </div>
        ))}
      </div>
      <dl className="tl-gains">
        <dt>{c.musicGain}</dt>
        <dd data-testid="mix-music-gain">{db(film.musicGainDb)}</dd>
        <dt>{c.duckGain}</dt>
        <dd>{db(film.duckDb)}</dd>
      </dl>
    </aside>
  );
}
