import {
  DUCK_DEFAULT,
  audioInputs,
  MAX_DURATION_S,
  layout,
  mergeSpans,
  ms,
  speechSpans,
  type EditorModel,
  type VideoClip,
} from "@/lib/editor";

export type FilmSoundRole = "ambience" | "dialogue";
export type FilmCaptionMode = "none" | "burn" | "sidecar" | "both";
type Span = [number, number];
export const MAX_FILM_STEMS = 180;
export const MAX_FILM_AUDIO_INPUTS = 32;

export interface FilmSound {
  stem: { clip: string; role: FilmSoundRole }[];
  gain_db: number;
  attack_s: number;
  release_s: number;
  ambience_duck_db: number;
  ambience_duck_spans: Span[];
  dialogue_duck_db: number;
  dialogue_duck_spans: Span[];
  music_duck_db: number;
  music_duck_spans: Span[];
}

export interface FilmMix {
  format: 2;
  caption_mode: FilmCaptionMode;
  sound: FilmSound | null;
  /** Speech windows in original file seconds. A trim can move past a whole window. */
  dialogue: { clip: string; in_s: number; out_s: number }[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const bounded = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isObject(value) && keys.length === Object.keys(value).length && keys.every((k) => Object.hasOwn(value, k));
}
function spansOk(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_FILM_STEMS) return false;
  let prev = 0;
  for (const s of value) {
    if (!Array.isArray(s) || s.length !== 2 || !bounded(s[0], prev, MAX_DURATION_S) ||
        !bounded(s[1], s[0], MAX_DURATION_S) || s[1] === s[0]) return false;
    prev = s[1];
  }
  return true;
}

export function filmMixProblem(value: unknown, tracks: unknown[], captions?: unknown): string | null {
  if (!exact(value, ["format", "caption_mode", "dialogue", "sound"]) || value.format !== 2 ||
      (typeof value.caption_mode !== "string" || !["burn", "both", "none", "sidecar"].includes(value.caption_mode))) return "unsupported Film mix";
  if (value.caption_mode === "none" && isObject(captions) && Array.isArray(captions.cues) && captions.cues.length)
    return "caption cues require a Film caption output";
  if (!Array.isArray(value.dialogue) || value.dialogue.length > MAX_FILM_STEMS) return "invalid Film dialogue regions";
  const sound = value.sound;
  if (sound === null) return value.dialogue.length ? "dialogue needs a Film sound stem" : null;
  if (!exact(sound, [
    "stem", "gain_db", "attack_s", "release_s", "ambience_duck_db", "ambience_duck_spans",
    "dialogue_duck_db", "dialogue_duck_spans", "music_duck_db", "music_duck_spans",
  ]) || !Array.isArray(sound.stem) || !sound.stem.length || sound.stem.length > MAX_FILM_STEMS ||
      !bounded(sound.gain_db, -60, 12) || !bounded(sound.attack_s, 0.05, 2) || !bounded(sound.release_s, 0.1, 5))
    return "invalid Film sound";
  for (const role of ["ambience", "dialogue", "music"])
    if (!bounded(sound[role + "_duck_db"], 0, 40) || !spansOk(sound[role + "_duck_spans"]))
      return "invalid Film duck envelope";
  const picture = new Map<unknown, Record<string, unknown>>();
  for (const t of tracks)
    if (isObject(t) && t.kind === "V" && Array.isArray(t.clips))
      for (const c of t.clips) if (isObject(c)) picture.set(c.id, c);
  const roles = new Map<string, FilmSoundRole>();
  for (const s of sound.stem) {
    if (!exact(s, ["clip", "role"]) || typeof s.clip !== "string" ||
        (s.role !== "dialogue" && s.role !== "ambience") || roles.has(s.clip)) return "invalid Film stem entry";
    const c = picture.get(s.clip);
    if (!c || c.audio === true || c.freeze === true) return "Film stem requires one sounding copy of an unfrozen picture clip";
    if (s.role === "dialogue" && (c.reverse === true || c.speed_curve !== undefined || (c.speed ?? 1) !== 1))
      return "Film dialogue requires a forward clip at original speed";
    roles.set(s.clip, s.role);
  }
  if (value.dialogue.length && ![...roles.values()].includes("dialogue")) return "dialogue windows need a dialogue stem";
  const seen = new Set<string>();
  for (const r of value.dialogue) {
    if (!exact(r, ["clip", "in_s", "out_s"]) || typeof r.clip !== "string" || !picture.has(r.clip) ||
        seen.has(r.clip) || !bounded(r.in_s, 0, MAX_DURATION_S) || !bounded(r.out_s, r.in_s, MAX_DURATION_S) ||
        r.in_s === r.out_s) return "invalid Film dialogue source region";
    const clip = picture.get(r.clip)!;
    if (clip.freeze === true || clip.reverse === true || clip.speed_curve !== undefined || (clip.speed ?? 1) !== 1)
      return "Film dialogue requires a forward clip at original speed";
    seen.add(r.clip);
  }
  return null;
}

