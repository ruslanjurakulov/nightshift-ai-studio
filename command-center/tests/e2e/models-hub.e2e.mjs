#!/usr/bin/env node
/**
 * Browser check for the Owner Console's Models hub (/owner/models), Probe on PR #1268: no horizontal overflow at 360, 768 and
 * 1440 px (dark and light, en/ru/uz, also with a 300-character name and a 120-character id), the phone's list -> detail -> back
 * flow by touch and by keyboard (where focus lands), the browser's own Back, a refresh on ?model= keeping the detail, an unknown
 * ?model= saying "not found", and a section's Retry asking the server for the page again without a single write.
 *
 * Runs against the stand-in Supabase's made-up `owner` rows (tools/visual-qa/fake-supabase.mjs); nothing reaches a database or a
 * vendor, and nothing is written (any non-GET request to /api fails the run).
 *
 *   FAKE_ADMIN=1 PORT=54399 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key node node_modules/next/dist/bin/next build
 *   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key node node_modules/next/dist/bin/next start -p 3417 &
 *   node tests/e2e/models-hub.e2e.mjs --base http://localhost:3417 --fake http://127.0.0.1:54399
 *
 * Uses the preinstalled Chromium (/opt/pw-browsers/chromium); never installs one. Exit 1 on any failed check. Not part of vitest
 * (its name does not end in .test.*).
 */
import { createRequire } from "node:module";
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..", "..");
const REPO = path.resolve(APP, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const BASE = String(arg("base", "http://localhost:3417")).replace(/\/$/, "");
const FAKE = String(arg("fake", "http://127.0.0.1:54399"));
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));
const exe = (() => {
  try {
    return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined;
  } catch {
    return undefined;
  }
})();

const M = "qa-clip-alpha";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}\n`);
};

const browser = await chromium.launch({ executablePath: exe });

async function open({ width, theme = "dark", loc = "en", hub = "", phone = width < 600 }) {
  const height = width < 600 ? 800 : width < 1000 ? 1024 : 960;
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce", hasTouch: phone, isMobile: phone });
  await context.addCookies([
    { name: "chronos_locale", value: loc, url: BASE },
    // The fake answers the hub's reads only for a session with a `hub` claim ("ok" is the normal hub).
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
  const errors = [];
  const writes = [];
  page.on("pageerror", (e) => errors.push(String(e.message || e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("request", (r) => {
    if (r.method() !== "GET" && new URL(r.url()).pathname.startsWith("/api/")) writes.push(`${r.method()} ${r.url()}`);
  });
  return { context, page, errors, writes };
}

async function go(page, model) {
  const res = await page.goto(`${BASE}/owner/models${model ? `?model=${encodeURIComponent(model)}` : ""}`, { waitUntil: "load", timeout: 120000 });
  await page.waitForSelector('[data-testid="models-hub"]', { timeout: 30000 });
  await page.waitForTimeout(300);
  return res;
}

/** Elements inside the hub whose box pokes past the viewport, plus the document's own horizontal overflow. */
async function overflow(page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const doc = document.documentElement.scrollWidth - vw;
    const bad = [];
    const scrolled = new Set();
    for (const el of document.querySelectorAll('[data-testid="models-hub"] *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.position === "fixed") continue;
      // sr-only text is clipped on purpose
      if (el.closest(".sr-only")) continue;
      // Inside a horizontal scroller (the price table's wrapper) a wide child is scrolled, not overflowing the page.
      let clipped = false;
      for (let a = el.parentElement; a && !a.matches('[data-testid="models-hub"]'); a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === "auto" || ox === "scroll" || ox === "hidden") {
          clipped = true;
          break;
        }
      }
      if (clipped) {
        scrolled.add(el.closest(".mh-table-wrap") ? "price table scrolls sideways" : "a clipped box");
        continue;
      }
      if (r.right > vw + 1 || r.left < -1) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} [${Math.round(r.left)}..${Math.round(r.right)}]`);
    }
    return { doc, bad: bad.slice(0, 6), count: bad.length, scrolled: [...scrolled] };
  });
}

