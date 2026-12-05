#!/usr/bin/env node
/**
 * Browser check for the Create page's voice picker and ElevenLabs' retired Default voices (PR #924, Probe), on the real built
 * app: before 1 Jan 2027 every Default voice is offered with the short "works until 31 Dec 2026" tag and the long sentence once; from
 * 2027-01-01T00:00:00Z (the browser's clock, frozen by page.clock) none is offered, the tag and sentence are gone, and nothing is
 * offered in their place. At 360 and 1440 px, dark and light, en / ru / uz. At 360 the page must not scroll sideways and no
 * option (with its tag) may spill past the viewport.
 *
 * The voice list opens only on a click, so it is rendered by the browser with the browser's clock; the server's clock only
 * renders the closed page. The app runs against the stand-in Supabase; nothing reaches a database, ElevenLabs or GitHub.
 *
 *   PORT=54399 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   npx next start -p 3418 &
 *   node tests/e2e/voice-retirement.e2e.mjs --base http://localhost:3418 --out /tmp/voice-retirement-shots
 *
 * Uses the preinstalled Chromium; never installs one. Exit 1 on any failed check. Not part of vitest (no .test.* name).
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const REPO = path.resolve(APP, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const BASE = String(arg("base", "http://localhost:3418")).replace(/\/$/, "");
const FAKE = String(arg("fake", "http://127.0.0.1:54399"));
const OUT = arg("out", "") ? path.resolve(String(arg("out", ""))) : "";
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));

// The Default voice ids, read from the Python table the run refuses by (kept equal to lib/voiceRetirement.ts by a test).
const DEFAULT_IDS = new Set([...readFileSync(path.join(REPO, "modules/voice_retirement.py"), "utf8").matchAll(/^\s+"([A-Za-z0-9]{20})": \(/gm)].map((m) => m[1]));
const VOICES = JSON.parse(readFileSync(path.join(APP, "lib/voices.json"), "utf8"));
const LEAVING_NAMES = VOICES.filter((v) => DEFAULT_IDS.has(v.id)).map((v) => v.name);
const KEPT_NAMES = VOICES.filter((v) => !DEFAULT_IDS.has(v.id)).map((v) => v.name);

function tagOf(locale) {
  const m = readFileSync(path.join(APP, `lib/i18n/${locale}.ts`), "utf8").match(/voiceLeavingTag: "([^"]+)"/);
  if (!m) throw new Error(`no voiceLeavingTag in ${locale}`);
  return m[1];
}
const COPY = {
  // The tags carry no-break spaces (so a tag never wraps mid-way at 360 px): read from the dictionaries, never retyped.
  en: { label: "Voice", group: "Voice", tag: tagOf("en"), leaves: "stop working after 31 Dec 2026" },
  ru: { label: "Голос", group: "Голос", tag: tagOf("ru"), leaves: "после 31 декабря 2026 г. они перестанут работать" },
  uz: { label: "Ovoz", group: "Ovoz", tag: tagOf("uz"), leaves: "2026-yil 31-dekabrdan keyin" },
};
const VIEWS = [{ width: 360, height: 800 }, { width: 1440, height: 900 }];
const THEMES = ["dark", "light"];
const WHEN = [
  { name: "leaving", at: null }, // the real clock: before the cut-off
  { name: "last-second", at: "2026-12-31T23:59:59Z" },
  { name: "retired", at: "2027-01-01T00:00:00Z" },
];

async function launch() {
  try {
    return await chromium.launch();
  } catch (e) {
    // The pinned Playwright may want a different build than the one preinstalled; use that one, never install.
    const exe = (() => { try { return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined; } catch { return undefined; } })();
    if (!exe) throw e;
    console.log(`note: default launch failed (${String(e.message).split("\n")[0]}); using ${exe}`);
    return chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
  }
}

const failures = [];
const fail = (where, what) => failures.push(`${where}: ${what}`);
if (OUT) mkdirSync(OUT, { recursive: true });

const browser = await launch();
try {
  for (const locale of Object.keys(COPY)) {
    const c = COPY[locale];
    for (const v of VIEWS) {
      for (const theme of THEMES) {
        for (const when of WHEN) {
          const where = `${locale} ${v.width}px ${theme} ${when.name}`;
          const ctx = await browser.newContext({ viewport: v, colorScheme: theme, reducedMotion: "reduce", isMobile: v.width < 500, hasTouch: v.width < 500 });
          await ctx.addCookies([{ name: "chronos_locale", value: locale, url: BASE }, { ...sessionCookie(FAKE, "videos"), url: BASE }]);
          await ctx.addInitScript((t) => localStorage.setItem("chronos_theme", t), theme);
          const page = await ctx.newPage();
          const errors = [];
          page.on("pageerror", (e) => errors.push(String(e.message).split("\n")[0]));
          if (when.at) await page.clock.setFixedTime(new Date(when.at));
          await page.goto(`${BASE}/night-owl/create?desk=youtube`, { waitUntil: "load", timeout: 120_000 });
          const opener = page.locator("button.fl-choice", { has: page.locator(".fl-choice-label", { hasText: new RegExp(`^${c.label}$`) }) });
          try {
            await opener.waitFor({ timeout: 60_000 });
          } catch {
            fail(where, "the voice choice never appeared");
            if (OUT) await page.screenshot({ path: path.join(OUT, `${where.replace(/ /g, "-")}-missing.png`), fullPage: true });
            await ctx.close();
            continue;
          }
          await opener.click();
          const group = page.getByRole("radiogroup", { name: c.group, exact: true });
          await group.waitFor({ timeout: 15_000 });
          const options = await group.getByRole("radio").evaluateAll((els) =>
            els.map((el) => ({
              name: el.querySelector(".fl-option-text > span:first-child")?.textContent ?? "",
              sub: el.querySelector(".fl-option-sub")?.textContent ?? "",
              box: (() => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; })(),
            })),
          );
          const names = options.map((o) => o.name);
          const tagged = options.filter((o) => o.sub.includes(c.tag)).map((o) => o.name);
          const sentence = await page.locator(".fl-panel .fl-option-sub", { hasText: c.leaves }).count();
          if (when.name === "retired") {
            for (const n of LEAVING_NAMES) if (names.includes(n)) fail(where, `retired voice ${n} is still offered`);
            for (const n of KEPT_NAMES) if (!names.includes(n)) fail(where, `voice ${n} disappeared`);
            // Default + the kept voices + "your own": nothing put in place of the retired ones.
            if (options.length !== KEPT_NAMES.length + 2) fail(where, `expected ${KEPT_NAMES.length + 2} options, got ${options.length}: ${names.join(", ")}`);
            if (tagged.length) fail(where, `a tag is still shown on ${tagged.join(", ")}`);
            if (sentence) fail(where, "the 'leaving' sentence is still shown");
          } else {
            if (JSON.stringify([...tagged].sort()) !== JSON.stringify([...LEAVING_NAMES].sort())) fail(where, `tagged ${tagged.join(", ")}; expected ${LEAVING_NAMES.join(", ")}`);
            for (const n of KEPT_NAMES) if (tagged.includes(n)) fail(where, `${n} is tagged but is not a Default voice`);
            if (sentence !== 1) fail(where, `the 'leaving' sentence is shown ${sentence} times, not once`);
          }
          const vw = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }));
          if (vw.scroll > vw.inner + 1) fail(where, `the page scrolls sideways (${vw.scroll} > ${vw.inner})`);
          for (const o of options) if (o.box.left < -1 || o.box.right > vw.inner + 1 || o.box.width < 40) fail(where, `option ${o.name} spills or is squeezed (${JSON.stringify(o.box)})`);
          const clipped = await group.locator(".fl-option-sub").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
          if (clipped.length) fail(where, `tag text is cut off: ${clipped.join(" | ")}`);
          if (errors.length) fail(where, `page errors: ${errors.join(" | ")}`);
          if (OUT) await page.screenshot({ path: path.join(OUT, `${where.replace(/ /g, "-")}.png`), fullPage: true });
          console.log(`${failures.some((f) => f.startsWith(where)) ? "FAIL" : "ok  "} ${where}: ${options.length} options, ${tagged.length} tagged`);
          await ctx.close();
        }
      }
    }
  }
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(`\n${failures.length} failed check(s):\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("\nall voice-retirement browser checks passed");
