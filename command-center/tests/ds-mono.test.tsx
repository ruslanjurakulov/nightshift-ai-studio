// @vitest-environment jsdom
/**
 * Mono behind the login (owner, 4 Dec 2026): black, greys and white; a white primary key with black words; selection a grey
 * capsule; focus a white ring; no lime and no blue anywhere behind the login; the public site, /login and /welcome unchanged.
 *
 * What would break without these:
 * - a role declared for one theme only in the mono layer (a viewer who picks dark by hand gets paper's black words on #000);
 * - the layer losing its ds-skin scope and repainting /welcome, which paints with --ds-* and is public;
 * - a secondary or muted grey that drops under 4.5:1 (the reference's own values do: rgb(60 60 67 / 0.6) is 3.3:1 on paper,
 *   white-grey at 0.30 is 2.4:1 on #1c1c1e), or a field's edge under 3:1;
 * - lime, blue or violet creeping back into a file that the skin's remap does not reach (the canvas, the owner console, the
 *   timeline, owner analytics, the customer Home, the chat);
 * - a navigation glyph without a filled weight, or with a name of its own that a screen reader would read twice.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { GLYPHS, NAV_GLYPH } from "@/components/navigation/navGlyphs";
import { MenuGlyph, NavGlyph } from "@/components/navigation/NavGlyph";
import { ICONS } from "@/components/navigation/navIcons";
import { ChatShell, type ChatLabels } from "@/components/chat/ChatShell";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";

afterEach(cleanup);

const root = process.cwd();
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const tokens = read("app/tokens.css");

/** The declarations of the block that starts exactly at `start` (its selector list). */
function block(start: string): Record<string, string> {
  const at = tokens.indexOf(start);
  expect(at, start).toBeGreaterThanOrEqual(0);
  const open = tokens.indexOf("{", at + start.length - 1);
  const close = tokens.indexOf("}", open);
  const out: Record<string, string> = {};
  for (const m of tokens.slice(open + 1, close).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const LIGHT_SEL = ':root.ds-skin,\n:root.ds-skin[data-theme="light"],\n.ds-skin [data-theme-scope="light"] {';
const DARK_MEDIA_SEL = '  :root.ds-skin:not([data-theme="light"]) {';
const DARK_SEL = '.ds-skin .ns-ai-dock,\n:root.ds-skin[data-theme="dark"],\n.ds-skin [data-theme-scope="dark"] {';
const light = block(LIGHT_SEL);
const darkMedia = block(DARK_MEDIA_SEL);
const dark = block(DARK_SEL);
const baseLight = block(':root,\n:root[data-theme="light"],\n[data-theme-scope="light"] {');
const baseDark = block('  :root:not([data-theme="light"]) {');

type Rgb = [number, number, number];
/** A colour as the eye sees it on `ground`: #hex, or rgb(r g b / a) composited over the ground. */
function seen(value: string, ground: Rgb): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const m = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(value);
  if (!m) throw new Error(`not a colour this test reads: ${value}`);
  const a = m[4] === undefined ? 1 : Number(m[4]);
  return [1, 2, 3].map((i, k) => Number(m[i]) * a + ground[k] * (1 - a)) as Rgb;
}
const lum = (c: Rgb) => {
  const [r, g, b] = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const on = (theme: Record<string, string>, fg: string, groundRole: string) => {
  const ground = seen(theme[groundRole], [0, 0, 0]);
  return ratio(seen(theme[fg], ground), ground);
};

const LIME = /#c8ff2e|\b200,? 255,? 46\b|#406a00/i;
const BLUE = /#2f8bff|#1a5fd0|#57a2ff|#1f6fe5|\b47,? 139,? 255\b|\b26,? 95,? 208\b/i;
const VIOLET = /#6c3bd6|#bfa0ff|#c6a8ff|#753edd|#663bb0|#a276ff|#bd9cff/i;

describe("the mono layer's tokens", () => {
  it("declares every --ds-* role the base blocks declare, in light, prefers-dark and an explicit dark choice", () => {
    const ds = (t: Record<string, string>) => Object.keys(t).filter((k) => k.startsWith("--ds-")).sort();
    expect(ds(light)).toEqual(Object.keys(baseLight).filter((k) => k.startsWith("--ds-")).sort());
    expect(ds(darkMedia)).toEqual(ds(light));
    expect(ds(dark)).toEqual(ds(light));
    expect(dark).toEqual(darkMedia);
    for (const t of [light, darkMedia, dark]) expect(t["--mono-glyph-off"]).toBeTruthy();
  });

  it("is scoped to the skin: every selector of the layer needs <html class=\"ds-skin\">", () => {
    for (const sel of [LIGHT_SEL, DARK_MEDIA_SEL, DARK_SEL]) {
      for (const part of sel.replace("{", "").split(",")) expect(part, part).toContain("ds-skin");
    }
  });

  it("dark is the owner's: #000 ground, #1c1c1e / #2c2c2e / #3a3a3c, white words, a white primary with black words, a white ring", () => {
    expect([dark["--ds-bg"], dark["--ds-surface-1"], dark["--ds-surface-2"], dark["--ds-surface-3"]]).toEqual(["#000000", "#1c1c1e", "#2c2c2e", "#3a3a3c"]);
    expect(dark["--ds-border"]).toBe("rgb(255 255 255 / 0.1)");
    expect(dark["--ds-text"]).toBe("#ffffff");
    expect(dark["--ds-text-2"]).toBe("rgb(235 235 245 / 0.6)");
    expect([dark["--ds-accent-solid"], dark["--ds-on-accent"]]).toEqual(["#ffffff", "#000000"]);
    expect([dark["--ds-select"], dark["--ds-select-soft"], dark["--ds-focus"]]).toEqual(["#ffffff", "rgb(255 255 255 / 0.1)", "#ffffff"]);
    expect(dark["--mono-glyph-off"]).toBe("#8e8e93");
    // No glow on either theme.
    for (const t of [light, dark]) for (const k of ["--ds-glow-accent", "--ds-glow-select"]) expect(t[k], k).toBe("0 0 0 0 transparent");
  });

  it("paper is the iOS light equivalent with a black primary", () => {
    expect([light["--ds-bg"], light["--ds-surface-1"], light["--ds-surface-2"]]).toEqual(["#f2f2f7", "#ffffff", "#e5e5ea"]);
    expect(light["--ds-border"]).toBe("rgb(0 0 0 / 0.1)");
    expect(light["--ds-text"]).toBe("#000000");
    expect([light["--ds-accent-solid"], light["--ds-on-accent"], light["--ds-focus"]]).toEqual(["#000000", "#ffffff", "#000000"]);
  });

  it("carries no lime, no blue and no violet in either theme", () => {
    for (const t of [light, darkMedia, dark]) for (const [k, v] of Object.entries(t)) {
      expect(v, k).not.toMatch(LIME);
      expect(v, k).not.toMatch(BLUE);
      expect(v, k).not.toMatch(VIOLET);
    }
  });

  it.each([
    ["dark", dark],
    ["light", light],
  ])("%s: words read at >= 4.5:1, a control's edge and the ring at >= 3:1 (WCAG 1.4.3, 1.4.11)", (_n, t) => {
    const grounds = ["--ds-bg", "--ds-surface-1", "--ds-surface-2"];
    for (const fg of ["--ds-text", "--ds-text-2", "--ds-muted", "--ds-accent", "--ds-select", "--ds-success", "--ds-warning", "--ds-danger", "--ds-type-text"])
      for (const g of grounds) expect(on(t, fg, g), `${fg} on ${g}`).toBeGreaterThanOrEqual(4.5);
    // The pressed / tooltip step: only the primary and secondary words sit there.
    for (const fg of ["--ds-text", "--ds-text-2"]) expect(on(t, fg, "--ds-surface-3"), `${fg} on surface-3`).toBeGreaterThanOrEqual(4.5);
    for (const g of grounds) expect(on(t, "--ds-border-strong", g), `edge on ${g}`).toBeGreaterThanOrEqual(3);
    for (const g of grounds) expect(on(t, "--mono-glyph-off", g), `inactive glyph on ${g}`).toBeGreaterThanOrEqual(3);
    for (const g of [...grounds, "--ds-surface-3"]) expect(on(t, "--ds-focus", g), `focus on ${g}`).toBeGreaterThanOrEqual(3);
    expect(on(t, "--ds-on-accent", "--ds-accent-solid")).toBeGreaterThanOrEqual(4.5);
    expect(on(t, "--ds-on-accent", "--ds-accent-solid-hover")).toBeGreaterThanOrEqual(4.5);
    expect(on(t, "--ds-on-danger", "--ds-danger-solid")).toBeGreaterThanOrEqual(4.5);
    expect(on(t, "--ds-on-danger", "--ds-danger-solid-hover")).toBeGreaterThanOrEqual(4.5);
  });

  it("records the figures it claims: text-2 on #000 and #1c1c1e, and why the reference's text-3 is not used for words", () => {
    const fig = (fg: string, g: Rgb) => Math.round(ratio(seen(fg, g), g) * 100) / 100;
    expect(fig("rgb(235 235 245 / 0.6)", [0, 0, 0])).toBe(6.36);
    expect(fig("rgb(235 235 245 / 0.6)", [28, 28, 30])).toBe(5.95);
    expect(fig("rgb(235 235 245 / 0.6)", [44, 44, 46])).toBe(5.27);
    expect(fig("rgb(235 235 245 / 0.6)", [58, 58, 60])).toBe(4.59);
    expect(fig("rgb(235 235 245 / 0.3)", [28, 28, 30])).toBeLessThan(4.5);
    expect(fig("rgb(60 60 67 / 0.6)", [242, 242, 247])).toBeLessThan(4.5);
    expect(tokens).toContain("--ds-text-2, rgb(235 235 245 / 0.6), composited: 6.36 on #000, 5.95 on #1c1c1e, 5.27 on #2c2c2e, 4.59 on #3a3a3c.");
  });
});

describe("the public site keeps its look", () => {
  it("the base --ds-* blocks, which /welcome paints with, are still the navy/neon", () => {
    expect(baseDark["--ds-bg"]).toBe("#070a14");
    expect(baseDark["--ds-accent"]).toBe("#2f8bff");
    expect(baseDark["--ds-select"]).toBe("#c8ff2e");
  });

  it("the start box's pill language is scoped to the skin (the landing page's box is public)", () => {
    const css = read("components/prompt/start-box.css");
    const mono = css.slice(css.indexOf("Behind the login (mono")).replace(/^[^*]*\*\//, "");
    const sels = mono.split("}").map((chunk) => chunk.split("{")[0].trim()).filter(Boolean);
    expect(sels.length).toBeGreaterThan(0);
    for (const sel of sels) expect(sel, sel).toMatch(/^\.ds-skin /);
  });
});

/* ── Every stylesheet behind the login, by saturation ─────────────────────────────────────────────────────────────────────
   A list of named files was the guard before, and it missed what it did not name (films, the Agent Builder, the live timeline,
   the orange edge print). This walks the import graph instead: from every page and layout behind the login (app/(app),
   app/owner, app/agent-builder, and the root layout they all sit in) to every stylesheet they load, and from every other page
   (the public site, /login, /welcome, the /atelier prototypes) to theirs. A stylesheet only the second set reaches keeps its
   colours (the public site is unchanged by the owner's decision); every other one under app/ and components/ is scanned. */
const CODE_EXT = [".tsx", ".ts", ".mjs", ".js", ".css"];
function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(root, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (existsSync(base) && statSync(base).isFile()) return base;
  for (const e of CODE_EXT) if (existsSync(base + e)) return base + e;
  for (const e of CODE_EXT) if (existsSync(path.join(base, "index" + e))) return path.join(base, "index" + e);
  return null;
}
const ENTRY = /^(page|layout|not-found|error|global-error|loading|template)\.tsx$/;
const APP_DIRS = ["(app)", "owner", "agent-builder"];
function entries(dir: string, appSide: boolean, top = true): string[] {
  const out: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) {
      if (top && d.name === "api") continue;
      if (top && APP_DIRS.includes(d.name) !== appSide) continue;
      out.push(...entries(p, appSide, false));
    } else if (top ? (!appSide && ENTRY.test(d.name)) : ENTRY.test(d.name)) out.push(p);
  }
  return out;
}
function reach(start: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...start];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (f.endsWith(".css")) continue;
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      const r = resolveImport(f, m[1] ?? m[2] ?? m[3]);
      if (r) stack.push(r);
    }
  }
  return new Set([...seen].map((f) => path.relative(root, f)));
}
const appSide = reach([...entries(path.join(root, "app"), true), path.join(root, "app/layout.tsx")]);
const otherSide = reach(entries(path.join(root, "app"), false));
/** Stylesheets only a public page (or an /atelier prototype) loads: they keep their look. */
const PUBLIC_ONLY = new Set([...otherSide].filter((f) => f.endsWith(".css") && !appSide.has(f)));
/** The root's token files: their literals ARE the public palette, remapped under the skin (tokens.css); checked token by token below. */
const ROOT_TOKENS = ["app/globals.css", "app/tokens.css", "app/glass.css", "app/fonts.css"];
function cssUnder(dir: string): string[] {
  const out: string[] = [];
  for (const d of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) out.push(...cssUnder(p));
    else if (d.name.endsWith(".css")) out.push(p);
  }
  return out;
}
const SCANNED = ["app/(app)", "app/owner", "app/agent-builder", "components"]
  .flatMap(cssUnder)
  .filter((f) => !PUBLIC_ONLY.has(f) && !ROOT_TOKENS.includes(f))
  .sort();

