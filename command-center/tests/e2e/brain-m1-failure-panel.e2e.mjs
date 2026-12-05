#!/usr/bin/env node
/**
 * Browser check for Brain M1 (migration 0275): the Nightshift AI panel's failed-answer states on the real Studio page (Probe on M1).
 * Every remedy class (transient, timeout, operator, unknown) and the person's ceiling (chat_model_failing), in en, ru and uz, at 360
 * and 1440 px, dark and light. For each it checks, in the browser:
 *  - the alert's words are the locale's own for that class, and "This message wasn't counted" is there only when the server said
 *    `charged: false`;
 *  - Retry is there only for a class that may clear (never for our side's account or setup, never for the ceiling);
 *  - a double press on Retry sends ONE more request, as 0199's p_retry (no words);
 *  - no model id, vendor model or provider name on the page; no horizontal overflow; no page error;
 *  - at 360 the Retry key is not under the canvas's fixed phone dock (.cv-flow-dock) once scrolled into view.
 *
 * The app runs against the stand-in Supabase (tools/visual-qa/fake-supabase.mjs); every /api/brain call is answered here by
 * page.route, so nothing reaches a model, a database or a vendor and nothing is spent.
 *
 *   PORT=54471 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54471 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   NIGHTSHIFT_AI_CHAT=on npx next start -p 3471 &
 *   node --experimental-strip-types tests/e2e/brain-m1-failure-panel.e2e.mjs --base http://localhost:3471 --fake http://127.0.0.1:54471 --out <dir>
 *
 * Uses the preinstalled Chromium (/opt/pw-browsers/chromium); never installs one. Exit 1 on any failed check. Not part of vitest.
 */
import { createRequire } from "node:module";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const REPO = path.resolve(APP, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const BASE = String(arg("base", "http://localhost:3471")).replace(/\/$/, "");
const FAKE = String(arg("fake", "http://127.0.0.1:54471"));
const OUT = path.resolve(String(arg("out", "/tmp/probe_m1_shots")));
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));
const exe = (() => {
  try { return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined; } catch { return undefined; }
})();
// The dictionaries themselves (node --experimental-strip-types): the words checked are the ones the panel ships, never retyped.
const DICT = {
  en: (await import(path.join(APP, "lib/i18n/ai-chat/en.ts"))).aiChatEn,
  ru: (await import(path.join(APP, "lib/i18n/ai-chat/ru.ts"))).aiChatRu,
  uz: (await import(path.join(APP, "lib/i18n/ai-chat/uz.ts"))).aiChatUz,
};

