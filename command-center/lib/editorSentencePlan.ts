import { addSound, clipAt, clipEnd, ms, pictureEndOf, soundLength, toDoc, validateTimeline, type EditorAsset, type EditorModel } from "@/lib/editor";
import { captionsOf, PAUSE_S, type Cue } from "@/lib/captions";
import { extractRange } from "@/lib/editorRange";

export type SentencePlan = { cueId: string; cut: boolean; soundId: string; pause?: boolean };
export type SentenceProposal = { start: number; cutEnd: number | null; soundEnd: number | null };

type Result = { problem: "empty" | "range" | "layers" | "audio" } | {
  model: EditorModel;
  cue: Cue;
  start: number;
  end: number;
  soundEnd: number | null;
};

/** A gap in timed speech is a candidate to audition, not a measurement of silence. */
export function precedingCaptionGap(cues: readonly Cue[], cue: Cue): number | null {
  const previous = cues[cues.findIndex(c => c.id === cue.id) - 1];
  return previous && ms(cue.start_s - previous.end_s) >= PAUSE_S ? previous.end_s : null;
}

/** A dry run against the current document. The caller can commit the result in one undo step. */
export function planSentence(model: EditorModel, choice: SentencePlan, files: readonly EditorAsset[]): Result {
  const captions = captionsOf(model);
  const cue = captions?.cues.find(c => c.id === choice.cueId);
  if (!cue || !captions || (!choice.cut && !choice.soundId)) return { problem: "empty" };
  const gap = choice.cut && choice.pause;
  const start = gap ? precedingCaptionGap(captions.cues, cue) : cue.start_s;
  const end = gap ? cue.start_s : cue.end_s;
  if (start === null) return { problem: "range" };
  const hit = clipAt(model, start);
  if (!hit || end > pictureEndOf(model)) return { problem: "range" };
  let next = model;
  if (choice.cut) {
    if (gap && hit.clip.id !== clipAt(model, cue.start_s)?.clip.id) return { problem: "layers" };
    // A sentence edit only owns one shot. Keep unknown tracks and intersecting
    // authored graphics intact until the editor can offer an explicit policy for them.
    if (end > clipEnd(hit.clip) || model.keep.length ||
        model.sounds.some(sound => sound.start_s < end && ms(sound.start_s + soundLength(sound)) > start) ||
        [...model.texts, ...(model.overlays ?? []), ...(model.shapes ?? [])]
          .some(layer => layer.start_s < end && layer.end_s > start) ||
        captions.cues.some(c => c.id !== cue.id && c.start_s < end && c.end_s > start)) return { problem: "layers" };
    const out = extractRange(model, start, end, true);
    if ("problem" in out || ms(pictureEndOf(model) - pictureEndOf(out.model)) !== ms(end - start)) return { problem: "range" };
    const shift = <T extends { start_s: number; end_s: number }>(item: T): T => item.start_s < end ? item : {
      ...item, start_s: ms(item.start_s - (end - start)), end_s: ms(item.end_s - (end - start)),
    };
    next = {
      ...out.model,
      texts: model.texts.map(shift),
      ...(model.overlays ? { overlays: model.overlays.map(shift) } : {}),
      ...(model.shapes ? { shapes: model.shapes.map(shift) } : {}),
    };
    // Preserve the exact authored caption style, including absent defaults.
    next.captions = { ...model.captions as object, cues: captions.cues.filter(c => gap || c.id !== cue.id).map(shift) };
  }
  let soundEnd = null;
  if (choice.soundId) {
    const file = files.find(a => a.id === choice.soundId && a.kind === "audio");
    const added = file && addSound(next, file, start);
    if (!added) return { problem: "audio" };
    const sound = added.model.sounds.find(s => s.id === added.id)!;
    if (sound.start_s !== start || sound.start_s + soundLength(sound) > pictureEndOf(next) + 0.0005) return { problem: "audio" };
    next = added.model;
    soundEnd = ms(start + soundLength(sound));
  }
  if (validateTimeline(toDoc(next)).length) return { problem: "range" };
  return { model: next, cue, start, end, soundEnd };
}