type Hsl = { s: number; l: number; rgb: Rgb };
function hsl(rgb: Rgb): Hsl {
  const [r, g, b] = rgb.map((v) => v / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  return { s: d === 0 ? 0 : (d / (1 - Math.abs(2 * l - 1))) * 100, l: l * 100, rgb };
}
const LITERAL = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)[^)]*\)|hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%[^)]*\)/gi;
function literals(src: string): { text: string; c: Hsl; line: number }[] {
  const out: { text: string; c: Hsl; line: number }[] = [];
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  clean.split("\n").forEach((ln, i) => {
    for (const m of ln.matchAll(LITERAL)) {
      let c: Hsl;
      if (m[1]) {
        let h = m[1];
        if (h.length <= 4) h = [...h.slice(0, 3)].map((x) => x + x).join("");
        c = hsl([0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16)) as Rgb);
      } else if (m[2]) c = hsl([Number(m[2]), Number(m[3]), Number(m[4])]);
      else c = { s: Number(m[6]), l: Number(m[7]), rgb: [-1, -1, -1] };
      out.push({ text: m[0], c, line: i + 1 });
    }
  });
  return out;
}
const saturated = (c: Hsl) => c.s > 25 && c.l > 15 && c.l < 90;
/**
 * The allow-list of status values: the mono layer's own success, warning and danger in both themes (read from tokens.css, so
 * the list cannot drift from the tokens). A literal of one of these (any alpha) states a state, which the brief allows with
 * words; owner-analytics.css's hub is dark in both themes and spells the dark values out. Nothing else is allowed: no
 * illustration or sample-art stylesheet is reached behind the login today, so that list is empty on purpose.
 */
