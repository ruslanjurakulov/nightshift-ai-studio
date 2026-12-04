import { expect, it } from "vitest";
import type { EditorAsset } from "@/lib/editor";
import { readSentenceCommand } from "@/lib/editorSentenceCommand";
import { isGapQuiet } from "@/lib/editorSilence";

const bell: EditorAsset = { id: "bell", name: "Bell and rain.wav", kind: "audio", durationS: 0.35, width: null, height: null, viewUrl: null, thumbUrl: null };

it.each([
  'Cut this sentence and add “Bell and rain.wav”.',
  'Shu gapni kes va "Bell and rain.wav"ni qoʻsh',
  'Удали эту фразу, и добавь звук «Bell and rain.wav»',
])("reviews the whole instruction in the selected cue: %s", text => {
  expect(readSentenceCommand(text, "cue", [bell])).toEqual({ cueId: "cue", cut: true, pause: false, soundId: "bell" });
});

it.each(["Remove the pause before this sentence", "Gapdan oldingi pauzani kes", "Вырежи паузу перед фразой"])("scopes the gap: %s", text => {
  expect(readSentenceCommand(text, "cue", [])).toEqual({ cueId: "cue", cut: true, pause: true, soundId: "" });
});

it.each(["Do not cut this sentence", "Cut this sentence and blur the background", "Remove the pause and cut this sentence", 'Add "Bell and rain.wav" twice'])("does not apply part of an unsupported request: %s", text => {
  expect(readSentenceCommand(text, "cue", [bell])).toEqual({ problem: "commandHelp" });
});

it("requires one exact audio file and a selected sentence", () => {
  const cmd = 'Add "Bell and rain.wav"';
  expect(readSentenceCommand(cmd, "", [bell])).toEqual({ problem: "commandHelp" });
  expect(readSentenceCommand(cmd, "cue", [bell, { ...bell, id: "second" }])).toEqual({ problem: "unknownSound" });
  expect(readSentenceCommand(cmd, "cue", [{ ...bell, kind: "video" }])).toEqual({ problem: "unknownSound" });
  expect(readSentenceCommand(cmd, "cue", [bell])).toEqual({ cueId: "cue", cut: false, soundId: bell.id });
});

it("only confirms silence when every source block touching the gap was measured and below threshold", () => {
  const sound = { status: "ready" as const, env: new Float32Array([1, 0.009, 0, 0.01]), blockS: 0.25, durationS: 1 };
  expect(isGapQuiet(sound, 0.26, 0.75)).toBe(true);
  expect(isGapQuiet(sound, 0.24, 0.26)).toBe(false);
  expect(isGapQuiet(sound, 0.74, 0.76)).toBe(false);
  expect(isGapQuiet(sound, 0, 1.1)).toBeNull();
  expect(isGapQuiet({ ...sound, env: new Float32Array(2) }, 0, 0.9)).toBeNull();
});
