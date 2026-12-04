import { describe, expect, it, vi } from "vitest";
import { pendingSegmentPress } from "@/lib/creative/segmentPress";
import { dictionaries } from "@/lib/i18n";
import { PARAM_KEYS, parseGenerationInput } from "@/lib/creative/operations";
import {
  DISMISSED_KEY,
  addDismissed,
  apiErrorMessage,
  buildParams,
  coerceJobs,
  coerceModels,
  creditsLine,
  errorAction,
  failureReason,
  generateLabel,
  isActiveStatus,
  modelsFor,
  newIdempotencyKey,
  prefillFromJob,
  readDismissed,
  resultHref,
  statusView,
  truncate,
} from "@/lib/creative/studio";
import { IDEMPOTENCY_KEY_RE } from "@/lib/creative/operations";

const t = dictionaries.en;

function memory(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

const job = (over: Record<string, unknown> = {}) =>
  coerceJobs([
    {
      id: "j1",
      capability: "t2v",
      status: "queued",
      requested_model: "m-video",
      params: { prompt: "a forest", aspect_ratio: "9:16", duration_s: 10 },
      quoted_credits: 12.5,
      charged_credits: null,
      error_code: null,
      result: null,
      result_asset_ids: [],
      created_at: "2026-10-01T00:00:00Z",
      ...over,
    },
  ])[0];

describe("models", () => {
  it("keeps only verified beta/ga rows and filters by capability", () => {
    const models = coerceModels([
      { id: "a", display_name: "Alpha", capabilities: ["t2i"], availability: "ga", verified_at: "2026-01-01" },
      { id: "b", display_name: "", capabilities: ["t2v", "t2i"], availability: "beta", verified_at: "2026-01-01" },
      { id: "c", display_name: "Hidden", capabilities: ["t2i"], availability: "hidden", verified_at: "2026-01-01" },
      { id: "d", display_name: "Unproven", capabilities: ["t2i"], availability: "ga", verified_at: null },
      { id: "e", display_name: "No caps", capabilities: [], availability: "ga", verified_at: "x" },
      null,
    ]);
    expect(models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(models[1]).toMatchObject({ displayName: "b", beta: true });
    expect(modelsFor(models, "t2v").map((m) => m.id)).toEqual(["b"]);
    expect(coerceModels(null)).toEqual([]);
  });
});

describe("params", () => {
  it("sends only keys 0036 accepts for each kind", () => {
    const base = { prompt: "  hi  ", aspect: "1:1" as const, duration: 10 as const };
    expect(buildParams({ ...base, capability: "t2i" })).toEqual({ prompt: "hi", aspect_ratio: "1:1" });
    expect(buildParams({ ...base, capability: "t2v" })).toEqual({ prompt: "hi", aspect_ratio: "1:1", duration_s: 10 });
    expect(buildParams({ ...base, capability: "tts" })).toEqual({ prompt: "hi" });
    for (const cap of ["t2i", "t2v", "tts"] as const)
      for (const k of Object.keys(buildParams({ ...base, capability: cap })))
        expect(PARAM_KEYS as readonly string[]).toContain(k);
  });

  it("makes a fresh, valid idempotency key per click", () => {
    const a = newIdempotencyKey();
    expect(IDEMPOTENCY_KEY_RE.test(a)).toBe(true);
    expect(newIdempotencyKey()).not.toBe(a);
  });
});

describe("the button and errors", () => {
  it("puts the price on the button", () => {
    expect(generateLabel(t, { status: "idle" })).toBe("Generate");
    expect(generateLabel(t, { status: "quoting" })).toBe(t.gen.quoting);
    expect(generateLabel(t, { status: "ready", credits: 3.5 })).toBe("Generate · 3.5 credits");
    expect(generateLabel(t, { status: "error", code: "unpriced" })).toBe("Generate");
  });

  it("maps route codes to sentences and actions, never echoing an unknown code", () => {
    expect(apiErrorMessage(t, "insufficient_credits")).toBe(t.creative.errors.insufficient_credits);
    expect(apiErrorMessage(t, "something_internal")).toBe(t.creative.errors.failed);
    expect(errorAction("insufficient_credits")).toBe("credits");
    expect(errorAction("price_changed")).toBe("requote");
    expect(errorAction("run_limit_reached")).toBe("plans");
    expect(errorAction("entitlement_required")).toBe("plans");
    expect(errorAction("failed")).toBeNull();
  });
});

describe("jobs", () => {
  it("knows which statuses are still working", () => {
    for (const s of ["queued", "planning", "running", "provider_pending", "processing", "rendering"])
      expect(isActiveStatus(s)).toBe(true);
    for (const s of ["completed", "failed", "cancelled", "expired", undefined]) expect(isActiveStatus(s)).toBe(false);
  });

  it("says held / charged / returned", () => {
    expect(creditsLine(t, job())).toBe("held 12.5 credits");
    expect(creditsLine(t, job({ status: "completed", charged_credits: "10" }))).toBe("charged 10 credits");
    expect(creditsLine(t, job({ status: "failed" }))).toBe(t.gen.returned);
    expect(creditsLine(t, job({ status: "cancelled" }))).toBe(t.gen.returned);
  });

  it("explains failures in plain words, never the internal code", () => {
    expect(failureReason(t, { status: "failed", error_code: "policy" })).toBe(t.gen.reasons.policy);
    expect(failureReason(t, { status: "failed", error_code: "vendor_tool_unsupported" })).toBe(t.gen.reasons.bad_request);
    // A plan refusal (0190) is its own reason: not "busy, try later" like a quota, which would send the person to wait.
    expect(failureReason(t, { status: "failed", error_code: "plan_required" })).toBe(t.gen.reasons.plan);
    expect(t.gen.reasons.plan).not.toBe(failureReason(t, { status: "failed", error_code: "quota" }));
    expect(failureReason(t, { status: "failed", error_code: "worker_lost" })).toBe(t.gen.reasons.service);
    // A model taken off sale before the paid call: "pick another model", never the generic "try again" that would fail the same way.
    expect(failureReason(t, { status: "failed", error_code: "model_not_available" })).toBe(t.gen.reasons.service);
    expect(failureReason(t, { status: "failed", error_code: "model_temporarily_off" })).toBe(t.gen.reasons.service);
    // The provider's own estimate was above the job's price, or unreadable (#966): the job was stopped and nothing was
    // charged; the remedy is the service's, never the person's settings.
    for (const code of [
      "estimate_over_quote",
      "estimate_unreadable",
      "estimate_over_quote_uncancelled",
      "estimate_unreadable_uncancelled",
    ]) {
      expect(failureReason(t, { status: "failed", error_code: code })).toBe(t.gen.reasons.service);
    }
    // 0268: the result never reached the library and the hold was released: our side failed, so not the generic "try again".
    expect(failureReason(t, { status: "failed", error_code: "delivery_failed" })).toBe(t.gen.reasons.service);
    expect(failureReason(t, { status: "failed", error_code: "library_unavailable" })).toBe(t.gen.reasons.service);
    expect(failureReason(t, { status: "expired", error_code: "not_picked_up" })).toBe(t.gen.reasons.expired);
    expect(failureReason(t, { status: "failed", error_code: "zzz_new" })).toBe(t.gen.reasons.generic);
    expect(statusView(t, "provider_pending")).toMatchObject({ tone: "run", live: true });
    expect(statusView(t, "queued").tone).toBe("idle");
  });

  it("only links https results", () => {
    expect(resultHref({ result: { url: "https://cdn.example/x.png" } })).toBe("https://cdn.example/x.png");
    expect(resultHref({ result: { files: [{ name: "x" }, { url: "https://a/b.mp4" }] } })).toBe("https://a/b.mp4");
    expect(resultHref({ result: { url: "javascript:alert(1)" } })).toBeNull();
    expect(resultHref({ result: { files: [{ path: "/data/x" }], storage: "worker" } })).toBeNull();
    expect(resultHref({ result: null })).toBeNull();
  });

  it("prefills Try again from the job, and only for kinds the panel makes", () => {
    expect(prefillFromJob(job({ status: "failed" }))).toEqual({
      capability: "t2v",
      model: "m-video",
      prompt: "a forest",
      aspect: "9:16",
      duration: 10,
      // 0048: a video can take a style kit; this job had none.
      styleKitId: null,
    });
    expect(prefillFromJob(job({ capability: "music" }))).toBeNull();
  });

  it("truncates long prompts", () => {
    expect(truncate("a  b\n c")).toBe("a b c");
    expect(truncate("x".repeat(200), 10)).toHaveLength(10);
  });
});

describe("dismissed ids", () => {
  it("round-trips through storage", () => {
    const s = memory();
    const list = addDismissed("j1", [], s);
    expect(addDismissed("j1", list, s)).toEqual(["j1"]);
    expect(readDismissed(s)).toEqual(["j1"]);
  });

  it("survives broken or blocked storage", () => {
    expect(readDismissed(memory({ [DISMISSED_KEY]: "{not json" }))).toEqual([]);
    expect(readDismissed(memory({ [DISMISSED_KEY]: '{"a":1}' }))).toEqual([]);
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readDismissed(throwing)).toEqual([]);
    expect(addDismissed("j2", ["j1"], throwing)).toEqual(["j1", "j2"]);
    expect(readDismissed(null)).toEqual([]);
  });
});

describe("video edit source interval", () => {
  const org = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const source = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const params = { source_asset_id: source, source_range_ms: [6500, 9000], editor_cut: `${org}:scene_3`, prompt: "Amber light" };
  const input = { capability: "video_edit", model: "vops", params };
  it("keeps exactly the quoted interval when the result is retried", () => {
    const initial = prefillFromJob(job({ ...input, requested_model: "vops" }))!;
    expect(buildParams(initial)).toEqual(params);
    expect(parseGenerationInput(input, org, { requirePrice: false }).ok).toBe(true);
    expect(parseGenerationInput({ ...input, max_credits: 3, idempotency_key: "studio:repeat" }, org, { requirePrice: true }).ok).toBe(true);
  });
  it.each([null, "bad:scene", `${org}:`, `${org}:../s`, `${org}:s:3`])("refuses malformed editor addresses", editor_cut => {
    expect(parseGenerationInput({ ...input, params: { ...params, editor_cut } }, org, { requirePrice: false }).ok).toBe(false);
  });
  it("refuses an editor address without the approved interval", () => {
    expect(parseGenerationInput({ ...input, params: { source_asset_id: source, prompt: "Edit", editor_cut: params.editor_cut } },
      org, { requirePrice: false }).ok).toBe(false);
  });
  it("refuses reversed bounds, a routed model and an unrelated capability before the quote", () => {
    for (const change of [{ params: { ...params, source_range_ms: [9000, 6500] } }, { mode: "auto" }, { capability: "dub" }])
      expect(parseGenerationInput({ ...input, ...change }, org, { requirePrice: false }).ok).toBe(false);
  });
});

it("replays a pending scoped edit after reload and starts a new intent after acknowledgement", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  try {
    const first = await pendingSegmentPress("source-a:6500,9000:amber", new Map());
    const retry = await pendingSegmentPress("source-a:6500,9000:amber", new Map());
    expect(retry.key).toBe(first.key);
    const changed = await pendingSegmentPress("source-a:6500,8500:amber", new Map());
    expect(changed.key).not.toBe(first.key);
    retry.clear();
    expect((await pendingSegmentPress("source-a:6500,9000:amber", new Map())).key).not.toBe(first.key);
  } finally {
    vi.unstubAllGlobals();
  }
});