const STATUS_RGB = new Set(
  [light, dark].flatMap((t) => ["--ds-success", "--ds-warning", "--ds-danger", "--ds-danger-solid", "--ds-danger-solid-hover"].map((k) => seen(t[k], [0, 0, 0]).join(","))),
);

describe("nothing saturated behind the login", () => {
  it("derives the public side from the import graph, not from a list", () => {
    // Sanity: the walk found the public site's sheets and kept the app's shared ones (the root layout, the app shell) scanned.
    expect(PUBLIC_ONLY.has("components/site/site.css")).toBe(true);
    expect(PUBLIC_ONLY.has("components/landing/home/home.css")).toBe(true);
    expect(PUBLIC_ONLY.has("components/concepts/concepts.css")).toBe(true);
    for (const f of ["components/films/films.css", "components/agent-builder/agent-builder.module.css", "app/(app)/app-redesign.css", "components/studio/desk.css", "components/create/flow.css"]) {
      expect(SCANNED, f).toContain(f);
    }
    expect(SCANNED.length).toBeGreaterThan(40);
  });

  it.each(SCANNED)("%s: no colour literal with saturation > 25% and lightness 15-90%, except a status value", (f) => {
    const src = read(f);
    // A sheet the public site loads as well (the media card, the welcome room) may keep a public colour on a rule only if the
    // same sheet gives that selector its mono value under .ds-skin.
    const shared = otherSide.has(f);
    const clean = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    const rules = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      from: clean.slice(0, m.index).split("\n").length + m[1].split("\n").length - 1,
      to: clean.slice(0, m.index! + m[0].length).split("\n").length,
      parts: m[1].trim().split(",").map((x) => x.trim().replace(/\s+/g, " ")),
    }));
    const skinned = new Set(rules.flatMap((r) => r.parts).filter((x) => x.startsWith(".ds-skin ")).map((x) => x.slice(9)));
    const bad = literals(src)
      .filter(({ c }) => saturated(c) && !STATUS_RGB.has(c.rgb.join(",")))
      .filter(({ line }) => {
        if (!shared) return true;
        const rule = rules.find((r) => r.from <= line && line <= r.to);
        return !rule || !rule.parts.every((x) => skinned.has(x));
      })
      .map(({ text, line }) => `${f}:${line} ${text}`);
    expect(bad).toEqual([]);
  });

  it("no saturated root token reaches a page behind the login without a mono value under the skin", () => {
    // A token the root declares in a colour (globals.css --ns-edge-print #ffa940 was one) and a sheet behind the login reads:
    // the skin must declare it again, or the colour shows (orange tile headers in the Library).
    const skinDeclared = new Set<string>();
    const colourful = new Map<string, string>();
    for (const f of ["app/globals.css", "app/tokens.css", "app/glass.css"]) {
      const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of src.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
          if (/ds-skin/.test(m[1])) skinDeclared.add(d[1]);
          else if (literals(d[2]).some(({ c }) => saturated(c))) colourful.set(d[1], `${f}: ${d[2].trim()}`);
        }
      }
    }
    const readers = [...SCANNED, ...[...appSide].filter((f) => f.endsWith(".tsx")), "app/globals.css", "app/glass.css"];
    const leaks: string[] = [];
    for (const [name, where] of colourful) {
      if (skinDeclared.has(name)) continue;
      const by = readers.filter((f) => new RegExp(`var\\(${name}[,)]`).test(read(f).replace(/\/\*[\s\S]*?\*\//g, "")));
      if (by.length) leaks.push(`${name} (${where}) read by ${by.join(", ")}`);
    }
    expect(leaks).toEqual([]);
  });

  it("no stylesheet repaints the palette from :root.ds-skin:has(...) (a page's own palette reaching every dialog)", () => {
    const all = ["app", "components"].flatMap(cssUnder);
    expect(all.filter((f) => /:root\.ds-skin:has\(/.test(read(f)))).toEqual([]);
  });

  it("the Library's edge print is grey on the film, which is black in both themes", () => {
    const s = tokens.indexOf(":root.ds-skin.ds-skin,");
    const remap = tokens.slice(s, tokens.indexOf("\n}", s));
    expect(remap).toContain("--ns-edge-print: #aeaeb2;");
    expect(remap).toContain("--ns-film: #000000;");
    expect(ratio(seen("#aeaeb2", [0, 0, 0]), [0, 0, 0])).toBeGreaterThanOrEqual(4.5);
  });
});

