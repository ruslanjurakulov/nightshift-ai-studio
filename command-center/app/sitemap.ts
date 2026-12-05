import type { MetadataRoute } from "next";
import { runtimeSiteOrigin } from "@/lib/landing";
import { STUDIO_PAGE_PATH } from "@/lib/public-paths";
import { devPagesEnabled } from "@/lib/dev-pages";
import { listedPagePaths } from "@/lib/site-pages";
import { PREFIXED_LOCALES, isLocalizedPath, localeHref } from "@/lib/i18n/locale-path";

export const dynamic = "force-dynamic";

/**
 * /sitemap.xml: the public pages only — the same exact list the auth gate
 * serves signed out (lib/public-paths.ts), minus the sign-in flow. URLs must
 * be absolute, so with no known origin the sitemap is empty rather than a
 * list of localhost addresses. /docs/cli and /docs/skills are listed only
 * while their flag is on (lib/dev-pages.ts): off, they are the public 404 and
 * a sitemap line would advertise a page that does not exist.
 *
 * A page with a URL per language (lib/i18n/locale-path.ts) is listed once per language, each entry carrying the
 * same en/ru/uz/x-default alternates as the page's own hreflang (lib/landing.ts shareMetadata): Google wants the
 * set reciprocal on every URL of it. The developer pages are English-only and stay one unprefixed entry.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const origin = runtimeSiteOrigin();
  if (!origin) return [];
  const abs = (path: string) => new URL(path, origin).toString();
  return listedPagePaths(devPagesEnabled()).flatMap((path) => {
    const base = {
      changeFrequency: path === "/" || path === "/pricing" ? ("weekly" as const) : ("monthly" as const),
      priority: path === "/" ? 1 : path === "/pricing" ? 0.8 : path === STUDIO_PAGE_PATH ? 0.7 : 0.6,
    };
    if (!isLocalizedPath(path)) return [{ url: abs(path), ...base }];
    const languages = {
      en: abs(path),
      ...Object.fromEntries(PREFIXED_LOCALES.map((l) => [l, abs(localeHref(l, path))])),
      "x-default": abs(path),
    };
    return [path, ...PREFIXED_LOCALES.map((l) => localeHref(l, path))].map((url) => ({
      url: abs(url),
      ...base,
      alternates: { languages },
    }));
  });
}
