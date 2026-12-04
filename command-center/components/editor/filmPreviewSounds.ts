import {
  clipLength, crossfadeOf, duckGainAt, soundLength, sourceTimeAt,
  type EditorModel, type SoundClip, type VideoClip,
} from "@/lib/editor";
import { filmMixForModel } from "@/lib/editorFilmMix";

export interface PreviewSound extends SoundClip {
  duckSpans?: readonly (readonly [number, number])[];
  picture?: VideoClip;
}

export function filmPreviewSounds(model: EditorModel, clips: readonly VideoClip[]): PreviewSound[] {
  const sound = filmMixForModel(model)?.sound;
  if (!sound) return model.sounds;
  const sounds: PreviewSound[] = model.sounds.map((x) =>
    x.role !== "speech" && x.duck ? { ...x, duckSpans: sound.music_duck_spans } : x);
  for (const [index, clip] of clips.entries()) {
    const role = clip.filmSoundRole;
    if (!role || clip.freeze) continue;
    const dialogue = role === "dialogue";
    sounds.push({
      id: `film:${clip.id}`, asset_id: clip.asset_id, picture: clip, start_s: clip.start_s,
      in_s: clip.in_s, out_s: clip.out_s, gain_db: sound.gain_db + (clip.gain_db ?? 0),
      fade_in_s: crossfadeOf(clip), fade_out_s: clips[index + 1] ? crossfadeOf(clips[index + 1]) : 0,
      duck: { amount_db: dialogue ? sound.dialogue_duck_db : sound.ambience_duck_db, attack_s: sound.attack_s, release_s: sound.release_s },
      duckSpans: dialogue ? sound.dialogue_duck_spans : sound.ambience_duck_spans,
    });
  }
  return sounds;
}

export function previewSoundLength(clip: PreviewSound) {
  return clip.picture ? clipLength(clip.picture) : soundLength(clip);
}

export function previewSoundTime(clip: PreviewSound, time: number) {
  return clip.picture ? sourceTimeAt(clip.picture, time) : clip.in_s + time - clip.start_s;
}

export function previewEnvelope(clip: PreviewSound, speech: readonly (readonly [number, number])[], time: number, film: boolean) {
  const duck = clip.duck ? duckGainAt(clip.duck, clip.duckSpans ?? speech, time) : 1;
  if (!film) return duck;
  const into = time - clip.start_s;
  const fade = Math.min(1, clip.fade_in_s ? into / clip.fade_in_s : 1,
    clip.fade_out_s ? (previewSoundLength(clip) - into) / clip.fade_out_s : 1);
  return duck * Math.max(0, fade);
}
