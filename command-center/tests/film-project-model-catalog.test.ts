import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORG_ID } from "@/lib/orgs";

const h = vi.hoisted(() => ({ rpc: vi.fn(), operator: vi.fn(), purchase: vi.fn(), age: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.rpc }) }));
vi.mock("@/lib/server/owner-view", () => ({ viewingAsOperator: h.operator }));
vi.mock("@/lib/server/model-discovery", () => ({ readPurchased: h.purchase }));
vi.mock("@/lib/server/age", () => ({ readAgeState: h.age }));
vi.mock("@/lib/server/geo", () => ({ hideBlockedModelsHere: async (models: { id: string }[]) => models.filter((m) => m.id !== "region-blocked") }));

import { readFilmProjectModels } from "@/lib/server/film-project-models";
const testOrg = "00000000-0000-4000-8000-000000000055";
const picture = {
  id: "picture", display_name: "Picture", capabilities: ["t2i"], verified_at: "2026-01-01",
  availability: "ga", entitlement: "paid", provider: "image-provider", spec: { output: "image" },
};
const speech = {
  id: "speech", display_name: "Speech", capabilities: ["tts"], verified_at: "2026-01-01",
  availability: "beta", provider: "elevenlabs", spec: { requires_adult: true, output: "audio", languages: ["uz", "ru"] },
};

describe("the film settings catalogue", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.purchase.mockResolvedValue(false);
    h.age.mockResolvedValue("none");
  });

  it("uses the member's web RPC and the workspace and age locks, without asking for previews in a customer workspace", async () => {
    h.rpc.mockResolvedValue({ data: [picture, speech, { ...picture, id: "region-blocked" }], error: null });
    const models = await readFilmProjectModels(testOrg);
    expect(models).toHaveLength(2);
    expect(models?.find((m) => m.id === "picture")?.lock).toBe("first_purchase");
    expect(models?.find((m) => m.id === "speech")).toMatchObject({ lock: "adult_only", voiceLanguages: ["uz", "ru"] });
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith("sellable_models", { p_capability: null, p_surface: "web" });
    expect(h.purchase.mock.calls[0][1]).toBe(testOrg);
    expect(h.operator).not.toHaveBeenCalled();
  });

  it("keeps an empty registry, a failure and a malformed response distinct", async () => {
    h.rpc.mockResolvedValueOnce({ data: [], error: null }).mockResolvedValueOnce({ data: null, error: { code: "503" } })
      .mockResolvedValueOnce({ data: {}, error: null });
    expect(await readFilmProjectModels(testOrg)).toEqual([]);
    expect(await readFilmProjectModels(testOrg)).toBeNull();
    expect(await readFilmProjectModels(testOrg)).toBeNull();
  });

  it("offers hidden previews only in operator view in the operator workspace", async () => {
    h.rpc.mockImplementation(async (name: string) => ({
      data: name === "operator_preview_models" ? [{ id: "preview", display_name: "Preview", provider: "video-provider", capabilities: ["i2v"], spec: {} }] : [], error: null,
    }));
    h.operator.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await readFilmProjectModels(DEFAULT_ORG_ID)).toEqual([]);
    expect(await readFilmProjectModels(DEFAULT_ORG_ID)).toMatchObject([{ id: "preview", preview: true }]);
    expect(h.rpc.mock.calls.filter(([fn]) => fn === "operator_preview_models")).toEqual([["operator_preview_models", { p_org: DEFAULT_ORG_ID }]]);
  });
});
