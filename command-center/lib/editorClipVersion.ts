import { clipEnd, clipLength, ms, soundLength, sourceTimeAt, type EditorAsset, type EditorModel, type SoundClip, type VideoClip } from "@/lib/editor";

import { rampAbsolute, rampOutTime } from "./editorSpeedRamp";
import type { ClipReturnTarget } from "./creative/improve";

export type WindowMode = "aligned" | "segment";
type MediaClip = VideoClip | SoundClip;

/** Resolve against the current timeline, including edits and restored drafts made since opening the page. */
export function findReturnCut(model: EditorModel, target?: ClipReturnTarget | null) {
  if (!target) return null;
  const matches = (c: MediaClip) => c.id === target.id && c.asset_id === target.source &&
    c.in_s === target.inS && c.out_s === target.outS;
  return model.clips.find(matches) ?? model.sounds.find(matches) ?? null;
}

/** Source-relative position for comparing full sources and segment-only takes at the same cut. */
export function comparisonOffset(clip: MediaClip, playhead: number) {
  const length = "speed" in clip ? clipLength(clip) : soundLength(clip);
  const time = playhead >= clip.start_s && playhead < clip.start_s + length ? playhead : clip.start_s;
  return "speed" in clip ? sourceTimeAt(clip, time) - clip.in_s : time - clip.start_s;
}

/** Project frame at this source offset. A scrub between frames keeps its fractional position. */
export function comparisonFrameNumber(clip: MediaClip, offset: number, fps: number): number | null {
  if (fps <= 0 || ("speed" in clip && clip.freeze)) return null;
  const span = clip.out_s - clip.in_s;
  const source = Math.max(0, Math.min(span, offset));
  let elapsed = source;
  if ("speed" in clip) {
    elapsed = clip.speed_curve?.length
      ? rampOutTime(rampAbsolute(clip.speed_curve, span), source)
      : (clip.reverse ? span - source : source) / clip.speed;
  }
  const frame = (clip.start_s + elapsed) * fps;
  // A Studio return link stores whole milliseconds. A restored frame can be half a millisecond off-grid.
  const nearest = Math.round(frame);
  return Math.abs(frame - nearest) <= 0.000501 * fps ? nearest : frame;
}

/** The visible project frame to visit. The exclusive out-point belongs to the following cut. */
export function reviewFrameInCut(clip: MediaClip, frame: number | null, fps: number): number | null {
  if (frame === null) return null;
  const end = "speed" in clip ? clipEnd(clip) : ms(clip.start_s + soundLength(clip));
  const first = Math.ceil(clip.start_s * fps - 1e-9);
  const last = Math.ceil(end * fps - 1e-9) - 1;
  return first <= last ? Math.min(last, Math.max(first, Math.floor(frame))) : null;
}

/** Offset of the adjacent project frame strictly inside this cut, ready to seek either take. */
export function adjacentComparisonFrame(clip: VideoClip, frame: number | null, fps: number, dir: -1 | 1): number | null {
  if (frame === null) return null;
  const number = dir === 1 ? Math.floor(frame) + 1 : Math.ceil(frame) - 1;
  const time = number / fps;
  if (time < clip.start_s || time >= clipEnd(clip)) return null;
  return sourceTimeAt(clip, time) - clip.in_s;
}

/** A whole-source take uses the old timecodes. A take made from just this segment starts at zero. */
export function versionWindow(clip: MediaClip, candidate: EditorAsset, mode: WindowMode) {
  const start = mode === "aligned" ? clip.in_s : 0;
  const end = mode === "aligned" ? clip.out_s : ms(clip.out_s - clip.in_s);
  if (candidate.durationS === null || !Number.isFinite(candidate.durationS) || candidate.durationS < end) return null;
  return { in_s: start, out_s: end };
}

/** One source changes. Clip IDs, placement, transitions, linked tracks and user-authored effects survive. */
export function replaceClipVersion(model: EditorModel, kind: "video" | "audio", target: MediaClip, candidate: EditorAsset, mode: WindowMode): EditorModel {
  if (kind !== candidate.kind || candidate.id === target.asset_id) return model;
  const clips = kind === "video" ? model.clips : model.sounds;
  const current = clips.find(c => c.id === target.id);
  if (!current || current.asset_id !== target.asset_id || current.in_s !== target.in_s || current.out_s !== target.out_s) return model;
  const window = versionWindow(current, candidate, mode);
  if (!window) return model;
  const patch = { ...window, asset_id: candidate.id };
  if (kind === "audio") return { ...model, sounds: model.sounds.map(c => c.id === target.id ? { ...c, ...patch } : c) };
  return { ...model, clips: model.clips.map(c => {
    if (c.id !== target.id) return c;
    const next = { ...c, ...patch };
    if (mode === "segment" && c.filmDialogue) {
      const start = Math.max(c.in_s, c.filmDialogue[0]);
      const end = Math.min(c.out_s, c.filmDialogue[1]);
      if (start < end) next.filmDialogue = [ms(start - c.in_s), ms(end - c.in_s)];
      else delete next.filmDialogue;
    }
    return next;
  }) };
}
