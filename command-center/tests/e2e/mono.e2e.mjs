#!/usr/bin/env node
/**
 * Browser check for mono behind the login (S5, Probe): what a person sees, read from computed styles, not from CSS text.
 *
 * Signed in (home, Studio, Library, Usage, Credits, Brain, the Owner Console, owner analytics, Agent Builder, a film), at 360 and 1440, dark
 * and light:
 * - the page ground is #000 (dark) / #f2f2f7 (light) and <html> carries ds-skin;
 * - no element paints a saturated colour (HSL s > 25 %, 15 % < L < 90 %) in its colour, background, border, box-shadow or
 *   gradient, except a status hue (red, amber, green: --ds-danger/-warning/-success). Pictures (img, video, canvas, svg art
 *   that is not a chart or a glyph) are a person's content and are skipped. Blue, lime, violet, teal, pink are always flagged;
 * - an enabled primary key is white with black words (dark) / black with white words (light);
 * - the current nav item has aria-current="page" and the filled glyph, the others the regular one; every nav link has a name;
 * - the focus ring is visible (outline >= 2px) and is not what marks the current item (that one has no outline at rest);
 * - chart lines/segments stand >= 3:1 on the card they are drawn on;
 * - no horizontal overflow, no page errors, no console errors.
 * Studio chat (?ai=new, /api/brain answered here): the send key is not a tab stop while the box is empty, and Enter sends once.
 * Reduced motion: no running, visible animation on the Studio start.
 * Public (/, /pricing, /login, /welcome): no ds-skin, and the computed colours of the page's key elements equal main's
 * (a main build at --main, e.g. http://localhost:3419) and the --ds-* / --color-* custom properties equal main's
 * tokens.css / globals.css theme blocks.
 *
 *   FAKE_ADMIN=1 PORT=54399 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   NIGHTSHIFT_AI_CHAT=on npx next start -p 3417 &
 *   node tests/e2e/mono.e2e.mjs --base http://localhost:3417 [--fake http://127.0.0.1:54399] [--main http://localhost:3419]
 *
 * Uses the preinstalled Chromium (/opt/pw-browsers/chromium); never installs one. Exit 1 on any failed check. Not part of
 * vitest (its name does not end in .test.*). Nothing is written: every /api/brain call is answered by page.route, and the fake
 * refuses writes.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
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
const MAIN = arg("main", "") ? String(arg("main", "")).replace(/\/$/, "") : "";
const ONLY = arg("only", "");
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));
const exe = (() => {
  try { return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined; } catch { return undefined; }
})();

const SLUG = "night-owl";
const FILM = "0f000000-0000-4000-8000-00000000000f";
const SIGNED_IN = [
  ["home", `/${SLUG}/home`, "videos"],
  ["studio", `/${SLUG}/studio`, "canvas"],
  ["library", `/${SLUG}/library`, "videos"],
  ["usage", `/${SLUG}/usage`, "sub62"],
  ["credits", `/${SLUG}/credits`, "sub62"],
  ["brain", `/${SLUG}/brain`, "videos"],
  ["owner", "/owner", "owner"],
  ["owner-analytics", `/${SLUG}/owner-analytics`, "owner"],
  ["agent-builder", "/agent-builder", "owner"],
  ["film", `/${SLUG}/create/projects/${FILM}`, "videos"],
].filter(([n]) => !ONLY || ONLY.split(",").includes(n));
const PUBLIC = ["/", "/pricing", "/login", "/welcome"];
const WIDTHS = [360, 1440];
const THEMES = ["dark", "light"];

const bad = [];
const notes = [];
const fail = (m) => bad.push(m);

// ── main's theme blocks, for the public pages' custom properties ─────────────────────────────────────────────────────────
function mainFile(rel) {
  return execFileSync("git", ["-C", REPO, "show", `origin/main:${rel}`], { encoding: "utf8", maxBuffer: 1 << 26 });
}
/** Declarations of every top-level rule whose selector list is exactly the theme's (outside any .ds-skin scope). */
function themeDecls(css, theme) {
  const out = {};
  const want = theme === "dark" ? ':root[data-theme="dark"]' : ':root[data-theme="light"]';
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(re)) {
    const sels = m[1].split(",").map((s) => s.trim());
    if (!sels.includes(want)) continue;
    for (const d of m[2].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[d[1]] = d[2].trim();
  }
  return out;
}
const MAIN_TOKENS = {};
for (const t of THEMES) {
  MAIN_TOKENS[t] = { ...themeDecls(mainFile("command-center/app/globals.css"), t), ...themeDecls(mainFile("command-center/app/tokens.css"), t) };
}

