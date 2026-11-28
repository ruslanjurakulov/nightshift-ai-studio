"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n/context";
import type { MediaUrls } from "@/components/studio-timeline/useTimelineData";
import type { LaneRow } from "@/lib/studio/lane";
import type { LiveLane } from "@/lib/studio/liveLane";
import { automaticCut, liveCutPieces, MUSIC_PIECE, recordCutArrivals, type CutArrivals } from "@/lib/studio/liveCut";
import { LiveCutMonitor, type CutSeek } from "./LiveCutMonitor";
import { LiveTimeline } from "./LiveTimeline";

export function LiveCutPanel({
  lane, rows, master, masterAction, stills, titles, musicId, hasNarration, aspect, stale, urls, landedIds, onPick, onError,
}: {
  lane: LiveLane;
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
  onPick: (id: string, scroll?: boolean) => void;
  onError: (assetId: string) => void;
}) {
  const { t } = useI18n();
  const [selection, setSelection] = useState<string | null>(null);
  const [head, setHead] = useState<{ id: string; time: number } | null>(null);
  const [seek, setSeek] = useState<CutSeek | null>(null);
  const [continued, setContinued] = useState<string | null>(null);
  const [stop, setStop] = useState(0);
  const [arrivals, setArrivals] = useState<CutArrivals>(() => new Map());
  const pieces = useMemo(() => liveCutPieces(lane, stills, musicId, urls), [lane, stills, musicId, urls]);
  const observed = recordCutArrivals(arrivals, pieces);
  if (observed !== arrivals) setArrivals(observed);
  const following = selection === null;
  const active = following ? automaticCut(pieces, observed) : pieces.find((piece) => piece.id === selection) ?? null;
  const next = active ? pieces.slice(pieces.indexOf(active) + 1).find((p) => p.kind === "video" && (p.media || p.still)) : null;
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
    onPick(id, false);
  }

  function seekFilm(time: number) {
    const finalShot = pieces.findLast((p) => p.id.startsWith("v:"));
    const target = activeTrack ?? pieces.find((p) => p.id.startsWith("v:") && p.start !== null && p.length !== null
      && time >= p.start && (time < p.start + p.length || (p === finalShot && time === p.start + p.length)));
    if (!target || target.start === null) return;
    choose(target.id, target.id !== active?.id);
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
      <LiveCutMonitor aspect={aspect} piece={active} label={label} following={following} stale={stale} seek={seek} stop={stop} continued={continued === active?.id}
        onFollow={() => {
          setSelection(following ? active?.id ?? null : null);
          setContinued(null);
          setSeek(null);
        }}
        onSkip={next ? () => choose(next.id) : undefined}
        onInspect={active && active.id !== MUSIC_PIECE ? () => onPick(active.id) : undefined}
        onPlayCut={(id) => {
          setSelection(id);
          setContinued(null);
        }}
        onPauseCut={() => setContinued(null)} onAdvance={advance} onTime={(id, time) => setHead({ id, time })} onError={onError} />
      <LiveTimeline lane={lane} rows={rows} music={music} hasNarration={hasNarration} titlesBySceneId={titles}
        selected={active?.id ?? null} position={cursor} onSeek={canSeek ? seekFilm : undefined} onPick={(id) => choose(id)} landedIds={landedIds} />
      {master ? (
        <div className="ll-master" data-testid="lane-master">
          <button type="button" className="cv-kbtn" data-testid={`lane-seg-${master.id}`} data-lane-master={master.id}
            data-length={master.length?.basis ?? "unknown"} onClick={() => choose(master.id)} aria-pressed={active?.id === master.id}
            aria-label={`${master.name} · ${master.statusWords}`}>
            {master.name} <span className="ll-note">{master.statusWords}</span>
          </button>
          {masterAction}
        </div>
      ) : null}
    </>
  );
}
