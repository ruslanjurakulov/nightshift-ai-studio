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
import { readFileSync } from "node:fs";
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

describe("nothing lime, blue or violet behind the login", () => {
  // The files the skin's remap does not reach: they set their own names on their own elements.
  const APP_ONLY = [
    "components/studio-canvas/studio-canvas.css",
    "components/studio-timeline/studio-timeline.css",
    "components/owner-console/owner-dashboard.css",
    "components/owner-console/owner-console.css",
    "app/(app)/[channel]/owner-analytics/owner-analytics.css",
    "components/owner-analytics/Charts.tsx",
    "components/customer/customer.css",
    "components/studio/studio-explore.css",
    "components/chat/chat-shell.css",
    "components/brain/nightshift-ai-panel.css",
    "components/brain/brain-dashboard.css",
  ];
  it.each(APP_ONLY)("%s", (f) => {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src.match(LIME)?.[0]).toBeUndefined();
    expect(src.match(BLUE)?.[0]).toBeUndefined();
    expect(src.match(VIOLET)?.[0]).toBeUndefined();
  });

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