const SLUG = "night-owl";
const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
const QUOTA = { used: 6, limit: 30, trial_left: null };
const STATES = [
  { name: "transient-free", cls: "transient", status: 502, body: { error: "model_failed", reason: "vendor_unavailable", charged: false, session: { id: S1 }, quota: QUOTA } },
  { name: "timeout-unknown-charge", cls: "timeout", status: 502, body: { error: "model_failed", reason: "timeout", charged: null, session: { id: S1 }, quota: QUOTA } },
  { name: "operator-free", cls: "operator", status: 502, body: { error: "model_failed", reason: "vendor_auth", charged: false, session: { id: S1 }, quota: QUOTA } },
  { name: "unknown-charged", cls: "unknown", status: 502, body: { error: "model_failed", reason: "vendor_error", charged: true, session: { id: S1 }, quota: { ...QUOTA, used: 7 } } },
  { name: "model-failing", cls: "model_failing", status: 503, body: { error: "chat_model_failing" } },
];
const VIEWS = [{ width: 360, height: 780 }, { width: 1440, height: 900 }];
const THEMES = ["dark", "light"];
// --locale en|ru|uz runs one language (three processes in parallel keep a full pass under the runner's limits).
const LOCALES = arg("locale", null) ? [String(arg("locale", "en"))] : ["en", "ru", "uz"];
const FORBIDDEN = /anthropic|openai|gemini|google|claude|gpt-|sonnet|opus|haiku|vendor_|model_not_found|fake_vendor/i;
const BRAIN = { plan: { used: 6, limit: 30, trial_left: null, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: true, session: null };

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
mkdirSync(OUT, { recursive: true });
const bad = [];
const lines = [];
const intersects = (a, b) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

for (const loc of LOCALES) {
  const w = DICT[loc];
  for (const v of VIEWS) {
    for (const theme of THEMES) {
      for (const s of STATES) {
        const tag = `${s.name}@${loc}/${v.width}/${theme}`;
        const phone = v.width < 700;
        const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, colorScheme: theme, reducedMotion: "reduce",
          isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1 });
        await ctx.addCookies([{ name: "chronos_locale", value: loc, url: BASE }, { ...sessionCookie(FAKE, "low"), url: BASE }]);
        await ctx.addInitScript((t) => {
          try { window.sessionStorage.clear(); window.localStorage.clear(); window.localStorage.setItem("chronos_theme", t); } catch { /* none */ }
        }, theme);
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(String(e)));
        const posts = [];
        await page.route("**/api/brain/history**", (r) => r.fulfill({ json: { sessions: [], next_before: null } }));
        await page.route(/\/api\/brain(\?|$)/, (r) => r.fulfill({ json: BRAIN }));
        await page.route("**/api/brain/turn", async (r) => {
          posts.push(JSON.parse(r.request().postData() ?? "{}"));
          // A moment, as a real failure takes: a second press lands while the first is still out.
          await new Promise((res) => setTimeout(res, 600));
          await r.fulfill({ status: s.status, json: s.body });
        });
        await page.goto(`${BASE}/${SLUG}/studio?ai=new`, { waitUntil: "load", timeout: 120_000 });
        const panel = page.getByTestId("nightshift-ai-panel");
        await panel.waitFor({ timeout: 60_000 });
        const box = page.locator("#ns-ai-input");
        await box.waitFor({ timeout: 30_000 });
        await page.waitForFunction(() => !(document.getElementById("ns-ai-input"))?.disabled, null, { timeout: 30_000 });
        await box.fill("A short film about the sea");
        await box.press("Enter");
        const alert = panel.locator('[role="alert"]').filter({ hasText: s.cls === "model_failing" ? w.failed.model_failing : w.failed[s.cls] }).first();
        let found = true;
        await alert.waitFor({ timeout: 20_000 }).catch(() => { found = false; });
        if (!found) bad.push(`${tag}: its alert never appeared`);
        const text = found ? (await alert.innerText()).replace(/\s+/g, " ").trim() : "";
        const want = s.cls === "model_failing" ? w.failed.model_failing : w.failed[s.cls];
        if (found && !text.includes(want)) bad.push(`${tag}: alert words are not the locale's own: ${JSON.stringify(text)}`);
        const free = s.body.charged === false;
        const panelText = await panel.innerText();
        if (panelText.includes(w.failed.notCharged) !== free) bad.push(`${tag}: "not charged" shown=${!free} but charged=${JSON.stringify(s.body.charged)}`);
        if (FORBIDDEN.test(panelText)) bad.push(`${tag}: a model, provider or code is on the page: ${panelText.match(FORBIDDEN)?.[0]}`);
        const retry = alert.getByRole("button", { name: w.retry, exact: true });
        const offers = (await retry.count()) > 0;
        const shouldOffer = s.cls !== "operator" && s.cls !== "model_failing";
        if (offers !== shouldOffer) bad.push(`${tag}: Retry offered=${offers}, expected ${shouldOffer}`);
        if (posts.length !== 1) bad.push(`${tag}: ${posts.length} POSTs for one press`);
        let measure = "";
        if (offers && phone) {
          const dock = page.locator(".cv-flow-dock");
          await retry.scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          if ((await dock.count()) && (await dock.first().isVisible())) {
            const a = await retry.boundingBox();
            const b = await dock.first().boundingBox();
            measure = intersects(a, b) ? "COVERED" : "clear";
            if (measure === "COVERED") bad.push(`${tag}: Retry is under the phone dock`);
          } else measure = "no-dock";
        }
        // The plan column (Pixel on M1): a first send that got no answer, whether its response made a session (model_failed carries
        // session.id) or not, stops planning and says so. At 360 the person is back on the Chat tab, where the alert is.
        let column = "";
        if (phone) {
          const tabNow = await page.getByTestId("studio-split").getAttribute("data-tab").catch(() => null);
          if (tabNow !== "chat") bad.push(`${tag}: left on the ${tabNow} tab after a failed first send`);
          await page.getByTestId("studio-tab-plan").click();
        }
        const noAnswer = page.getByTestId("plan-no-answer").first();
        if (!(await noAnswer.isVisible({ timeout: 5_000 }).catch(() => false))) {
          await noAnswer.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
        }
        const thinking = await page.getByTestId("plan-thinking").count();
        const said = await noAnswer.isVisible().catch(() => false);
        if (thinking > 0) bad.push(`${tag}: the plan column is still planning after the send failed`);
        if (!said) bad.push(`${tag}: the plan column does not say the send got no answer`);
        column = `column=${said ? "no-answer" : "?"}`;
        await page.screenshot({ path: path.join(OUT, `${s.name}-${loc}-${v.width}-${theme}-plan.png`) });
        if (phone) await page.getByTestId("studio-tab-chat").click();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) bad.push(`${tag}: ${overflow}px horizontal overflow`);
        await alert.scrollIntoViewIfNeeded().catch(() => undefined);
        const file = path.join(OUT, `${s.name}-${loc}-${v.width}-${theme}.png`);
        await page.screenshot({ path: file });
        // The double press, after the picture: one more request, a p_retry with no words.
        if (offers) {
          await retry.dblclick();
          await page.waitForTimeout(1_200);
          if (posts.length !== 2) bad.push(`${tag}: a double press on Retry sent ${posts.length - 1} requests`);
          const again = posts[1] ?? {};
          if (again.action !== "retry" || again.session !== S1 || "text" in again) bad.push(`${tag}: Retry sent ${JSON.stringify(again)}`);
        }
        if (errors.length) bad.push(`${tag}: page errors: ${errors.join(" | ")}`);
        lines.push(`${path.basename(file)}  posts=${posts.length}  retry=${offers}  overflow=${overflow}  ${column}  ${measure}`);
        await ctx.close();
      }
    }
  }
}
await browser.close();
console.log(lines.join("\n"));
if (bad.length) {
  console.error(`\nFAIL (${bad.length})\n${bad.join("\n")}`);
  process.exit(1);
}
console.log("\nok");
