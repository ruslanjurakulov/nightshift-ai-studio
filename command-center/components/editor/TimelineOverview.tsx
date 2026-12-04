"use client";

import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { LocateFixed } from "lucide-react";
import { clipLength, formatTime, type VideoClip } from "@/lib/editor";
import { useI18n } from "@/lib/i18n/context";
import { timelineStripWidth } from "./useTimelineView";

export function TimelineOverview({ scroller, clips, selectedClipId, playhead, total, onFollowPlayback }: {
  scroller: HTMLDivElement | null;
  clips: readonly VideoClip[];
  selectedClipId?: string;
  playhead: number;
  total: number;
  onFollowPlayback: (on: boolean) => void;
}) {
  const { t, fmt } = useI18n();
  const copy = t.editor.core.overview;
  const [metrics, setMetrics] = useState({ left: 0, viewport: 0, content: 0 });

  useEffect(() => {
    if (!scroller) return;
    const measure = () => {
      const viewport = scroller.clientWidth;
      const content = timelineStripWidth(scroller);
      const left = Math.max(0, Math.min(scroller.scrollLeft, content - viewport));
      setMetrics(old => old.left === left && old.viewport === viewport && old.content === content
        ? old : { left, viewport, content });
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(scroller);
    // At fit, adding clips can widen only the strip while its scroll container stays the same size.
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [scroller]);

  const segments = useMemo(() => total > 0 ? clips.map(clip => (
    <span key={clip.id} className="editor-overview-clip" data-selected={clip.id === selectedClipId || undefined}
      style={{ left: `${clip.start_s / total * 100}%`, width: `${clipLength(clip) / total * 100}%` }} />
  )) : null, [clips, selectedClipId, total]);

  const { left, viewport, content } = metrics;
  const maxLeft = content - viewport;
  if (!scroller || !viewport || maxLeft < 1 || total <= 0) return null;
  const visible = viewport / content;
  const from = formatTime(total * left / content);
  const to = formatTime(total * (left + viewport) / content);

  function pan(offset: number, followPlayback = false) {
    if (!scroller) return;
    onFollowPlayback(followPlayback);
    scroller.scrollLeft = Math.max(0, Math.min(offset, maxLeft));
    const actual = scroller.scrollLeft;
    setMetrics(old => old.left === actual ? old : { ...old, left: actual });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const step = viewport / 10;
    let next: number;
    switch (e.key) {
      case "Home": next = 0; break;
      case "End": next = maxLeft; break;
      case "PageUp": next = left - viewport; break;
      case "PageDown": next = left + viewport; break;
      case "ArrowLeft": case "ArrowDown": next = left - step; break;
      case "ArrowRight": case "ArrowUp": next = left + step; break;
      default: return;
    }
    e.preventDefault();
    pan(next);
  }

  return (
    <div className="editor-overview" data-editor-overview="" dir="ltr">
      <div className="editor-overview-pan" style={{ "--window-width": `${visible * 100}%` } as CSSProperties}>
        <div className="editor-overview-heading" aria-hidden="true">
          <span>{copy.title}</span><span>{from} – {to}</span>
        </div>
        <div className="editor-overview-map" aria-hidden="true">
          {segments}
          <span className="editor-overview-window" style={{ left: `${left / content * 100}%` }} />
          <span className="editor-overview-playhead" style={{ left: `${Math.min(playhead / total, 1) * 100}%` }} />
        </div>
        <input type="range" aria-label={copy.pan} aria-valuetext={fmt(copy.range, { from, to })}
          min={0} max={maxLeft} step="any" value={left} onChange={e => pan(e.currentTarget.valueAsNumber)} onKeyDown={onKeyDown} />
      </div>
      <button type="button" className="ns-chip editor-overview-locate" data-editor-locate-playhead=""
        title={copy.locate} onClick={() => pan(playhead / total * content - viewport / 2, true)}>
        <LocateFixed size={16} aria-hidden /><span>{copy.locate}</span>
      </button>
    </div>
  );
}
