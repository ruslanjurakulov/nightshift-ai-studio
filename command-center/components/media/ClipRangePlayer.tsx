"use client";

import type { RefObject, SyntheticEvent } from "react";

/** Play source timecodes while remembering a relative position if the user switches between takes. */
export function ClipRangePlayer({ kind, src, label, start, end, offset, mediaRef, onPosition, onError }: {
  kind: "video" | "audio"; src: string; label: string; start: number; end: number;
  offset?: RefObject<number>; mediaRef?: (node: HTMLMediaElement | null) => void;
  onPosition?: (offsetSeconds: number) => void; onError: () => void;
}) {
  function contain(e: SyntheticEvent<HTMLMediaElement>) {
    const media = e.currentTarget;
    if (media.currentTime < start) media.currentTime = start;
    if (media.currentTime >= end) {
      media.pause();
      if (media.currentTime > end) media.currentTime = end;
    }
    const seconds = Math.max(0, Math.min(end - start, media.currentTime - start));
    if (offset) offset.current = seconds;
    onPosition?.(seconds);
  }

  const props = {
    ref: mediaRef, controls: true, preload: "metadata", "aria-label": label, onError,
    // Native media fragments stop playback at the out point between timeupdate events.
    src: `${src.split("#")[0]}#t=${start},${end}`,
    onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
      e.currentTarget.currentTime = Math.min(end, start + (offset?.current ?? 0));
    },
    onPlay: (e: SyntheticEvent<HTMLMediaElement>) => {
      if (e.currentTarget.currentTime >= end - 0.001) e.currentTarget.currentTime = start;
    },
    onSeeking: contain,
    onTimeUpdate: contain,
  };
  return kind === "audio" ? <audio className="w-full" {...props} />
    : <video className="max-h-[25dvh] w-full rounded-md bg-black" playsInline {...props} />;
}
