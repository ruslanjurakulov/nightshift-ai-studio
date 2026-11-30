"use client";

import { useRef, useState } from "react";
import { ClipRangePlayer } from "@/components/media/ClipRangePlayer";
import { CopyCheck, LocateFixed, StepBack, StepForward } from "lucide-react";
import { Timecode } from "@/components/ui/Timecode";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/Sheet";
import { useI18n } from "@/lib/i18n/context";
import { clipVersionStrings } from "@/lib/i18n/editor-clip-version";
import { clipEnd, ms, soundLength, type EditorAsset, type SoundClip, type VideoClip } from "@/lib/editor";
import { adjacentComparisonFrame, comparisonFrameNumber, comparisonOffset, reviewFrameInCut, versionWindow, type WindowMode } from "@/lib/editorClipVersion";

export function ClipVersionSheet({ clip, playhead, fps, original, files, offered, pinned, segmentResult, pause, onVisit, apply }: {
  clip: VideoClip | SoundClip; playhead: number; fps: number; original: EditorAsset; files: readonly EditorAsset[]; offered?: EditorAsset; pinned?: boolean; segmentResult?: boolean;
  pause: () => void; onVisit: (seconds: number) => void; apply: (candidate: EditorAsset, mode: WindowMode) => void;
}) {
  const { locale, t, fmt } = useI18n();
  const c = clipVersionStrings[locale];
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [mode, setMode] = useState<WindowMode>("aligned");
  const [after, setAfter] = useState(false);
  const [position, setPosition] = useState(0);
  const [failed, setFailed] = useState(false);
  const media = useRef<HTMLMediaElement | null>(null);
  const anchor = useRef(0);
  const visitOnClose = useRef<number | null>(null);
  const offset = useRef(0);
  const options = files.filter(a => a.kind === original.kind && a.id !== original.id);
  const alternative = pinned ? offered : options.find(a => a.id === id);
  const window = alternative && versionWindow(clip, alternative, mode);
  const source = after ? alternative : original;
  const range = after ? window : clip;
  const frame = open ? comparisonFrameNumber(clip, position, fps) : null;
  const reviewFrame = reviewFrameInCut(clip, frame, fps);
  const field = "min-h-11 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-sm";
  function rememberPosition() {
    if (media.current && media.current.readyState >= 1 && range) {
      offset.current = Math.max(0, Math.min(range.out_s - range.in_s, media.current.currentTime - range.in_s));
    }
  }
  function seekPreview(seconds: number | null) {
    if (seconds === null || !range) return;
    offset.current = seconds;
    setPosition(seconds);
    if (media.current && media.current.readyState >= 1) {
      media.current.pause();
      media.current.currentTime = range.in_s + seconds;
    }
  }
  function stepFrame(dir: -1 | 1) {
    if (!("speed" in clip)) return;
    rememberPosition();
    const currentFrame = comparisonFrameNumber(clip, offset.current, fps);
    seekPreview(adjacentComparisonFrame(clip, currentFrame, fps, dir));
  }
  function compare(next: boolean) {
    rememberPosition();
    setFailed(false);
    setAfter(next);
  }
  function pick(value: string) {
    setId(value);
    const asset = options.find(a => a.id === value);
    const shortTake = asset && !versionWindow(clip, asset, "aligned") && versionWindow(clip, asset, "segment");
    setMode(segmentResult || shortTake ? "segment" : "aligned");
    setFailed(false);
    setAfter(!!value);
  }
  return <Sheet open={open} onOpenChange={value => {
    if (value) {
      pause();
      anchor.current = comparisonOffset(clip, playhead);
      offset.current = anchor.current;
      setPosition(anchor.current);
      pick(offered?.id ?? "");
    }
    setOpen(value);
  }}>
    <SheetTrigger asChild><button type="button" className="btn-quiet min-h-11 gap-2 px-3 text-sm">
      <CopyCheck aria-hidden size={16} />{pinned ? c.originalCut : offered ? c.result : c.open}
    </button></SheetTrigger>
    <SheetContent side="auto" closeLabel={t.studioCanvas.inspector.close} onCloseAutoFocus={event => {
      if (visitOnClose.current === null) return;
      event.preventDefault();
      const seconds = visitOnClose.current;
      visitOnClose.current = null;
      onVisit(seconds);
    }}>
      <div className="grid min-w-0 gap-3 overflow-y-auto p-5">
        <SheetTitle className="mr-8 text-lg font-semibold">{c.title}</SheetTitle>
        <SheetDescription>{fmt(c.target, { name: original.name ?? original.id, start: clip.start_s, end: "speed" in clip ? clipEnd(clip) : ms(clip.start_s + soundLength(clip)) })}</SheetDescription>
        {pinned ? <p className="text-sm">{offered?.name ?? offered?.id}</p> : <label>{c.select}<select className={field} value={id} onChange={e => { rememberPosition(); pick(e.target.value); }}>
          <option value="">{c.empty}</option>
          {options.map(a => <option key={a.id} value={a.id}>{a.name ?? a.id}</option>)}
        </select></label>}
        {!pinned && !options.length && <p>{c.noFiles}</p>}
        {alternative && !segmentResult && clip.in_s > 0 && <label>{c.alignment}<select className={field} value={mode} onChange={e => {
          setMode(e.target.value === "aligned" ? "aligned" : "segment"); compare(true);
        }}><option value="aligned">{c.aligned}</option><option value="segment">{c.segment}</option></select></label>}
        <div className="flex gap-2">
          <button type="button" className={`${after ? "btn-quiet" : "btn-primary"} min-h-11 px-3`} aria-pressed={!after} onClick={() => compare(false)}>{c.before}</button>
          <button type="button" className={`${after ? "btn-primary" : "btn-quiet"} min-h-11 px-3`} aria-pressed={after} disabled={!alternative} onClick={() => compare(true)}>{c.after}</button>
        </div>
        {source && range && <div className="grid gap-1" key={source.id + ":" + range.in_s}>
          {source.viewUrl && !failed ?
            <ClipRangePlayer kind={source.kind === "audio" ? "audio" : "video"} src={source.viewUrl} label={c.preview}
              start={range.in_s} end={range.out_s} offset={offset} onPosition={setPosition} mediaRef={node => { media.current = node; }} onError={() => setFailed(true)} />
            : <p role="status">{c.missing}</p>}
          {source.viewUrl && !failed && <p className="m-0 text-sm tabular-nums">{fmt(c.position, { source: ms(range.in_s + position), offset: ms(position) })}</p>}
          {source.viewUrl && !failed && reviewFrame !== null && (
            <p className="m-0 text-sm">{c.timelinePosition} <Timecode format="frames" fps={fps} value={reviewFrame / fps} /></p>
          )}
          {source.viewUrl && !failed && <div className="flex flex-wrap gap-2">
            {open && "speed" in clip && <>
              <button type="button" className="btn-quiet min-h-11 min-w-11 justify-center gap-2 px-3"
                disabled={adjacentComparisonFrame(clip, frame, fps, -1) === null} onClick={() => stepFrame(-1)}>
                <StepBack size={16} aria-hidden />{c.previousFrame}
              </button>
              <button type="button" className="btn-quiet min-h-11 min-w-11 justify-center gap-2 px-3"
                disabled={adjacentComparisonFrame(clip, frame, fps, 1) === null} onClick={() => stepFrame(1)}>
                <StepForward size={16} aria-hidden />{c.nextFrame}
              </button>
            </>}
            <button type="button" className="btn-quiet min-h-11 px-3" onClick={() => seekPreview(anchor.current)}>{c.returnToPlayhead}</button>
            {reviewFrame !== null && <button type="button" className="btn-quiet min-h-11 gap-2 px-3" onClick={() => {
              rememberPosition();
              const selected = reviewFrameInCut(clip, comparisonFrameNumber(clip, offset.current, fps), fps);
              if (selected === null) return;
              media.current?.pause();
              visitOnClose.current = selected / fps;
              setOpen(false);
            }}>
              <LocateFixed size={16} aria-hidden />{c.visitFrame}
            </button>}
          </div>}
          <p className="text-sm">{fmt(c.range, { start: range.in_s, end: range.out_s })}</p>
        </div>}
        {alternative && !window && <p role="status">{fmt(c.short, { end: mode === "aligned" ? clip.out_s : ms(clip.out_s - clip.in_s) })}</p>}
        {original.kind === "video" && <p className="text-sm">{c.sound}</p>}
        <p className="text-sm">{c.undo}</p>
        <button type="button" className="btn-primary min-h-11 justify-self-end px-4" disabled={!alternative || !window}
          onClick={() => { if (alternative && window) { apply(alternative, mode); setOpen(false); } }}>{c.cost}</button>
      </div>
    </SheetContent>
  </Sheet>;
}
