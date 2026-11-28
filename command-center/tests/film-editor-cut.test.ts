import { describe, expect, it } from "vitest";
import { docDuration, toDoc, toModel, validateTimeline, type TimelineDoc } from "@/lib/editor";
import cut from "./fixtures/film-editor-cut.json";

describe("a timeline produced by Film assembly", () => {
  it("round-trips source timing, overlaps, narration, music and burned captions while shot sound lives outside the editor document", () => {
    expect(validateTimeline(cut.doc)).toEqual([]);
    const model = toModel(cut.doc as TimelineDoc);
    const saved = toDoc(model);
    expect(validateTimeline(saved)).toEqual([]);
    expect([saved.width, saved.height, saved.fps, docDuration(saved)]).toEqual([720, 1280, 30, 12]);

    const source = cut.doc.tracks.find((t) => t.kind === "V")!.clips;
    const picture = saved.tracks.find((t) => t.kind === "V")!.clips;
    expect(picture.map((c) => c.asset_id)).toEqual(source.map((c) => c.asset_id));
    expect(picture.map((c) => [c.start_s, c.in_s, c.out_s])).toEqual([
      [0, 0, 4.5], [4.5, 0.042, 1.542], [5.5, 0, 4.5], [10, 0.042, 2.042],
    ]);
    expect(picture[2].transition).toEqual({ type: "crossfade", duration_s: 0.5 });
    expect(saved.captions).toEqual(cut.doc.captions);
    expect(cut.doc.captions.cues).toHaveLength(4);
    expect(cut.srt.trim().split("\n\n")).toHaveLength(4);

    const audio = saved.tracks.filter((t) => t.kind === "A");
    expect(audio.map((t) => t.role).sort()).toEqual(["music", "speech"]);
    expect(audio.flatMap((t) => t.clips.map((c) => [c.asset_id, c.start_s, c.in_s, c.out_s])))
      .toEqual(cut.doc.tracks.filter((t) => t.kind === "A")
        .flatMap((t) => t.clips.map((c) => [c.asset_id, c.start_s, c.in_s, c.out_s])));

    // The assembly renders these shots through film_mix. Feeding only the document
    // to the editor omits their sound even when the picture and A tracks round-trip.
    expect(cut.sound.stem).toEqual([
      { clip: "v02_1", role: "ambience" }, { clip: "v02_2", role: "ambience" },
    ]);
    expect(picture.some((clip) => clip.audio === true)).toBe(false);
  });
});
