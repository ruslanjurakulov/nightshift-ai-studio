"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AudioLines, ChevronLeft, ChevronRight, Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useReducedMotionSafe } from "@/components/motion/hooks";
import { useI18n } from "@/lib/i18n/context";
import type { CutMedia, CutPiece } from "@/lib/studio/liveCut";
import { timecode } from "@/lib/studio/timeline";
import "./live-cut-monitor.css";

export interface CutSeek {
  id: string;
  seconds: number;
}

export function LiveCutMonitor({
  aspect, piece, poster, label, shots, onChoose, following, stale, seek, stop, continued, onFollow, onTime, onError, onInspect, onPlayCut, onPauseCut, onAdvance,
}: {
  aspect: string;
  piece: CutPiece | null;
  poster?: string | null;
  label: string | null;
  following: boolean;
  stale: boolean;
  seek: CutSeek | null;
  stop: number;
  continued: boolean;
  onFollow: () => void;
  shots: readonly { id: string; label: string; available: boolean }[];
  onChoose: (id: string) => void;
  onTime: (id: string, time: number) => void;
  onError: (assetId: string) => void;
  onInspect?: (trigger: HTMLButtonElement) => void;
  onPlayCut: (id: string) => void;
  onPauseCut: () => void;
  onAdvance: (id: string) => void;
}) {
  const { t } = useI18n();
  const w = t.studioLive.monitor;
  const heading = useId();
  const [autoplay, setAutoplay] = useState(true);
  const [imageError, setImageError] = useState<string | null>(null);
  const brokenImage = !!piece?.still && piece.still.url === imageError;
  const still = brokenImage ? null : piece?.still;
  const playable = piece?.media;
  const shotIndex = shots.findIndex((shot) => shot.id === piece?.id);
  const previous = shots.slice(0, shotIndex >= 0 ? shotIndex : shots.length).findLast((shot) => shot.available);
  const next = shotIndex >= 0 ? shots.slice(shotIndex + 1).find((shot) => shot.available) : undefined;
  const showBrowser = shots.length > 1 || (shots.length > 0 && shotIndex < 0);
  const actions = piece && onInspect ? (
    <button type="button" className="cv-kbtn" onClick={(event) => onInspect(event.currentTarget)}>{w.details}</button>
  ) : null;
  const status = piece?.waiting ? w.loading : piece?.unavailable || brokenImage ? w.unavailable : w.waiting;

  return (
    <section className="lcm-root" aria-labelledby={heading} data-testid="live-cut-monitor" data-piece-id={piece?.id}>
      <header className="lcm-header">
        <div>
          <h3 id={heading}>{w.title}</h3>
          {label && !showBrowser ? <p className="lcm-label" data-testid="live-cut-label">{label}</p> : null}
        </div>
        <button type="button" className="cv-kbtn" aria-pressed={following} onClick={() => {
          if (!following) setAutoplay(true);
          onFollow();
        }}>{w.follow}</button>
      </header>
      {showBrowser && (
        <div className="lcm-shot-browser" role="group" aria-label={w.browseShots}>
          <button type="button" className="cv-kbtn" aria-label={w.previous} title={w.previous}
            aria-disabled={!previous} onClick={() => { if (previous) onChoose(previous.id); }}>
            <ChevronLeft aria-hidden className="size-4" />
          </button>
          <select className="lv-scene-select" aria-label={w.browseShots} value={shotIndex >= 0 ? shots[shotIndex].id : ""}
            onChange={(event) => onChoose(event.currentTarget.value)}>
            {shotIndex < 0 && <option value="" disabled>{label ?? w.browseShots}</option>}
            {shots.map((shot) => <option key={shot.id} value={shot.id}>{shot.label}</option>)}
          </select>
          <button type="button" className="cv-kbtn" aria-label={w.skip} title={w.skip}
            aria-disabled={!next} onClick={() => { if (next) onChoose(next.id); }}>
            <ChevronRight aria-hidden className="size-4" />
          </button>
        </div>
      )}
      {piece && playable ? (
        <CutPlayer key={`${piece.id}:${playable.assetId}`} piece={piece} file={playable} label={label ?? w.title} aspect={aspect} actions={actions}
          stale={stale} autoplay={following && autoplay} seek={seek} stop={stop} continued={continued} still={still?.url ?? poster ?? undefined}
          onManualPlay={() => setAutoplay(true)} onManualPause={() => { setAutoplay(false); onPauseCut(); }}
          onTime={onTime} onError={onError} onPlayCut={onPlayCut} onAdvance={onAdvance} />
      ) : (
        <div className="lcm-body">
          <div className="lcm-screen" style={{ aspectRatio: aspect.replace(":", " / ") }} data-aspect={aspect} data-testid="live-cut-screen">
            {still ? (
              // eslint-disable-next-line @next/next/no-img-element -- A short-lived, signed library file.
              <img src={still.url} alt={label ?? w.title} data-testid="live-cut-still" onError={() => {
                setImageError(still.url);
                onError(still.assetId);
              }} />
            ) : <p className="lcm-empty" role="status">{status}</p>}
          </div>
        </div>
      )}
      {!playable && actions ? <div className="lcm-player">{actions}</div> : null}
    </section>
  );
}

