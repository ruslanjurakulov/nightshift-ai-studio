/*
 * The public header's hrefs and its lit-item match, apart from lib/public-nav.ts: the header's client components import
 * these, and lib/public-nav.ts reads the developer pages' dictionary, which must not reach a public page's client bundle
 * (tests/public-bundle-dictionary.test.ts).
 */
import type { Locale } from "@/lib/i18n/core";
import { localeHref, splitLocalePath } from "@/lib/i18n/locale-path";

/**
 * Where a header, panel or sheet link points, from the plain path the list holds: the same page in the language the page
 * is drawn in (lib/i18n/locale-path.ts, docs/studio/S7_LOCALE_URLS.md), `/pricing` → `/ru/pricing` on a Russian page.
 * Every href the public header draws goes through here (tests/public-megamenu.test.tsx checks the three components), so
 * a Russian page's header never sends the visitor to the English URL. The list itself stays un-prefixed: the tests
 * resolve those paths to route files and to lib/public-paths.ts. `locale` is the page's, decided on the server
 * (PublicShell reads it from its dictionary), not the switcher's pending choice.
 */
export function menuHref(locale: Locale, path: string): string {
  return localeHref(locale, path);
}

/**
 * The page the visitor is on, as the list's un-prefixed path: what the lit item is matched against. `/ru/pricing` is
 * the Pricing page, as `/pricing` is.
 */
export function menuPath(pathname: string): string {
  return splitLocalePath(pathname).path;
}

/** Is this link the page the visitor is on? A "#section" link is a part of a page, never the page itself. */
export function isCurrentPage(path: string, pathname: string): boolean {
  return !path.includes("#") && path === menuPath(pathname);
}
