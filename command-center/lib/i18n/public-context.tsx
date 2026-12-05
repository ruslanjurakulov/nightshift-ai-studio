"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { LOCALE_COOKIE, fmt, type Locale } from "./core";
import { isLocalizedPath, localeHref, splitLocalePath } from "./locale-path";
import type { Dictionary } from "./index";
import type { PublicDictionary } from "./public";

export interface I18nValue<T> {
  locale: Locale;
  t: T;
  fmt: typeof fmt;
  setLocale: (next: Locale) => void;
}

/** What a provider puts in context: the full dictionary (the app) or the public slice. */
export type I18nContextValue =
  | (I18nValue<Dictionary> & { full: true })
  | (I18nValue<PublicDictionary> & { full: false });

export const I18nContext = createContext<I18nContextValue | null>(null);

/** Writes the choice for a year, path-wide; getLocale() reads it on the next request. */
export function writeLocaleCookie(next: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}

/**
 * `path` under `locale`'s prefix whether or not it has a language URL (`/xyz` → `/ru/xyz`, English unprefixed): only
 * for leaving a prefixed 404, where localeHref would drop the prefix and land on the English 404 or a sign-in page.
 * Same-origin: `path` comes from this page's own pathname, with any run of leading slashes cut to one.
 */
function prefixedPath(locale: Locale, path: string): string {
  // `/ru//evil.example` splits to `//evil.example`, which as English would be a protocol-relative URL to another host.
  const own = path.replace(/^\/+/, "/");
  if (locale === "en") return own;
  return `/${locale}${own === "/" ? "" : own}`;
}

/**
 * How the switcher leaves a page for its other-language URL: a full document load, not router.push. Measured on a
 * production build (docs/studio/S7_LOCALE_URLS.md §6): `/ru/pricing` and `/pricing` are the same route behind the
 * middleware's rewrite, so a soft navigation reused the segments the router already held (the header's prefetch of
 * `/pricing`) and changed only the address bar, with the Russian page still on screen; and the root layout, which
 * carries `<html lang>` and this provider's dictionary, is never re-rendered by a soft navigation at all. A document
 * load also lets the middleware see a visit, so the language cookie and the URL agree. An object so a test can
 * replace it (jsdom's location cannot be spied on).
 */
export const localeNavigation = {
  assign(href: string): void {
    window.location.assign(href);
  },
};

/**
 * The public pages' i18n: the server-resolved locale and only the slice of its
 * dictionary those pages' client code reads (lib/i18n/public.ts). Switching
 * language writes the cookie; on a page with a URL per language it then loads
 * that page's URL in the new language (lib/i18n/locale-path.ts), anywhere else
 * (the sign-in flow) it refreshes, and the server sends the new slice; the rest
 * of a public page is server-rendered text anyway.
 */
export function PublicI18nProvider({
  locale,
  t,
  children,
}: {
  locale: Locale;
  t: PublicDictionary;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<Locale | null>(null);
  const setLocale = useCallback(
    (next: Locale) => {
      setPending(next);
      writeLocaleCookie(next);
      // On a localized page the URL, not the cookie, says the language, so a refresh would answer in the old one. So
      // does a language prefix over a page that has none (`/ru/xyz`, the 404 in Russian): the prefix is swapped there too.
      const { search, hash } = window.location;
      const { locale: prefix, path } = splitLocalePath(window.location.pathname);
      if (isLocalizedPath(path)) localeNavigation.assign(`${localeHref(next, path)}${search}${hash}`);
      else if (prefix) localeNavigation.assign(`${prefixedPath(next, path)}${search}${hash}`);
      else router.refresh();
    },
    [router],
  );
  // The pending choice shows on the language key at once; the text follows
  // with the refresh, which also brings the matching `locale` prop.
  const shown = pending && pending !== locale ? pending : locale;
  const value = useMemo<I18nContextValue>(() => ({ locale: shown, t, fmt, setLocale, full: false }), [shown, t, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/**
 * i18n for client code that also renders on the public pages: works under the
 * public slice and under the app's full provider alike, and type-checks that
 * it reads only what the slice carries.
 */
export function usePublicI18n(): I18nValue<PublicDictionary> {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("usePublicI18n must be used within PublicI18nProvider or I18nProvider");
  return ctx;
}