// ── in-page measurements ───────────────────────────────────────────────────────────────────────────────────────────────
/** Runs in the page: every visible element's saturated paint, outside pictures, as "tag.class prop=value 'text'". */
const SCAN = () => {
  const parse = (s) => {
    const out = [];
    for (const m of String(s).matchAll(/rgba?\(([^)]+)\)/g)) {
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      out.push({ r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1, raw: m[0] });
    }
    for (const m of String(s).matchAll(/color\(srgb ([^)]+)\)/g)) {
      const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number);
      out.push({ r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1, raw: m[0] });
    }
    return out;
  };
  const hsl = ({ r, g, b }) => {
    const [x, y, z] = [r / 255, g / 255, b / 255];
    const max = Math.max(x, y, z), min = Math.min(x, y, z), l = (max + min) / 2, d = max - min;
    if (d === 0) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = max === x ? ((y - z) / d) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
    h = (h * 60 + 360) % 360;
    return { h, s, l };
  };
  // Status hues only: red (danger), amber/yellow (warning), green (success). Lime (~75°), teal, blue, violet, pink are not.
  const status = (h) => h <= 12 || h >= 350 || (h >= 38 && h <= 58) || (h >= 125 && h <= 160);
  const out = [];
  const statusHits = [];
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("img, video, canvas, picture, iframe")) continue;
    // svg art (a thumbnail drawn as svg, a logo) is content; charts (.oa-plot, .oc-*) and glyphs are ours and stay in.
    const svg = el.closest("svg");
    if (svg && !svg.closest(".oa, .oc-root, .oa-plot, nav, .nav-glyph, [class*='chart']") && !svg.classList.contains("nav-glyph")) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
    const ownText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    const props = [];
    if (ownText) props.push(["color", cs.color]);
    props.push(["backgroundColor", cs.backgroundColor], ["backgroundImage", cs.backgroundImage], ["boxShadow", cs.boxShadow]);
    for (const side of ["Top", "Right", "Bottom", "Left"]) if (parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Style`] !== "none") props.push([`border${side}Color`, cs[`border${side}Color`]]);
    if (svg) props.push(["fill", cs.fill], ["stroke", cs.stroke]);
    for (const [p, v] of props) {
      if (!v || v === "none") continue;
      for (const c of parse(v)) {
        if (c.a < 0.12) continue;
        const { h, s, l } = hsl(c);
        if (s > 0.25 && l > 0.15 && l < 0.9) {
          const tag = `${el.tagName.toLowerCase()}.${String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className).split(/\s+/).slice(0, 2).join(".")} ${p}=${c.raw} "${(el.textContent || "").trim().slice(0, 24)}"`;
          (status(h) ? statusHits : out).push(tag);
          break;
        }
      }
    }
  }
  return { flagged: [...new Set(out)], status: [...new Set(statusHits)] };
};

const lumOf = (c) => {
  const [r, g, b] = [c.r, c.g, c.b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lumOf(a), lumOf(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

/** In the page: each chart mark's stroke/fill against the first opaque background behind it. */
const CHARTS = () => {
  const parse = (s) => {
    let m = /rgba?\(([^)]+)\)/.exec(String(s));
    if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; }
    m = /color\(srgb ([^)]+)\)/.exec(String(s));
    if (m) { const p = m[1].split(/[\s/]+/).filter(Boolean).map(Number); return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }; }
    return null;
  };
  const ground = (el) => {
    for (let n = el; n; n = n.parentElement) {
      if (n instanceof SVGElement && n.tagName !== "svg") continue;
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.9) return c;
    }
    return { r: 0, g: 0, b: 0, a: 1 };
  };
  const out = [];
  for (const el of document.querySelectorAll("path[stroke^='var(--oa-series'], [style*='--oa-series'], path[stroke*='oa-series'], .oa-plot path, .oa-plot rect, .oa-plot circle, .oa-chart svg path, .oa-chart svg rect, .oa-chart svg circle")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const cs = getComputedStyle(el);
    // A legend swatch is an HTML box painted by its background; a line or a bar is an svg shape painted by stroke or fill.
    const paint = !(el instanceof SVGElement) ? cs.backgroundColor : cs.stroke !== "none" && parseFloat(cs.strokeWidth) >= 1.5 ? cs.stroke : cs.fill;
    const c = parse(paint);
    if (!c || c.a < 0.9) continue; // gridlines, areas and hit targets are translucent on purpose
    // Axis rules and gridlines are decoration, not series: skip anything inside a group named for them.
    if (el.closest("[class*='grid'], [class*='axis'], [class*='rule']")) continue;
    out.push({ what: `${el.tagName}.${el.getAttribute("class") || ""}`, c, g: ground(el) });
  }
  return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });

async function open({ width, theme, state, locale = "en", reduce = true }) {
  const phone = width < 700;
  const ctx = await browser.newContext({ viewport: { width, height: phone ? 800 : 900 }, colorScheme: theme, reducedMotion: reduce ? "reduce" : "no-preference", isMobile: phone, hasTouch: phone });
  const cookies = [{ name: "chronos_locale", value: locale, url: BASE }];
  if (state) cookies.push({ ...sessionCookie(FAKE, state), url: BASE });
  await ctx.addCookies(cookies);
  await ctx.addInitScript((t) => { try { window.localStorage.setItem("chronos_theme", t); } catch { /* none */ } }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  // The stand-in has no realtime socket and refuses every write (403): those are the fake's, not the page's.
  const fakeOrigin = new URL(FAKE).origin;
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const at = m.location()?.url || "";
    if (/\/realtime\/v1\//.test(m.text()) || at.startsWith(fakeOrigin)) return;
    errors.push(`console: ${m.text().slice(0, 200)} @${at.slice(0, 80)}`);
  });
  return { ctx, page, errors };
}

// ── signed in ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const GROUND = { dark: "rgb(0, 0, 0)", light: "rgb(242, 242, 247)" };
for (const [name, url, state] of SIGNED_IN) {
  for (const theme of THEMES) {
    for (const width of WIDTHS) {
      const tag = `${name}@${width}/${theme}`;
      const { ctx, page, errors } = await open({ width, theme, state });
      const res = await page.goto(BASE + url, { waitUntil: "networkidle", timeout: 120_000 }).catch((e) => ({ status: () => `goto ${e}` }));
      await page.evaluate(() => document.fonts.ready).catch(() => undefined);
      await page.waitForTimeout(300);
      const status = res?.status?.();
      if (status !== 200) fail(`${tag}: HTTP ${status} at ${page.url()}`);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const shell = document.querySelector(".app-shell") || document.body;
        // The ground a person sees: the first opaque background from the shell's main area outwards.
        const main = document.querySelector("main") || shell;
        let ground = "";
        for (let n = main; n; n = n.parentElement) {
          const bg = getComputedStyle(n).backgroundColor;
          if (bg && bg !== "rgba(0, 0, 0, 0)" && !/, 0\)$/.test(bg)) { ground = bg; break; }
        }
        return {
          skin: de.classList.contains("ds-skin"), theme: de.getAttribute("data-theme"),
          body: getComputedStyle(document.body).backgroundColor, ground,
          overflow: de.scrollWidth - window.innerWidth, path: location.pathname,
        };
      });
      if (!m.skin) fail(`${tag}: <html> has no ds-skin (at ${m.path})`);
      if (m.theme !== theme) fail(`${tag}: data-theme=${m.theme}`);
      if (m.body !== GROUND[theme]) fail(`${tag}: body ground ${m.body}, want ${GROUND[theme]}`);
      if (m.ground && m.ground !== GROUND[theme]) notes.push(`${tag}: main's own ground ${m.ground} (body ${m.body})`);
      if (m.overflow > 0) fail(`${tag}: ${m.overflow}px horizontal overflow`);

      const scan = await page.evaluate(SCAN);
      if (scan.flagged.length) fail(`${tag}: saturated non-status paint: ${scan.flagged.slice(0, 8).join(" | ")}${scan.flagged.length > 8 ? ` (+${scan.flagged.length - 8})` : ""}`);
      if (scan.status.length) notes.push(`${tag}: status hues (allowed): ${scan.status.length}`);

      // The primary key, where an enabled one is on screen.
      const primary = await page.evaluate(() => {
        for (const el of document.querySelectorAll(".btn-primary, .studio-cta, .ns-price-button, .ds-btn[data-variant='primary'], .btn-sky.is-solid")) {
          const r = el.getBoundingClientRect();
          if (!r.width || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
          const cs = getComputedStyle(el);
          if (cs.visibility === "hidden") continue;
          // The key's fill may be its background-image (app-glass.css paints keys as a solid gradient layer over a clear colour).
          let bg = cs.backgroundColor;
          if (/^rgba\(.*, 0\)$/.test(bg) || bg === "transparent") {
            const solid = [...cs.backgroundImage.matchAll(/rgba?\([^)]+\)/g)].map((m) => m[0]).filter((c) => !/^rgba\(.*, 0(\.[0-8]\d*)?\)$/.test(c));
            if (solid.length) bg = solid[solid.length - 1];
          }
          return { cls: String(el.className).slice(0, 40), bg, fg: cs.color };
        }
        return null;
      });
      if (primary) {
        const want = theme === "dark" ? ["rgb(255, 255, 255)", "rgb(0, 0, 0)"] : ["rgb(0, 0, 0)", "rgb(255, 255, 255)"];
        if (primary.bg !== want[0] || primary.fg !== want[1]) fail(`${tag}: primary key .${primary.cls} bg=${primary.bg} fg=${primary.fg}, want ${want.join(" / ")}`);
      }

      // Navigation: the current item filled and aria-current, every link named.
      const nav = await page.evaluate(() => {
        const out = { current: [], unnamed: [], regularCurrent: [], filledOther: [] };
        for (const a of document.querySelectorAll("nav a, aside a, .ns-tabbar a")) {
          const r = a.getBoundingClientRect();
          if (!r.width || getComputedStyle(a).visibility === "hidden") continue;
          const labelled = a.getAttribute("aria-labelledby");
          const name = (a.getAttribute("aria-label") || (labelled && document.getElementById(labelled)?.textContent) || a.textContent || a.title || "").trim();
          if (!name) out.unnamed.push(a.getAttribute("href"));
          const g = a.querySelector("svg.nav-glyph[data-variant]");
          const cur = a.getAttribute("aria-current");
          if (cur && cur !== "false") {
            out.current.push(a.getAttribute("href"));
            if (g && g.dataset.variant !== "filled") out.regularCurrent.push(a.getAttribute("href"));
          } else if (g && g.dataset.variant === "filled") out.filledOther.push(a.getAttribute("href"));
        }
        return out;
      });
      if (nav.unnamed.length) fail(`${tag}: nav links with no accessible name: ${nav.unnamed.join(", ")}`);
      if (nav.regularCurrent.length) fail(`${tag}: current nav item drawn with the regular glyph: ${nav.regularCurrent.join(", ")}`);
      if (nav.filledOther.length) fail(`${tag}: filled glyph on a link that is not current: ${nav.filledOther.join(", ")}`);
      if (!nav.current.length && name !== "agent-builder") notes.push(`${tag}: no visible nav link with aria-current`);

      // Focus: Tab until a visible nav link has focus; its ring must show, and the current item at rest must not wear one.
      if (width === 1440 && theme === "dark" && (await page.locator("nav a").count())) {
        let ring = null;
        for (let i = 0; i < 40 && !ring; i++) {
          await page.keyboard.press("Tab");
          ring = await page.evaluate(() => {
            const a = document.activeElement;
            if (!a || !a.closest("nav") || a.tagName !== "A") return null;
            const cs = getComputedStyle(a);
            return { href: a.getAttribute("href"), current: a.getAttribute("aria-current"), style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), color: cs.outlineColor, shadow: cs.boxShadow };
          });
        }
        if (!ring) fail(`${tag}: Tab never reached a nav link`);
        else if ((ring.style === "none" || ring.width < 2) && !/rgb/.test(ring.shadow)) fail(`${tag}: focused nav link ${ring.href} shows no ring (${ring.style} ${ring.width}px)`);
        const rest = await page.evaluate(() => {
          (document.activeElement)?.blur?.();
          const a = document.querySelector("nav a[aria-current]:not([aria-current='false'])");
          if (!a) return null;
          const cs = getComputedStyle(a);
          return { style: cs.outlineStyle, width: parseFloat(cs.outlineWidth) };
        });
        if (rest && rest.style !== "none" && rest.width > 0) fail(`${tag}: the current item wears an outline at rest (${rest.style} ${rest.width}px): selection would read as focus`);
      }

      // Charts: each series mark >= 3:1 on its card.
      const marks = await page.evaluate(CHARTS);
      if (marks.length) notes.push(`${tag}: ${marks.length} chart marks measured`);
      for (const c of marks) {
        const k = contrast(c.c, c.g);
        if (k < 3) fail(`${tag}: chart mark ${c.what} rgb(${c.c.r.toFixed(0)},${c.c.g.toFixed(0)},${c.c.b.toFixed(0)}) is ${k.toFixed(2)}:1 on rgb(${c.g.r},${c.g.g},${c.g.b})`);
      }

      if (errors.length) fail(`${tag}: ${errors.slice(0, 4).join(" | ")}`);
      notes.push(`${tag}: ok-scan skin=${m.skin} body=${m.body} primary=${primary ? `${primary.bg}/${primary.fg}` : "none"} current=${nav.current.length}`);
      await ctx.close();
    }
  }
}

