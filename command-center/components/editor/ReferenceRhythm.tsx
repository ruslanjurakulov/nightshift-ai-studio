"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import { formatTimecode } from "@/components/ui/Timecode";
import type { TimelineMarkerModel } from "@/components/timeline/useTimelineMarkers";
import { beatsFor, type BeatsResult } from "@/lib/editorBeats";
import { visualCutsFor, VISUAL_SCAN_SECONDS } from "@/lib/editorReferenceCuts";
import { MAX_WAVEFORM_BYTES } from "@/lib/waveform";
import type { ReferenceGuide, ReferenceMode } from "./useReferenceGuide";
import { useI18n } from "@/lib/i18n/context";

const PAGE_SIZE = 8;

type Result = Exclude<BeatsResult, { status: "ready" }> | { status: "reading" | "videoError" } | { status: "ready"; points: number[] };

export function ReferenceRhythm({ position, duration, markers, guide, onReview, canSplit, onSplit }: {
  position: number; duration: number; markers: TimelineMarkerModel; guide: ReferenceGuide; onReview: (frame: number) => void;
  canSplit: boolean; onSplit: () => void;
}) {
  const w = useI18n().t.editor.core.referenceRhythm;
  const [result, setResult] = useState<Exclude<Result, { status: "ready" }> | null>(null);
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<File | null>(null);
  const [chosenMode, setMode] = useState<ReferenceMode | null>(null);
  const mode = chosenMode ?? guide.plan?.mode ?? "audio";
  const [anchor, setAnchor] = useState(0);
  const [page, setPage] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function read(file: File, analysis: ReferenceMode, at: number) {
    active.current?.abort();
    const job = new AbortController();
    active.current = job;
    setSource(file);
    setAnchor(at);
    setPage(0);
    if (file.size > MAX_WAVEFORM_BYTES) {
      guide.setScanning(false);
      setResult({ status: "too_large" });
      return;
    }
    guide.setScanning(true);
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
      if (!job.signal.aborted) {
        if (next.status === "ready") {
          guide.replace({ mode: analysis, anchor: at, points: next.points });
          setResult(null);
        } else setResult(next);
      }
    } catch {
      if (!job.signal.aborted) setResult({ status: analysis === "picture" ? "videoError" : "unavailable" });
    } finally {
      if (!job.signal.aborted) guide.setScanning(false);
      if (url) URL.revokeObjectURL(url);
    }
  }

  const fps = markers.fps;
  const { frames, selected } = guide;
  useEffect(() => {
    if (selected !== null) {
      const index = frames.indexOf(selected);
      if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
    }
  }, [frames, selected]);
  const lastPage = Math.max(0, Math.ceil(frames.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const clock = (seconds: number) => formatTimecode(seconds, "frames", { fps });
  const plan = guide.plan;
  const scanMessage = result
    ? result.status === "reading" && mode === "picture" ? w.readingVideo : w[result.status]
    : "";
  const summary = plan && (frames.length
    ? w.found.replace("{count}", String(frames.length)).replace("{time}", clock(plan.anchor))
    : plan.mode === "picture" ? w.noCuts : w.empty);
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
        {scanMessage && <p role="status" className="m-0 text-sm">{scanMessage}</p>}
        {summary && <div className="grid min-w-0 gap-1">
          <p role="status" className="m-0 text-sm">{plan?.mode === "picture" ? w.pictureMode : w.audioMode} · {summary}</p>
          <p className="m-0 text-xs">{guide.temporary ? w.sessionOnly : w.onDevice}</p>
          <button type="button" className="btn-quiet min-h-11 w-fit"
            onClick={() => {
              active.current?.abort();
              guide.replace(null);
              setResult(null);
              setSource(null);
              setPage(0);
            }}>{w.clearGuide}</button>
        </div>}
        {mode === "picture" && result?.status === "reading" && <button type="button" className="btn-quiet min-h-11 w-fit"
          onClick={() => { active.current?.abort(); guide.setScanning(false); setResult(null); }}>{w.cancel}</button>}
        {frames.length > 0 && <ul className="m-0 grid min-w-0 gap-1 p-0">
          {frames.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map(frame => {
            const at = frame / fps;
            const added = markers.markers.some(m => m.inRange && m.frame === frame);
            const time = clock(at);
            return <li key={frame} className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className="ns-chip min-h-11" aria-label={w.seek.replace("{time}", time)} onClick={() => onReview(frame)}>{time}</button>
              <button type="button" className="btn-quiet min-h-11" disabled={added || !markers.canAdd}
                aria-label={`${added ? w.added : w.mark} · ${time}`} onClick={() => markers.add(at)}>{added ? w.added : w.mark}</button>
              {selected === frame && Math.abs(position - at) < 0.0005 && <button type="button"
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
