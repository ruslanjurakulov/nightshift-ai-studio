import { test as base, expect, type Page, type BrowserContext, type ConsoleMessage, type Request, type Response } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { siteEn } from "../../lib/i18n/site/en";
import { siteRu } from "../../lib/i18n/site/ru";
import { siteUz } from "../../lib/i18n/site/uz";
import { getLegalTexts } from "../../lib/legal-docs";
import { PAGE_VIEW_ENDPOINT } from "../../lib/page-views";

const BASE_URL = (process.env.BASE_URL || "https://nightshift-ai.studio").replace(/\/+$/, "");
const ORIGIN = new URL(BASE_URL).origin;
const LOCALE_COOKIE = "chronos_locale";

const LANGS = ["en", "uz"] as const;
type Lang = (typeof LANGS)[number] | "ru";
const site = { en: siteEn, ru: siteRu, uz: siteUz };

type PageCase = {
  name: string;
  path: string;
  status: number;
  redirectTo?: string;
} & ({ marker: string } | { heading: (lang: Lang) => string });

const HOME: PageCase = { name: "home", path: "/", status: 200, marker: "h1#hm-hero-title" };

const PAGES: readonly PageCase[] = [
  HOME,
  { name: "pricing", path: "/pricing", status: 200, marker: "h1#pricing-title" },
  { name: "models", path: "/models", status: 200, redirectTo: "/login", heading: (lang) => site[lang].auth.signInTitle },
  { name: "login", path: "/login", status: 200, heading: (lang) => site[lang].auth.signInTitle },
  { name: "data-deletion", path: "/data-deletion", status: 200, heading: (lang) => getLegalTexts(lang).dataDeletion.title },
  { name: "privacy", path: "/privacy", status: 200, heading: (lang) => getLegalTexts(lang).privacy.title },
  { name: "terms", path: "/terms", status: 200, heading: (lang) => getLegalTexts(lang).terms.title },
  { name: "404", path: "/this-page-does-not-exist-e2e-probe", status: 404, marker: "h1#nf-title" },
];

const test = base.extend<{ readonlyGuard: void }>({
  readonlyGuard: [async ({ context }, use) => {
    const blocked: string[] = [];
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      // Fulfil the app's exact anonymous telemetry POST in the browser. It never reaches the server.
      // Deliberately exact (same origin, this path, no query): any other POST, even a near-miss, is blocked and fails the run.
      if (method === "POST" && url.origin === ORIGIN && url.pathname === PAGE_VIEW_ENDPOINT && !url.search) {
        return route.fulfill({ status: 204 });
      }
      if (method === "GET" || method === "HEAD" || method === "OPTIONS") return route.continue();
      // Do not include credentials, query strings or a request body in a test failure.
      blocked.push(`${method} ${url.origin}${url.pathname}`);
      return route.abort("blockedbyclient");
    });
    await use();
    expect(blocked, "unexpected non-read requests blocked before they reached a server").toEqual([]);
  }, { auto: true }],
});

test.use({ serviceWorkers: "block" });

const VIEWPORTS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "390", width: 390, height: 844 },
] as const;

const ARTIFACTS = path.join(__dirname, "..", "artifacts");

async function setLang(context: BrowserContext, lang: Lang) {
  await context.clearCookies();
  await context.addCookies([{ name: LOCALE_COOKIE, value: lang, url: BASE_URL }]);
}

async function visit(page: Page, pg: PageCase, lang: Lang) {
  const url = BASE_URL + pg.path;
  const consoleErrors: string[] = [];
  const failed: string[] = [];
  const consoleMessage = (m: ConsoleMessage) => {
    if (m.type() !== "error") return;
    // The deliberate missing document is allowed to report its own 404.
    if (pg.status === 404 && m.location().url === url && /404/.test(m.text())) return;
    consoleErrors.push(m.text());
  };
  const pageError = (error: Error) => consoleErrors.push(`pageerror: ${error.message}`);
  const requestFailed = (request: Request) => {
    const error = request.failure()?.errorText;
    if (new URL(request.url()).origin === ORIGIN && error !== "net::ERR_ABORTED" && error !== "net::ERR_BLOCKED_BY_CLIENT") {
      failed.push(`${request.url()} ${error}`);
    }
  };
  const responseReceived = (response: Response) => {
    if (new URL(response.url()).origin === ORIGIN && response.status() >= 400 && response.url() !== url) {
      failed.push(`${response.status()} ${response.url()}`);
    }
  };

  page.on("console", consoleMessage);
  page.on("pageerror", pageError);
  page.on("requestfailed", requestFailed);
  page.on("response", responseReceived);
  try {
    const response = await page.goto(url, { waitUntil: "load" });
    expect(response?.status(), "document status").toBe(pg.status);
    await expect(page).toHaveURL(BASE_URL + (pg.redirectTo ?? pg.path));
    const source = response?.request().redirectedFrom();
    if (pg.redirectTo) {
      expect(source?.url(), "protected route redirects from the requested document").toBe(url);
      expect(source?.redirectedFrom(), "protected route redirects directly").toBeNull();
      expect((await source?.response())?.status(), "protected document redirect status").toBe(307);
    } else {
      expect(source, "the requested document renders directly").toBeNull();
    }
    const heading = "marker" in pg ? page.locator(pg.marker) : page.getByRole("heading", { level: 1, name: pg.heading(lang), exact: true });
    await expect(heading).toBeVisible();
    expect(consoleErrors, "console errors").toEqual([]);
    expect(failed, "failed same-origin requests").toEqual([]);
    return (await heading.innerText()).trim();
  } finally {
    page.off("console", consoleMessage);
    page.off("pageerror", pageError);
    page.off("requestfailed", requestFailed);
    page.off("response", responseReceived);
  }
}