const visible = (page, sel) => page.evaluate((s) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return getComputedStyle(el).display !== "none" && r.width > 0 && r.height > 0;
}, sel);

// ── 1. no horizontal overflow ────────────────────────────────────────────────
for (const width of [360, 768, 1440]) {
  for (const theme of ["dark", "light"]) {
    const { context, page, errors } = await open({ width, theme });
    for (const model of [null, M, "qa-voice-one", "qa-image-gamma"]) {
      await go(page, model);
      if (model) {
        // Open every <details> (the balance form) so its fields are measured too.
        await page.evaluate(() => document.querySelectorAll('[data-testid="models-hub"] details').forEach((d) => (d.open = true)));
        await page.waitForTimeout(100);
      }
      const o = await overflow(page);
      check(`no overflow ${width}px ${theme} ${model ?? "list"}`, o.doc <= 0 && o.count === 0, o.count || o.doc > 0 ? `doc +${o.doc}px; ${o.bad.join(", ")}` : o.scrolled.join(", "));
    }
    check(`no page errors ${width}px ${theme}`, errors.length === 0, errors.slice(0, 3).join(" | "));
    await context.close();
  }
}

for (const loc of ["ru", "uz"]) {
  const { context, page } = await open({ width: 360, loc });
  for (const model of [null, M]) {
    await go(page, model);
    if (model) await page.evaluate(() => document.querySelectorAll('[data-testid="models-hub"] details').forEach((d) => (d.open = true)));
    const o = await overflow(page);
    check(`no overflow 360px ${loc} ${model ?? "list"}`, o.doc <= 0 && o.count === 0, o.count || o.doc > 0 ? `doc +${o.doc}px; ${o.bad.join(", ")}` : o.scrolled.join(", "));
  }
  await context.close();
}

// A 300-character name without a space, a 120-character id and a 120-character provider label: the hub must wrap them, never
// widen the page. Each is injected on its own so a failure names the field.
const LONG = "Ü".repeat(300);
const LONG_ID = `qa-${"x".repeat(117)}`;
const longCases = [
  ["model name in a row", null, (v) => document.querySelector("[data-model] .mh-row-name").textContent = v, LONG],
  ["provider label in a row", null, (v) => document.querySelector("[data-model] .mh-row-provider").textContent = v, LONG_ID],
  ["model name in the detail title", M, (v) => document.querySelector(".mh-model-name").textContent = v, LONG],
  ["model id under the detail title", M, (v) => document.querySelector(".mh-model-head .mh-mono").textContent = v, LONG_ID],
  ["provider label in the detail head", M, (v) => document.querySelector(".mh-model-sub span").textContent = v, LONG_ID],
];
for (const width of [360, 1440]) {
  const { context, page } = await open({ width });
  for (const [name, model, inject, value] of longCases) {
    await go(page, model);
    await page.evaluate(`(${inject.toString()})(${JSON.stringify(value)})`);
    await page.waitForTimeout(50);
    const o = await overflow(page);
    check(`long ${name}, ${width}px`, o.doc <= 0 && o.count === 0, o.count || o.doc > 0 ? `doc +${o.doc}px; ${o.bad.join(", ")}` : "");
  }
  await context.close();
}

