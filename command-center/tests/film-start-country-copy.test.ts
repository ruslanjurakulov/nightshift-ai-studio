/**
 * 0266: start_film refuses a model the visitor's country may not use (country_blocked) or one it could not confirm
 * (country_unverified). The Timeline names each in all three languages with its remedy, and each has a way forward, so neither
 * reads as "the server did not start the project".
 */
import { describe, expect, it } from "vitest";
import { studioTimelineEn } from "../lib/i18n/studio-timeline/en";
import { studioTimelineRu } from "../lib/i18n/studio-timeline/ru";
import { studioTimelineUz } from "../lib/i18n/studio-timeline/uz";
import { coerceStart } from "../lib/studio/timeline";
import { startReasonText, startRemedy } from "../lib/studio/useFilmStart";
// Static, not awaited inside a test: a cold dynamic import of the dictionaries took most of the 5 s timeout under a full run.
import { refusalText } from "../lib/brain/film-plan-view";
import { filmStudioEn } from "../lib/i18n/film-studio/en";
import { filmStudioRu } from "../lib/i18n/film-studio/ru";
import { filmStudioUz } from "../lib/i18n/film-studio/uz";
import { CONTACT_HREF, supportHref } from "../lib/legal";

const LOCALES = { en: studioTimelineEn, ru: studioTimelineRu, uz: studioTimelineUz };
const WORDS = ["country_unverified", "country_blocked"] as const;

describe("0266: the Timeline names a country refusal of the start", () => {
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

describe("0266 / Pixel M2: the Brain's film plan says the same remedies", () => {
  it("country_unverified: VPN or proxy, reload, then support, retryable; country_blocked: another model or support, no retry", () => {
    for (const d of [filmStudioEn, filmStudioRu, filmStudioUz]) {
      const w = d.canvas.ai;
      const unv = refusalText(w, 451, { error: "country_unverified" });
      expect(unv.text).toBe(w.regionUnverified);
      expect(unv.text).toMatch(/VPN/);
      expect(unv.retry).toBe(true);
      const blk = refusalText(w, 451, { error: "country_blocked" });
      expect(blk.text).toBe(w.region);
      expect(blk.retry).toBe(false);
      // Both sentences say "contact support", so both carry the link to it (Sentinel S3); another refusal does not.
      expect(unv.support).toBe(true);
      expect(blk.support).toBe(true);
      expect(refusalText(w, 403, { error: "forbidden" }).support).toBeUndefined();
    }
    expect(filmStudioEn.canvas.ai.region).toMatch(/another model/);
    expect(filmStudioEn.canvas.ai.regionUnverified).toMatch(/contact support/);
  });
});

describe("lib/legal supportHref: the one address every 'contact support' link uses", () => {
  it("is the configured address as mailto, else the site's own contact block (never no way on)", () => {
    expect(supportHref({ contactEmail: "help@example.com" })).toBe("mailto:help@example.com");
    expect(supportHref({ contactEmail: null })).toBe(CONTACT_HREF);
  });
});
