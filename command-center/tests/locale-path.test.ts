import { describe, expect, it } from "vitest";
import {
  LOCALIZED_PATHS,
  isLocalizedPath,
  localeHref,
  parseAcceptLanguage,
  splitLocalePath,
} from "@/lib/i18n/locale-path";
import { RESERVED_ROOT_SEGMENTS, SITEMAP_PATHS, UNCOUNTED_PAGE_PATHS } from "@/lib/public-paths";
import { UNCOUNTED_PAGE_PATHS as UNCOUNTED_FROM_SITE_PAGES } from "@/lib/site-pages";
import { DEV_PAGE_PATHS } from "@/lib/dev-pages";
import { isValidChannelId } from "@/lib/channels";

// docs/studio/S7_LOCALE_URLS.md: one URL per language for the public pages. Every link on a public page goes through
// localeHref, and the middleware, the switcher and the beacon through splitLocalePath, so a wrong answer here is a
// wrong-language page or a link into the 404.

describe("which pages have a URL per language", () => {
  it("is exactly the sitemap's public pages, the uncounted ones included", () => {
    expect([...LOCALIZED_PATHS].sort()).toEqual([...SITEMAP_PATHS, ...UNCOUNTED_PAGE_PATHS].sort());
    expect(UNCOUNTED_FROM_SITE_PAGES).toBe(UNCOUNTED_PAGE_PATHS);
  });

  it("leaves the flag-gated developer pages, the sign-in flow and the API out", () => {
    for (const p of [...DEV_PAGE_PATHS, "/login", "/signup", "/login/verify", "/api/pv", "/docs/api/openapi.json", "/chronos/videos"]) {
      expect(isLocalizedPath(p), p).toBe(false);
    }
  });

  it("matches exactly, after the trailing slash the router ignores", () => {
    expect(isLocalizedPath("/pricing/")).toBe(true);
    expect(isLocalizedPath("/pricing/x")).toBe(false);
    expect(isLocalizedPath("/pricingx")).toBe(false);
  });
});

describe("localeHref", () => {
  it("never mints a prefix from a missing or unknown locale (a caller that lost it gets the English URL)", () => {
    expect(localeHref(undefined as unknown as "ru", "/pricing")).toBe("/pricing");
    expect(localeHref("de" as unknown as "ru", "/pricing")).toBe("/pricing");
  });
  it("prefixes a localized page for ru and uz, / becoming the bare prefix", () => {
    expect(localeHref("ru", "/pricing")).toBe("/ru/pricing");
    expect(localeHref("uz", "/solutions/developers")).toBe("/uz/solutions/developers");
    expect(localeHref("ru", "/")).toBe("/ru");
  });

  it("keeps the query and the hash", () => {
    expect(localeHref("ru", "/#how")).toBe("/ru#how");
    expect(localeHref("uz", "/privacy#cookies")).toBe("/uz/privacy#cookies");
    expect(localeHref("ru", "/pricing?plan=pro#faq")).toBe("/ru/pricing?plan=pro#faq");
  });

  it("returns English unchanged", () => {
    expect(localeHref("en", "/pricing")).toBe("/pricing");
    expect(localeHref("en", "/")).toBe("/");
  });

  it("returns everything that is not a localized page unchanged", () => {
    for (const href of [
      "https://myaccount.google.com/permissions",
      "mailto:a@b.c",
      "//evil.example/pricing",
      "#faq",
      "/login",
      "/api/v1/videos",
      "/docs/cli",
      "/ru/pricing",
      "pricing",
    ]) {
      expect(localeHref("ru", href), href).toBe(href);
    }
  });
});

describe("splitLocalePath", () => {
  it.each([
    ["/ru", "ru", "/"],
    ["/ru/", "ru", "/"],
    ["/ru/pricing", "ru", "/pricing"],
    ["/uz/solutions/creative-studio", "uz", "/solutions/creative-studio"],
    ["/en/pricing", "en", "/pricing"],
    ["/en", "en", "/"],
  ])("%s → %s + %s", (pathname, locale, path) => {
    expect(splitLocalePath(pathname)).toEqual({ locale, path });
  });

  it.each(["/rux", "/russia/pricing", "/pricing", "/", "/RU/pricing", "/chronos/ru"])("%s names no language", (pathname) => {
    expect(splitLocalePath(pathname)).toEqual({ locale: null, path: pathname });
  });
});

describe("parseAcceptLanguage", () => {
  it.each<[string | null | undefined, string | null]>([
    ["uz,en;q=0.5", "uz"],
    ["en-US,ru;q=0.9", "en"],
    ["ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7", "ru"],
    // The highest q wins, not the first tag: the old parser read list order and would answer en here.
    ["en;q=0.3,ru;q=0.8", "ru"],
    // q=0 is "not this one".
    ["ru;q=0,uz;q=0.1", "uz"],
    ["ru;q=0", null],
    // Equal weights go by list order.
    ["uz;q=0.5,ru;q=0.5", "uz"],
    ["de-DE,fr;q=0.9", null],
    ["*", null],
    ["", null],
    [null, null],
    [undefined, null],
    // Malformed input is skipped, never thrown.
    ["ru;q=abc,uz;q=0.4", "uz"],
    ["ru;q=2", null],
    [";;;,,,=,ru", "ru"],
    ["UZ-Latn-UZ", "uz"],
    ["uz_UZ", "uz"],
  ])("%j → %j", (header, expected) => {
    expect(parseAcceptLanguage(header)).toBe(expected);
  });

  it("reads only the head of an oversized header", () => {
    expect(parseAcceptLanguage(`${"de,".repeat(2000)}ru`)).toBeNull();
    expect(parseAcceptLanguage(`ru,${"x".repeat(100_000)}`)).toBe("ru");
  });
});

describe("the language prefixes are not channel ids", () => {
  it.each(["en", "ru", "uz"])("%s is reserved", (code) => {
    expect(RESERVED_ROOT_SEGMENTS).toContain(code);
    expect(isValidChannelId(code)).toBe(false);
  });
});
