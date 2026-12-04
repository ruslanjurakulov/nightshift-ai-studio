import { describe, expect, it } from "vitest";
import { newDocForAsset } from "@/lib/editor";
import { changedTimelineFields, parseProjectFile, PROJECT_FILE_FORMAT } from "@/lib/editorProjectFile";

const id = "09000000-0000-4000-8000-000000000001";
const doc = newDocForAsset({ id, durationS: 4, width: 640, height: 360 })!;
const base = { format: PROJECT_FILE_FORMAT, projectId: id, rev: 3, doc };

describe("native timeline project files", () => {
  it("serializes only the edit document and its version, without preview links or job records", () => {
    expect(parseProjectFile({ ...base, assets: { signedUrl: "private" }, exports: [] }, id)).toEqual(base);
  });
  it("requires a valid native document from the same project", () => {
    for (const bad of [{ ...base, projectId: "other" }, { ...base, rev: 0 }, { ...base, format: "other" },
      { ...base, doc: { ...doc, fps: -1 } }]) expect(parseProjectFile(bad, id)).toBeNull();
  });
  it("compares changes by meaning across a JSONB round trip", () => {
    const current = { ...doc, tracks: doc.tracks.map(t => ({ ...t, clips: t.clips.map(c => Object.fromEntries(Object.entries(c).reverse())) })) };
    expect(changedTimelineFields(current, doc)).toEqual([]);
    expect(changedTimelineFields(current, { ...doc, fps: 60, width: 320 })).toEqual(["width", "fps"]);
  });
});
