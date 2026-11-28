/**
 * 0244: start_film refuses a model the visitor's country may not use (country_blocked) or one it could not confirm
 * (country_unverified). The Timeline names each in all three languages with its remedy, and each has a way forward, so neither
 * reads as "the server did not start the project".
 */
import { describe, expect, it } from "vitest";
import { studioTimelineEn } from "../lib/i18n/studio-timeline/en";
import { studioTimelineRu } from "../lib/i18n/studio-timeline/ru";
import { studioTimelineUz } from "../lib/i18n/studio-timeline/uz";
import { coerceStart } from "../lib/studio/timeline";
import { startReasonText, startRemedy } from "../lib/studio/useFilmStart";

const LOCALES = { en: studioTimelineEn, ru: studioTimelineRu, uz: studioTimelineUz };
const WORDS = ["country_unverified", "country_blocked"] as const;

describe("0244: the Timeline names a country refusal of the start", () => {
  it.each(Object.entries(LOCALES))("%s: each word has its own sentence, never the generic refusal", (_lang, c) => {
    for (const w of WORDS) {
      const text = startReasonText(w, { create: c.create, startFailed: c.startFailed });
      expect(text, w).toBeTruthy();
      expect(text).not.toBe(c.startFailed.other);
    }
  });

  it("names the remedy (a VPN or proxy, or another model) and that nothing was held", () => {
    expect(studioTimelineEn.startFailed.country_unverified).toMatch(/VPN or proxy/);
    expect(studioTimelineEn.startFailed.country_unverified).toMatch(/contact support/);
    expect(studioTimelineEn.startFailed.country_unverified).not.toMatch(/choose another model in the project/);
    expect(studioTimelineEn.startFailed.country_blocked).toMatch(/plan the film again in Nightshift AI with another model/);
    for (const w of WORDS) expect(studioTimelineEn.startFailed[w]).toMatch(/Nothing was held/);
  });

  it("keeps each word as start_film answered it, with a way forward", () => {
    for (const w of WORDS) {
      expect(coerceStart({ ok: false, reason: w })).toEqual({ ok: false, reason: w });
    }
    // The quote is still good when the country could not be confirmed: a plain retry. A blocked model is never re-quoted.
    expect(startRemedy("country_unverified")).toBe("retry");
    expect(startRemedy("country_blocked")).toBe("none");
  });
});

describe("0244 / Pixel M2: the Brain's film plan says the same remedies", () => {
  it("country_unverified: VPN or proxy, reload, then support, retryable; country_blocked: another model or support, no retry", async () => {
    const { refusalText } = await import("../lib/brain/film-plan-view");
    const { filmStudioEn } = await import("../lib/i18n/film-studio/en");
    const { filmStudioRu } = await import("../lib/i18n/film-studio/ru");
    const { filmStudioUz } = await import("../lib/i18n/film-studio/uz");
    for (const d of [filmStudioEn, filmStudioRu, filmStudioUz]) {
      const w = d.canvas.ai;
      const unv = refusalText(w, 451, { error: "country_unverified" });
      expect(unv.text).toBe(w.regionUnverified);
      expect(unv.text).toMatch(/VPN/);
      expect(unv.retry).toBe(true);
      const blk = refusalText(w, 451, { error: "country_blocked" });
      expect(blk.text).toBe(w.region);
      expect(blk.retry).toBe(false);
    }
    expect(filmStudioEn.canvas.ai.region).toMatch(/another model/);
    expect(filmStudioEn.canvas.ai.regionUnverified).toMatch(/contact support/);
  });
});