// ── the Studio chat's send key, and reduced motion on the Studio start ──────────────────────────────────────────────────────
if (!ONLY || ONLY.split(",").includes("chat")) {
  for (const width of WIDTHS) {
    const tag = `studio-chat@${width}`;
    const { ctx, page, errors } = await open({ width, theme: "dark", state: "canvas" });
    let posted = 0;
    await page.route("**/api/brain/history**", (r) => r.fulfill({ json: { sessions: [], next_before: null } }));
    await page.route(/\/api\/brain(\?|$)/, (r) => r.fulfill({ json: { plan: { used: 0, limit: 30, trial_left: null, max_input_chars: 2000 }, model: "available", canEdit: true, canRun: true, session: null } }));
    await page.route("**/api/brain/turn**", (r) => { posted += 1; /* never answered: nothing is asked of a model */ void r; });
    await page.goto(`${BASE}/${SLUG}/studio?ai=new`, { waitUntil: "networkidle", timeout: 120_000 });
    const box = page.locator("#ns-ai-input");
    if (!(await box.count())) {
      fail(`${tag}: the chat box #ns-ai-input is not on the page`);
    } else {
      await box.waitFor({ timeout: 30_000 });
      // Reduced motion: nothing visible keeps moving on the start screen.
      const moving = await page.evaluate(() => document.getAnimations().filter((a) => {
        if (a.playState !== "running") return false;
        const t = a.effect?.getComputedTiming?.();
        const el = a.effect?.target;
        const r = el?.getBoundingClientRect?.();
        if (!r || !r.width) return false;
        return t && (t.iterations === Infinity || Number(t.duration) > 1);
      }).map((a) => `${a.animationName || a.constructor.name}@${a.effect.target.tagName}.${String(a.effect.target.className).slice(0, 30)}`));
      const all = await page.evaluate(() => document.getAnimations().length);
      if (moving.length) fail(`${tag}: reduced motion, yet still animating: ${moving.join(", ")}`);
      notes.push(`${tag}: getAnimations()=${all}, running visible=${moving.length}`);

      const send = page.locator(".ns-ai-panel .chat-send, [data-testid='nightshift-ai-panel'] .chat-send").first();
      const s0 = await send.evaluate((el) => ({ disabled: el.disabled, vis: getComputedStyle(el).visibility }));
      if (!s0.disabled || s0.vis !== "hidden") fail(`${tag}: empty box, send key disabled=${s0.disabled} visibility=${s0.vis}`);
      await box.focus();
      await page.keyboard.press("Tab");
      const onSend = await page.evaluate(() => document.activeElement?.classList.contains("chat-send"));
      if (onSend) fail(`${tag}: Tab from the empty box landed on the invisible send key`);
      await box.fill("A short film about the sea");
      const s1 = await send.evaluate((el) => ({ disabled: el.disabled, vis: getComputedStyle(el).visibility, bg: getComputedStyle(el).backgroundColor, name: el.getAttribute("aria-label") }));
      if (s1.disabled || s1.vis !== "visible") fail(`${tag}: with text, send key disabled=${s1.disabled} visibility=${s1.vis}`);
      if (!s1.name) fail(`${tag}: send key has no accessible name`);
      await box.press("Enter");
      await page.waitForTimeout(800);
      if (posted !== 1) fail(`${tag}: Enter sent ${posted} requests to /api/brain/turn, want 1`);
    }
    const realErrors = errors.filter((e) => !/api\/brain\/turn/.test(e));
    if (realErrors.length) fail(`${tag}: ${realErrors.slice(0, 4).join(" | ")}`);
    await ctx.close();
  }
}

