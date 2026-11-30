"use client";

import { useEffect, useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import { formatTimecode } from "@/components/ui/Timecode";
import type { TimelineMarkerModel } from "@/components/timeline/useTimelineMarkers";
import { beatsFor, type BeatsResult } from "@/lib/editorBeats";
import { MAX_WAVEFORM_BYTES } from "@/lib/waveform";
import { useI18n } from "@/lib/i18n/context";

const PAGE_SIZE = 8;

export function ReferenceRhythm({ position, duration, markers, onSeek }: {
  position: number; duration: number; markers: TimelineMarkerModel; onSeek: (seconds: number) => void;
}) {
  const w = useI18n().t.editor.core.referenceRhythm;
  const [result, setResult] = useState<BeatsResult | { status: "reading" } | null>(null);
  const [open, setOpen] = useState(false);
  const [filename, setFilename] = useState("");
  const [anchor, setAnchor] = useState(0);
  const [page, setPage] = useState(0);
  const run = useRef(0);
  useEffect(() => () => { run.current++; }, []);

  async function read(file: File) {
    const job = ++run.current;
    setFilename(file.name);
    setAnchor(position);
    setPage(0);
    if (file.size > MAX_WAVEFORM_BYTES) { setResult({ status: "too_large" }); return; }
    setResult({ status: "reading" });
    let url: string | undefined;
    try {
      url = URL.createObjectURL(file);
      const beats = await beatsFor(null, url, null);
      if (job === run.current) setResult(beats);
    } catch {
      if (job === run.current) setResult({ status: "unavailable" });
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  const fps = markers.fps;
  const frames = result?.status === "ready" ? [...new Set(result.beats.map(t => Math.round((anchor + t) * fps))
    .filter(frame => frame >= 0 && frame < duration * fps))] : [];
  const lastPage = Math.max(0, Math.ceil(frames.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const clock = (seconds: number) => formatTimecode(seconds, "frames", { fps });
  return (
    <details className="panel min-w-0 p-3" data-reference-rhythm="" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer content-center font-semibold"><AudioLines aria-hidden className="mr-2 inline size-4" />{w.title}</summary>
      {open && <div className="grid min-w-0 gap-2">
        <p className="m-0 text-sm">{w.hint}</p>
        <label className="btn-quiet relative flex min-h-11 w-fit cursor-pointer items-center focus-within:outline focus-within:outline-2">{w.file}
          <input type="file" aria-label={w.file} accept="video/*,audio/*" disabled={result?.status === "reading"} className="sr-only" onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void read(file);
          }} />
        </label>
        {filename && <span className="min-w-0 break-all text-sm">{filename}</span>}
        {result && <p role="status" className="m-0 text-sm">{result.status === "ready"
          ? frames.length ? w.found.replace("{count}", String(frames.length)).replace("{time}", clock(anchor)) : w.empty
          : w[result.status]}</p>}
        {frames.length > 0 && <ul className="m-0 grid min-w-0 gap-1 p-0">
          {frames.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE).map(frame => {
            const at = frame / fps;
            const added = markers.markers.some(m => m.inRange && m.frame === frame);
            const time = clock(at);
            return <li key={frame} className="flex min-w-0 flex-wrap gap-2">
              <button type="button" className="ns-chip min-h-11" aria-label={w.seek.replace("{time}", time)} onClick={() => onSeek(at)}>{time}</button>
              <button type="button" className="btn-quiet min-h-11" disabled={added || !markers.canAdd}
                aria-label={`${added ? w.added : w.mark} · ${time}`} onClick={() => markers.add(at)}>{added ? w.added : w.mark}</button>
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
