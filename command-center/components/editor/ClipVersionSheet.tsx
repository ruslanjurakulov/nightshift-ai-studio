"use client";

import { useRef, useState, type SyntheticEvent } from "react";
import { CopyCheck } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/Sheet";
import { useI18n } from "@/lib/i18n/context";
import { clipVersionStrings } from "@/lib/i18n/editor-clip-version";
import { clipEnd, ms, soundLength, type EditorAsset, type SoundClip, type VideoClip } from "@/lib/editor";
import { versionWindow, type WindowMode } from "@/lib/editorClipVersion";

export function ClipVersionSheet({ clip, original, files, offered, segmentResult, pause, apply }: {
  clip: VideoClip | SoundClip; original: EditorAsset; files: readonly EditorAsset[]; offered?: EditorAsset; segmentResult?: boolean;
  pause: () => void; apply: (candidate: EditorAsset, mode: WindowMode) => void;
}) {
  const { locale, t, fmt } = useI18n();
  const c = clipVersionStrings[locale];
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [mode, setMode] = useState<WindowMode>("aligned");
  const [after, setAfter] = useState(false);
  const [failed, setFailed] = useState(false);
  const offset = useRef(0);
  const options = files.filter(a => a.kind === original.kind && a.id !== original.id);
  const alternative = options.find(a => a.id === id);
  const window = alternative && versionWindow(clip, alternative, mode);
  const source = after ? alternative : original;
  const range = after ? window : clip;
  const field = "min-h-11 w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel)] px-2 text-sm";
  function compare(next: boolean) { setFailed(false); setAfter(next); }
  function pick(value: string) {
    setId(value);
    const asset = options.find(a => a.id === value);
    setMode(asset && ((segmentResult && asset.id === offered?.id) || !versionWindow(clip, asset, "aligned")) && versionWindow(clip, asset, "segment") ? "segment" : "aligned");
    offset.current = 0;
    compare(!!value);
  }
  const mediaProps = {
    controls: true, preload: "metadata", "aria-label": c.preview, src: source?.viewUrl ?? undefined,
    onError: () => setFailed(true),
    onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
      if (range) e.currentTarget.currentTime = Math.min(range.out_s, range.in_s + offset.current);
    },
    onPlay: (e: SyntheticEvent<HTMLMediaElement>) => {
      if (range && e.currentTarget.currentTime >= range.out_s - 0.001) e.currentTarget.currentTime = range.in_s;
    },
    onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => {
      if (!range) return;
      const el = e.currentTarget;
      if (el.currentTime < range.in_s - 0.002) el.currentTime = range.in_s;
      if (el.currentTime >= range.out_s) {
        el.pause();
        if (el.currentTime > range.out_s + 0.002) el.currentTime = range.out_s;
      }
      offset.current = Math.max(0, Math.min(range.out_s - range.in_s, el.currentTime - range.in_s));
    },
  };

  return <Sheet open={open} onOpenChange={value => {
    if (value) { pause(); pick(offered?.id ?? ""); }
    setOpen(value);
  }}>
    <SheetTrigger asChild><button type="button" className="btn-quiet min-h-11 gap-2 px-3 text-sm">
      <CopyCheck aria-hidden size={16} />{offered ? c.result : c.open}
    </button></SheetTrigger>
    <SheetContent side="auto" closeLabel={t.studioCanvas.inspector.close}>
      <div className="grid min-w-0 gap-3 overflow-y-auto p-5">
        <SheetTitle className="mr-8 text-lg font-semibold">{c.title}</SheetTitle>
        <SheetDescription>{fmt(c.target, { name: original.name ?? original.id, start: clip.start_s, end: "speed" in clip ? clipEnd(clip) : ms(clip.start_s + soundLength(clip)) })}</SheetDescription>
        <label>{c.select}<select className={field} value={id} onChange={e => pick(e.target.value)}>
          <option value="">{c.empty}</option>
          {options.map(a => <option key={a.id} value={a.id}>{a.name ?? a.id}</option>)}
        </select></label>
        {!options.length && <p>{c.noFiles}</p>}
        {alternative && clip.in_s > 0 && <label>{c.alignment}<select className={field} value={mode} onChange={e => {
          setMode(e.target.value === "aligned" ? "aligned" : "segment"); compare(true);
        }}><option value="aligned">{c.aligned}</option><option value="segment">{c.segment}</option></select></label>}
        <div className="flex gap-2">
          <button type="button" className={`${after ? "btn-quiet" : "btn-primary"} min-h-11 px-3`} aria-pressed={!after} onClick={() => compare(false)}>{c.before}</button>
          <button type="button" className={`${after ? "btn-primary" : "btn-quiet"} min-h-11 px-3`} aria-pressed={after} disabled={!alternative} onClick={() => compare(true)}>{c.after}</button>
        </div>
        {source && range && <div className="grid gap-1" key={source.id + ":" + range.in_s}>
          {source.viewUrl && !failed ? source.kind === "audio"
            ? <audio className="w-full" {...mediaProps} />
            : <video className="max-h-[25dvh] w-full rounded-md bg-black" playsInline {...mediaProps} />
            : <p role="status">{c.missing}</p>}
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