// ── the public site ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** In the page: the key elements' colours, for comparing with main. */
const KEY = () => {
  const pick = (sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { color: cs.color, bg: cs.backgroundColor, border: cs.borderTopColor, shadow: cs.boxShadow, image: cs.backgroundImage.slice(0, 160) };
  };
  return {
    skin: document.documentElement.classList.contains("ds-skin"), path: location.pathname,
    html: pick("html"), body: pick("body"), header: pick("header"), h1: pick("h1"), main: pick("main"),
    link: pick("main a, a"), button: pick("main button, button"), input: pick("input"), footer: pick("footer"),
  };
};
if (!ONLY || ONLY.split(",").includes("public")) {
  for (const url of PUBLIC) {
    for (const theme of THEMES) {
      for (const width of WIDTHS) {
        const tag = `public ${url}@${width}/${theme}`;
        // /welcome is for a person who has just signed up: it needs a session to stay on the page.
        const state = url === "/welcome" ? "new" : "";
        const { ctx, page, errors } = await open({ width, theme, state });
        await page.goto(BASE + url, { waitUntil: "networkidle", timeout: 120_000 });
        await page.waitForTimeout(300);
        const k = await page.evaluate(KEY);
        if (k.skin) fail(`${tag}: <html> has ds-skin on a public page (at ${k.path})`);
        if (k.path !== url) notes.push(`${tag}: landed on ${k.path}`);
        // Each of main's theme properties, resolved by the browser both ways (minified CSS writes #fff for #ffffff): a probe
        // painted with var(--x) here against one painted with main's literal value. A value that is not a colour is compared
        // as text; one that refers to other properties (var(...)) is resolved through this page's own, which this check covers.
        const diff = await page.evaluate((decls) => {
          const probe = document.createElement("div");
          document.body.appendChild(probe);
          const cs = getComputedStyle(document.documentElement);
          const out = [];
          for (const [n, v] of Object.entries(decls)) {
            // Paint the probe with this page's property and with main's literal, through whichever CSS property takes the value
            // (minified CSS spells #ffffff as #fff and drops a gradient's 100%): equal paint is an equal value.
            const as = ["color", "box-shadow", "background-image", "border-radius", "transition-timing-function", "width"].find((p) => CSS.supports(p, v));
            if (as) {
              probe.style.setProperty(as, `var(${n})`);
              const here = getComputedStyle(probe).getPropertyValue(as);
              probe.style.setProperty(as, v);
              const there = getComputedStyle(probe).getPropertyValue(as);
              probe.style.removeProperty(as);
              // A gradient's implicit first and last stops (0%, 100%) are dropped by the minifier: the same gradient.
              const g = (x) => x.replace(/ 0%(?=,)/g, "").replace(/ 100%(?=\))/g, "");
              if (g(here) !== g(there)) out.push(`${n}: ${here} (main ${v} = ${there})`);
            } else if (!/var\(/.test(v) && cs.getPropertyValue(n).replace(/\s+/g, "").toLowerCase() !== v.replace(/\s+/g, "").toLowerCase()) {
              out.push(`${n}: ${cs.getPropertyValue(n).trim()} (main ${v})`);
            }
          }
          probe.remove();
          return out;
        }, MAIN_TOKENS[theme]);
        if (diff.length) fail(`${tag}: ${diff.length} theme properties differ from main: ${diff.slice(0, 6).join(" | ")}`);
        if (MAIN) {
          const { ctx: c2, page: p2 } = await (async () => {
            const c = await browser.newContext({ viewport: { width, height: width < 700 ? 800 : 900 }, colorScheme: theme, reducedMotion: "reduce", isMobile: width < 700, hasTouch: width < 700 });
            await c.addCookies([{ name: "chronos_locale", value: "en", url: MAIN }, ...(state ? [{ ...sessionCookie(FAKE, state), url: MAIN }] : [])]);
            await c.addInitScript((t) => { try { window.localStorage.setItem("chronos_theme", t); } catch { /* none */ } }, theme);
            return { ctx: c, page: await c.newPage() };
          })();
          await p2.goto(MAIN + url, { waitUntil: "networkidle", timeout: 120_000 });
          await p2.waitForTimeout(300);
          const ref = await p2.evaluate(KEY);
          for (const part of ["html", "body", "header", "h1", "main", "link", "button", "input", "footer"]) {
            if (JSON.stringify(k[part]) !== JSON.stringify(ref[part])) fail(`${tag}: ${part} differs from main: ${JSON.stringify(k[part])} vs main ${JSON.stringify(ref[part])}`);
          }
          await c2.close();
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) fail(`${tag}: ${overflow}px horizontal overflow`);
        if (errors.length) fail(`${tag}: ${errors.slice(0, 4).join(" | ")}`);
        await ctx.close();
      }
    }
  }
}

await browser.close();
console.log(notes.join("\n"));
if (bad.length) {
  console.error(`\nFAIL (${bad.length})\n${bad.join("\n")}`);
  process.exit(1);
}
console.log("\nok");
