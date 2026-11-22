import { afterEach, describe, expect, it, vi } from "vitest";
import { shareMetadata } from "@/lib/landing";
import { LOCALIZED_PATHS } from "@/lib/i18n/locale-path";
import { DEV_PAGE_PATHS } from "@/lib/dev-pages";
import sitemap from "@/app/sitemap";

// What a crawler reads to find each language at its own URL (docs/studio/S7_LOCALE_URLS.md §4): without the
// canonical naming the page's own language and the reciprocal hreflang set, Google folds /ru into the English page.

const ORIGIN = "https://nightshift.example";
const base = { origin: ORIGIN, title: "T", description: "D", siteName: "Nightshift", imageAlt: "A" };

afterEach(() => vi.unstubAllEnvs());

describe("shareMetadata on a page with a URL per language", () => {
  it("names the page's own language URL as canonical and og:url, and lists every language plus x-default", () => {
    const m = shareMetadata({ ...base, path: "/pricing", locale: "ru" });
    expect(m.alternates).toEqual({
      canonical: "/ru/pricing",
      languages: { en: "/pricing", ru: "/ru/pricing", uz: "/uz/pricing", "x-default": "/pricing" },
    });
    expect(m.openGraph.url).toBe(`${ORIGIN}/ru/pricing`);
    expect(m.openGraph.locale).toBe("ru_RU");
    expect(m.openGraph.alternateLocale).toEqual(["en_US", "uz_UZ"]);
  });

  it("the English page is the unprefixed URL; the homepage's Uzbek one is /uz", () => {
    expect(shareMetadata({ ...base, path: "/pricing", locale: "en" }).alternates?.canonical).toBe("/pricing");
    const home = shareMetadata({ ...base, path: "/", locale: "uz" });
    expect(home.alternates?.canonical).toBe("/uz");
    expect(home.openGraph.url).toBe(`${ORIGIN}/uz`);
    expect(home.openGraph.alternateLocale).toEqual(["en_US", "ru_RU"]);
  });

  it("a page without a URL per language (the sign-in flow) keeps one canonical for all three, as before", () => {
    const m = shareMetadata({ ...base, path: "/login", locale: "ru" });
    expect(m.alternates).toEqual({ canonical: "/login" });
    expect(m.openGraph.url).toBe(`${ORIGIN}/login`);
    expect(m.openGraph).not.toHaveProperty("alternateLocale");
  });

  it("with no origin there is still no canonical and no URL at all", () => {
    const m = shareMetadata({ ...base, origin: null, path: "/pricing", locale: "ru" });
    expect(m).not.toHaveProperty("alternates");
    expect(m.openGraph).not.toHaveProperty("url");
  });
});

describe("the sitemap", () => {
  it("lists every localized page three times, each with the alternates, and the dev pages once, unprefixed", () => {
    vi.stubEnv("APP_ORIGIN", ORIGIN);
    vi.stubEnv("DEV_CLI_PAGE", "1");
    const entries = sitemap();
    expect(entries).toHaveLength(LOCALIZED_PATHS.length * 3 + DEV_PAGE_PATHS.length);
    const withAlternates = entries.filter((e) => e.alternates?.languages);
    expect(withAlternates).toHaveLength(LOCALIZED_PATHS.length * 3);
    for (const p of DEV_PAGE_PATHS) {
      const hits = entries.filter((e) => new URL(e.url).pathname.endsWith(p));
      expect(hits.map((e) => e.url)).toEqual([`${ORIGIN}${p}`]);
      expect(hits[0]).not.toHaveProperty("alternates");
    }
    const ru = entries.find((e) => e.url === `${ORIGIN}/ru/pricing`);
    expect(ru).toMatchObject({ changeFrequency: "weekly", priority: 0.8 });
    expect(entries.find((e) => e.url === `${ORIGIN}/uz`)).toMatchObject({ priority: 1 });
  });
});
