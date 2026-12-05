import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapCreativeError } from "@/lib/creative/operations";
import {
  blockedReason,
  durationsFor,
  isBlankWords,
  modelDurations,
  modelSettings,
  modelShapes,
  withTiers,
  type StudioModel,
} from "@/lib/creative/studio";

/**
 * 0272 (docs/studio/S9_PARAM_PARITY.md): rules an adapter applied before the vendor call are now registry data that the quote reads.
 * The form reads the same fields, so it never offers what the quote would refuse: a shape on an animated picture that keeps its own
 * shape, a length the model does not make for this tool or at this resolution, a Pikaframes clip without its last picture, blank
 * words. Each spec below is projected the way sellable_models() projects the real registry entry (inputs and limits whole).
 */
type Entry = Record<string, unknown> & { id: string };
const REGISTRY = JSON.parse(readFileSync(join(__dirname, "..", "..", "schemas", "model_registry.json"), "utf8")).models as Entry[];

function sellable(id: string) {
  const m = REGISTRY.find((x) => x.id === id)!;
  const pricing = m.pricing as { variants?: { by?: string } };
  return {
    id,
    capabilities: m.capabilities,
    spec: {
      inputs: m.inputs,
      limits: m.limits,
      aspect_ratios: m.aspect_ratios,
      aspect_ratios_by_capability: m.aspect_ratios_by_capability,
      durations_s: m.durations_s,
      resolutions: m.resolutions,
      default_resolution: m.default_resolution,
      end_frame: m.end_frame,
      price_variants_by: pricing.variants?.by,
    },
  };
}

function model(id: string): StudioModel {
  const base = { id, displayName: id, capabilities: REGISTRY.find((x) => x.id === id)!.capabilities, beta: false } as StudioModel;
  return withTiers([base], [sellable(id)])[0];
}

const SRC = "11111111-1111-4111-8111-111111111111";
const END = "22222222-2222-4222-8222-222222222222";

describe("G2: an animated picture keeps its own shape", () => {
  it("reads an explicit empty list as no shape for i2v, and keeps the shapes for t2v", () => {
    const h3 = model("minimax-h3");
    expect(modelShapes(h3, "i2v")).toEqual([]);
    expect(modelShapes(h3, "t2v")).toContain("16:9");
    // A model whose spec names no per-tool list still reads aspect_ratios for i2v, as before.
    expect(modelShapes(model("kling-v3"), "i2v")).toEqual(modelShapes(model("kling-v3"), "t2v"));
  });
});

describe("G4 / G7: the lengths a model makes for this tool at this resolution", () => {
  it("offers Luma's picture animation at 5 s only, and its text video at every listed length", () => {
    const luma = model("luma-ray-3.2");
    expect(durationsFor([], luma, false, "i2v")).toEqual([5]);
    expect(durationsFor([], luma, false, "t2v")).toEqual([5, 10]);
  });

  it("offers LTX Fast 12-20 s only at 720p and 1080p (its default is 720p)", () => {
    const ltx = model("ltx-2.5-fast");
    expect(modelDurations(ltx, "t2v", "4k")).toEqual([6, 8, 10]);
    expect(modelDurations(ltx, "t2v", "1440p")).toEqual([6, 8, 10]);
    expect(modelDurations(ltx, "t2v", "1080p")).toContain(20);
    expect(modelDurations(ltx, "t2v", null)).toContain(20);
    // The model sheet asks each model at what the panel would send: 16 s at 4k becomes a length 4k makes.
    expect(modelSettings(ltx, "t2v", "16:9", 16, "4k")).toMatchObject({ resolution: "4k", duration_s: 10 });
  });
});

describe("G5: Pikaframes needs the last picture", () => {
  const pika = model("pika-pikaframes");
  const form = (end: string | null) =>
    ({ capability: "i2v", prompt: "a slow turn", sourceId: SRC, endFrameId: end, aspect: "16:9", duration: 5 }) as never;

  it("is not priced until the last picture is chosen", () => {
    expect(pika.endFrameRequired).toBe(true);
    expect(blockedReason(form(null), true, pika)).toBe("need_end_frame");
    expect(blockedReason(form(END), true, pika)).toBeNull();
    // A model that only CAN end on a picture keeps it optional.
    expect(blockedReason(form(null), true, model("luma-ray-3.2"))).toBeNull();
  });
});

describe("G3: blank words are the adapters' blank", () => {
  it("counts white space and zero-width characters as no words, as the quote and the worker do", () => {
    expect(isBlankWords(" ​⁠﻿ ")).toBe(true);
    expect(isBlankWords("\u001c\u0085")).toBe(true);
    expect(isBlankWords(" a ")).toBe(false);
    const ltx = model("ltx-2.3-pro");
    expect(ltx.wordsRequired).toEqual(["t2v", "i2v"]);
    expect(blockedReason({ capability: "i2v", prompt: "​", sourceId: SRC, aspect: "16:9", duration: 6 } as never, true, ltx)).toBe(
      "need_words",
    );
  });

  it("answers the quote's own prompt_required as the web route does (422), never as a generic invalid_params", () => {
    const out = mapCreativeError({ code: "NS400", message: "prompt_required", details: "ltx-2.3-pro needs words for i2v; describe the motion or the shot" });
    expect(out.status).toBe(422);
    expect(out.body).toMatchObject({ error: "prompt_required" });
  });
});

describe("G6: Wan 2.7 is not offered for image-to-video", () => {
  it("does not list i2v until its adapter uploads the picture", () => {
    expect(REGISTRY.find((x) => x.id === "wan-2.7")!.capabilities).toEqual(["t2v"]);
  });
});
