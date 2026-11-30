"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ListVideo, Play, Check } from "lucide-react";
import { formatTimecode } from "@/components/ui/Timecode";
import { captionsOf } from "@/lib/captions";
import { SentenceGapAudio } from "./SentenceGapAudio";
import { clipAt, sourceTimeAt, type EditorAsset, type EditorModel } from "@/lib/editor";
import { planSentence, precedingCaptionGap, type SentencePlan, type SentenceProposal } from "@/lib/editorSentencePlan";
import { readSentenceCommand } from "@/lib/editorSentenceCommand";
import { useI18n } from "@/lib/i18n/context";

const blank: SentencePlan = { cueId: "", cut: false, soundId: "" };

export function SentenceEditPlan({ model, files, assets, storageKey, selectedClipId, onSeek, onApply, onCaptions, onProposal }: {
  model: EditorModel; files: readonly EditorAsset[]; assets: Record<string, EditorAsset>; storageKey: string | null; selectedClipId?: string;
  onSeek: (seconds: number, clipId: string) => void;
  onApply: (next: EditorModel, seconds: number, asset?: EditorAsset) => void;
  onCaptions: () => void;
  onProposal: (range: SentenceProposal | null) => void;
}) {
  const { t } = useI18n();
  const w = t.editor.core.sentencePlan;
  const id = useId();
  const [choice, setChoice] = useState(blank);
  const [command, setCommand] = useState("");
  const [commandError, setCommandError] = useState<"commandHelp" | "unknownSound" | "noGap" | null>(null);
  const [open, setOpen] = useState(false);
  const [applied, setApplied] = useState<EditorModel | null>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const restore = useRef({ model, onSeek });
  restore.current = { model, onSeek };
  const cues = useMemo(() => captionsOf(model)?.cues ?? [], [model]);
  const available = useMemo(() => selectedClipId ? cues.filter(c => clipAt(model, c.start_s)?.clip.id === selectedClipId) : cues,
    [model, cues, selectedClipId]);
  const cue = available.find(c => c.id === choice.cueId);
  const result = useMemo(() => open && cue && !command.trim() ? planSentence(model, choice, files) : null, [model, choice, files, cue, open, command]);
  const start = result && !("problem" in result) ? result.start : null;
  const cutEnd = result && !("problem" in result) && choice.cut ? result.end : null;
  const soundEnd = result && !("problem" in result) ? result.soundEnd : null;
  useEffect(() => {
    onProposal(start === null ? null : { start, cutEnd, soundEnd });
    return () => onProposal(null);
  }, [start, cutEnd, soundEnd, onProposal]);
  const shot = cue && clipAt(model, cue.start_s)?.clip;
  const gap = cue ? precedingCaptionGap(cues, cue) : null;
  const asset = shot && assets[shot.asset_id];
  const clock = (s: number) => formatTimecode(s, "frames", { fps: model.fps });

  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (saved && typeof saved.cueId === "string" && typeof saved.soundId === "string" && typeof saved.cut === "boolean") {
        const current = restore.current;
        const match = captionsOf(current.model)?.cues.find(c => c.id === saved.cueId && c.start_s === saved.start && c.end_s === saved.end);
        const hit = match && clipAt(current.model, match.start_s);
        if (!match || !hit) { setChoice(blank); return; }
        current.onSeek(match.start_s, hit.clip.id);
        setChoice({ cueId: saved.cueId, cut: saved.cut, soundId: saved.soundId, pause: saved.pause === true });
        setOpen(true);
        if (details.current) details.current.open = true;
      } else setChoice(blank);
    } catch { setChoice(blank); }
  }, [storageKey]);

  function update(next: SentencePlan) {
    setCommand("");
    setCommandError(null);
    setChoice(next);
    setApplied(null);
    if (storageKey) try {
      const selected = cues.find(c => c.id === next.cueId);
      if (selected) localStorage.setItem(storageKey, JSON.stringify({ ...next, start: selected.start_s, end: selected.end_s }));
      else localStorage.removeItem(storageKey);
    } catch { /* A blocked browser store leaves the current plan usable. */ }
  }
  function locate() {
    if (!cue) return;
    const at = start ?? cue.start_s;
    const hit = clipAt(model, at);
    if (hit) onSeek(at, hit.clip.id);
  }
  const blocked = result && "problem" in result ? w.problems[result.problem] : null;
  return (
    <details ref={details} className="panel min-w-0 p-3" data-sentence-plan=""
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="min-h-11 cursor-pointer content-center font-semibold"><ListVideo className="mr-2 inline size-4" aria-hidden />{w.title}</summary>
      {open && <div className="flex min-w-0 flex-col gap-3">
        <label className="flex min-w-0 flex-col gap-1">{w.sentence}
          <select className="min-h-11 w-full min-w-0" value={cue?.id ?? ""} onChange={e => {
            const chosen = available.find(c => c.id === e.target.value);
            update({ ...blank, cueId: chosen?.id ?? "" });
            const hit = chosen && clipAt(model, chosen.start_s);
            if (chosen && hit) onSeek(chosen.start_s, hit.clip.id);
          }}>
            <option value="">{w.choose}</option>
            {available.map(c => <option key={c.id} value={c.id}>{clock(c.start_s)} · {c.text}</option>)}
          </select>
        </label>
        {!available.length && <button type="button" className="btn-quiet min-h-11" onClick={onCaptions}>{w.getCaptions}</button>}
        {cue && <>
          {shot && <p className="m-0 text-sm">{assets[shot.asset_id]?.name || t.editor.untitledVideo} · {shot.id}</p>}
          <label className="flex min-w-0 flex-col gap-1">{w.command}
            <input type="text" className="min-h-11 w-full min-w-0" maxLength={500}
              placeholder={w.example} value={command} onChange={event => {
                setCommand(event.target.value);
                setCommandError(null);
              }} />
          </label>
          <button type="button" className="btn-quiet min-h-11 self-start" disabled={!command.trim()}
            onClick={() => {
              const plan = readSentenceCommand(command, cue.id, files);
              if ("problem" in plan) setCommandError(plan.problem);
              else if (plan.pause && gap === null) setCommandError("noGap");
              else update(plan);
            }}>{w.build}</button>
          {commandError && <p role="alert" className="m-0 text-sm">{w[commandError]}</p>}
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={choice.cut}
            onChange={e => update({ ...choice, cut: e.target.checked })} />{w.cut}</label>
          {choice.cut && precedingCaptionGap(cues, cue) !== null && <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={choice.pause === true} onChange={e => update({ ...choice, pause: e.target.checked })} />{w.pause}
          </label>}
          {choice.cut && choice.pause && gap !== null && shot && asset?.kind === "video" && asset.viewUrl &&
            shot.audio && !shot.reverse && !shot.freeze && !shot.speed_curve && gap >= shot.start_s &&
            <SentenceGapAudio key={JSON.stringify([asset.id, sourceTimeAt(shot, gap), sourceTimeAt(shot, cue.start_s)])}
              asset={asset} start={sourceTimeAt(shot, gap)} end={sourceTimeAt(shot, cue.start_s)} />}
          <label className="flex min-w-0 flex-col gap-1">{w.effect}
            <select className="min-h-11 w-full min-w-0" value={choice.soundId} onChange={e => update({ ...choice, soundId: e.target.value })}>
              <option value="">{w.none}</option>{files.filter(a => a.kind === "audio").map(a => <option key={a.id} value={a.id}>{a.name || t.editor.untitledSound}</option>)}
            </select>
          </label>
          {!files.length && <p className="m-0 text-sm">{w.uploadSound}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={locate} className="btn-quiet min-h-11"><Play aria-hidden size={15}/>{w.locate}</button>
            <span className="font-mono text-xs">{clock(start ?? cue.start_s)} – {clock(cutEnd ?? cue.end_s)}</span>
          </div>
          {result && !("problem" in result) && <>
            <p className="m-0 text-sm">{choice.cut && (choice.pause ? w.gapImpact : w.cutImpact)} {result.soundEnd !== null && `${w.audio}: ${files.find(a => a.id === choice.soundId)?.name || t.editor.untitledSound} · ${clock(result.start)} – ${clock(result.soundEnd)}`}</p>
            <p className="m-0 text-sm">{w.price}</p>
          </>}
          <button type="button" className="btn-primary min-h-11 self-start" disabled={!!command.trim() || !result || "problem" in result}
            aria-describedby={blocked ? id : undefined} onClick={() => {
              if (!result || "problem" in result) return;
              onApply(result.model, result.start, files.find(a => a.id === choice.soundId));
              update(blank);
              setApplied(result.model);
            }}><Check size={16} aria-hidden />{w.apply}</button>
          {blocked && <p id={id} role="status" className="m-0 text-sm">{blocked}</p>}
        </>}
        {applied === model && <p role="status" className="m-0 text-sm">{w.applied}</p>}
      </div>}
    </details>
  );
}
