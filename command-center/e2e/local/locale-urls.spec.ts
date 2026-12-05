import fs from "node:fs";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { LOCALIZED_PATHS, localeHref } from "../../lib/i18n/locale-path";

// Per-language public URLs (docs/studio/S7_LOCALE_URLS.md) against a LOCAL production build with no backend: the
// Supabase URL points at a dead port, so nothing here can reach a real project. Opt-in, like e2e/live: it runs only
// when LOCAL_BASE_URL names a loopback server, and refuses anything else so it can never be aimed at production.
//
//   export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy CSP_MODE=enforce \
//          APP_ORIGIN=http://nightshift.test:3918
//   npx next build && npx next start -p 3918
//   LOCAL_BASE_URL=http://127.0.0.1:3918 LOCAL_SITE_ORIGIN=http://nightshift.test:3918 npx playwright test e2e/local
//
// APP_ORIGIN must be set at build time too (the sitemap is prerendered) and must NOT be a loopback host: siteOrigin()
// (lib/landing.ts) drops a loopback origin on purpose, which leaves no canonical, no hreflang and an empty sitemap.
// So the server is reached on 127.0.0.1 while the URLs it emits name LOCAL_SITE_ORIGIN, which is never fetched.

const BASE = (process.env.LOCAL_BASE_URL ?? "").replace(/\/+$/, "");
const IS_LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE);
const ORIGIN = (process.env.LOCAL_SITE_ORIGIN ?? "").replace(/\/+$/, "");
const COOKIE = "chronos_locale"; // lib/i18n/core.ts
const LANGS = ["en", "ru", "uz"] as const;
type Lang = (typeof LANGS)[number];

// The pinned Playwright may expect another Chromium revision than the one preinstalled; never `playwright install`.
const CHROMIUM = process.env.PW_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium";
test.use({
  baseURL: BASE || undefined,
  launchOptions: fs.existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {},
});
test.skip(!IS_LOCAL || !ORIGIN, "set LOCAL_BASE_URL (a loopback server) and LOCAL_SITE_ORIGIN (its APP_ORIGIN); never production");

const urlFor = (lang: Lang, path: string) => (lang === "en" ? path : `/${lang}${path === "/" ? "" : path}`);
// A document load as a browser sends it: the middleware only redirects navigations (lib/browser-navigation.ts).
const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", accept: "text/html" };

async function get(request: APIRequestContext, path: string, headers: Record<string, string> = {}) {
  return request.get(`${BASE}${path}`, { headers: { ...NAV, ...headers }, maxRedirects: 0 });
}

function attrs(html: string, re: RegExp): string[] {
  return [...html.matchAll(re)].map((m) => m[1]);
}

test.describe("1. every localized page in every language", () => {
  for (const path of LOCALIZED_PATHS) {
    for (const lang of LANGS) {
      const url = urlFor(lang, path);
      test(`${url}: 200, lang=${lang}, self canonical, reciprocal hreflang`, async ({ request }) => {
        // No cookie and no Accept-Language: a crawler. The URL alone decides the language.
        const res = await get(request, url);
        expect(res.status(), url).toBe(200);
        const html = await res.text();
        expect(/<html[^>]*\blang="([^"]+)"/.exec(html)?.[1], `${url} <html lang>`).toBe(lang);

        const canon = attrs(html, /<link[^>]*rel="canonical"[^>]*href="([^"]+)"/g);
        expect(canon.length, `${url} exactly one canonical`).toBe(1);
        expect(new URL(canon[0]).origin, `${url} canonical absolute on the site origin`).toBe(ORIGIN);
        expect(new URL(canon[0]).href, `${url} self canonical`).toBe(new URL(url, ORIGIN).href);

        const alternates = new Map<string, string>();
        for (const m of html.matchAll(/<link[^>]*rel="alternate"[^>]*>/g)) {
          const tag = m[0];
          const hl = /hrefLang="([^"]+)"|hreflang="([^"]+)"/i.exec(tag);
          const href = /href="([^"]+)"/.exec(tag)?.[1];
          if (hl && href) alternates.set((hl[1] ?? hl[2]).toLowerCase(), href);
        }
        const abs = (p: string) => new URL(p, ORIGIN).href;
        for (const l of LANGS) {
          expect(alternates.has(l), `${url} hreflang=${l}`).toBe(true);
          expect(alternates.get(l)?.startsWith(`${ORIGIN}/`) || alternates.get(l) === ORIGIN, `${url} hreflang=${l} absolute`).toBe(true);
          expect(abs(alternates.get(l) ?? ""), `${url} hreflang=${l} target`).toBe(abs(urlFor(l, path)));
        }
        expect(abs(alternates.get("x-default") ?? "relative"), `${url} x-default`).toBe(abs(path));
      });
    }
  }
});

