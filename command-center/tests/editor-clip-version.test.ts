import { describe, expect, it } from "vitest";
import { type EditorAsset, newDocForAsset, toModel, toDoc, validateTimeline } from "@/lib/editor";
import { comparisonOffset, replaceClipVersion, versionWindow } from "@/lib/editorClipVersion";

const id = "41111111-1111-4111-8111-111111111111";
const variant: EditorAsset = { id: "42222222-2222-4222-8222-222222222222", kind: "video", name: "Alternative", width: 640, height: 360, durationS: 2, viewUrl: null, thumbUrl: null };
const base = toModel(newDocForAsset({ id, width: 640, height: 360, durationS: 9 })!);
const cut = { ...base.clips[0], id: "take", in_s: 5, out_s: 7, start_s: 3, speed: 2, gain_db: -3, reverse: true };
const model = { ...base, clips: [{ ...base.clips[0], out_s: 3 }, cut] };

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
