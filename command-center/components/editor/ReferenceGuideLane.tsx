"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { formatTimecode } from "@/components/ui/Timecode";
import { useI18n } from "@/lib/i18n/context";
import type { ReferenceMode } from "./useReferenceGuide";

/** Index of the first value >= target in a sorted frame list. */
function lowerBound(frames: readonly number[], target: number) {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nearest(frames: readonly number[], frame: number) {
  const i = lowerBound(frames, frame);
  if (i === 0 || i === frames.length) return Math.min(i, frames.length - 1);
  return frame - frames[i - 1] <= frames[i] - frame ? i - 1 : i;
}

function adjacent(frames: readonly number[], at: number, direction: -1 | 1) {
  // Playheads stored in seconds can round-trip just above or below an integer frame.
  const frame = Math.round(at * 1000) / 1000;
  return direction === -1 ? lowerBound(frames, frame) - 1 : lowerBound(frames, Math.floor(frame) + 1);
}

export function ReferenceGuideSteps({ frames, fps, playhead, onReview }: {
  frames: readonly number[]; fps: number; playhead: number; onReview: (frame: number) => void;
}) {
  const w = useI18n().t.editor.core.referenceRhythm;
  const previous = adjacent(frames, playhead * fps, -1);
  const next = adjacent(frames, playhead * fps, 1);
  return <div role="group" aria-label={w.guideLane} className="flex min-w-0 flex-wrap gap-1">
    <button type="button" className="ns-chip min-h-11" disabled={previous < 0}
      onClick={() => onReview(frames[previous])}><ChevronLeft size={16} aria-hidden />{w.previousPoint}</button>
    <button type="button" className="ns-chip min-h-11" disabled={next >= frames.length}
      onClick={() => onReview(frames[next])}>{w.nextPoint}<ChevronRight size={16} aria-hidden /></button>
  </div>;
}

export function ReferenceGuideLane({ frames, mode, fps, duration, playhead, onReview }: {
  frames: readonly number[]; mode: ReferenceMode; fps: number; duration: number; playhead: number;
  onReview: (frame: number) => void;
}) {
  const w = useI18n().t.editor.core.referenceRhythm;
  const scale = duration * fps;
  // One path keeps even long audio references to a single graphical element and a single tab stop.
  const ticks = useMemo(() => frames.map(frame => `M${frame / scale * 1000},21v16`).join(""), [frames, scale]);
  if (!frames.length || !(scale > 0)) return null;
  const at = playhead * fps;
  const i = nearest(frames, at);
  const here = Math.abs(frames[i] - at) < 0.001;
  const name = mode === "picture" ? w.pictureMode : w.audioMode;
  const label = `${w.guideLane} · ${name}`;
  return <div role="slider" tabIndex={0} aria-label={label} aria-valuemin={1} aria-valuemax={frames.length}
    aria-valuenow={i + 1} aria-valuetext={formatTimecode(frames[i] / fps, "frames", { fps })}
    data-reference-guide-lane="" className="reference-guide-lane" title={w.laneHelp}
    onClick={e => {
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width) onReview(frames[nearest(frames, (e.clientX - rect.left) / rect.width * scale)]);
    }}
    onKeyDown={e => {
      let index: number;
      switch (e.key) {
        case "Home": index = 0; break;
        case "End": index = frames.length - 1; break;
        case "ArrowLeft": case "ArrowDown": index = adjacent(frames, at, -1); break;
        case "ArrowRight": case "ArrowUp": index = adjacent(frames, at, 1); break;
        case "Enter": case " ": index = i; break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
      onReview(frames[Math.max(0, Math.min(index, frames.length - 1))]);
    }}>
    <span className="sticky left-1 px-1 text-xs">{label}</span>
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 1000 44" preserveAspectRatio="none">
      <path d={ticks} fill="none" stroke="currentColor" strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
      {here && <path d={`M${frames[i] / scale * 1000},18v23`} stroke="currentColor" strokeWidth="3" vectorEffect="non-scaling-stroke" />}
    </svg>
  </div>;
}
