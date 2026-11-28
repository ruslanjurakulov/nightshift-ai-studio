"use client";

import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { clipVolumePct, setClipVolume, type EditorModel, type VideoClip } from "@/lib/editor";
import { hasFilmDialogueTiming, setFilmSoundRole, type FilmSoundRole } from "@/lib/editorFilmMix";

export function FilmClipSound({ model, clip, apply }: {
  model: EditorModel;
  clip: VideoClip;
  apply: (model: EditorModel, group?: string) => void;
}) {
  const { t } = useI18n();
  const l = t.editor.clipTools.filmSound;
  const level = t.editor.clipTools.volume;
  const pct = clipVolumePct(clip);
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <label className="flex flex-col gap-1 text-sm">
        {l.role}
        <select className="min-h-11" disabled={clip.freeze} value={clip.filmSoundRole ?? ""}
          onChange={(e) => apply(setFilmSoundRole(model, clip.id, (e.target.value || undefined) as FilmSoundRole | undefined))}>
          <option value="">{l.none}</option>
          <option value="ambience">{l.ambience}</option>
          <option value="dialogue" disabled={clip.speed !== 1 || !!clip.reverse || !!clip.speed_curve}>{l.dialogue}</option>
        </select>
      </label>
      {clip.filmSoundRole && (
        <label className="flex flex-col gap-1 text-xs">
          {level.label} · {fmt(level.value, { pct })}
          <input type="range" min={0} max={200} step={5} value={pct}
            aria-valuetext={fmt(level.value, { pct })}
            onChange={(e) => apply(setClipVolume(model, clip.id, Number(e.target.value)), `vol-${clip.id}`)} />
        </label>
      )}
      {hasFilmDialogueTiming(clip) && <p className="m-0 text-xs text-[var(--color-muted)]">{l.timing}</p>}
      {!clip.filmSoundRole && clip.filmDialogue && <button type="button" className="btn-quiet min-h-11"
        onClick={() => apply(setFilmSoundRole(model, clip.id))}>{l.release}</button>}
    </fieldset>
  );
}
