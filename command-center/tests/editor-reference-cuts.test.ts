import { describe, expect, it } from "vitest";
import { detectReferenceCuts, VISUAL_SCAN_SECONDS } from "@/lib/editorReferenceCuts";

const rgb = (r: number, g: number, b: number) => new Uint8ClampedArray([r, g, b, 255]);
const black = rgb(0, 0, 0);
const white = rgb(255, 255, 255);

describe("shot change suggestions", () => {
  it("localizes abrupt edits between coarse samples to the project frame", async () => {
    const cuts = await detectReferenceCuts(async t => t < 0.83 ? black : t < 2.07 ? white : rgb(0, 0, 255), 3, 30);
    expect(cuts.map(t => Math.round(t * 30))).toEqual([25, 62]);
  });
  it("rejects a flash and smooth fades even when the coarse contrast is strong", async () => {
    expect(await detectReferenceCuts(async t => t >= 0.48 && t < 0.54 ? white : black, 1, 30)).toEqual([]);
    const fade = async (t: number) => {
      const v = Math.min(255, Math.max(0, (t - 0.25) * 600));
      return rgb(v, v, v);
    };
    expect(await detectReferenceCuts(fade, 1, 30)).toEqual([]);
  });
  it("never reads beyond the scan or timeline limit", async () => {
    const times: number[] = [];
    await detectReferenceCuts(async t => { times.push(t); return black; }, VISUAL_SCAN_SECONDS * 3, 24);
    expect(Math.max(...times)).toBe(VISUAL_SCAN_SECONDS);
    expect(await detectReferenceCuts(async t => t < 3 ? black : white, 2, 24)).toEqual([]);
  });
  it("passes decoder failures to the panel instead of returning partial markers", async () => {
    await expect(detectReferenceCuts(async t => {
      if (t > 1) throw new Error("decoder stopped");
      return t < 0.5 ? black : white;
    }, 3, 30)).rejects.toThrow("decoder stopped");
  });
});