for (const pg of PAGES) {
  for (const vp of VIEWPORTS) {
    test.describe(`${pg.name}${pg.redirectTo ? " (protected)" : ""} @ ${vp.name}px`, () => {
      test.use({ viewport: { width: vp.width, height: vp.height } });

      for (const lang of LANGS) {
        test(`[${pg.name}] [${vp.name}px] [${lang}] renders cleanly`, async ({ page, context }) => {
          await setLang(context, lang);
          await visit(page, pg, lang);

          fs.mkdirSync(ARTIFACTS, { recursive: true });
          await page.screenshot({
            path: path.join(ARTIFACTS, `${pg.name}-${lang}-${vp.name}.png`),
            fullPage: true,
          });

          if (vp.width <= 390) {
            const m = await page.evaluate(() => ({
              sw: (document.scrollingElement ?? document.documentElement).scrollWidth,
              iw: window.innerWidth,
            }));
            expect(m.sw, "horizontal scroll at 390px").toBeLessThanOrEqual(m.iw + 1);
          }

          const imgs = await page.evaluate(() =>
            Array.from(document.images)
              .filter((i) => i.getAttribute("alt") === null && i.closest("[aria-hidden='true']") === null && i.getAttribute("aria-hidden") !== "true" && i.getAttribute("role") !== "presentation")
              .map((i) => i.currentSrc || i.src),
          );
          expect(imgs, "images without alt (and not aria-hidden)").toEqual([]);

          if (lang === "uz") {
            const text = await page.evaluate(() => document.body.innerText);
            const bad = text.match(/\p{L}'\p{L}/gu) ?? [];
            expect(bad, "ASCII apostrophe inside Uzbek words (use U+02BB / U+02BC)").toEqual([]);
          }

          if (vp.width >= 1440) {
            const cta = await page.evaluate(() => {
              const root = document.querySelector("main") ?? document.body;
              return Array.from(root.querySelectorAll("a[href], button"))
                .map((e) => {
                  const r = e.getBoundingClientRect();
                  const s = getComputedStyle(e);
                  const visible = r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
                  return visible && r.top >= 0 && r.top < window.innerHeight ? (e.textContent || "").trim() : null;
                })
                .filter((t): t is string => t !== null && t.length > 0).length;
            });
            expect(cta, "visible link/button above the fold at 1440px").toBeGreaterThan(0);
          }
        });
      }

      test(`[${pg.name}] [${vp.name}px] language switch changes the heading`, async ({ page, context }) => {
        await setLang(context, "en");
        const en = await visit(page, pg, "en");
        await setLang(context, "uz");
        const uz = await visit(page, pg, "uz");
        expect(uz, `en heading "${en}" must differ in uz`).not.toBe(en);
      });
    });
  }
}

// "/" scrolled sideways at 360 px in ru and uz (S5's Pixel audit, 2026-11-22): the prompt ticker's meta row was a nowrap flex row
// with min-width auto, so the badge and "Model Runway Gen-4.5" (334 px) overflowed its 294 px box. The landing no longer draws the
// ticker, and its row now wraps; this keeps the narrowest phone we support from scrolling sideways in any language.
for (const lang of ["en", "ru", "uz"] as const) {
  test(`[home] [360px] [${lang}] nothing scrolls sideways`, async ({ page, context }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await context.clearCookies();
    await context.addCookies([{ name: LOCALE_COOKIE, value: lang, url: BASE_URL }]);
    await visit(page, HOME, lang);
    const sw = await page.evaluate(() => (document.scrollingElement ?? document.documentElement).scrollWidth);
    expect(sw, `page width at 360px (${lang})`).toBeLessThanOrEqual(360);
  });
}
