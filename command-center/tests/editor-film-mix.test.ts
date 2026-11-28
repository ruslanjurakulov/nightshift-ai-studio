import { describe, expect, it } from "vitest";
import {
  docDuration, duplicateClip, removeClip, setClipAudio, setClipVolume, splitClip, toDoc, toModel,
  trimClip, updateSound, validateTimeline, type TimelineDoc,
} from "@/lib/editor";
import { filmMixForModel, setFilmSoundRole, type FilmMix } from "@/lib/editorFilmMix";
import { setClipCurve, setClipFreeze, setClipReverse, setClipSpeed } from "@/lib/editorMotion";
import cut from "./fixtures/film-editor-cut.json";

function imported(): TimelineDoc {
  type Cut = { doc: TimelineDoc; sound: FilmMix["sound"] };
  const { doc, sound } = structuredClone(cut) as unknown as Cut;
  return { ...doc, film_mix: { format: 2, sound, caption_mode: "both", dialogue: [] } };
}

describe("the editable Film soundtrack", () => {
  it("round-trips the real 12 second portrait cut, exact stems, picture joins, caption cues and A tracks", () => {
    const original = imported();
    const before = structuredClone(original);
    expect(validateTimeline(original)).toEqual([]);
    const model = toModel(original);
    expect(model.clips.map((c) => c.filmSoundRole)).toEqual([undefined, undefined, "ambience", "ambience"]);
    const saved = toDoc(model);
    expect(saved.film_mix).toEqual(original.film_mix);
    expect(saved.tracks.map((t) => t.id)).toEqual(["picture", "narration", "music"]);
    expect(saved.tracks[0].clips.map((c) => [c.id, c.asset_id, c.start_s, c.in_s, c.out_s, c.transition]))
      .toEqual(original.tracks[0].clips.map((c) => [c.id, c.asset_id, c.start_s, c.in_s, c.out_s, c.transition]));
    expect(saved.tracks[0].clips.every((c) => c.audio === false && !("filmSoundRole" in c))).toBe(true);
    expect([saved.width, saved.height, saved.fps, docDuration(saved)]).toEqual([720, 1280, 30, 12]);
    expect(saved.captions).toEqual(before.captions);
    expect(toDoc(toModel(saved))).toEqual(saved);
    const trimmed = trimClip(model, "v02_2", "out", 1.5, 4.5);
    expect(toDoc(trimmed).tracks[0].clips.at(-1)!.out_s).toBe(1.5);
    expect(toDoc(model)).toEqual(saved);
    expect(original).toEqual(before);
  });

  it("a split and copy follow the shot's selected source sound once, while mute/removal cannot leave dangling references", () => {
    const model = toModel(imported());
    expect(setClipAudio(model, "v02_1", true)).toBe(model);
    const quieter = setClipVolume(model, "v02_1", 50);
    const { model: split, newId } = splitClip(quieter, "v02_1", 7.25)!;
    expect(toDoc(split).film_mix!.sound!.stem).toEqual([
      { clip: "v02_1", role: "ambience" }, { clip: newId, role: "ambience" }, { clip: "v02_2", role: "ambience" },
    ]);
    expect(split.clips.find((c) => c.id === newId)?.gain_db).toBeCloseTo(-6.02, 2);
    const copied = duplicateClip(split, newId)!;
    const muted = setFilmSoundRole(copied.model, newId);
    const saved = toDoc(removeClip(muted, "v02_1"));
    expect(saved.film_mix!.sound!.stem).toEqual([{ clip: copied.id, role: "ambience" }, { clip: "v02_2", role: "ambience" }]);
    expect(validateTimeline(saved)).toEqual([]);
  });

  it("moves explicit source-relative dialogue and independent narration on their own clocks, including a silent shot's timing", () => {
    const doc = imported();
    doc.film_mix!.sound!.stem[1].role = "dialogue";
    doc.film_mix!.dialogue = [
      { clip: "v02_1", in_s: 1, out_s: 2 },
      { clip: "v02_2", in_s: 0.542, out_s: 1.042 },
    ];
    const model = toModel(doc);
    const moved = updateSound(model, "n01", { start_s: 20 }, 12);
    expect(filmMixForModel(moved)?.sound).toMatchObject({
      ambience_duck_spans: [[6.5, 7.5], [10.5, 11], [20, 31]],
      dialogue_duck_spans: [[20, 31]],
      music_duck_spans: [[6.5, 7.5], [10.5, 11], [20, 31]],
    });
    const split = splitClip(moved, "v02_2", 11)!;
    expect(filmMixForModel(split.model)?.sound).toEqual({
      ...filmMixForModel(moved)!.sound,
      stem: [...filmMixForModel(moved)!.sound!.stem, { clip: split.newId, role: "dialogue" }],
    });
    expect(setClipSpeed(model, "v02_2", 2)).toBe(model);
    expect(toDoc(setClipFreeze(model, "v02_2", true))).toEqual(toDoc(model));
    expect(toDoc(setClipReverse(model, "v02_1", true))).toEqual(toDoc(model));
    expect(setClipCurve(model, "v02_2", [{ at: 0, speed: 1 }, { at: 1, speed: 2 }])).toBe(model);
    expect(validateTimeline(toDoc(split.model))).toEqual([]);
    const afterRemoval = removeClip(model, "v02_2");
    expect(afterRemoval.clips.every((c) => !c.filmDialogue)).toBe(true);
    expect(filmMixForModel(afterRemoval)?.dialogue).toEqual([]);
  });

  it("retains grouped tiled sounds and separates a tile with independent mix edits", () => {
    const doc = imported();
    const music = doc.tracks[2];
    music.clips = Array.from({ length: 30 }, (_, i) => ({
      id: `tile${i}`, asset_id: music.clips[0].asset_id, start_s: i, in_s: 0, out_s: 1,
    }));
    const model = toModel(doc);
    expect(toDoc(model).tracks[2].clips).toHaveLength(30);
    const edited = updateSound(model, "tile0", { role: "speech" }, 1);
    const saved = toDoc(edited);
    expect(saved.tracks.filter((t) => t.kind === "A")).toHaveLength(3);
    expect(saved.tracks.find((t) => t.id === "music")?.clips).toHaveLength(29);
    expect(validateTimeline(saved)).toEqual([]);
  });

  it("can split a long Film past the normal 64-shot limit while the managed stem counts as one audio input", () => {
    const doc = imported();
    const sample = doc.tracks[0].clips[0];
    doc.tracks[0].clips = Array.from({ length: 120 }, (_, i) => ({
      ...sample, id: `shot${i}`, start_s: 2 * i, out_s: 2,
    }));
    doc.film_mix!.sound!.stem = doc.tracks[0].clips.map((c) => ({ clip: String(c.id), role: "ambience" }));
    const model = toModel(doc);
    const split = splitClip(model, "shot100", 201)!;
    expect(split.model.clips).toHaveLength(121);
    expect(validateTimeline(toDoc(split.model))).toEqual([]);
    const tile = doc.tracks[2].clips[0];
    doc.tracks[2].clips = Array.from({ length: 31 }, (_, i) => ({
      ...tile, id: `tile${i}`, start_s: 12 * i,
    }));
    expect(validateTimeline(doc)).toContain("timeline: at most 32 audio clips in one timeline");
  });

  it("validates known mix formats, distinct stem sources, envelopes, caption behavior and historical docs", () => {
    const valid = imported();
    const bad = (change: (d: TimelineDoc) => void) => {
      const d = structuredClone(valid);
      change(d);
      expect(validateTimeline(d).length).toBeGreaterThan(0);
    };
    bad((d) => { d.film_mix!.sound!.stem.push(d.film_mix!.sound!.stem[0]); });
    bad((d) => { d.film_mix!.sound!.stem[0].clip = "n01"; });
    bad((d) => { d.tracks[0].clips[2].audio = true; });
    bad((d) => { d.film_mix!.sound!.music_duck_spans = [[11, 3]]; });
    bad((d) => { d.film_mix!.caption_mode = "none"; });
    valid.film_mix!.caption_mode = "sidecar";
    expect(toDoc(toModel(valid)).film_mix!.caption_mode).toBe("sidecar");
    const silent = { ...valid, film_mix: { ...valid.film_mix!, sound: null, caption_mode: "none" as const } };
    expect(toDoc(toModel(silent)).film_mix!.caption_mode).toBe("burn");
    delete valid.film_mix;
    expect(validateTimeline(valid)).toEqual([]);
    expect(toDoc(toModel(valid))).not.toHaveProperty("film_mix");
  });
});
