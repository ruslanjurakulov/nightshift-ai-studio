#!/usr/bin/env node
/**
 * Evidence for the Owner Console's Models hub (docs/design/s5-models-hub/): the list and a model's detail at 360, 768 and
 * 1440, dark and light, in English, plus Russian and Uzbek at 390, and the error, partial and flag-off states. Every figure in
 * the pictures is the stand-in Supabase's made-up `owner` rows (tools/visual-qa/fake-supabase.mjs, its models_hub block).
 *
 *   FAKE_ADMIN=1 PORT=54399 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next start -p 3417 &
 *   node tools/visual-qa/models-hub.mjs --base http://localhost:3417 --fake http://127.0.0.1:54399 [--set flags-on]
 *
 * `--set flags-on` is for a server started with NIGHTSHIFT_OWNER_RPC=on and NIGHTSHIFT_MODEL_SWITCH=on: the price editor and the
 * owner switch. JPEG, each kept under ~200 KB. Reads and screenshots only; not part of the product.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sessionCookie } from "./fake-supabase.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const APP = path.join(REPO, "command-center");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const BASE = String(arg("base", "http://localhost:3417")).replace(/\/$/, "");
const FAKE = String(arg("fake", "http://127.0.0.1:54399"));
const SET = String(arg("set", "default"));
const OUT = path.resolve(String(arg("out", path.join(REPO, "docs", "design", "s5-models-hub"))));

function loadPlaywright() {
  const roots = [APP, REPO];
  try {
    roots.push(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim());
  } catch {
    /* local roots only */
  }
  for (const root of roots) {
    try {
      return createRequire(path.join(root, "noop.js"))("playwright");
    } catch {
      /* next */
    }
  }
  throw new Error("Playwright not found.");
}
const { chromium } = loadPlaywright();
const exe = ["/opt/pw-browsers/chromium", process.env.VISUAL_QA_CHROMIUM].find((p) => {
  try {
    return p && statSync(p).isFile();
  } catch {
    return false;
  }
});
const browser = await chromium.launch({ executablePath: exe });

async function shoot({ name, width, height = width < 600 ? 800 : width < 1000 ? 1024 : 960, theme = "dark", loc = "en", model = null, hub = "", scrollTo = null }) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce", hasTouch: phone, isMobile: phone });
  await context.addCookies([
    { name: "chronos_locale", value: loc, url: BASE },
    // The fake answers the hub's reads only for a session that carries a `hub` claim ("ok" is the normal hub).
    { ...sessionCookie(FAKE, "owner", 0, { hub: hub || "ok" }), url: BASE },
  ]);
  await context.addInitScript((t) => {
    try {
      localStorage.setItem("chronos_theme", t);
    } catch {
      /* no storage */
    }
  }, theme);
  const page = await context.newPage();
  await page.goto(`${BASE}/owner/models${model ? `?model=${model}` : ""}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForTimeout(1200);
  if (scrollTo) {
    await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: "start" }), scrollTo);
    await page.waitForTimeout(300);
  }
  const file = path.join(OUT, `${name}.jpg`);
  for (const quality of [72, 60, 48, 38]) {
    await page.screenshot({ path: file, type: "jpeg", quality });
    if (statSync(file).size <= 200_000) break;
  }
  process.stdout.write(`${name}.jpg ${Math.round(statSync(file).size / 1024)} KB\n`);
  await context.close();
}

mkdirSync(OUT, { recursive: true });
const M = "qa-clip-alpha";
if (SET === "states") {
  // below
} else if (SET === "flags-on") {
  await shoot({ name: "flags-on-price-1440-dark", width: 1440, model: M, scrollTo: '[data-section="price"]' });
  await shoot({ name: "flags-on-switch-1440-dark", width: 1440, model: M, scrollTo: '[data-section="status"]' });
  await shoot({ name: "flags-on-price-390-light", width: 390, theme: "light", model: "qa-voice-one", scrollTo: '[data-section="price"]' });
} else {
  for (const theme of ["dark", "light"]) {
    await shoot({ name: `list-360-${theme}`, width: 360, theme });
    await shoot({ name: `detail-360-${theme}`, width: 360, theme, model: M });
    await shoot({ name: `detail-768-${theme}`, width: 768, theme, model: M });
    await shoot({ name: `list-1440-${theme}`, width: 1440, theme });
    await shoot({ name: `detail-1440-${theme}`, width: 1440, theme, model: M });
  }
  for (const loc of ["ru", "uz"]) {
    await shoot({ name: `list-390-${loc}`, width: 390, loc });
    await shoot({ name: `detail-390-${loc}`, width: 390, loc, model: M });
  }
  await shoot({ name: "state-error-1440-dark", width: 1440, hub: "error" });
  await shoot({ name: "state-partial-1440-dark", width: 1440, hub: "partial", model: M });
  await shoot({ name: "state-partial-failures-390-dark", width: 390, hub: "partial", model: M, scrollTo: '[data-section="failures"]' });
  await shoot({ name: "state-flag-off-price-1440-dark", width: 1440, model: M, scrollTo: '[data-section="price"]' });
  await shoot({ name: "state-flag-off-price-390-uz", width: 390, loc: "uz", model: M, scrollTo: '[data-section="price"]' });
  await shoot({ name: "detail-account-1440-light", width: 1440, theme: "light", model: "qa-voice-one", scrollTo: '[data-section="vendor"]' });
}
if (SET === "states") {
  // Shot into a folder outside the repository when asked (--out): the states this round of fixes changed.
  await shoot({ name: "failures-routing-refusal-1440-dark", width: 1440, hub: "states", model: "qa-image-gamma", scrollTo: '[data-section="failures"]' });
  await shoot({ name: "verify-truncated-probes-1440-dark", width: 1440, hub: "states", model: "qa-voice-two", scrollTo: '[data-section="verify"]' });
  await shoot({ name: "price-read-failed-1440-dark", width: 1440, hub: "pricefail", model: M, scrollTo: '[data-section="price"]' });
  await shoot({ name: "detail-360-dark", width: 360, model: M });
  await shoot({ name: "detail-360-light", width: 360, theme: "light", model: M });
}
await browser.close();
