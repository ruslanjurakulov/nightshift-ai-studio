import { cookies, headers } from "next/headers";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  getDictionaryFor,
  isLocale,
  type Dictionary,
  type Locale,
} from "./index";
import { LOCALE_HEADER, parseAcceptLanguage } from "./locale-path";

/**
 * Resolve the active locale for a request. A localized public page's URL names its language (`/ru/pricing`, or English
 * unprefixed), and the middleware hands that in as a header it alone may set (lib/locale-routing.ts): the URL wins, so a
 * crawler and a person see the same language at the same address. Everywhere else (the app, the sign-in flow) it is the
 * cookie choice, else the browser's Accept-Language, else the default. Server Components read this so pages render
 * already-localized (no client flash).
 */
export async function getLocale(): Promise<Locale> {
  const requestHeaders = await headers();
  const fromUrl = requestHeaders.get(LOCALE_HEADER);
  if (isLocale(fromUrl)) return fromUrl;

  const cookieStore = await cookies();
  const fromCookie = cookieStore.get(LOCALE_COOKIE)?.value;
  if (isLocale(fromCookie)) return fromCookie;

  return parseAcceptLanguage(requestHeaders.get("accept-language")) ?? DEFAULT_LOCALE;
}

/** The locale + its dictionary, for a Server Component. */
export async function getDictionary(): Promise<{ locale: Locale; t: Dictionary }> {
  const locale = await getLocale();
  return { locale, t: getDictionaryFor(locale) };
}
