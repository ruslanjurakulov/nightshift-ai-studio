import { describe, expect, it } from "vitest";
import { layout, toModel, type TimelineDoc } from "@/lib/editor";
import { filmTransitionAt } from "@/components/editor/FilmPictureTransition";
import { filmPreviewSounds, previewEnvelope, previewSoundTime } from "@/components/editor/filmPreviewSounds";
import cut from "./fixtures/film-editor-cut.json";

const model = () => toModel({
  ...cut.doc,
  film_mix: { format: 2, sound: cut.sound, caption_mode: "both", dialogue: [] },
} as unknown as TimelineDoc);

describe("auditioning the assembled Film cut", () => {
  it("shows both selected sources through a half-second dissolve", () => {
    const clips = layout(model().clips);
    expect(filmTransitionAt(clips, 1, 5.49)).toBeNull();
    expect(filmTransitionAt(clips, 1, 5.75)).toMatchObject({ kind: "picture", clip: { id: "v02_1" }, opacity: 0.5 });
    expect(filmTransitionAt(clips, 2, 6.1)).toBeNull();
  });

  it("dips to black at a touching cut and comes back up on the incoming shot", () => {
    const clips = layout(model().clips);
    clips[1] = { ...clips[1], transition: { type: "dip_to_black", duration_s: 0.6 } };
    expect(filmTransitionAt(clips, 0, 4.35)?.opacity).toBeCloseTo(0.5);
    expect(filmTransitionAt(clips, 1, 4.5)).toEqual({ kind: "black", opacity: 1 });
    expect(filmTransitionAt(clips, 1, 4.65)?.opacity).toBeCloseTo(0.5);
  });

  it("auditions each linked ambience once, follows its trim and lowers it under the voice", () => {
    const edit = model();
    const sounds = filmPreviewSounds(edit, layout(edit.clips));
    const stems = sounds.filter(s => s.picture);
    expect(stems.map(s => s.picture?.id)).toEqual(["v02_1", "v02_2"]);
    expect(edit.clips.every(c => !c.audio)).toBe(true);
    expect(previewSoundTime(stems[1], 10.5)).toBeCloseTo(0.542);
    expect(previewEnvelope(stems[0], [], 5.75, true)).toBeCloseTo(0.5 * 10 ** (-12 / 20));
    expect(previewEnvelope(stems[0], [], 6.5, true)).toBeCloseTo(10 ** (-12 / 20));
    expect(previewEnvelope(sounds.find(s => s.id === "m1")!, [], 0, true)).toBe(0);
  });
});
