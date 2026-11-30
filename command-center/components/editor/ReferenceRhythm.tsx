"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import { formatTimecode } from "@/components/ui/Timecode";
import type { TimelineMarkerModel } from "@/components/timeline/useTimelineMarkers";
import { beatsFor, type BeatsResult } from "@/lib/editorBeats";
import { visualCutsFor, VISUAL_SCAN_SECONDS } from "@/lib/editorReferenceCuts";
import { MAX_WAVEFORM_BYTES } from "@/lib/waveform";
import { useI18n } from "@/lib/i18n/context";

const PAGE_SIZE = 8;

type Mode = "audio" | "picture";
type Result = Exclude<BeatsResult, { status: "ready" }> | { status: "reading" | "videoError" } | { status: "ready"; points: number[] };

export function ReferenceRhythm({ position, duration, markers, onSeek, canSplit, onSplit }: {
  position: number; duration: number; markers: TimelineMarkerModel; onSeek: (seconds: number) => void;
  canSplit: boolean; onSplit: () => void;
}) {
  const w = useI18n().t.editor.core.referenceRhythm;
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<File | null>(null);
  const [mode, setMode] = useState<Mode>("audio");
  const [reviewedFrame, setReviewedFrame] = useState<number | null>(null);
  const [anchor, setAnchor] = useState(0);
  const [page, setPage] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function read(file: File, analysis: Mode, at: number) {
    active.current?.abort();
    const job = new AbortController();
    active.current = job;
    setSource(file);
    setAnchor(at);
    setPage(0);
    setReviewedFrame(null);
    if (file.size > MAX_WAVEFORM_BYTES) { setResult({ status: "too_large" }); return; }
    setResult({ status: "reading" });
    let url: string | undefined;
    try {
      url = URL.createObjectURL(file);
      let next: Result;
      if (analysis === "picture") {
        next = await visualCutsFor(url, duration - at, markers.fps, job.signal);
      } else {
        const sound = await beatsFor(null, url, null);
        next = sound.status === "ready" ? { status: "ready", points: sound.beats } : sound;
      }
      if (!job.signal.aborted) setResult(next);
    } catch {
      if (!job.signal.aborted) setResult({ status: analysis === "picture" ? "videoError" : "unavailable" });
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  const fps = markers.fps;
  const frames = result?.status === "ready" ? [...new Set(result.points.map(t => Math.round((anchor + t) * fps))
    .filter(frame => frame >= 0 && frame < duration * fps))] : [];
  const lastPage = Math.max(0, Math.ceil(frames.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const clock = (seconds: number) => formatTimecode(seconds, "frames", { fps });
  let message = "";
  if (result?.status === "ready") {
    message = mode === "picture" ? w.noCuts : w.empty;
    if (frames.length) message = w.found.replace("{count}", String(frames.length)).replace("{time}", clock(anchor));
  } else if (result) {
    message = result.status === "reading" && mode === "picture" ? w.readingVideo : w[result.status];
  }
  const fileLabel = mode === "picture" ? w.videoFile : w.file;
  return (
    <details className="panel min-w-0 p-3" data-reference-rhythm="" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer content-center font-semibold"><AudioLines aria-hidden className="mr-2 inline size-4" />{w.title}</summary>
      {open && <div className="grid min-w-0 gap-2">
        <label className="grid min-w-0 gap-1">{w.mode}
          <select className="min-h-11 min-w-0" value={mode} onChange={e => {
            const selected = e.target.value === "picture" ? "picture" : "audio";
            setMode(selected);
            if (source) void read(source, selected, anchor);
          }}>
            <option value="audio">{w.audioMode}</option>
            <option value="picture">{w.pictureMode}</option>
          </select>
        </label>
        <p className="m-0 text-sm">{mode === "audio" ? w.hint : w.pictureHint.replace("{seconds}", String(VISUAL_SCAN_SECONDS))}</p>
        <label className="btn-quiet relative flex min-h-11 w-fit cursor-pointer items-center focus-within:outline focus-within:outline-2">{fileLabel}
          <input type="file" aria-label={fileLabel} accept={mode === "picture" ? "video/*" : "video/*,audio/*"} className="sr-only" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void read(file, mode, position);
          }} />
        </label>
        {source && <span className="min-w-0 break-all text-sm">{source.name}</span>}
        {message && <p role="status" className="m-0 text-sm">{message}</p>}
        {mode === "picture" && result?.status === "reading" && <button type="button" className="btn-quiet min-h-11 w-fit"
          onClick={() => { active.current?.abort(); setResult(null); }}>{w.cancel}</button>}
        {frames.length > 0 && <ul className="m-0 grid min-w-0 gap-1 p-0">
          {frames.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map(frame => {
            const at = frame / fps;
            const added = markers.markers.some(m => m.inRange && m.frame === frame);
            const time = clock(at);
            return <li key={frame} className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className="ns-chip min-h-11" aria-label={w.seek.replace("{time}", time)} onClick={() => { onSeek(at); setReviewedFrame(frame); }}>{time}</button>
              <button type="button" className="btn-quiet min-h-11" disabled={added || !markers.canAdd}
                aria-label={`${added ? w.added : w.mark} · ${time}`} onClick={() => markers.add(at)}>{added ? w.added : w.mark}</button>
              {reviewedFrame === frame && Math.abs(position - at) < 0.0005 && <button type="button"
                className="btn-quiet min-h-11" disabled={!canSplit} onClick={onSplit}
                title={canSplit ? w.split : w.splitBlocked}>{w.split}</button>}
            </li>;
          })}
        </ul>}
        {lastPage > 0 && <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-quiet min-h-11" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>{w.prev}</button>
          <button type="button" className="btn-quiet min-h-11" disabled={visiblePage >= lastPage} onClick={() => setPage(visiblePage + 1)}>{w.next}</button>
        </div>}
      </div>}
    </details>
  );
}
