import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import { en } from "../../lib/i18n/en";
import { ru } from "../../lib/i18n/ru";
import { uz } from "../../lib/i18n/uz";

// Migration 0286 in a real browser: with 0107's gate refusing the session, the owner analytics hub and the Models hub show the
// second-factor card (a Verify link back to THIS page, and a Sign out) — at phone and desktop width, in both themes and all three
// languages — never an empty chart, a zero or a dead end. Opt-in, like menu-focus.spec.ts: it runs only against a LOCAL server
// whose Supabase is e2e/local/mock-supabase-0286.mjs (synthetic owner; every owner_analytics_* read answers NS401).
//
//   node e2e/local/mock-supabase-0286.mjs &                      # listens on 127.0.0.1:54386
//   APP_ORIGIN=http://127.0.0.1:3986 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54386 NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy \
//     NIGHTSHIFT_ADMIN_MFA=off npx next dev -p 3986 -H 127.0.0.1
//
// (APP_ORIGIN: under `next dev -H 127.0.0.1` the route's request.url can name another host, and the export's same-origin
// guard would refuse the browser's own POST with 403 before the owner check is reached.)
//   LOCAL_BASE_URL=http://127.0.0.1:3986 npx playwright test e2e/local/owner-analytics-second-factor.spec.ts
//
// NIGHTSHIFT_ADMIN_MFA=off is the case 0286's header names: the app's switch off, the database gate on. The middleware then never
// asks for the code, so only the database's refusal stands between the session and the figures.

const BASE = (process.env.LOCAL_BASE_URL ?? "").replace(/\/+$/, "");
const IS_LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE);
const MOCK_SUPABASE = "http://127.0.0.1:54386";

const CHROMIUM = process.env.PW_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium";
test.use({
  baseURL: BASE || undefined,
  launchOptions: fs.existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {},
});
test.skip(!IS_LOCAL, "set LOCAL_BASE_URL to a loopback server; never production");

const DICTS = { en, ru, uz } as const;
const WIDTHS = [360, 1440] as const;
const THEMES = ["dark", "light"] as const;
// The operator is sent from /all-channels/owner-analytics/* to these Owner Console addresses by the (app) layout
// (lib/owner-console/tool-routes.ts names each tool's section). Queries with '&' prove `next` is encoded as a whole.
const HUB_PAGES = [
  "/owner/revenue/tools/owner-analytics/revenue?period=30d",
  "/owner/overview/tools/owner-analytics?period=custom&start=2026-01-01&end=2026-03-31&compare=1",
  "/owner/revenue/tools/owner-analytics/tax?period=90d&internal=1",
  "/owner/providers/tools/owner-analytics/costs?period=30d",
  "/owner/providers/tools/owner-analytics/runway",
  "/owner/users/tools/owner-analytics/users?period=7d",
] as const;

/** A @supabase/ssr session cookie for the synthetic owner at aal1 (the mock's /auth/v1/user answers for it). */
function sessionCookie(): string {
  const now = Math.floor(Date.now() / 1000);
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sub = "00000000-0000-4000-8000-0000000002a6";
  const jwt = [b({ alg: "HS256", typ: "JWT" }), b({ sub, aud: "authenticated", role: "authenticated", exp: now + 3600, iat: now, aal: "aal1", amr: [{ method: "password", timestamp: now }], session_id: "lab" }), "sig"].join(".");
  const session = { access_token: jwt, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: now + 3600, user: { id: sub, email: "owner@example.test", aud: "authenticated", app_metadata: {}, user_metadata: {} } };
  return "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
}

async function open(page: Page, lang: keyof typeof DICTS, theme: (typeof THEMES)[number], path: string) {
  await page.context().addCookies([
    { name: "sb-127-auth-token", value: sessionCookie(), url: BASE },
    { name: "chronos_locale", value: lang, url: BASE },
  ]);
  await page.addInitScript((t) => localStorage.setItem("chronos_theme", t), theme);
  const res = await page.goto(path);
  expect(res?.status(), path).toBe(200);
  // The card is server-rendered; the sign-out is a client button: wait for hydration before judging whether it is usable.
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe(theme);
}