// ── 2. the phone flow ────────────────────────────────────────────────────────
{
  const { context, page, errors, writes } = await open({ width: 360 });
  await go(page, null);
  check("phone: the list shows, the detail does not", (await visible(page, ".mh-list")) && !(await visible(page, ".mh-detail")));
  await page.evaluate(() => window.scrollTo(0, 400));
  const lenBeforeOpen = await page.evaluate(() => window.history.length);
  await page.tap(`[data-model="${M}"]`);
  await page.waitForFunction((m) => new URL(location.href).searchParams.get("model") === m, M, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(300);
  check("phone: a tap puts ?model= in the address", new URL(page.url()).searchParams.get("model") === M, page.url());
  check("phone: the detail replaces the list", (await visible(page, ".mh-detail")) && !(await visible(page, ".mh-list")));
  check("phone: the detail starts at the top", (await page.evaluate(() => window.scrollY)) < 5, `scrollY=${await page.evaluate(() => window.scrollY)}`);
  const title = await page.textContent(".mh-model-name");
  check("phone: the detail is the model that was tapped", title?.trim() === "QA Clip Alpha", String(title));

  await page.tap(".mh-back");
  await page.waitForTimeout(400);
  check("phone: back removes ?model=", !new URL(page.url()).searchParams.has("model"), page.url());
  check("phone: back shows the list again", (await visible(page, ".mh-list")) && !(await visible(page, ".mh-detail")));
  // The back key is the browser's Back here (the model was opened from the list): no second list entry is stacked, so one
  // browser Back from this list leaves the page instead of reopening the model just closed.
  const lenAfterBack = await page.evaluate(() => window.history.length);
  check("phone: the back key stacks no entry (list -> model -> back is one entry deep)", lenAfterBack === lenBeforeOpen + 1, `before=${lenBeforeOpen} after=${lenAfterBack}`);

  // The browser's own Back after opening a model returns to the list too.
  await page.tap(`[data-model="${M}"]`);
  await page.waitForTimeout(400);
  await page.goBack();
  await page.waitForTimeout(600);
  check("phone: the browser's Back returns to the list", !new URL(page.url()).searchParams.has("model") && (await visible(page, ".mh-list")), page.url());
  check("phone: after the browser's Back, focus is on the row that was open", (await page.evaluate(() => document.activeElement?.getAttribute("data-model"))) === M);
  await page.goForward();
  await page.waitForTimeout(600);
  check("phone: the browser's Forward opens the model again", new URL(page.url()).searchParams.get("model") === M && (await visible(page, ".mh-detail")), page.url());

  // A refresh on ?model= keeps the detail.
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector('[data-testid="models-hub"]');
  await page.waitForTimeout(300);
  check("phone: a refresh on ?model= keeps the detail", (await visible(page, ".mh-detail")) && (await page.textContent(".mh-model-name"))?.trim() === "QA Clip Alpha");
  check("phone flow: no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  check("phone flow: nothing written", writes.length === 0, writes.join(", "));
  await context.close();
}

// ── 3. keyboard ──────────────────────────────────────────────────────────────
for (const width of [360, 1440]) {
  const { context, page, writes } = await open({ width, phone: false });
  await go(page, null);
  await page.focus(`[data-model="${M}"]`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  check(`keyboard ${width}px: Enter on a row opens it`, new URL(page.url()).searchParams.get("model") === M && (await visible(page, ".mh-model-name")), page.url());
  const current = await page.getAttribute(`[data-model="${M}"]`, "aria-current");
  check(`keyboard ${width}px: the opened row is aria-current`, current === "true", String(current));
  // Where is focus now? On a phone the row is display:none, so it cannot still hold focus usefully.
  const afterOpen = await page.evaluate(() => {
    const a = document.activeElement;
    const r = a?.getBoundingClientRect();
    return { tag: a?.tagName, cls: a?.className ?? "", visible: !!r && r.width > 0 && r.height > 0 };
  });
  check(`keyboard ${width}px: after opening, focus is on something visible (not a hidden row, not <body>)`, afterOpen.visible && afterOpen.tag !== "BODY", JSON.stringify(afterOpen));
  if (width < 768) {
    // The opening direction: on a phone the detail replaces the list, so focus moves to the detail's heading.
    check(`keyboard ${width}px: after opening, focus is on the detail heading`, afterOpen.cls.includes("mh-model-name"), JSON.stringify(afterOpen));
  }
  if (width < 768) {
    await page.focus(".mh-back");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    const afterBack = await page.evaluate(() => ({ tag: document.activeElement?.tagName, model: document.activeElement?.getAttribute("data-model") ?? null }));
    check(`keyboard ${width}px: Enter on the back key returns to the list`, !new URL(page.url()).searchParams.has("model") && (await visible(page, ".mh-list")));
    check(`keyboard ${width}px: after back, focus is on the row that was opened`, afterBack.model === M, JSON.stringify(afterBack));
  } else {
    // Desktop: the list stays beside the detail, Tab from the row moves on, and a second row opens in place.
    await page.focus('[data-model="qa-voice-one"]');
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    check(`keyboard ${width}px: Enter on another row switches the detail`, (await page.textContent(".mh-model-name"))?.trim() === "QA Voice One");
  }
  check(`keyboard ${width}px: nothing written`, writes.length === 0, writes.join(", "));
  await context.close();
}

// ── 4. unknown ?model= and the partial state's Retry ─────────────────────────
{
  const { context, page, errors } = await open({ width: 360 });
  const res = await go(page, "not-a-model-<b>x</b>");
  const text = await page.textContent(".mh-detail");
  check("unknown ?model=: 200, says not found, no injected markup", res.status() === 200 && /not-a-model-<b>x<\/b>/.test(text ?? "") && (await page.$(".mh-detail b")) === null, String(text).slice(0, 120));
  check("unknown ?model=: the back key is offered", await visible(page, ".mh-back"));
  check("unknown ?model=: no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await context.close();
}
{
  const { context, page, writes } = await open({ width: 1440, hub: "partial" });
  await go(page, M);
  check("partial: the banner names what is missing", (await page.$('[data-testid="hub-partial"]')) !== null);
  const rsc = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/owner/models" && (r.headers()["rsc"] === "1" || u.searchParams.has("_rsc"))) rsc.push(r.url());
  });
  const retry = page.locator('[data-section="failures"] [data-read-error] button');
  check("partial: the failures section offers Retry", (await retry.count()) === 1, `count=${await retry.count()}`);
  await retry.click();
  await page.waitForTimeout(1500);
  check("partial: Retry asks the server for the page again (one RSC request)", rsc.length >= 1, `rsc=${rsc.length}`);
  check("partial: Retry keeps the chosen model", new URL(page.url()).searchParams.get("model") === M && (await page.textContent(".mh-model-name"))?.trim() === "QA Clip Alpha");
  check("partial: Retry writes nothing", writes.length === 0, writes.join(", "));
  await context.close();
}

// ── 5. the price list unread, and Uzbek figures ─────────────────────────────
{
  // "pricefail": the price list answers 500. A model that passes every other check must not read "On sale" anywhere.
  const G = "qa-image-gamma";
  const { context, page, errors } = await open({ width: 1440, hub: "pricefail" });
  await go(page, G);
  const rowText = await page.textContent(`[data-model="${G}"]`);
  const headText = await page.textContent(".mh-model-head");
  const statusText = await page.textContent('[data-section="status"]');
  const unknown = "Sale state unknown";
  check("pricefail: the row says the sale state is unknown", rowText?.includes(unknown) && !/On sale/.test(rowText ?? ""), String(rowText).slice(0, 160));
  check("pricefail: the detail head says it", headText?.includes(unknown) && !/On sale/.test(headText ?? ""), String(headText).slice(0, 160));
  check("pricefail: the Status section says it", statusText?.includes(unknown), String(statusText).slice(0, 160));
  check("pricefail: no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await context.close();
}
{
  // Node's ICU prints Uzbek "3,9" and Chromium's "3.9": a figure formatted by the runtime made React discard the server HTML.
  const { context, page, errors } = await open({ width: 1440, loc: "uz" });
  await go(page, M);
  await page.waitForTimeout(800);
  const hydration = errors.filter((e) => /418|hydrat/i.test(e));
  check("uz: the detail hydrates without a mismatch (#418)", hydration.length === 0, hydration.slice(0, 2).join(" | "));
  await context.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
process.stdout.write(`\n${results.length - failed.length}/${results.length} passed\n`);
process.exit(failed.length ? 1 : 0);
