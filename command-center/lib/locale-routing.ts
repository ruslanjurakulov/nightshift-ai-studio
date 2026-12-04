/**
 * Which language a public page is served in, decided from its URL (docs/studio/S7_LOCALE_URLS.md §4). Pure: the
 * middleware hands in what it read from the request and applies the answer; tests/locale-routing.test.ts pins the
 * table. It decides only for the localized pages (lib/i18n/locale-path.ts LOCALIZED_PATHS) and the `/en`, `/ru`, `/uz`
 * prefixes; for every other URL it answers "none" and the auth gate runs exactly as before.
 */
import { gateDecision } from "@/lib/public-paths";
import { isLocale, type Locale } from "@/lib/i18n/core";
import { isLocalizedPath, localeHref, parseAcceptLanguage, splitLocalePath } from "@/lib/i18n/locale-path";

export type LocaleRoute =
  /** Not a language URL: the gate decides as it always has. */
  | { kind: "none" }
  /**
   * 308: `/en/…` is not a page, its unprefixed twin is, for everyone. 307: the target depends on the visitor (their
   * cookie, their browser's language, their session), so it must be neither cached by the browser nor read by Google
   * as "moved" (`personal`: Cache-Control private, no-store and Vary).
   */
  | { kind: "redirect"; status: 307 | 308; location: string; personal: boolean }
  /**
   * Serve `path` in `locale`. `rewrite` when the URL carried a prefix (the page itself lives unprefixed). `rememberAs`:
   * write the language cookie, because a visit to a `/ru` URL is a choice the sign-in flow (cookie-driven) should keep.
   */
  | { kind: "serve"; path: string; locale: Locale; rewrite: boolean; rememberAs: Locale | null }
  /** A language prefix over something that has no language URL (`/ru/chronos/videos`): the public 404, in that language. */
  | { kind: "not-found"; locale: Locale };

export interface LocaleRequest {
  pathname: string;
  search: string;
  signedIn: boolean;
  /** A top-level document navigation (lib/browser-navigation.ts), not a router fetch, a prefetch or a non-GET. */
  navigation: boolean;
  /** The `chronos_locale` cookie as sent, possibly junk. */
  cookie: string | undefined;
  acceptLanguage: string | null;
}

export function localeRoute(req: LocaleRequest): LocaleRoute {
  // `//` and `///` normalise to `/`, and a Location built from them (`///`) is a protocol-relative URL that `new URL`
  // rejects (a 500 under test). Next collapses them before middleware in production; a language URL never starts so.
  if (req.pathname.startsWith("//")) return { kind: "none" };
  const { locale: prefix, path } = splitLocalePath(req.pathname);

  if (prefix === "en") {
    return isLocalizedPath(path)
      ? { kind: "redirect", status: 308, location: `${path}${req.search}`, personal: false }
      : { kind: "not-found", locale: "en" };
  }

  if (prefix) {
    if (!isLocalizedPath(path)) return { kind: "not-found", locale: prefix };
    // Decided on the page under the prefix: signed in, `/ru` and `/ru/studio` mean the app, which is not per-URL
    // localized, so they go to `/` and `/studio` and the gate sends them on as it always has.
    if (gateDecision(path, req.signedIn) !== "pass") {
      return { kind: "redirect", status: 307, location: `${path}${req.search}`, personal: true };
    }
    return {
      kind: "serve",
      path,
      locale: prefix,
      rewrite: true,
      rememberAs: req.navigation && req.cookie !== prefix ? prefix : null,
    };
  }

  if (!isLocalizedPath(req.pathname) || gateDecision(req.pathname, req.signedIn) !== "pass") return { kind: "none" };
  // An unprefixed localized page IS the English one. A person who chose (cookie) or whose browser prefers (no cookie,
  // Accept-Language) Russian or Uzbek is sent to that URL on a visit; a crawler, which sends neither, gets English,
  // the x-default. A router fetch is never redirected: the page it asked for is the one the URL names.
  if (req.navigation) {
    const wanted = isLocale(req.cookie) ? req.cookie : parseAcceptLanguage(req.acceptLanguage);
    if (wanted && wanted !== "en") {
      return { kind: "redirect", status: 307, location: `${localeHref(wanted, req.pathname)}${req.search}`, personal: true };
    }
  }
  // A router fetch (a soft navigation or prefetch, e.g. the signed-in app's `<Link href="/pricing">`) keeps the root
  // layout, which carries `<html lang>` and the provider's dictionary: answering it in English under a Russian layout
  // mixed the two. It is served in the cookie's language, as every public page was before language URLs. A crawler
  // sends no cookie and still gets English; a document load of this URL is the redirect above.
  if (!req.navigation && req.cookie && req.cookie !== "en" && isLocale(req.cookie)) {
    return { kind: "serve", path: req.pathname, locale: req.cookie, rewrite: false, rememberAs: null };
  }
  return { kind: "serve", path: req.pathname, locale: "en", rewrite: false, rememberAs: null };
}

/**
 * What a language-dependent answer varies on, so no shared cache hands one language's page to another. It holds on the
 * 307s the middleware answers itself. On a served page Next 15.5 replaces Vary with its own (build/templates/app-page.js
 * `res.setHeader('Vary', …)`, measured on a production build), so there it is the `Cache-Control: private, no-store`
 * Next sends on these dynamic pages that keeps a cache from storing them; the header is still set in case that changes.
 */
export const LOCALE_VARY = ["Cookie", "Accept-Language"] as const;

/** Adds `values` to a response's Vary without dropping what is there (Next and the API gate set their own). */
export function appendVary(headers: Headers, values: readonly string[]): void {
  const current = (headers.get("vary") ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const seen = new Set(current.map((v) => v.toLowerCase()));
  for (const v of values) if (!seen.has(v.toLowerCase())) current.push(v);
  headers.set("Vary", current.join(", "));
}
