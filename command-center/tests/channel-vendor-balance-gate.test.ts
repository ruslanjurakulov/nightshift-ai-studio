/**
 * Migration 0285's word on the channel pipeline's doors: a vendor a run is configured to spend on (the channel's voice, a footage
 * provider it names, a repair's generator) is known to be empty or below its floor, so the database refused before any hold.
 *
 * What would break: Run now reserving credits before it asks (the hold of a refused run stays open for hours); a refusal shown as
 * "failed" or as a pricing problem; a check that could not be answered stopping every run (an unknown balance is never "empty");
 * the vendor's money in a person's words; a language left without the sentence.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { creditRunError } from "@/lib/credits";
import { dictionaries } from "@/lib/i18n";
import { JOB_ERROR_CODES, parseJobError } from "@/lib/job-errors";
import { mapRegenError, regenErrorText } from "@/lib/sceneRegenerate";
import { startError } from "@/lib/seriesPlan";
import { runVendorParams, runVendorRefusal } from "@/lib/server/run-vendor-gate";
import { mapStoryboardError, storyboardErrorText } from "@/lib/storyboardReview";

const MONEY = /fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|elevenlabs|баланс|средств|пополн|mablag|balans/i;
const REFUSAL = { code: "NS400", message: "provider_unavailable", details: "the voice service this run is made with is temporarily unavailable" };
const LOCALES = ["en", "ru", "uz"] as const;

function rpc(answer: { error: { code?: string; message?: string } | null } | Error) {
  return {
    rpc: vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return { data: answer.error ? null : { ok: true }, error: answer.error };
    }),
  };
}

describe("Run now asks the database before it holds (lib/server/run-vendor-gate.ts)", () => {
  it("only the database's own refusal stops the run", async () => {
    expect(await runVendorRefusal(rpc({ error: { code: "NS400", message: "provider_unavailable" } }), "news", {})).toBe("provider_unavailable");
    expect(await runVendorRefusal(rpc({ error: null }), "news", {})).toBeNull();
  });

  it("an unanswered check is not a refusal: unknown is never empty, and the worker asks again before it spends", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await runVendorRefusal(rpc({ error: { code: "PGRST202", message: "not found" } }), "news", {})).toBeNull();
    expect(await runVendorRefusal(rpc({ error: { code: "57014", message: "timeout" } }), "news", {})).toBeNull();
    expect(await runVendorRefusal(rpc(new Error("fetch failed")), "news", {})).toBeNull();
    expect(await runVendorRefusal(null, "news", {})).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2); // the timeout and the throw; a function that is not there (0285 not applied) is silent
    warn.mockRestore();
  });

  it("sends the channel and only the footage names the database can check", async () => {
    const c = rpc({ error: null });
    await runVendorRefusal(c, "news", runVendorParams({ videoProvider: "kling", imageProvider: "" }));
    expect(c.rpc).toHaveBeenCalledWith("run_vendor_balance_check", { p_channel: "news", p_params: { video_provider: "kling" } });
  });

  it("the route asks before reserve_credits, and answers 503 provider_unavailable", () => {
    const src = readFileSync(path.join(__dirname, "..", "app", "api", "agent", "run", "route.ts"), "utf8");
    const ask = src.indexOf("runVendorRefusal(");
    expect(ask).toBeGreaterThan(0);
    expect(ask).toBeLessThan(src.indexOf("reserveRunCredits(supabase"));
    expect(ask).toBeLessThan(src.indexOf("dispatchDailyVideo(channelId"));
    expect(src).toContain('NextResponse.json({ error: "provider_unavailable" }, { status: 503 })');
  });
});

describe("every door names the refusal (0285)", () => {
  it("a storyboard approval, a scene repair and a series episode map the database's word, never 'failed'", () => {
    expect(mapStoryboardError(REFUSAL)).toEqual({ status: 503, body: { error: "provider_unavailable" } });
    expect(mapRegenError(REFUSAL)).toEqual({ status: 503, body: { error: "provider_unavailable" } });
    expect(startError(REFUSAL)).toEqual({ key: "provider_unavailable" });
  });

  it("has a sentence in every language, on every screen, that names no money", () => {
    for (const loc of LOCALES) {
      const t = dictionaries[loc];
      const texts = [
        creditRunError({ error: "provider_unavailable" }, t, loc),
        storyboardErrorText({ error: "provider_unavailable" }, t.storyboardReview),
        regenErrorText({ error: "provider_unavailable" }, t.sceneRegen),
        t.create.jobError.provider_unavailable,
      ];
      for (const text of texts) {
        expect(text, loc).toBeTruthy();
        expect(text, loc).not.toMatch(MONEY);
      }
      if (loc !== "en") expect(texts[0]).not.toBe(creditRunError({ error: "provider_unavailable" }, dictionaries.en, "en"));
    }
  });

  it("a run the worker stopped reads its own code, in the closed set the worker writes", () => {
    expect(JOB_ERROR_CODES).toContain("provider_unavailable");
    expect(parseJobError("[code:provider_unavailable] the voice provider elevenlabs is temporarily unavailable").code).toBe(
      "provider_unavailable",
    );
  });
});
