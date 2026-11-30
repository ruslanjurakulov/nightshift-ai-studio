import { describe, expect, it } from "vitest";
import { sourceTimeAt, type VideoClip, type EditorAsset, newDocForAsset, toModel, toDoc, validateTimeline } from "@/lib/editor";
import { adjacentComparisonFrame, comparisonFrameNumber, comparisonOffset, reviewFrameInCut, replaceClipVersion, versionWindow } from "@/lib/editorClipVersion";

const id = "41111111-1111-4111-8111-111111111111";
const variant: EditorAsset = { id: "42222222-2222-4222-8222-222222222222", kind: "video", name: "Alternative", width: 640, height: 360, durationS: 2, viewUrl: null, thumbUrl: null };
const base = toModel(newDocForAsset({ id, width: 640, height: 360, durationS: 9 })!);
const cut = { ...base.clips[0], id: "take", in_s: 5, out_s: 7, start_s: 3, speed: 2, gain_db: -3, reverse: true };
const model = { ...base, clips: [{ ...base.clips[0], out_s: 3 }, cut] };

function step(clip: VideoClip, offset: number, fps: number, dir: -1 | 1) {
  return adjacentComparisonFrame(clip, comparisonFrameNumber(clip, offset, fps), fps, dir);
}

describe("clip version replacement", () => {
  it("starts an A/B comparison at the source position under the timeline playhead", () => {
    expect(comparisonOffset({ ...cut, reverse: false }, 3.25)).toBe(0.5);
    expect(comparisonOffset(cut, 3.25)).toBe(1.5);
    expect(comparisonOffset({ ...cut, freeze: true }, 3.25)).toBe(0);
    // Playhead outside a selected clip: use its first timeline position.
    expect(comparisonOffset(cut, 4)).toBe(2);
    expect(comparisonOffset({ ...cut, reverse: false }, 0)).toBe(0);
    const sound = { id: "s", asset_id: id, start_s: 3, in_s: 5, out_s: 7, gain_db: 0, fade_in_s: 0, fade_out_s: 0 };
    expect(comparisonOffset(sound, 3.25)).toBe(0.25);
  });
  it("steps between project frames inside a cut, including off-grid starts and a scrub between frames", () => {
    const forward = { ...cut, reverse: false, start_s: 3.015 };
    const from = 0.15; // At 2×, project time is 3.09.
    expect(step(forward, from, 25, 1)).toBeCloseTo((3.12 - 3.015) * 2);
    expect(step(forward, from, 25, -1)).toBeCloseTo((3.08 - 3.015) * 2);
    expect(step(forward, 0, 25, -1)).toBeNull();
    // 0.267 is the millisecond return-link representation of frame 8 at 30 fps.
    expect(step({ ...cut, speed: 1, reverse: false }, 0.267, 30, -1)).toBeCloseTo(7 / 30);
    expect(step({ ...cut, speed: 1, reverse: false }, 0.233, 30, 1)).toBeCloseTo(8 / 30);
    expect(step({ ...cut, reverse: false }, 1.92, 25, 1)).toBeNull();
    expect(step({ ...cut, freeze: true }, 0, 25, 1)).toBeNull();
  });
  it("follows reverse playback and the existing variable-speed clock in either direction", () => {
    expect(step(cut, 1, 30, 1)).toBeCloseTo(1 - 2 / 30);
    expect(step(cut, 1, 30, -1)).toBeCloseTo(1 + 2 / 30);
    const ramp = { ...cut, reverse: false, speed_curve: [{ at: 0, speed: 0.5 }, { at: 1, speed: 2 }] };
    const offset = sourceTimeAt(ramp, 3.5) - ramp.in_s;
    const next = step(ramp, offset, 30, 1)!;
    expect(next).toBeCloseTo(sourceTimeAt(ramp, 3.5 + 1 / 30) - ramp.in_s, 8);
    expect(step(ramp, next, 30, -1)).toBeCloseTo(offset, 8);
  });
  it("visits a frame inside the selected clip including when native playback stops at its out-point", () => {
    const clip = { ...cut, start_s: 3.01, speed: 1, reverse: false };
    expect(reviewFrameInCut(clip, 90.3, 30)).toBe(91);
    expect(reviewFrameInCut(clip, 92.9, 30)).toBe(92);
    expect(reviewFrameInCut(cut, 120, 30)).toBe(119);
    expect(reviewFrameInCut(clip, null, 30)).toBeNull();
    const shortSound = { id: "s", asset_id: id, start_s: 3.01, in_s: 1, out_s: 1.01, gain_db: 0, fade_in_s: 0, fade_out_s: 0 };
    expect(reviewFrameInCut(shortSound, comparisonFrameNumber(shortSound, 0, 30), 30)).toBeNull();
    expect(comparisonFrameNumber({ ...shortSound, out_s: 1.5 }, 0.09, 30)).toBe(93);
  });
  it("can use an exact segment while preserving cut position, IDs, effects and all other tracks", () => {
    expect(versionWindow(cut, variant, "aligned")).toBeNull();
    const next = replaceClipVersion(model, "video", cut, variant, "segment");
    expect(next.clips[1]).toEqual({ ...cut, asset_id: variant.id, in_s: 0, out_s: 2 });
    expect(next.clips[0]).toBe(model.clips[0]);
    expect(next.sounds).toBe(model.sounds);
    expect(model.clips[1].asset_id).toBe(id);
    expect(validateTimeline(toDoc(next))).toEqual([]);
  });
  it("blocks changed targets, wrong kinds, unmeasured or short files", () => {
    expect(replaceClipVersion(model, "video", { ...cut, in_s: 3 }, variant, "segment")).toBe(model);
    for (const bad of [{...variant, kind:"audio" as const}, {...variant, durationS:null}, {...variant, durationS:1.999}])
      expect(replaceClipVersion(model, "video", cut, bad, "segment")).toBe(model);
  });
  it("keeps the original range of a full-length take and maps a dialogue window into a segment take", () => {
    const clip = { ...cut, filmDialogue: [4.5, 6.5] as [number, number] };
    const project = { ...model, clips: [clip] };
    const full = replaceClipVersion(project, "video", clip, { ...variant, durationS: 9 }, "aligned");
    expect(full.clips[0]).toEqual({ ...clip, asset_id: variant.id });
    expect(replaceClipVersion(project, "video", clip, variant, "segment").clips[0].filmDialogue).toEqual([0, 1.5]);
  });
  it("replaces only the selected sound, preserving mix, fades and timed text", () => {
    const sound = { id: "bell", asset_id: id, start_s: 2.25, in_s: 1, out_s: 2, gain_db: -8, fade_in_s: 0.1, fade_out_s: 0.2 };
    const project = { ...model, sounds: [sound], captions: { cues: [] } };
    const next = replaceClipVersion(project, "audio", sound, { ...variant, kind:"audio" }, "aligned");
    expect(next.sounds[0]).toEqual({ ...sound, asset_id: variant.id });
    expect(next.clips).toBe(project.clips);
    expect(next.captions).toBe(project.captions);
  });
});