async function expectNoSideways(page: Page, label: string) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw, `${label}: the page scrolls sideways (${sw} > ${iw})`).toBeLessThanOrEqual(iw + 1);
}

async function expectInView(page: Page, loc: ReturnType<Page["locator"]>, label: string) {
  await expect(loc, label).toBeVisible();
  const box = await loc.boundingBox();
  const width = page.viewportSize()!.width;
  expect(box, label).not.toBeNull();
  expect(box!.x, `${label}: starts off-screen`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${label}: runs off the right edge`).toBeLessThanOrEqual(width + 1);
  // A tap target a thumb can hit on a phone.
  expect(box!.height, `${label}: too short to tap`).toBeGreaterThanOrEqual(24);
}

test.beforeAll(async ({ request }) => {
  // Refuse to run against anything but the lab mock: a real project would answer /auth/v1/user with 401 for this cookie anyway,
  // but this keeps the spec from ever being pointed at one.
  const res = await request.get(`${MOCK_SUPABASE}/__calls`).catch(() => null);
  test.skip(!res || !res.ok(), "start e2e/local/mock-supabase-0286.mjs first");
});

for (const lang of Object.keys(DICTS) as Array<keyof typeof DICTS>) {
  const t = DICTS[lang];
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      test(`hub refusal card: ${lang}, ${width}px, ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 360 ? 780 : 900 });
        for (const path of HUB_PAGES) {
          await open(page, lang, theme, path);
          const card = page.getByRole("alert").filter({ hasText: t.ownerAnalytics.needsSecondFactor });
          await expect(card, path).toHaveCount(1);
          // Not "could not be read" (a retry that cannot succeed) and not "not available" (the owner told they are not the owner).
          await expect(page.getByText(t.ownerAnalytics.readFailed, { exact: false })).toHaveCount(0);
          await expect(page.getByText(t.ownerAnalytics.forbidden, { exact: false })).toHaveCount(0);
          // Nothing measured, nothing drawn.
          await expect(page.locator(".oa svg, .oa table")).toHaveCount(0);

          const verify = card.getByRole("link", { name: t.ownerAnalytics.verifySecondFactor });
          await expectInView(page, verify, `${path} verify`);
          const href = await verify.getAttribute("href");
          // The page itself, query and all, URL-encoded: an unencoded '&' would cut `next` at the first parameter.
          expect(href).toBe(`/login/verify?next=${encodeURIComponent(path)}`);
          const next = new URL(href!, BASE).searchParams.get("next");
          expect(next).toBe(path);
          expect(next!.startsWith("/") && !next!.startsWith("//")).toBe(true);

          const out = card.getByRole("button", { name: t.common.signOut });
          await expectInView(page, out, `${path} sign out`);
          await expect(out).toBeEnabled();
          await expectNoSideways(page, `${path} at ${width}px`);
        }
      });
    }
  }

  test(`Models hub refusal: ${lang}, 360px and 1440px`, async ({ page }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await open(page, lang, "dark", "/owner/models");
      const banner = page.getByTestId("hub-second-factor");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(t.ownerAnalytics.needsSecondFactor);
      const verify = banner.getByRole("link", { name: t.ownerAnalytics.verifySecondFactor });
      await expectInView(page, verify, `models verify ${width}`);
      expect(await verify.getAttribute("href")).toBe(`/login/verify?next=${encodeURIComponent("/owner/models")}`);
      await expectInView(page, banner.getByRole("button", { name: t.common.signOut }), `models sign out ${width}`);
      await expectNoSideways(page, `models at ${width}px`);
    }
  });
}

test("the export answers 401 mfa_required to the browser, not 500 and not a file", async ({ page }) => {
  await open(page, "en", "dark", HUB_PAGES[0]);
  const res = await page.evaluate(async () => {
    const r = await fetch("/api/owner-analytics/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ what: "revenue.events", format: "csv", query: "period=30d" }),
    });
    return { status: r.status, type: r.headers.get("content-type"), disposition: r.headers.get("content-disposition"), body: await r.text() };
  });
  expect(res.status).toBe(401);
  expect(res.type).toMatch(/application\/json/);
  expect(res.disposition).toBeNull();
  expect(JSON.parse(res.body)).toEqual({ error: "mfa_required" });
});