/** Assemble the explicit envelopes from the current edit. Dialogue anchors travel with their picture
 * through splits/copies. Speech and music remain independent editable A clips. */
export function filmMixForModel(model: EditorModel): FilmMix | undefined {
  if (!model.film_mix) return undefined;
  const clips = layout(model.clips);
  const stem = clips.filter((c) => c.filmSoundRole && !c.freeze).map((c) => ({ clip: c.id, role: c.filmSoundRole! }));
  const dialogue: FilmMix["dialogue"] = [];
  const speaking: Span[] = [];
  const hasDialogue = stem.some((s) => s.role === "dialogue");
  for (const c of clips) {
    if (!hasDialogue || !c.filmDialogue || c.freeze) continue;
    const [start, end] = c.filmDialogue;
    dialogue.push({ clip: c.id, in_s: start, out_s: end });
    const lo = Math.max(c.in_s, start);
    const hi = Math.min(c.out_s, end);
    if (hi > lo) speaking.push([ms(c.start_s + lo - c.in_s), ms(c.start_s + hi - c.in_s)]);
  }
  const mix = { ...model.film_mix };
  if (mix.caption_mode === "none" && isObject(model.captions) && Array.isArray(model.captions.cues) && model.captions.cues.length)
    mix.caption_mode = "burn";
  if (!stem.length) return { ...mix, sound: null, dialogue };
  const old = mix.sound;
  const attack = old?.attack_s ?? DUCK_DEFAULT.attack_s;
  const release = old?.release_s ?? DUCK_DEFAULT.release_s;
  // Assembly merges on integer milliseconds, including the exact gap boundary.
  const gap = Math.round((attack + release) * 1000);
  const merged = (spans: Span[]): Span[] => mergeSpans(
    spans.map(([a, b]) => [Math.round(a * 1000), Math.round(b * 1000)]), gap,
  ).map(([a, b]) => [a / 1000, b / 1000]);
  const narration = speechSpans(model);
  const allSpeech = merged([...narration, ...speaking]);
  const duck = model.sounds.find((s) => s.role !== "speech" && s.duck)?.duck;
  return { ...mix, dialogue, sound: {
    stem, gain_db: old?.gain_db ?? 0, attack_s: attack, release_s: release,
    ambience_duck_db: old?.ambience_duck_db ?? 12, ambience_duck_spans: allSpeech,
    dialogue_duck_db: old?.dialogue_duck_db ?? 12, dialogue_duck_spans: merged(narration),
    music_duck_db: duck?.amount_db ?? 0, music_duck_spans: duck ? allSpeech : [],
  } };
}

/** Use the managed source in place of the regular picture audio. An author's new dialogue role
 * starts with the full audible source range; a Film import supplies its selected speech window. */
export function setFilmSoundRole(model: EditorModel, id: string, role?: FilmSoundRole): EditorModel {
  if (!model.film_mix) return model;
  const selected = model.clips.find((c) => c.id === id);
  if (!selected || (selected.filmSoundRole === role && (role || !selected.filmDialogue)) || (role && selected.freeze) ||
      (role === "dialogue" && (selected.reverse || selected.speed_curve || selected.speed !== 1)) ||
      (role && !selected.filmSoundRole && model.clips.filter((c) => c.filmSoundRole && !c.freeze).length >= MAX_FILM_STEMS))
    return model;
  if (role && !selected.audio && !canAddFilmStem(model)) return model;
  const clips = model.clips.map((c): VideoClip => {
    if (c.id !== id) return c;
    const rest = { ...c };
    delete rest.filmSoundRole;
    delete rest.filmDialogue;
    if (!role) return { ...rest, audio: false };
    return { ...rest, audio: false, filmSoundRole: role,
      ...(role === "dialogue" ? { filmDialogue: [c.in_s, c.out_s] as Span } : {}) };
  });
  return { ...model, clips: keepActiveDialogue(clips) };
}

/** Some silent shots carry speech timing for the same scene as an audible dialogue shot.
 * After deleting or muting the last dialogue source, those timing windows no longer apply. */
export function keepActiveDialogue(clips: VideoClip[]): VideoClip[] {
  if (clips.some((c) => c.filmSoundRole === "dialogue") || !clips.some((c) => c.filmDialogue)) return clips;
  return clips.map((c) => {
    if (!c.filmDialogue) return c;
    const cleared = { ...c };
    delete cleared.filmDialogue;
    return cleared;
  });
}

/** A first managed source adds one mixer input. Further shots share the same stem. */
export function canAddFilmStem(model: EditorModel): boolean {
  return model.clips.some((c) => c.filmSoundRole && !c.freeze) || audioInputs(model) < MAX_FILM_AUDIO_INPUTS;
}

export function hasFilmDialogueTiming(c: VideoClip): boolean {
  return c.filmSoundRole === "dialogue" || c.filmDialogue !== undefined;
}
