import { describe, expect, it } from "vitest";
import { newDocForAsset, pictureEndOf, toDoc, toModel, validateTimeline, type EditorAsset } from "@/lib/editor";
import { captionsOf } from "@/lib/captions";
import { planSentence } from "@/lib/editorSentencePlan";

const video: EditorAsset = { id: "11111111-1111-4111-8111-111111111111", kind: "video", durationS: 9, width: 640, height: 360, name: "Source", thumbUrl: null, viewUrl: null };
const bell: EditorAsset = { ...video, id: "22222222-2222-4222-8222-222222222222", kind: "audio", name: "Bell", durationS: 0.35 };
function setup() {
  return toModel({ ...newDocForAsset(video)!, captions: { cues: [
    { id: "s1", start_s: 0.5, end_s: 2, text: "Opening" },
    { id: "s2", start_s: 3, end_s: 5.5, text: "Cut me" },
    { id: "s3", start_s: 6, end_s: 8, text: "Ending" },
  ] } });
}
const both = { cueId: "s2", cut: true, soundId: bell.id };
describe("a reviewed transcript edit", () => {
  it("previews without mutation, cuts precisely, keeps captions aligned and places the sound on the cut", () => {
    const model = setup(), before = toDoc(model);
    const result = planSentence(model, both, [bell]);
    if ("problem" in result) throw Error(result.problem);
    expect(toDoc(model)).toEqual(before);
    expect(validateTimeline(toDoc(result.model))).toEqual([]);
    expect(pictureEndOf(result.model)).toBe(6.5);
    expect(result.model.clips.map(c => [c.in_s, c.out_s])).toEqual([[0, 3], [5.5, 9]]);
    expect(captionsOf(result.model)?.cues.map(c => [c.id, c.start_s, c.end_s])).toEqual([["s1", 0.5, 2], ["s3", 3.5, 5.5]]);
    expect(result.model.sounds[0]).toMatchObject({ asset_id: bell.id, start_s: 3, out_s: 0.35 });
    expect(result.soundEnd).toBe(3.35);
  });
  it("can place just the sound, and rejects unavailable sources without applying even the cut", () => {
    const model = setup();
    const result = planSentence(model, { ...both, cut: false }, [bell]);
    if ("problem" in result) throw Error(result.problem);
    expect(result.model.clips).toBe(model.clips);
    expect(result.model.captions).toBe(model.captions);
    expect(planSentence(model, both, [])).toEqual({ problem: "audio" });
  });
  it("keeps hand edits intact if the proposed range crosses a graphic; later titles follow the cut", () => {
    const model = setup();
    const title = { id: "t1", start_s: 4, end_s: 5, text: "Title", size: 40, x: 0.5, y: 0.5, anchor: "center" as const };
    expect(planSentence({ ...model, texts: [title] }, both, [bell])).toEqual({ problem: "layers" });
    const result = planSentence({ ...model, texts: [{ ...title, start_s: 7, end_s: 8 }] }, both, [bell]);
    if ("problem" in result) throw Error(result.problem);
    expect(result.model.texts[0]).toEqual({ ...title, start_s: 4.5, end_s: 5.5 });
  });
  it("never cuts through an independently placed music or effects clip", () => {
    const model = setup();
    model.sounds = [{ id: "m1", asset_id: bell.id, start_s: 3.1, in_s: 0, out_s: 0.35, gain_db: -5, fade_in_s: 0, fade_out_s: 0 }];
    expect(planSentence(model, both, [bell])).toEqual({ problem: "layers" });
    expect(model.sounds[0].gain_db).toBe(-5);
  });
  it("offers a measured gap without deleting the following sentence", () => {
    const result = planSentence(setup(), { ...both, pause: true }, [bell]);
    if ("problem" in result) throw Error(result.problem);
    expect([result.start, result.end]).toEqual([2, 3]);
    expect(captionsOf(result.model)?.cues[1]).toMatchObject({ id: "s2", start_s: 2, end_s: 4.5 });
    expect(result.model.sounds[0].start_s).toBe(2);
  });
  it("refuses a rounded cut instead of silently deleting adjacent words", () => {
    const model = setup();
    model.captions = { cues: [{ id: "s2", start_s: 0.01, end_s: 3, text: "Near edge" }] };
    expect(planSentence(model, both, [bell])).toEqual({ problem: "range" });
  });
});