test("2. the sitemap lists every localized path in all three languages with xhtml:link alternates", async ({ request }) => {
  const res = await request.get(`${BASE}/sitemap.xml`);
  expect(res.status()).toBe(200);
  const xml = await res.text();
  const locs = attrs(xml, /<loc>([^<]+)<\/loc>/g).map((l) => new URL(l).pathname.replace(/(.)\/$/, "$1"));
  for (const path of LOCALIZED_PATHS) {
    for (const lang of LANGS) {
      expect(locs.filter((l) => l === urlFor(lang, path)).length, `${urlFor(lang, path)} in sitemap once`).toBe(1);
    }
  }
  const urls = xml.split("<url>").slice(1);
  for (const block of urls) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(block)?.[1] ?? "";
    const path = new URL(loc).pathname.replace(/(.)\/$/, "$1");
    const bare = path.replace(/^\/(ru|uz)(?=\/|$)/, "") || "/";
    if (!LOCALIZED_PATHS.includes(bare)) continue;
    const links = attrs(block, /<xhtml:link[^>]*hreflang="([^"]+)"/g);
    for (const l of [...LANGS, "x-default"]) expect(links, `${loc} xhtml:link ${l}`).toContain(l);
  }
});

test.describe("3. redirects", () => {
  test("a first visit with Accept-Language ru: 307 to /ru/pricing", async ({ request }) => {
    const res = await get(request, "/pricing", { "accept-language": "ru" });
    expect(res.status()).toBe(307);
    expect(new URL(res.headers().location, BASE).pathname).toBe("/ru/pricing");
  });
  test("cookie uz: 307 to /uz/pricing", async ({ request }) => {
    const res = await get(request, "/pricing", { cookie: `${COOKIE}=uz` });
    expect(res.status()).toBe(307);
    expect(new URL(res.headers().location, BASE).pathname).toBe("/uz/pricing");
  });
  test("neither: 200 in English", async ({ request }) => {
    const res = await get(request, "/pricing");
    expect(res.status()).toBe(200);
    expect(/<html[^>]*\blang="([^"]+)"/.exec(await res.text())?.[1]).toBe("en");
  });
  test("/en/pricing: 308 to /pricing", async ({ request }) => {
    const res = await get(request, "/en/pricing");
    expect(res.status()).toBe(308);
    expect(new URL(res.headers().location, BASE).pathname).toBe("/pricing");
  });

  const cookies = [undefined, "en", "ru", "uz", "junk"];
  const accepts = [undefined, "ru", "uz", "en", "de", "uz;q=0.1, ru;q=0.9"];
  const paths = ["/", "/pricing", "/ru", "/ru/pricing", "/uz/pricing", "/en/pricing", "/en", "/terms"];
  test(`no redirect loop: ${cookies.length}x${accepts.length}x${paths.length} matrix settles within 5 hops`, async ({ request }) => {
    const failures: string[] = [];
    for (const c of cookies) {
      for (const a of accepts) {
        for (const start of paths) {
          const headers: Record<string, string> = {};
          if (c) headers.cookie = `${COOKIE}=${c}`;
          if (a) headers["accept-language"] = a;
          let at = start;
          const seen: string[] = [at];
          let status = 0;
          for (let hop = 0; hop <= 5; hop++) {
            const res = await get(request, at, headers);
            status = res.status();
            if (status < 300 || status >= 400) break;
            at = new URL(res.headers().location, BASE).pathname + new URL(res.headers().location, BASE).search;
            seen.push(at);
          }
          if (status !== 200) failures.push(`cookie=${c} al=${a} ${seen.join(" -> ")} ended ${status}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

async function chooseLanguage(page: Page, short: "EN" | "RU" | "UZ") {
  const button = page.locator("header").getByRole("button", { expanded: false }).filter({ hasText: /^(EN|RU|UZ)$/ }).first();
  await button.click();
  await page.getByRole("option").filter({ hasText: short }).first().click();
}

test.describe("4. the language switcher keeps the page", () => {
  test("/ru/pricing -> UZ -> /uz/pricing -> EN -> /pricing", async ({ page }) => {
    await page.goto("/ru/pricing");
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    const ruText = await page.locator("main").innerText();

    await chooseLanguage(page, "UZ");
    await page.waitForURL((u) => u.pathname === "/uz/pricing");
    await expect(page.locator("html")).toHaveAttribute("lang", "uz");
    const uzText = await page.locator("main").innerText();
    expect(uzText).not.toBe(ruText);

    await chooseLanguage(page, "EN");
    await page.waitForURL((u) => u.pathname === "/pricing");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await page.locator("main").innerText()).not.toBe(uzText);
  });

  test("/ru/xyz (the 404) -> EN -> /xyz in English", async ({ page }) => {
    const res = await page.goto("/ru/xyz-e2e-probe");
    expect(res?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await chooseLanguage(page, "EN");
    await page.waitForURL((u) => u.pathname === "/xyz-e2e-probe");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test("5. a soft navigation from a /ru page via a header link stays Russian", async ({ page }) => {
  await page.goto("/ru");
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  const link = page.locator('header a[href^="/ru/"]').first();
  await expect(link, "a header link into another /ru page").toBeVisible();
  const href = (await link.getAttribute("href")) ?? "";
  await page.evaluate(() => ((window as unknown as { __soft: number }).__soft = 1));
  await link.click();
  await page.waitForURL((u) => u.pathname === href.split(/[?#]/)[0]);
  // A soft navigation keeps the window: a full load would have dropped the marker.
  expect(await page.evaluate(() => (window as unknown as { __soft?: number }).__soft)).toBe(1);
  await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  expect(new URL(page.url()).pathname.startsWith("/ru/")).toBe(true);
});

test.describe("6. the app is untouched with no backend", () => {
  // Expectations from tests/api-middleware-xhr.test.ts, tests/atelier-concepts.test.ts and e2e/live.
  test("/login and /signup render (200)", async ({ request }) => {
    for (const p of ["/login", "/signup"]) expect((await get(request, p)).status(), p).toBe(200);
  });
  test("/login is not given a language prefix even with Accept-Language ru", async ({ request }) => {
    const res = await get(request, "/login", { "accept-language": "ru" });
    expect(res.status()).toBe(200);
  });
  test("a signed-out API call is 401 JSON, never a redirect", async ({ request }) => {
    const res = await request.get(`${BASE}/api/alerts/test`, {
      headers: { "sec-fetch-mode": "same-origin", "sec-fetch-dest": "empty" },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(401);
    expect(res.headers().location).toBeUndefined();
    expect(await res.json()).toEqual({ error: "unauthenticated" });
  });
  test("a signed-out app URL redirects to /login", async ({ request }) => {
    for (const p of ["/chronos/videos", "/chronos/billing"]) {
      const res = await get(request, p);
      expect(res.status(), p).toBe(307);
      expect(new URL(res.headers().location, BASE).pathname, p).toBe("/login");
    }
  });
  test("/ru/chronos/videos is the public 404, not the app", async ({ request }) => {
    expect((await get(request, "/ru/chronos/videos")).status()).toBe(404);
  });
});

test.describe("7. no console errors or hydration warnings", () => {
  for (const url of ["/ru", "/uz/pricing", "/pricing"]) {
    test(url, async ({ page }) => {
      const problems: string[] = [];
      page.on("console", (m) => {
        const text = m.text();
        if (m.type() === "error" || /hydrat|did not match|server rendered/i.test(text)) problems.push(`${m.type()}: ${text}`);
      });
      page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
      const res = await page.goto(url, { waitUntil: "networkidle" });
      expect(res?.status()).toBe(200);
      expect(new URL(page.url()).pathname).toBe(url);
      expect(problems).toEqual([]);
    });
  }
});

// main's not-found.tsx gained a signed-in variant (SessionSwap) on top of S7's localized public 404. The server renders the
// public view; the browser swaps in the app view when a session cookie's NAME is present. Both must keep the /ru language.
test.describe("8. the 404 in a language, signed out and signed in", () => {
  test("signed out: /ru 404's ways out are Russian URLs, never /undefined/", async ({ page }) => {
    const res = await page.goto("/ru/xyz-e2e-probe-404");
    expect(res?.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    const nf = page.locator('section[aria-labelledby="nf-title"]');
    await expect(nf).toBeVisible();
    const hrefs = await nf.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
    for (const p of ["/", "/pricing", "/studio", "/solutions"]) expect(hrefs, p).toContain(localeHref("ru", p));
    expect(hrefs.filter((h) => /^\/(undefined|null)(\/|$)/.test(h))).toEqual([]);
  });

  for (const [lang, title, home] of [
    ["ru", "Эта страница недоступна", "На панель"],
    ["uz", "Bu sahifani ochib boʻlmadi", null],
  ] as const) {
    test(`signed-in hint: /${lang} 404 swaps to the app view in ${lang}, no console errors`, async ({ page, context }) => {
      // A cookie with a session's name but no backend: the middleware finds no user (dead Supabase), the browser still swaps.
      await context.addCookies([{ name: "sb-e2eprobe-auth-token", value: "x", url: BASE }]);
      const problems: string[] = [];
      page.on("console", (m) => {
        const text = m.text();
        // The 404 status itself is logged by Chromium as a failed resource load; that is the point of the page.
        if (/Failed to load resource.*404/i.test(text)) return;
        if (m.type() === "error" || /hydrat|did not match|server rendered/i.test(text)) problems.push(`${m.type()}: ${text}`);
      });
      page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
      const res = await page.goto(`/${lang}/xyz-e2e-probe-404`, { waitUntil: "networkidle" });
      expect(res?.status()).toBe(404);
      expect(new URL(page.url()).pathname).toBe(`/${lang}/xyz-e2e-probe-404`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      await expect(page.locator('section[aria-labelledby="nf-title"]')).toHaveCount(0);
      const back = page.locator('main a[href="/all-channels"]');
      await expect(back).toBeVisible();
      if (home) await expect(back).toHaveText(home);
      expect(problems).toEqual([]);
    });
  }
});