/* No washes: a gradient behind the login is a grid line (hard stops) or a film's sprocket holes, never a glow or a sheen. */
describe("flat surfaces where the brief found washes", () => {
  const FLAT = [
    "components/films/films.css",
    "components/brain/brain-dashboard.css",
    "components/owner-console/owner-dashboard.css",
    "components/agent-builder/agent-builder.module.css",
  ];
  it.each(FLAT)("%s", (f) => {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
    const grads = [...src.matchAll(/[\w-]*gradient\([^;]*/g)].map((m) => m[0]);
    const notTool = grads.filter((g) => !g.startsWith("repeating-linear-gradient(") && !g.startsWith("radial-gradient(circle at 50% 50%, rgb(255 255 255"));
    expect(notTool).toEqual([]);
    expect(src).not.toMatch(/drop-shadow\(0 0 \d/);
    // A glow is a zero-offset shadow with a blur ("0 0 8px colour"); a ring is "0 0 0 1px" and stays.
    expect(src).not.toMatch(/box-shadow:[^;}]*(?<![\dx] )\b0 0 [1-9]\d*px/);
  });

  it("films: working and waiting-for-a-person lamps differ by shape (a filled dot that breathes, a ring), not by hue", () => {
    const css = read("components/films/films.css");
    expect(css).toMatch(/\.fs-lamp\[data-s="work"\] \{ background: var\(--fs-work\);[^}]*animation: fs-breathe/);
    expect(css).toMatch(/\.fs-lamp\[data-s="human"\] \{ background: transparent; box-shadow: inset 0 0 0 2px var\(--fs-amber\); \}/);
    expect(css).not.toMatch(/\.fs-holo \{[^}]*gradient/);
  });

  it("the page ground has no grid, no wash and the desk no lit edge under the skin; the Studio canvas keeps its dot grid", () => {
    const s = tokens.indexOf(":root.ds-skin.ds-skin,");
    const remap = tokens.slice(s, tokens.indexOf("\n}", s));
    for (const k of ["--ns-grid", "--grid-line", "--glass-gloss", "--glass-rim-hi", "--glass-rim-lo"]) expect(remap, k).toMatch(new RegExp(`${k}: transparent;`));
    expect(remap).toContain("--glass-blur: 0px;");
    expect(remap).toContain("--glass-edge-hi: var(--ds-border);");
    const redesign = read("app/(app)/app-redesign.css");
    expect(redesign).toContain(".ds-skin .app-shell main::before { content: none; }");
    expect(redesign).toContain(":root.ds-skin .ns-desk::before { content: none; }");
    expect(read("app/(app)/app-pages-g5.css")).toContain(".ds-skin .g5-welcome::before { background: none; }");
    expect(read("app/(app)/app-glass.css")).toMatch(/:is\(\.btn-primary[^)]*\):where\(\.ds-skin \*\) \{\n  --g-gloss: transparent;\n  --g-rim-hi: transparent;/);
    expect(read("components/studio-canvas/studio-canvas.css")).toMatch(/background-image: radial-gradient\(circle, var\(--dot\) 1\.2px, transparent 1\.6px\);/);
  });

  it("the empty Studio draws no glow and the busy board no wash", () => {
    const canvas = read("components/studio-canvas/StudioCanvas.tsx");
    expect(canvas).not.toMatch(/<AnimatedGradient/);
    const css = read("components/studio-canvas/studio-canvas.css");
    expect(css).not.toMatch(/\.cv-empty-glow|\.cv-stage::after/);
    expect(css).not.toMatch(/machine's blue|glows violet/);
  });
});

/* Charts: series and plot parts are the card's ink mixed into the card's surface, so they turn over with the theme. */
describe("chart greys on their card, in both themes", () => {
  const mixOf = (css: string, prefix: string) => [...css.matchAll(new RegExp(`${prefix}(\\d): ([^;]+);`, "g"))]
    .map(([, n, v]) => [Number(n), v.trim()] as const).sort((x, y) => x[0] - y[0])
    .map(([, v]) => (/^var\(/.test(v) ? 100 : Number(/(\d+)%/.exec(v)![1])));
  const mix = (ink: Rgb, card: Rgb, p: number) => ink.map((v, k) => (v * p) / 100 + card[k] * (1 - p / 100)) as Rgb;
  const THEMES: [string, Rgb, Rgb][] = [
    ["dark card", [255, 255, 255], [28, 28, 30]],
    ["paper card", [0, 0, 0], [255, 255, 255]],
  ];

  it("one ramp for the hub's series, the owner console's trend cards and its plot parts", async () => {
    const { SERIES_MIX } = await import("@/components/owner-analytics/Charts");
    expect(mixOf(read("app/(app)/[channel]/owner-analytics/owner-analytics.css"), "--oa-series-")).toEqual(SERIES_MIX);
    const oc = read("components/owner-console/owner-console.css");
    const at = oc.indexOf(".oc-revenue-chart {");
    expect(mixOf(oc.slice(at, oc.indexOf("}", at)), "--oa-series-")).toEqual(SERIES_MIX);
    expect(mixOf(oc, "--oc-plot-")).toEqual(SERIES_MIX);
    expect(SERIES_MIX).toHaveLength(6);
  });

  it.each(THEMES)("%s: every step >= 3:1 on the card (WCAG 1.4.11), neighbours (and the wrap) >= 1.5:1", async (_n, ink, card) => {
    const { SERIES_MIX } = await import("@/components/owner-analytics/Charts");
    const shades = SERIES_MIX.map((p) => mix(ink, card, p));
    for (const [i, c] of shades.entries()) expect(ratio(c, card), `step ${i + 1}`).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < shades.length; i++) {
      const next = shades[(i + 1) % shades.length];
      expect(ratio(shades[i], next), `steps ${i + 1}/${((i + 1) % shades.length) + 1}`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it("the fallback (a card that themes nothing) mixes the tokens too, never a fixed grey", async () => {
    const { seriesColor } = await import("@/components/owner-analytics/Charts");
    expect(seriesColor(0)).toBe("var(--oa-series-1, var(--oa-ink, var(--ds-text)))");
    expect(seriesColor(1)).toBe("var(--oa-series-2, color-mix(in srgb, var(--oa-ink, var(--ds-text)) 46%, var(--oa-surface, var(--ds-surface-1))))");
    // Code only (comments may quote the old values): no fixed colour, so nothing in a chart is white on a white card.
    const code = read("components/owner-analytics/Charts.tsx").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });
});

describe("the skin's remap", () => {
  it("the skin's remap paints no coloured glow, sheen or atmosphere", () => {
    const s = tokens.indexOf(":root.ds-skin.ds-skin,");
    const remap = tokens.slice(s, tokens.indexOf("\n}", s));
    expect(remap.match(LIME)?.[0]).toBeUndefined();
    expect(remap.match(BLUE)?.[0]).toBeUndefined();
    for (const k of ["--glow-primary", "--atmos-1", "--atmos-2", "--ns-warm", "--ns-cool", "--ns-lit-glow", "--st-lit-glow", "--glass-sheen"])
      expect(remap, k).toMatch(new RegExp(`${k}: transparent;`));
    expect(remap).toContain("--backdrop-video-display: none;");
    expect(remap).toContain("--glass-primary: var(--ds-accent-solid);");
  });

  it("the owner console has no palette of its own any more (it reached its dialogs through :root:has())", () => {
    expect(read("components/owner-console/owner-dashboard.css")).not.toMatch(/:root\.ds-skin:has\(/);
  });
});

describe("our navigation glyphs", () => {
  const navKeys = Object.keys(ICONS).sort();

  it("draw every section the navigation lists, each with a closed body (the part that fills)", () => {
    expect(Object.keys(NAV_GLYPH).sort()).toEqual(navKeys);
    for (const [key, name] of Object.entries(NAV_GLYPH)) {
      const g = GLYPHS[name];
      expect(g, key).toBeTruthy();
      expect(g.body, key).toMatch(/z\s*$/i);
    }
  });

  it("have a regular and a filled weight of one silhouette, both hidden from the reader", () => {
    for (const key of navKeys as (keyof typeof NAV_GLYPH)[]) {
      const regular = render(<NavGlyph name={key} variant="regular" />).container.querySelector("svg")!;
      const filled = render(<NavGlyph name={key} variant="filled" />).container.querySelector("svg")!;
      for (const svg of [regular, filled]) {
        expect(svg.getAttribute("aria-hidden"), key).toBe("true");
        expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
        expect(svg.querySelector("title")).toBeNull();
      }
      const body = GLYPHS[NAV_GLYPH[key]].body;
      const regularBody = [...regular.querySelectorAll("path")].find((p) => p.getAttribute("d") === body)!;
      const filledBody = [...filled.querySelectorAll("path")].find((p) => p.getAttribute("d") === body)!;
      expect(regularBody.getAttribute("fill"), key).toBe("none");
      expect(filledBody.getAttribute("fill"), key).toBe("currentColor");
      // The same outline in both, so the filled one is not a size larger.
      expect(filledBody.getAttribute("stroke-width")).toBe(regularBody.getAttribute("stroke-width"));
      expect(Number(regularBody.getAttribute("stroke-width"))).toBeGreaterThanOrEqual(1.5);
      expect(Number(regularBody.getAttribute("stroke-width"))).toBeLessThanOrEqual(1.75);
      expect(regularBody.getAttribute("stroke-linecap")).toBe("round");
      expect(regularBody.getAttribute("stroke-linejoin")).toBe("round");
      cleanup();
    }
  });

  it("give every filled copy its own mask, so a copy inside a hidden rail cannot blank the bar's", () => {
    const { container } = render(
      <>
        <NavGlyph name="library" variant="filled" />
        <NavGlyph name="library" variant="filled" />
      </>,
    );
    const ids = [...container.querySelectorAll("mask")].map((m) => m.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("the menu is two lines of unequal length", () => {
    const d = render(<MenuGlyph />).container.querySelector("path")!.getAttribute("d")!;
    const lines = [...d.matchAll(/M(\d+) (\d+)h(\d+)/g)].map((m) => Number(m[3]));
    expect(lines).toHaveLength(2);
    expect(lines[0]).not.toBe(lines[1]);
  });

  it("the rails and bars draw them, regular at rest and filled when current, and the icon-only bars keep each link's name", () => {
    const side = read("components/SideNav.tsx");
    const sidebar = read("components/shell/CustomerSidebar.tsx");
    for (const src of [side, sidebar]) {
      expect(src).toMatch(/<NavGlyph name=\{[^}]+\} variant=\{(active|on) \? "filled" : "regular"\}/);
      expect(src).not.toMatch(/strokeWidth=\{active \?/);
    }
    // Customer bar: aria-label on the link; operator bar: the name as screen-reader text.
    expect(side).toMatch(/className="ns-tab w-full min-w-0" aria-label=\{label\}/);
    expect(side).toMatch(/<span className="sr-only">\{key === "nightshiftAi" \? t\.studioCanvas\.rail\.nightshiftAi : label\[key\]\}<\/span>/);
    const css = read("components/navigation/nav-glyph.css");
    expect(css).toContain('.ds-skin .nav-glyph[data-variant="regular"] { color: var(--mono-glyph-off, #8e8e93); }');
    expect(css).toContain('.ds-skin .nav-glyph[data-variant="filled"] { color: var(--ds-text); }');
  });
});

describe("the chat's greeting and send key", () => {
  const labels: ChatLabels = {
    title: "Nightshift AI", newChat: "New chat", greeting: "Hello", greetingSub: "What shall we make today?", label: "Message", placeholder: "", send: "Send",
    sending: "Sending", you: "You", ai: "AI", copy: "Copy", copied: "Copied", copyFailed: "Copy failed", good: "Good", bad: "Bad", keys: "Enter",
    counter: "{n}/{max}", disclaimer: "Nothing starts",
  };
  const props = { turns: [], pending: false, pendingQuestion: null, maxLength: 2000, counterFrom: 1800, inputId: "m-input", onSend: async () => true, onNewChat: () => {} };

  it("greets in two lines: the hello, then the secondary line", () => {
    render(<ChatShell {...props} labels={labels} />);
    expect(document.querySelector(".chat-greeting")?.textContent).toBe("Hello");
    expect(document.querySelector(".chat-greeting-sub")?.textContent).toBe("What shall we make today?");
  });

  it("has the second line in all three languages, for the Studio chat and the owner's", () => {
    for (const d of [en, ru, uz]) {
      expect(d.aiChat.shell.greetingSub.length, "aiChat").toBeGreaterThan(0);
      expect(d.ownerConsole.assistant.greetingSub.length, "owner").toBeGreaterThan(0);
    }
  });

  it("keeps the white send key out of sight (and disabled) until there is something to send", () => {
    render(<ChatShell {...props} labels={labels} />);
    const send = document.querySelector(".chat-send") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(send.hasAttribute("data-empty")).toBe(true);
    expect(read("components/chat/chat-shell.css")).toContain(".chat-send[data-empty] { visibility: hidden; }");
  });

  it("draws no coloured glow, gradient greeting or teal dots", () => {
    const css = read("components/chat/chat-shell.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/background-clip: text/);
    expect(css).toMatch(/\.chat-glow-idle,\n\.chat-glow-think \{ background: none; \}/);
    expect(css).not.toMatch(/#5eead4|#8ab4ff|#c4b5fd/);
  });
});

describe("the smaller mono findings", () => {
  it("the app layout does not render the night footage under the skin (hidden by CSS, a phone still downloaded it)", () => {
    expect(read("app/(app)/layout.tsx")).toContain("{!skinOnFor(headerStore) && <NeuralBackdrop dim />}");
  });

  it("targets behind the login are 44px: rail rows, back/close keys, the top bars' icon keys, the canvas keys", () => {
    const redesign = read("app/(app)/app-redesign.css");
    expect(redesign).toContain(".ds-skin .side-link { min-height: 2.75rem; }");
    expect(redesign).toContain(".ds-skin :is(.sheet-close, .nav-back) { width: 2.75rem; height: 2.75rem; }");
    expect(redesign).toContain(".ds-skin :is(.cv-appbar-tools, .shell-topbar) .btn-sky.pill { min-height: 2.75rem; min-width: 2.75rem; }");
    const canvas = read("components/studio-canvas/studio-canvas.css");
    expect(canvas).toMatch(/\.cv-kbtn \{[^}]*height: 44px;/);
    expect(canvas).toContain(".cv-chip-link { flex: none; width: 44px; min-width: 44px; height: 44px; padding: 0; justify-content: center; border-radius: 50%; }");
  });

  it("the account sheet focuses its heading on open, not the whole sheet", () => {
    const src = read("components/account/AccountMenu.tsx");
    expect(src).toContain("(heading ?? panel)?.focus();");
    expect(src).toMatch(/<h2 id=\{titleId\} ref=\{headingRef\} tabIndex=\{-1\}/);
  });

  it("Uzbek names itself with the okina (U+02BB), never a straight apostrophe", async () => {
    const { LOCALES } = await import("@/lib/i18n/core");
    expect(LOCALES.find((l) => l.code === "uz")?.label).toBe("Oʻzbek");
    for (const d of [en, ru, uz]) expect(JSON.stringify(d)).not.toMatch(/O'zbek/);
  });
});

describe("the last mono findings (Pixel, final round)", () => {
  // Strip comments so a rule cannot pass by being described rather than written.
  const css = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, "");

  it("a finished V1 clip is flat film black and its duration is the on-film grey, not paper's --dim (2.8:1 on black)", () => {
    const tl = css("components/studio-timeline/studio-timeline.css");
    expect(tl).toMatch(/\.tl-clip\.is-v1 \{ background: var\(--film\); \}/);
    expect(tl).not.toMatch(/\.tl-clip\.is-v1 \{[^}]*linear-gradient/);
    expect(tl).toContain(".tl-clip.is-v1:not(.is-draft):not(.is-short) .tl-dur { color: #aeaeb2; }");
    // A trimmed clip keeps its tally colour: the grey rule names .is-short out instead of outranking it.
    expect(tl).toContain(".tl-clip.is-v1.is-short .tl-dur { color: var(--tally); font-weight: 600; }");
  });

  it("the account sheet is drawn above the top bar, its Close key is 44x44, its heading draws no ring when focused for reading", () => {
    const menu = read("components/account/AccountMenu.tsx");
    expect(menu).toContain('data-account-sheet=""');
    expect(menu).toMatch(/aria-label=\{t\.account\.close\}\s*className="btn-sky is-quiet pill inline-flex size-11 /);
    expect(menu).toMatch(/tabIndex=\{-1\} data-reading-focus=""/);
    // Both bars are sticky z-30 and the top bar comes later: the sidebar rises a step only while it holds the sheet.
    expect(read("components/shell/CustomerSidebar.tsx")).toContain("has-[[data-account-sheet]]:z-40");
    const globals = css("app/globals.css");
    expect(globals).toMatch(/\[tabindex="-1"\]:focus:not\(:focus-visible\),\s*\[data-reading-focus\]:focus \{ outline: none; \}/);
    // Keyboard rings stay on for everything else.
    expect(globals).toMatch(/:focus-visible \{\s*outline: 3px solid var\(--ns-focus\);/);
  });

  it("no studio tab label breaks inside a word (Shablonla/r at 360 in Uzbek): the row scrolls instead", () => {
    const nav = css("components/navigation/studio-workspace-nav.css");
    expect(nav).not.toMatch(/overflow-wrap:\s*anywhere|word-break/);
    expect(nav).toMatch(/\.studio-workspace-bar\[data-single-mode\] \{[^}]*overflow-x: auto;/);
    expect(nav).toMatch(/\.studio-workspace-bar\[data-single-mode\] \.studio-workspace-link \{[^}]*white-space: nowrap;/);
  });

  it("the owner's figure cards are padded on every side, outranking the app row's zeroed first column", () => {
    expect(css("components/owner-console/owner-dashboard.css")).toContain(
      ".oc-detail .g4 .g4-figures[data-cols] > *:nth-child(n) { margin-top: 0; padding: 12px; }",
    );
  });

  it("the last targets under 44 behind the login reach 44", () => {
    const oc = css("components/owner-console/owner-dashboard.css");
    expect(oc).toMatch(/\.oc-icon-control \{[^}]*inline-size: 2\.75rem;\s*block-size: 2\.75rem;/);
    expect(oc).toContain(".oc-root[data-dashboard] .oc-side .oc-link { min-height: 44px;");
    expect(oc).toContain(".oc-root[data-dashboard] .acct-switch[data-compact] .acct-switch-row { min-height: 44px; }");
    const canvas = css("components/studio-canvas/studio-canvas.css");
    expect(canvas).toMatch(/\.cv-deck \.cv-seg button \{[^}]*width: 44px;/);
    expect(canvas).toContain(".cv-deck .cv-seg button::before { content: \"\"; position: absolute; inset: -5px 0; }");
    expect(canvas).toContain(".cv-unavailable button::before { content: \"\"; position: absolute; inset: calc((100% - 44px) / 2) 0; }");
    const films = css("components/films/films.css");
    // 62 - 2 x 9 and 60 - 2 x 8: the scene blocks are 44 tall on desktop and phone.
    expect(films).toMatch(/\.fs-strip \{[^}]*height: 62px; padding: 9px 3px;/);
    expect(films).toContain(".fs-strip { height: 60px; padding: 8px 2px; }");
    expect(films).toContain(".fs-cell-edit::before { content: \"\"; position: absolute; inset: -8px; }");
    // 59 x 0.75 (the phone's least fit zoom) = 44 on the glass.
    const ab = css("components/agent-builder/agent-builder.module.css");
    expect(ab).toMatch(/@media\(max-width:540px\)\{\s*\.nudge\{display:grid;grid-template-columns:1fr 1fr\}\s*\.nudge button\{min-height:59px\}\s*\.node \.nodeRemove\{min-width:59px;min-height:59px;/);
    expect(read("components/agent-builder/AgentBuilder.tsx")).toContain("const FIT_NARROW = { ...FIT, minZoom: 0.75 };");
  });
});
