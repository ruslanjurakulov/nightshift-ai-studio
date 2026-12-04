/**
 * Film's model pickers never list a ByteDance model.
 *
 * Today the database already keeps Seedream out of Film: every ByteDance registry row carries terms_gate
 * written_consent_required, which keeps it out of sellable_models, 0227 refuses to lift that gate for ByteDance, and no
 * ByteDance row is an operator preview (0139). 0263 refuses them in Film's own model check as well. This picker check is
 * the layer in front of those, for the day the registry changes: the old filter matched "seedance" in the id or name
 * only, so a renamed ByteDance model (or Seedream, once sellable) would have been listed. The vendor field decides
 * first (bytedance or byteplus, the set modules/model_registry.is_bytedance uses); the name is a second check; a row
 * with no vendor is not offered.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { coerceModels, coercePreviewModels, withTiers } from "@/lib/creative/studio";
import { filmModelChoices, filmVendorAllowed } from "@/lib/films-models";

const row = (id: string, provider: string | undefined, cap = "t2i", name = `${id} model`) => ({
  id, display_name: name, ...(provider === undefined ? {} : { provider }), availability: "ga", verified_at: "2026-01-01",
  capabilities: [cap], spec: {},
});
const ids = (rows: Record<string, unknown>[]) => filmModelChoices(withTiers(coerceModels(rows), rows)).map((m) => m.id);

describe("Film never offers a ByteDance model", () => {
  it("drops a ByteDance model whatever it is called", () => {
    expect(ids([
      row("renamed-video", "bytedance", "i2v", "Cinematic Motion"),
      row("renamed-picture", "ByteDance ", "t2i", "Studio Stills"),
      row("allowed", "google", "t2i", "Allowed model"),
    ])).toEqual(["allowed"]);
  });

  it("drops a BytePlus model by its vendor alone, as the API and MCP surfaces do", () => {
    expect(ids([
      row("neutral-stills", "BytePlus", "t2i", "Neutral Stills"),
      row("allowed", "google", "t2i", "Allowed model"),
    ])).toEqual(["allowed"]);
    expect(filmVendorAllowed({ id: "neutral", displayName: "Neutral", provider: " byteplus " })).toBe(false);
  });

  it("drops a ByteDance family by name even when the vendor field is wrong", () => {
    expect(ids([
      row("seedream-5.0-pro", "google", "t2i", "Seedream 5.0 Pro"),
      row("motion-x", "google", "i2v", "Seedance via a reseller"),
      row("allowed", "google"),
    ])).toEqual(["allowed"]);
  });

  it("does not offer a model whose vendor is unknown", () => {
    expect(ids([row("who-made-me", undefined), row("allowed", "google")])).toEqual(["allowed"]);
    expect(filmVendorAllowed({ id: "x", displayName: "x", provider: "  " })).toBe(false);
  });

  it("applies to the operator's preview models too", () => {
    const previews = coercePreviewModels([
      { id: "preview-bd", display_name: "Preview", provider: "bytedance", capabilities: ["i2v"], spec: {} },
      { id: "preview-ok", display_name: "Preview ok", provider: "kling", capabilities: ["i2v"], spec: {} },
    ]);
    expect(filmModelChoices(previews).map((m) => m.id)).toEqual(["preview-ok"]);
  });

  it("drops every ByteDance model in the registry, Seedream included", () => {
    const registry = JSON.parse(readFileSync(join(__dirname, "..", "..", "schemas", "model_registry.json"), "utf8"));
    const models = (Array.isArray(registry) ? registry : registry.models) as Array<Record<string, unknown>>;
    const bytedance = models.filter((m) => m.provider === "bytedance");
    expect(bytedance.some((m) => /seedream/i.test(String(m.id)))).toBe(true);
    const rows = bytedance.map((m) => ({ ...m, availability: "ga", verified_at: "2026-01-01" }));
    expect(ids(rows)).toEqual([]);
  });
});
