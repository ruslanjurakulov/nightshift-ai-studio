/**
 * One URL per language for the public pages (docs/studio/S7_LOCALE_URLS.md): English unprefixed (`/pricing`), Russian
 * and Uzbek under their code (`/ru/pricing`, `/uz`). Pure and dictionary-free, so the middleware, Server Components and
 * client code (the switcher, the page-view beacon, the menus) all read the same rules. Do not import ./index here: it
 * pulls all three dictionaries into whatever bundle imports this.
 */
import { SITEMAP_PATHS, UNCOUNTED_PAGE_PATHS } from "@/lib/public-paths";
import { isLocale, type Locale } from "./core";

/**
 * The pages that exist in every language at their own URL: exactly the sitemap's public pages. The developer pages
 * behind DEV_CLI_PAGE are not here (they are English-only and flag-gated), nor is the sign-in flow, which stays
 * unprefixed and follows the cookie. Matched exactly, like every public list (lib/public-paths.ts): a prefix would
 * hand `/ru/pricing/anything` to the router as a channel screen.
 */
export const LOCALIZED_PATHS: readonly string[] = [...SITEMAP_PATHS, ...UNCOUNTED_PAGE_PATHS];

/** The request header the middleware sets on a localized page: the language its URL names (lib/i18n/server.ts). */
export const LOCALE_HEADER = "x-nightshift-locale";

/** The prefixed languages. English is the unprefixed default and `x-default`. */
export const PREFIXED_LOCALES: readonly Locale[] = ["ru", "uz"];

/** Next's router treats `/terms/` as `/terms`; so does this. */
function normalize(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;
}

export function isLocalizedPath(path: string): boolean {
  return LOCALIZED_PATHS.includes(normalize(path));
}

/**
 * The same href in `locale`: `/pricing` → `/ru/pricing`, `/` → `/ru`, `/#how` → `/ru#how`, the query and hash kept.
 * English, and anything that is not a localized page (external URLs, `mailto:`, `//host`, `#x`, `/login`, `/api/…`,
 * an already prefixed path), comes back unchanged, so every link on a public page can be wrapped without a check.
 */
export function localeHref(locale: Locale, href: string): string {
  // Only a real prefixed language may prefix: a missing or unknown one (a caller that lost its locale) must not mint `/undefined/…`.
  if (locale === "en" || !isLocale(locale) || !href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const path = cut === -1 ? href : href.slice(0, cut);
  const rest = cut === -1 ? "" : href.slice(cut);
  if (!isLocalizedPath(path)) return href;
  return `/${locale}${path === "/" ? "" : path}${rest}`;
}

/**
 * The language a pathname names and the page under it: `/ru` → ru + `/`, `/ru/pricing` → ru + `/pricing`,
 * `/en/pricing` → en + `/pricing`, `/rux` or `/pricing` → no language + the path as it is. It says nothing about
 * whether the page under the prefix is localized; isLocalizedPath does.
 */
export function splitLocalePath(pathname: string): { locale: Locale | null; path: string } {
  const match = /^\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match || !isLocale(match[1])) return { locale: null, path: pathname };
  return { locale: match[1], path: normalize(match[2] ?? "/") };
}

/** A header longer than this is not a browser's (Chrome sends well under 200 bytes); the rest is not read. */
const ACCEPT_LANGUAGE_MAX = 1024;
const ACCEPT_LANGUAGE_MAX_ITEMS = 32;

/**
 * The supported language the browser prefers most, from `Accept-Language`: the highest q wins, q=0 means "not this
 * one", equal weights go by list order, and anything malformed is skipped rather than thrown. Null when nothing
 * supported is asked for (the caller decides what that means: no redirect, or the default).
 */
export function parseAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  let best: Locale | null = null;
  let bestQ = 0;
  const items = header.slice(0, ACCEPT_LANGUAGE_MAX).split(",").slice(0, ACCEPT_LANGUAGE_MAX_ITEMS);
  for (const item of items) {
    const [rawTag, ...params] = item.split(";");
    const tag = rawTag.trim().toLowerCase().split(/[-_]/)[0];
    if (!isLocale(tag)) continue;
    let q = 1;
    let malformed = false;
    for (const param of params) {
      const m = /^\s*q\s*=(.*)$/i.exec(param);
      if (!m) continue;
      // A weight we cannot read is not "full weight": the entry is dropped, not promoted.
      const raw = m[1].trim();
      q = /^[0-9]+(\.[0-9]*)?$|^\.[0-9]+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isFinite(q) || q < 0 || q > 1) malformed = true;
    }
    if (malformed) continue;
    if (q > bestQ) {
      best = tag;
      bestQ = q;
    }
  }
  return best;
}
