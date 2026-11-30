"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";

/** The imported cut can audition the worker's final mastered mix until an edit changes it. */
export function FilmOriginalSound({ url, time, playing, onError }: {
  url: string; time: number; playing: boolean; onError: () => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  function sync(el: HTMLAudioElement) {
    if (!playing) {
      if (!el.paused) el.pause();
      return;
    }
    if (el.readyState >= 1 && (el.paused || Math.abs(el.currentTime - time) > 0.18)) el.currentTime = time;
    if (el.paused) void el.play()?.catch(() => {});
  }
  useEffect(() => { if (ref.current) sync(ref.current); });
  return <audio hidden ref={ref} src={url} preload="none" onError={onError}
    onLoadedMetadata={() => { if (ref.current) sync(ref.current); }} />;
}

export function FilmOriginalPlayer({ url, editingPlays, stopEdit, onError, label, sourceTime }: {
  url: string; editingPlays: boolean; stopEdit: () => void; onError: () => void; label?: string; sourceTime?: number;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (editingPlays && video.current && !video.current.paused) video.current.pause();
  }, [editingPlays]);
  return (
    <details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-sm text-[var(--color-fg)]">{label ?? t.editor.core.originalFilm}</summary>
      {open && <video ref={video} controls playsInline preload="metadata" src={url} aria-label={label ?? t.editor.core.originalFilm}
        onLoadedMetadata={e => {
          if (sourceTime !== undefined && Number.isFinite(e.currentTarget.duration)) {
            e.currentTarget.currentTime = Math.min(sourceTime, e.currentTarget.duration);
          }
        }}
        onKeyDown={event => event.stopPropagation()}
        className="mx-auto mt-2 block max-h-[45vh] max-w-full rounded-[var(--ns-r-panel)]" onPlay={stopEdit} onError={onError} />}
    </details>
  );
}
