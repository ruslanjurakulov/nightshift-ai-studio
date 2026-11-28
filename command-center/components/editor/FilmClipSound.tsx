"use client";

import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { audioInputs, clipVolumePct, editorAudioLimit, setClipAudio, setClipVolume, type EditorModel, type VideoClip } from "@/lib/editor";
import { canAddFilmStem, hasFilmDialogueTiming, setFilmSoundRole, type FilmSoundRole } from "@/lib/editorFilmMix";

export function FilmClipSound({ model, clip, apply }: {
  model: EditorModel;
  clip: VideoClip;
  apply: (model: EditorModel, group?: string) => void;
}) {
  const { t } = useI18n();
  const l = t.editor.clipTools.filmSound;
  const level = t.editor.clipTools.volume;
  const pct = clipVolumePct(clip);
  const raw = clip.audio ? model : setFilmSoundRole(model, clip.id);
  const canEnableStem = clip.audio || canAddFilmStem(model);
  const canEnableRaw = clip.audio || audioInputs(raw) < editorAudioLimit(raw);
  function change(value: string) {
    if (value === "raw") {
      if (canEnableRaw) apply(setClipAudio(raw, clip.id, true));
    } else if (value === "") {
      apply(setClipAudio(setFilmSoundRole(model, clip.id), clip.id, false));
    } else {
      apply(setFilmSoundRole(model, clip.id, value as FilmSoundRole));
    }
  }
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <label className="flex flex-col gap-1 text-sm">
        {l.role}
        <select className="min-h-11" disabled={clip.freeze} value={clip.audio ? "raw" : clip.filmSoundRole ?? ""}
          onChange={(e) => change(e.target.value)}>
          <option value="">{l.none}</option>
          <option value="raw" disabled={!canEnableRaw}>{l.raw}</option>
          <option value="ambience" disabled={!canEnableStem}>{l.ambience}</option>
          <option value="dialogue" disabled={!canEnableStem || clip.speed !== 1 || !!clip.reverse || !!clip.speed_curve}>{l.dialogue}</option>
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
