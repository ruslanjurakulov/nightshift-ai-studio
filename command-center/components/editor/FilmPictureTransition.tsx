"use client";

import { useEffect, useRef } from "react";
import { clamp, clipEnd, clipLength, crossfadeOf, crossfadeStyleOf, sourceTimeAt, type EditorAsset, type VideoClip } from "@/lib/editor";
import { playsNatively } from "@/lib/editorFxPreview";
import { ClipPicture } from "./ClipPicture";

function dipLength(clip?: VideoClip): number {
  return clip?.transition?.type === "dip_to_black" ? (clip.transition.duration_s ?? 0) / 2 : 0;
}

export function filmTransitionAt(clips: readonly VideoClip[], index: number, time: number) {
  const current = clips[index];
  if (!current || time < current.start_s || time >= clipEnd(current)) return null;
  const next = clips[index + 1];
  const overlap = next ? crossfadeOf(next) : 0;
  if (next && overlap > 0 && crossfadeStyleOf(next) === "fade" && time >= next.start_s) {
    return { kind: "picture" as const, clip: next, opacity: clamp((time - next.start_s) / overlap, 0, 1) };
  }
  const fadeIn = Math.max(current.fade_in_s ?? 0, dipLength(current));
  const touchesNext = next && Math.abs(clipEnd(current) - next.start_s) < 0.0005;
  const fadeOut = Math.max(current.fade_out_s ?? 0, touchesNext ? dipLength(next) : 0);
  const visible = Math.min(1, fadeIn ? (time - current.start_s) / fadeIn : 1, fadeOut ? (clipEnd(current) - time) / fadeOut : 1);
  return visible < 1 ? { kind: "black" as const, opacity: 1 - clamp(visible, 0, 1) } : null;
}

function IncomingPicture({ clip, asset, frame, time, playing, shuttle, onError }: {
  clip: VideoClip; asset: EditorAsset; frame: { width: number; height: number };
  time: number; playing: boolean; shuttle: number; onError: (url: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const sourceTime = sourceTimeAt(clip, time);
  const advancing = playing && shuttle > 0 && playsNatively(clip);
  function sync(element: HTMLVideoElement) {
    element.muted = true;
    if (element.readyState < 1) return;
    if (!advancing || element.paused || Math.abs(element.currentTime - sourceTime) > 0.12) {
      if (Math.abs(element.currentTime - sourceTime) > (playing ? 0.015 : 0.0005)) element.currentTime = sourceTime;
    }
    if (advancing) {
      try { element.playbackRate = clip.speed * shuttle; } catch { /* the preview clock still seeks the source */ }
      if (element.paused) void element.play()?.catch(() => {});
    } else if (!element.paused) element.pause();
  }
  useEffect(() => { if (video.current) sync(video.current); });
  if (!asset.viewUrl) return null;
  return <ClipPicture clip={clip} src={asset.viewUrl} still={asset.kind === "image"} frame={frame}
    source={asset} progress={clamp((time - clip.start_s) / clipLength(clip), 0, 1)}
    videoRef={video} onLoadedMetadata={() => { if (video.current) sync(video.current); }} onError={() => { if (asset.viewUrl) onError(asset.viewUrl); }} />;
}

export function FilmPictureTransition({ clips, index, time, assets, frame, playing, shuttle, onError }: {
  clips: readonly VideoClip[]; index: number; time: number; assets: Record<string, EditorAsset>;
  frame: { width: number; height: number }; playing: boolean; shuttle: number; onError: (url: string) => void;
}) {
  const layer = filmTransitionAt(clips, index, time);
  if (!layer || (layer.kind === "picture" && !assets[layer.clip.asset_id]?.viewUrl)) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 bg-black" style={{ opacity: layer.opacity }}>
      {layer.kind === "picture" && <IncomingPicture key={layer.clip.id} clip={layer.clip} asset={assets[layer.clip.asset_id]}
        frame={frame} time={time} playing={playing} shuttle={shuttle} onError={onError} />}
    </div>
  );
}
