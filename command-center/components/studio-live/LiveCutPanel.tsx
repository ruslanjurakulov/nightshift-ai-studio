"use client";

import { useMemo, useState, type ReactNode } from "react";
import { replaceFilmScene } from "@/lib/studio/workspaceNavigation";
import { useChannelPath } from "@/lib/channels-client";
import { useI18n } from "@/lib/i18n/context";
import type { MediaUrls } from "@/components/studio-timeline/useTimelineData";
import type { LaneRow } from "@/lib/studio/lane";
import type { LiveLane } from "@/lib/studio/liveLane";
import { automaticCut, liveCutPieces, MUSIC_PIECE, recordCutArrivals, type CutArrivals } from "@/lib/studio/liveCut";
import { LiveCutMonitor, type CutSeek } from "./LiveCutMonitor";
import { LiveTimeline } from "./LiveTimeline";

export function LiveCutPanel({
  lane, rows, master, masterAction, stills, titles, musicId, hasNarration, aspect, stale, urls, landedIds, onPick, onError, initialSceneId = null,
}: {
  lane: LiveLane;
  initialSceneId?: string | null;
  rows: readonly LaneRow[];
  master: LaneRow | null;
  masterAction?: ReactNode;
  stills: ReadonlyMap<string, string>;
  titles: ReadonlyMap<string, string>;
  musicId: string | null;
  hasNarration: boolean;
  aspect: string;
  stale: boolean;
  urls: ReadonlyMap<string, MediaUrls>;
  landedIds: readonly string[];
  onPick: (id: string, scroll: boolean, trigger?: HTMLElement) => void;
  onError: (assetId: string) => void;
}) {
  const { t } = useI18n();
  const path = useChannelPath();
  // This panel mounts only after the current film is read. Resolve a handoff against its own saved scene IDs.
  const firstShot = () => initialSceneId ? lane.video.find((shot) => shot.sceneId === initialSceneId)?.id ?? null : null;
  const [openedSceneId, setOpenedSceneId] = useState(initialSceneId);
  const [selection, setSelection] = useState<string | null>(firstShot);
  const [head, setHead] = useState<{ id: string; time: number } | null>(null);
  const [seek, setSeek] = useState<CutSeek | null>(null);
  const [continued, setContinued] = useState<string | null>(null);
  const [stop, setStop] = useState(0);
  const [arrivals, setArrivals] = useState<CutArrivals>(() => new Map());
  const pieces = useMemo(() => liveCutPieces(lane, stills, musicId, urls), [lane, stills, musicId, urls]);
  const selectedPiece = selection ? pieces.find((piece) => piece.id === selection) : null;
  const newHandoff = openedSceneId !== initialSceneId;
  if (newHandoff || (selection !== null && !selectedPiece)) {
    // A new URL opens its scene once. Later readings keep the viewer's choice unless the shot itself was removed.
    setOpenedSceneId(initialSceneId);
    // Changing shots within a scene keeps the precise shot, its playhead, and the active monitor mode.
    const currentScene = lane.video.find((shot) => shot.id === selection)?.sceneId ?? null;
    if (!newHandoff || currentScene !== initialSceneId) {
      setSelection(newHandoff ? firstShot() : null);
      setHead(null);
      setSeek(null);
      setContinued(null);
      setStop((previous) => previous + 1);
    }
  }
  const observed = recordCutArrivals(arrivals, pieces);
  if (observed !== arrivals) setArrivals(observed);
  const following = selection === null;
  const active = following ? automaticCut(pieces, observed) : selectedPiece ?? null;
  const shots = useMemo(() => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const cutById = new Map(pieces.map((cut) => [cut.id, cut]));
    return lane.video.map((shot) => {
      const row = byId.get(shot.id);
      const cut = cutById.get(shot.id);
      return {
        id: shot.id,
        label: [titles.get(shot.sceneId), row?.name, row?.statusWords].filter(Boolean).join(" · "),
        available: !!(cut?.media || cut?.still),
      };
    });
  }, [lane.video, pieces, rows, titles]);
  const clip = active && lane.video.find((p) => p.id === active.id);
  const row = active?.id === master?.id ? master : rows.find((r) => r.id === active?.id);
  const name = clip && titles.get(clip.sceneId);
  const label = [row?.name, name].filter(Boolean).join(" · ") || (active?.id === MUSIC_PIECE ? t.studioLive.timeline.music : null);
  const cursor = active ? head?.id === active.id ? head.time : (active.media || active.still ? active.start : null) : null;
  const musicLength = musicId ? urls.get(musicId)?.durationS ?? null : null;
  const music = musicId ? { assetId: musicId, length: lane.planned ?? musicLength, basis: lane.planned === null ? "measured" as const : "planned" as const } : null;
  const activeTrack = active && active.media && (active.id === "m:master" || active.kind === "audio") ? active : null;
  const canSeek = !!activeTrack || pieces.some((p) => p.id.startsWith("v:") && p.media && p.start !== null && (p.length ?? 0) > 0);

  function choose(id: string, stopPlayback = true) {
    if (stopPlayback) setStop((previous) => previous + 1);
    setContinued(null);
    setSelection(id);
    if (active?.id !== id) {
      setHead(null);
      setSeek(null);
    }
  }

  function pin(id: string | null) {
    const sceneId = lane.video.find((shot) => shot.id === id)?.sceneId ?? null;
    replaceFilmScene(path("/studio"), "live", lane.film, sceneId);
  }

  function pick(id: string, stopPlayback = true) {
    choose(id, stopPlayback);
    pin(id);
  }

  function seekFilm(time: number) {
    const finalShot = pieces.findLast((p) => p.id.startsWith("v:"));
    const target = activeTrack ?? pieces.find((p) => p.id.startsWith("v:") && p.start !== null && p.length !== null
      && time >= p.start && (time < p.start + p.length || (p === finalShot && time === p.start + p.length)));
    if (!target || target.start === null) return;
    pick(target.id, target.id !== active?.id);
    if (target.media) {
      setSeek({ id: target.id, seconds: time - target.start });
      setHead({ id: target.id, time });
    }
  }

  function advance(id: string) {
    const index = lane.video.findIndex((piece) => piece.id === id);
    const adjacent = index < 0 ? undefined : lane.video[index + 1];
    const ready = adjacent && pieces.find((piece) => piece.id === adjacent.id && piece.media && piece.limit !== 0);
    if (stale || !ready) return;
    choose(ready.id, false);
    setContinued(ready.id);
  }

  return (
    <>
      <LiveCutMonitor aspect={aspect} piece={active} poster={active?.media ? urls.get(active.media.assetId)?.thumbnailVariant : null} label={label} following={following} stale={stale} seek={seek} stop={stop} continued={continued === active?.id}
        onFollow={() => {
          const pinned = following ? active?.id ?? null : null;
          setSelection(pinned);
          pin(pinned);
          setContinued(null);
          setSeek(null);
        }}
        shots={shots} onChoose={pick}
        onInspect={active && active.id !== MUSIC_PIECE ? (trigger) => {
          pick(active.id);
          onPick(active.id, true, trigger);
        } : undefined}
        onPlayCut={(id) => {
          setSelection(id);
          pin(id);
          setContinued(null);
        }}
        onPauseCut={() => setContinued(null)} onAdvance={advance} onTime={(id, time) => setHead({ id, time })} onError={onError} />
      <LiveTimeline lane={lane} rows={rows} music={music} hasNarration={hasNarration} titlesBySceneId={titles}
        selected={active?.id ?? null} position={cursor} onSeek={canSeek ? seekFilm : undefined} onPick={(id) => { pick(id); onPick(id, false); }} landedIds={landedIds} />
      {master ? (
        <div className="ll-master" data-testid="lane-master">
          <button type="button" className="cv-kbtn" data-testid={`lane-seg-${master.id}`} data-lane-master={master.id}
            data-length={master.length?.basis ?? "unknown"} onClick={() => { pick(master.id); onPick(master.id, false); }} aria-pressed={active?.id === master.id}
            aria-label={`${master.name} · ${master.statusWords}`}>
            {master.name} <span className="ll-note">{master.statusWords}</span>
          </button>
          {masterAction}
        </div>
      ) : null}
    </>
  );
}