function CutPlayer({ piece, file, label, aspect, actions, still, autoplay, stale, seek, stop, continued, onManualPlay, onManualPause, onTime, onError, onPlayCut, onAdvance }: {
  piece: CutPiece;
  file: CutMedia;
  label: string;
  aspect: string;
  actions: ReactNode;
  still?: string;
  autoplay: boolean;
  stale: boolean;
  seek: CutSeek | null;
  stop: number;
  continued: boolean;
  onManualPlay: () => void;
  onManualPause: () => void;
  onTime: (id: string, time: number) => void;
  onError: (assetId: string) => void;
  onPlayCut: (id: string) => void;
  onAdvance: (id: string) => void;
}) {
  const { t } = useI18n();
  const w = t.studioLive.monitor;
  const reduced = useReducedMotionSafe();
  const media = useRef<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [decodedUrl, setDecodedUrl] = useState<string | null>(null);
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const [requestedUrl, setRequestedUrl] = useState<string | null>(null);
  const savedOffset = useRef(0);
  const autoPlaying = useRef(false);
  const explicit = useRef(continued);
  const stopped = useRef(stop);
  const finished = useRef(false);
  const latest = useRef({ piece, seek, onTime });
  latest.current = { piece, seek, onTime };
  const bind = (node: HTMLMediaElement | null) => { media.current = node; };
  const url = file.url;
  const isAudio = piece.kind === "audio";
  const saveData = typeof navigator !== "undefined" && !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
  const poster = still && still !== failedPoster ? still : null;
  const frameReady = decodedUrl === url;

  useEffect(() => {
    // A cached source can already have its first frame when the listeners attach.
    if (!isAudio && media.current && media.current.readyState >= 2) setDecodedUrl(url);
  }, [isAudio, url]);

  function setOffset(node: HTMLMediaElement, seconds: number, end: number | null) {
    const sampled = Number.isFinite(node.duration) ? Math.max(0, node.duration - piece.inPoint) : null;
    const limit = end === null ? sampled : sampled === null ? end : Math.min(end, sampled);
    const next = limit === null ? Math.max(0, seconds) : Math.min(limit, Math.max(0, seconds));
    const local = piece.inPoint + next;
    if (Math.abs(node.currentTime - local) > 0.03) node.currentTime = local;
    savedOffset.current = next;
    return next;
  }

  function finish() {
    if (finished.current) return;
    finished.current = true;
    if (explicit.current) {
      explicit.current = false;
      onAdvance(piece.id);
    }
  }

  function emit(node: HTMLMediaElement) {
    const at = Math.max(0, node.currentTime - piece.inPoint);
    const offset = piece.limit === null ? at : Math.min(at, piece.limit);
    setElapsed(offset);
    savedOffset.current = offset;
    if (piece.start !== null) onTime(piece.id, piece.start + Math.min(offset, piece.length ?? Infinity));
    if (piece.limit !== null && at >= piece.limit && !node.paused) {
      node.pause();
      finish();
    }
  }

  function metadata(node: HTMLMediaElement) {
    const file = Number.isFinite(node.duration) ? Math.max(0, node.duration - piece.inPoint) : null;
    setDuration(piece.limit === null ? file : file === null ? piece.limit : Math.min(file, piece.limit));
    const wanted = seek?.id === piece.id ? seek.seconds : savedOffset.current;
    setOffset(node, wanted, piece.limit);
    emit(node);
  }

  useEffect(() => {
    const el = media.current;
    const from = latest.current;
    if (!el || el.readyState === 0 || from.seek?.id !== from.piece.id) return;
    const fileLength = Number.isFinite(el.duration) ? Math.max(0, el.duration - from.piece.inPoint) : Infinity;
    const max = Math.min(from.piece.limit ?? Infinity, fileLength);
    const time = Math.max(0, Math.min(max, from.seek.seconds));
    el.currentTime = from.piece.inPoint + time;
    savedOffset.current = time;
    setElapsed(time);
    if (from.piece.start !== null) from.onTime(from.piece.id, from.piece.start + Math.min(time, from.piece.length ?? Infinity));
  }, [seek]);

  useEffect(() => {
    if (stopped.current === stop) return;
    stopped.current = stop;
    explicit.current = false;
    autoPlaying.current = false;
    const el = media.current;
    if (el && !el.paused) el.pause();
  }, [stop]);

  useEffect(() => {
    const el = media.current;
    if (!el || isAudio) return;
    if (continued) {
      if (!stale && el.paused) void Promise.resolve(el.play()).catch(() => undefined);
      return;
    }
    if (stale || saveData || reduced || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      if (autoPlaying.current && !el.paused) el.pause();
      return;
    }
    if (!autoplay || !el.paused) return;
    autoPlaying.current = true;
    el.muted = true;
    setMuted(true);
    void Promise.resolve(el.play()).catch(() => undefined);
  }, [autoplay, continued, isAudio, reduced, saveData, stale, url]);

  const handlers = {
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => metadata(e.currentTarget),
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => emit(e.currentTarget),
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onEnded: () => { setPlaying(false); finish(); },
    onError: () => {
      setFailed(url);
      onError(file.assetId);
    },
  };

  const toggle = () => {
    const el = media.current;
    if (!el) return;
    autoPlaying.current = false;
    if (!el.paused) {
      explicit.current = false;
      onManualPause();
      el.pause();
      return;
    }
    if (el.ended || (piece.limit !== null && savedOffset.current >= piece.limit)) setOffset(el, 0, piece.limit);
    finished.current = false;
    explicit.current = piece.id.startsWith("v:");
    if (explicit.current) onPlayCut(piece.id);
    setRequestedUrl(url);
    onManualPlay();
    void Promise.resolve(el.play()).catch(() => { explicit.current = false; });
  };

  const silent = isAudio ? false : muted;

  return (
    <>
      <div className="lcm-body">
        <div className="lcm-screen" style={{ aspectRatio: aspect.replace(":", " / ") }} data-aspect={aspect} data-testid="live-cut-screen">
          {isAudio ? (
            <>
              <AudioLines aria-hidden className="lcm-audio-symbol" />
              <audio src={url} ref={bind} preload="metadata" aria-label={label} {...handlers} />
            </>
          ) : (
            <>
              <video key={url} src={url} ref={bind} preload={poster || saveData ? "metadata" : "auto"} playsInline muted={muted}
                aria-label={label} data-testid="live-cut-video" {...handlers}
                onLoadStart={() => setDecodedUrl(null)} onLoadedData={() => setDecodedUrl(url)} onCanPlay={() => setDecodedUrl(url)} />
              {poster && !frameReady && (
                // This signed image can fail independently of the playable video. Fall back to decoding its first frame.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={poster} alt="" onError={() => setFailedPoster(poster)} />
              )}
            </>
          )}
          {failed === url ? <p className="lcm-empty lcm-failed" role="status">{w.unavailable}</p> :
            !isAudio && !poster && !frameReady ? (
              <p className="lcm-empty lcm-loading" role="status">
                {saveData && requestedUrl !== url && !continued ? w.loadOnPlay : w.loading}
              </p>
            ) : null}
        </div>
      </div>
      <div className="lcm-player" data-testid="live-cut-transport">
        <button type="button" className="cv-kbtn" onClick={toggle} disabled={failed === url}>
          {playing ? <Pause aria-hidden className="size-4" /> : <Play aria-hidden className="size-4" />}
          {playing ? w.pause : w.play}
        </button>
        {!isAudio ? <button type="button" className="cv-kbtn" aria-pressed={!silent} onClick={() => {
          const el = media.current;
          if (!el) return;
          el.muted = !el.muted;
          autoPlaying.current = false;
          setMuted(el.muted);
        }}>
          {silent ? <VolumeX aria-hidden className="size-4" /> : <Volume2 aria-hidden className="size-4" />}
          {silent ? w.soundOff : w.soundOn}
        </button> : null}
        <span className="lcm-time" data-testid="live-cut-time">{timecode(elapsed)}{duration !== null ? ` / ${timecode(duration)}` : ""}</span>
        {actions}
      </div>
    </>
  );
}
