"use client";

import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { AudioLines, Film, Music2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { formatTimecode } from "@/components/ui/Timecode";
import type { LaneRow } from "@/lib/studio/lane";
import type { LiveLane, LanePiece } from "@/lib/studio/liveLane";
import { MUSIC_PIECE } from "@/lib/studio/liveCut";
import "./live-timeline.css";

const PX_PER_SECOND = 12;
const MIN_TIMELINE_WIDTH = 384;
const MAX_TIMELINE_WIDTH = 18_000;

const positive = (value: number | null): value is number => value !== null && Number.isFinite(value) && value > 0;

function onRuler(piece: LanePiece): piece is LanePiece & { start: number; length: number } {
  return piece.start !== null && Number.isFinite(piece.start) && piece.start >= 0 && positive(piece.length);
}

/** Use recorded placement evidence. Unknown spans stay outside the ruler. */
export function liveTimelineSpan(lane: LiveLane): number {
  let end = positive(lane.planned) ? lane.planned : 0;
  for (const piece of [...lane.video, ...lane.audio, ...(lane.master ? [lane.master] : [])]) {
    if (onRuler(piece) && Number.isFinite(piece.start + piece.length)) end = Math.max(end, piece.start + piece.length);
  }
  return end;
}

const percent = (seconds: number, span: number) => `${(seconds / span) * 100}%`;
const duration = (seconds: number) => formatTimecode(seconds, "duration");
const seekTime = (seconds: number) => formatTimecode(seconds, "frames");

function rulerInterval(span: number, width: number): number {
  const minimum = Math.max(1, (span / width) * 56);
  const scale = 10 ** Math.floor(Math.log10(minimum));
  return ([1, 2, 5].find((step) => step * scale >= minimum) ?? 10) * scale;
}

export function LiveTimeline({
  lane,
  rows,
  music,
  hasNarration = false,
  titlesBySceneId,
  selected,
  position,
  onSeek,
  onPick,
  landedIds = [],
}: {
  lane: LiveLane;
  rows: readonly LaneRow[];
  music: { assetId: string; length: number | null; basis?: "measured" | "planned" } | null;
  /** Checked or saved scene text is enough evidence for an upcoming narration track. */
  hasNarration?: boolean;
  titlesBySceneId?: ReadonlyMap<string, string>;
  selected: string | null;
  position: number | null;
  onSeek?: (seconds: number) => void;
  onPick: (id: string) => void;
  landedIds?: readonly string[];
}) {
  const { t, locale } = useI18n();
  const w = t.studioLive.timeline;
  const span = Math.max(liveTimelineSpan(lane), music && positive(music.length) ? music.length : 0);
  const width = Math.ceil(Math.min(MAX_TIMELINE_WIDTH, Math.max(MIN_TIMELINE_WIDTH, span * PX_PER_SECOND)));
  const interval = rulerInterval(span, width);
  const cursor = position !== null && Number.isFinite(position) && span > 0 ? Math.max(0, Math.min(span, position)) : null;
  const rowById = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const seconds = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }), [locale]);
  const landed = new Set(landedIds);
  const video = lane.video.filter((piece) => rowById.has(piece.id));
  const narration = lane.audio.filter((piece) => rowById.has(piece.id) && (piece.takeId || piece.assetId || hasNarration));
  const unplaced = [...video, ...narration].filter((piece) => !onRuler(piece));
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const view = scroll.current;
    if (!view || !selected) return;
    const active = Array.from(view.querySelectorAll<HTMLElement>(".lt-track [data-lane-seg]")).find((el) => el.dataset.laneSeg === selected);
    const label = view.querySelector(".lt-label");
    if (!active || !label) return;
    const viewport = view.getBoundingClientRect();
    const { left, right } = active.getBoundingClientRect();
    const start = viewport.left + label.getBoundingClientRect().width;
    if (left < start || right > viewport.right) view.scrollLeft += left - start;
  }, [selected]);

  function displayPiece(piece: LanePiece, style?: CSSProperties) {
    const row = rowById.get(piece.id);
    if (!row) return null;
    const planned = piece.lengthBasis === "planned" || (piece.start !== null && !piece.startKnown);
    const qualifiers = [piece.length === 0 ? w.excluded : planned ? w.planned : null, piece.lengthBasis === "requested" ? w.requested : null];
    const timing = piece.length === null ? w.unknown : fmt(w.seconds, { n: seconds.format(piece.length) });
    const sceneTitle = piece.track === "video" ? titlesBySceneId?.get(piece.sceneId) : undefined;
    const label = [row.name, sceneTitle, row.statusWords, timing, ...qualifiers].filter(Boolean).join(" · ");
    return (
      <button
        key={piece.id}
        type="button"
        className="lt-piece"
        data-lane-seg={piece.id}
        data-testid={`lane-seg-${piece.id}`}
        data-state={piece.state}
        data-tone={row.status}
        data-basis={piece.lengthBasis ?? "unknown"}
        data-planned={planned || undefined}
        data-landing={landed.has(piece.id) || undefined}
        aria-pressed={selected === piece.id}
        aria-label={label}
        title={label}
        onClick={() => onPick(piece.id)}
        style={style}
      >
        {row.made && row.thumb && (
          // The media library returns a signed, same-origin thumbnail associated with this landed take.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={row.thumb} alt="" loading="lazy" draggable={false} className="lt-thumb" />
        )}
        <span className="lt-piece-copy">
          <strong>{sceneTitle || row.name}</strong>
          <span className="lt-piece-status">{[row.statusWords, ...qualifiers].filter(Boolean).join(" · ")}</span>
        </span>
      </button>
    );
  }

  function placeTrack(pieces: readonly LanePiece[]) {
    return pieces.filter(onRuler).map((piece) => displayPiece(piece, { left: percent(piece.start, span), width: percent(piece.length, span) }));
  }

  function displayMusic(length: number | null, basis: "measured" | "planned" = "planned") {
    const placed = positive(length);
    const timing = placed ? basis === "measured" ? fmt(w.sourceLength, { n: seconds.format(length) }) : w.planned : w.unknown;
    return (
      <button
        type="button"
        className="lt-piece lt-music"
        data-testid={`lane-seg-${MUSIC_PIECE}`}
        data-lane-seg={MUSIC_PIECE}
        data-basis={placed ? basis : "unknown"}
        data-planned={(placed && basis === "planned") || undefined}
        aria-pressed={selected === MUSIC_PIECE}
        aria-label={`${w.musicLinked} · ${timing}`}
        onClick={() => onPick(MUSIC_PIECE)}
        style={placed ? { left: 0, width: percent(length, span) } : undefined}
      >
        <span className="lt-piece-copy"><strong>{w.musicLinked}</strong><span className="lt-piece-status">{timing}</span></span>
      </button>
    );
  }

  return (
    <section className="lt-root" aria-label={w.label} data-testid="live-lane-strip">
      {span > 0 && (
        <div className="lt-scroll" ref={scroll}>
          <div className="lt-grid" style={{ "--lt-width": `${width}px`, "--lt-grid-step": percent(interval, span) } as CSSProperties}>
            <span className="lt-label lt-time-label">{cursor === null ? w.time : duration(cursor)}</span>
            <div className="lt-ruler" data-testid="live-timeline-ruler">
              {Array.from({ length: Math.floor(span / interval) + 1 }, (_, i) => {
                const tick = i * interval;
                const atEnd = i > 0 && ((span - tick) / span) * width < 34;
                return (
                  <span key={tick} className="lt-tick" aria-hidden="true" style={{ left: percent(tick, span) }}>
                    {!atEnd && <span>{duration(tick)}</span>}
                  </span>
                );
              })}
              {onSeek && (
                <input
                  className="lt-seek"
                  type="range"
                  min={0}
                  max={span}
                  step="any"
                  value={cursor ?? 0}
                  aria-label={w.seek}
                  aria-valuetext={seekTime(cursor ?? 0)}
                  onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
                />
              )}
            </div>
            <span className="lt-label"><Film aria-hidden="true" />{w.video}</span>
            <div className="lt-track lt-video" data-testid="live-timeline-video" aria-label={w.video} role="group">{placeTrack(video)}</div>
            {!!narration.length && (
              <>
                <span className="lt-label"><AudioLines aria-hidden="true" />{w.narration}</span>
                <div className="lt-track lt-audio" data-testid="live-timeline-narration" aria-label={w.narration} role="group">{placeTrack(narration)}</div>
              </>
            )}
            {music && (
              <>
                <span className="lt-label"><Music2 aria-hidden="true" />{w.music}</span>
                <div className="lt-track lt-audio" data-testid="live-timeline-music" aria-label={w.music} role="group">
                  {positive(music.length) && displayMusic(music.length, music.basis)}
                </div>
              </>
            )}
            {cursor !== null && (
              <div className="lt-guide" aria-hidden="true">
                <span className="lt-playhead" style={{ left: percent(cursor, span) }} data-testid="live-timeline-playhead" />
              </div>
            )}
          </div>
        </div>
      )}
      {(unplaced.length > 0 || (music && !positive(music.length))) && (
        <div className="lt-unplaced">
          <span className="lt-unplaced-label">{w.unplaced}</span>
          {unplaced.map((piece) => displayPiece(piece))}
          {music && !positive(music.length) && displayMusic(null)}
        </div>
      )}
    </section>
  );
}
