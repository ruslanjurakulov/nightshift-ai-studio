import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { durationsFor, lengthsOfSpec } from "@/lib/creative/clip-lengths";
import { capabilityLine, durationsFor as panelDurations, modelDurations, modelSettings, withTiers, type StudioModel } from "@/lib/creative/studio";
import { pickFilmModel, pickedModel, type OnSaleModel } from "@/lib/brain/film-models";
import { clipShapeOf } from "@/lib/server/brain/clip";
import { discoverySpec, lengthsOf } from "@/lib/models-discovery";
import { en } from "@/lib/i18n/en";

/**
 * 0272 (G4, G7): every reader of a model's clip lengths reads them the quote's way (durationsFor: durations_s, narrowed by
 * limits.durations_s_by_capability and limits.durations_s_by_resolution). A reader of the flat list offers, plans or shows a length
 * creative_price and film_price then refuse. Each spec below is the real registry entry, projected the way sellable_models() does.
 */
type Entry = Record<string, unknown> & { id: string; display_name: string; capabilities: string[] };
const REGISTRY = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "schemas", "model_registry.json"), "utf8")).models as Entry[];
const entry = (id: string) => REGISTRY.find((m) => m.id === id)!;

function publicSpec(id: string) {
  const m = entry(id);
  return { limits: m.limits, inputs: m.inputs, durations_s: m.durations_s, resolutions: m.resolutions, default_resolution: m.default_resolution,
           aspect_ratios: m.aspect_ratios, output: m.output, unit: "second",
           price_variants_by: (m.pricing as { variants?: { by?: string } }).variants?.by };
}
const studio = (id: string): StudioModel =>
  withTiers([{ id, displayName: id, capabilities: entry(id).capabilities, beta: false } as StudioModel], [{ id, spec: publicSpec(id) }])[0];
const onSale = (id: string): OnSaleModel => ({ id, name: entry(id).display_name, ...lengthsOfSpec(publicSpec(id)), durations: entry(id).durations_s as number[] });

describe("every reader offers Luma's picture animation at 5 s only", () => {
  const luma = "luma-ray-3.2";
  it("the shared reader, the Studio panel, the model sheet and the Models page", () => {
    expect(durationsFor(lengthsOfSpec(publicSpec(luma)), "i2v")).toEqual([5]);
    expect(durationsFor(lengthsOfSpec(publicSpec(luma)), "t2v")).toEqual([5, 10]);
    expect(modelDurations(studio(luma), "i2v")).toEqual([5]);
    expect(panelDurations([], studio(luma), false, "i2v")).toEqual([5]);
    expect(panelDurations([studio(luma)], null, true, "i2v")).toEqual([5]);
    expect(modelSettings(studio(luma), "i2v", "16:9", 10, null).duration_s).toBe(5);
    expect(capabilityLine(en, studio(luma), "i2v").split(" · ")[0]).toBe("5 s");
    expect(durationsFor(lengthsOf(discoverySpec(publicSpec(luma))), "i2v")).toEqual([5]);
  });

  it("the film planner (Brain): the picked clip model and the shape a scene is split on", () => {
    expect(pickedModel(onSale(luma)).durations).toEqual([5]);
    expect(clipShapeOf([onSale(luma)], luma, 3).durations).toEqual([5]);
    // pickFilmModel walks its documented order; Luma is not in it, so the shared reader is pinned through pickedModel above, and
    // here every model the order can pick reads its i2v lengths the same way.
    for (const m of REGISTRY.filter((x) => x.capabilities.includes("i2v"))) {
      const picked = pickFilmModel("clip", [onSale(m.id)]);
      if (picked) expect(picked.durations ?? []).toEqual(durationsFor(onSale(m.id), "i2v"));
    }
  });
});

describe("LTX Fast at 4k offers none of 12-20 s", () => {
  for (const id of ["ltx-2.5-fast", "ltx-2.3-fast"]) {
    it(id, () => {
      const long = [12, 14, 16, 18, 20];
      for (const got of [durationsFor(lengthsOfSpec(publicSpec(id)), "t2v", "4k"), modelDurations(studio(id), "i2v", "4k") ?? [],
                         panelDurations([], studio(id), false, "t2v", "4k"), durationsFor(lengthsOf(discoverySpec(publicSpec(id))), "i2v", "4k")])
        expect(got.filter((d) => long.includes(d))).toEqual([]);
      expect(modelDurations(studio(id), "t2v", "720p")).toContain(20);
      expect(modelSettings(studio(id), "t2v", "16:9", 16, "4k")).toMatchObject({ duration_s: 10 });
    });
  }
});

describe("no reader reads the flat list", () => {
  /** Every file that reads a model's clip lengths. ClipShape / PickedModel `.durations` (receiver `clip`) is the list durationsFor
   *  already computed (clipShapeOf, pickedModel), so it is allowed; anything else must go through durationsFor. */
  const READERS = [
    "lib/server/brain/clip.ts", "lib/server/brain/film-plan.ts", "lib/brain/film-models.ts", "lib/brain/plan.ts", "lib/brain/logic.ts",
    "lib/creative/studio.ts", "components/models/ModelDiscovery.tsx", "app/api/brain/turn/route.ts", "components/studio/GeneratePanel.tsx",
    "components/workflows/WorkflowBuilder.tsx",
  ];
  it.each(READERS)("%s", (file) => {
    const text = readFileSync(join(__dirname, "..", "..", file), "utf8");
    const flat = [...text.matchAll(/([\w$!?.]+?)\??\.(durationsS|durations)\b(?!By)/g)]
      .filter((m) => !/(^|\.)clip!?$/.test(m[1]))
      .map((m) => m[0]);
    expect(flat).toEqual([]);
  });
});
