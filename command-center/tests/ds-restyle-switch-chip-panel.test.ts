// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Chip } from "@/components/ui/Chip";

/**
 * The shared switch, chip and panel (components/ui/SegmentedSwitch, Chip, Panel) drawn from the --ds-* tokens
 * (docs/design/SYSTEM.md §3–§5), with the app's one selection colour, --ds-focus / --ds-select. That colour was lime until the
 * owner's mono decision of 4 Dec 2026: behind the login it is now white on dark (black on paper), a white edge on a grey capsule,
 * and the public pages without the skin keep lime (tests/ds-mono.test.ts pins both). The wiring below is the same; the names that
 * said "lime" now say "the selection colour", because the requirement changed, not to make a test pass.
 * What would break without these:
 * - a restyled .ns-* rule that still paints an old name (--ns-amber, --color-*, a hex), so the component changes colour
 *   with the ds-skin remap instead of reading the system's tokens;
 * - the Studio composer's .studio-chip / .studio-seg, which shared those rules, quietly restyled with them (only their
 *   selection colour was meant to move);
 * - a selected key that looks like a focused one (both are the selection colour, white behind the login, so they differ by shape);
 * - a chip or segment key that shrinks below a thumb on a phone.
 *
 * tests/fixtures/studio-composer-rules.json (re-included in the root .gitignore) was generated once: every .studio-chip /
 * .studio-seg rule of the four stylesheets below, read from origin/main at 4f1e2a709 with `rules()` from this file, keyed
 * "<file> [<at-rule> ]<selector>", with ONE change applied in rules whose selector has [aria-pressed="true"]:
 * var(--ns-amber) / var(--ns-amber-ink) -> var(--ds-focus), var(--ns-select) -> var(--ds-select-soft). To regenerate: check that
 * commit's files out, run the same walk over them, apply that swap, JSON.stringify(…, null, 1).
 */

const ROOT = process.cwd();
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

type Rule = { at: string; sels: string[]; decls: string[] };

/** Every style rule with the at-rules around it, its selector list and its declarations (whitespace collapsed). */
function rules(css: string): Rule[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Rule[] = [];
  const at: string[] = [];
  let buf = "";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "{") {
      const prelude = buf.trim().replace(/\s+/g, " ");
      buf = "";
      if (prelude.startsWith("@")) {
        at.push(prelude);
        continue;
      }
      const end = src.indexOf("}", i);
      const body = src.slice(i + 1, end);
      i = end;
      const decls = body
        .split(/;(?![^(]*\))/)
        .map((d) => d.trim().replace(/\s+/g, " "))
        .filter(Boolean);
      out.push({ at: at.join(" "), sels: prelude.split(/,(?![^(]*\))/).map((s) => s.trim()), decls });
    } else if (c === "}") {
      at.pop();
      buf = "";
    } else if (c === ";" && buf.trim().startsWith("@")) {
      buf = "";
    } else buf += c;
  }
  return out;
}

const GLOBALS = read("app/globals.css");
const REDESIGN = read("app/(app)/app-redesign.css");
const GLASS = read("app/(app)/app-glass.css");
const SHARED = /^\.(ns-seg|ns-chip|ns-chip-row|ns-panel|ns-panel-head|ns-panel-title|ns-eyebrow)\b/;
const COLOUR_PROP = /^(color|background|background-color|border|border-color|border-[a-z]+-color|box-shadow|outline|outline-color|fill|stroke)\s*:/;

/** The rules that are the shared components' own: every selector in the list is an .ns-* one of the three. */
const own = (css: string) => rules(css).filter((r) => r.sels.every((s) => SHARED.test(s.replace(/^:where\(body:has\(\.app-shell\)\) /, ""))));

describe("the shared switch, chip and panel paint only --ds-* tokens", () => {
  it("in globals.css and app-redesign.css: no old colour name, no --color-*, no literal colour", () => {
    const leaks: string[] = [];
    for (const [file, css] of [["globals.css", GLOBALS], ["app-redesign.css", REDESIGN]] as const) {
      const mine = own(css);
      expect(mine.length, file).toBeGreaterThan(file === "globals.css" ? 20 : 5);
      for (const r of mine) {
        for (const d of r.decls) {
          if (!COLOUR_PROP.test(d)) continue;
          // Size and type tokens (--ns-chip-h, --ns-t-*) are not colours; everything that paints is --ds-*.
          if (/--ns-|--color-|#[0-9a-f]{3,8}\b|\brgba?\(|--studio-|--glass-/i.test(d)) leaks.push(`${file} ${r.sels.join(", ")} { ${d} }`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it("in app-glass.css: the shared chip and switch take no amber, caution or rim edge as their mark", () => {
    const mine = own(GLASS);
    expect(mine.length).toBeGreaterThan(5);
    const leaks = mine.flatMap((r) => r.decls.filter((d) => /--ns-amber|--ns-caution|--ns-select\b/.test(d)).map((d) => `${r.sels[0]} { ${d} }`));
    expect(leaks).toEqual([]);
    // And no rule anywhere in the glass, shared or not, lights a chosen key in amber any more. (The section tabs' line
    // under the current page is a place, aria-current, not a choice: it is not a selection state and is not read here.)
    const amberChoices = rules(GLASS).filter((r) => r.sels.some((s) => /\[(aria-pressed|aria-checked|aria-selected|data-on)="true"\]/.test(s)) && r.decls.some((d) => /--ns-amber|--ns-select\b/.test(d)));
    expect(amberChoices.map((r) => r.sels[0])).toEqual([]);
  });

  it("takes the radii by role: the switch's track a key (12), its keys and a chip a chip (8), a panel a panel (16)", () => {
    const decl = (sel: string) => rules(GLOBALS).filter((r) => r.at === "" && r.sels.length === 1 && r.sels[0] === sel).flatMap((r) => r.decls);
    expect(decl(".ns-seg")).toContain("border-radius: var(--ds-r-key)");
    expect(decl(".ns-seg")).toContain("border: 1px solid var(--ds-border-strong)");
    expect(decl(".ns-seg > button")).toContain("border-radius: var(--ds-r-chip)");
    expect(decl(".ns-chip")).toContain("border-radius: var(--ds-r-chip)");
    expect(decl(".ns-chip")).toContain("border: 1px solid var(--ds-border-strong)");
    expect(decl(".ns-panel")).toContain("border-radius: var(--ds-r-panel)");
    expect(decl(".ns-panel")).toContain("border: 1px solid var(--ds-border)");
  });

  it("marks a pressed, checked or selected key in the selection colour, never amber or blue, with a lamp that still fills", () => {
    const bySel = new Map<string, string[]>();
    for (const r of rules(GLOBALS)) for (const s of r.sels) bySel.set(s, [...(bySel.get(s) ?? []), ...r.decls]);
    for (const s of ['.ns-chip[aria-pressed="true"]', '.ns-chip[role="radio"][aria-checked="true"]', '.ns-chip[data-radio][data-on="true"]']) {
      expect(bySel.get(s), s).toContain("border-color: var(--ds-focus)");
      expect(bySel.get(s), s).toContain("box-shadow: var(--ds-glow-select)");
      expect(bySel.get(`${s}::before`), `${s} lamp`).toContain("background: var(--ds-focus)");
    }
    for (const s of ['.ns-seg > button[aria-pressed="true"]', '.ns-seg > button[aria-checked="true"]', '.ns-seg > button[aria-selected="true"]']) {
      expect(bySel.get(s)!.join("; "), s).toMatch(/box-shadow: inset 0 0 0 1px var\(--ds-focus\), var\(--ds-glow-select\)/);
      expect(bySel.get(s)!.join("; "), s).not.toMatch(/--ds-accent|--studio-cta|--ns-amber/);
    }
    // lit is "the chosen one": the same selection colour; warn is the warning colour.
    expect(GLOBALS).toMatch(/\.ns-chip\[data-tone="lit"\],[^{]*\{ color: var\(--ds-focus\); border-color: var\(--ds-focus\); \}/);
    expect(GLOBALS).toMatch(/\.ns-chip\[data-tone="warn"\],[^{]*\{ color: var\(--ds-warning\); border-color: var\(--ds-warning\); \}/);
    // The glass's chosen tint is the selection colour too (it was amber under a lime edge: two selection colours on one key).
    const glassTokens = read("app/glass.css");
    const selects = [...glassTokens.matchAll(/--glass-select:\s*([^;]+);/g)].map((m) => m[1]);
    expect(selects).toHaveLength(3);
    for (const v of selects) expect(v).toMatch(/^color-mix\(in srgb, var\(--ds-focus\) \d+%/);
  });
});

describe("selection and focus are the same colour (white behind the login), so they differ by shape", () => {
  it("selection is the key's own edge (inset / border, no outline); focus is a 3px outline at least 2px outside", () => {
    const all = rules(GLOBALS);
    const selected = all.filter((r) => r.sels.some((s) => /^\.ns-(seg > button|chip)\[(aria-pressed|aria-checked|aria-selected)="true"\]$/.test(s) || /^\.ns-chip\[(role="radio"\]\[aria-checked|data-radio\]\[data-on)="true"\]$/.test(s)));
    expect(selected.length).toBeGreaterThanOrEqual(4);
    for (const r of selected) expect(r.decls.join("; "), r.sels.join(", ")).not.toMatch(/outline/);

    const focus = all.find((r) => r.sels.includes(".ns-chip:focus-visible") && r.sels.includes(".ns-seg > button:focus-visible"));
    expect(focus, "the shared keys' focus rule").toBeDefined();
    expect(focus!.at, "unlayered, like the global ring it refines").toBe("");
    expect(focus!.decls).toContain("outline: 3px solid var(--ds-focus)");
    const offset = focus!.decls.find((d) => d.startsWith("outline-offset:"))!;
    expect(parseFloat(offset.split(":")[1])).toBeGreaterThanOrEqual(2);
    // Focus draws no edge or glow of its own, so it can never be read as "chosen".
    expect(focus!.decls.join("; ")).not.toMatch(/box-shadow|border-color|background/);

    // Keyboard focus only: :focus-within also matched a mouse click on the radio.
    expect(all.some((r) => r.sels.includes(".ns-chip[data-radio]:focus-within"))).toBe(false);
    const radioFocus = all.find((r) => r.sels.includes(".ns-chip[data-radio]:has(:focus-visible)"))!;
    expect(radioFocus.decls).toEqual(["outline: 3px solid var(--ds-focus)", "outline-offset: 2px"]);
  });

  it("the global ring and the default border colour stay unlayered, so they keep winning as before", () => {
    const all = rules(GLOBALS);
    const ring = all.find((r) => r.sels.length === 1 && r.sels[0] === ":focus-visible")!;
    expect(ring.at).toBe("");
    expect(ring.decls).toContain("outline: 3px solid var(--ns-focus)");
    expect(ring.decls).toContain("outline-offset: 2px");
    const dflt = all.find((r) => r.sels[0].startsWith(":where(*:not(.st):not(.st *)"))!;
    expect(dflt.at).toBe("");
    expect(dflt.decls).toEqual(["border-color: var(--color-border)"]);
  });
});

describe("the Studio composer's chips and segments", () => {
  // Every .studio-chip / .studio-seg rule as it stood on main before the restyle, in these four stylesheets, with ONE
  // change applied: in a pressed rule, --ns-amber / --ns-amber-ink became --ds-focus and --ns-select --ds-select-soft
  // (one selection colour across the app). Anything else that differs is the composer restyled by accident.
  const FIXTURE = JSON.parse(read("tests/fixtures/studio-composer-rules.json")) as Record<string, string[][]>;
  const FILES = ["app/globals.css", "app/(app)/app-glass.css", "app/(app)/app-redesign.css", "components/studio/desk.css"];

  it("keep every declaration they had, except the selection colour", () => {
    const now: Record<string, string[][]> = {};
    for (const f of FILES) {
      for (const r of rules(read(f))) {
        for (const sel of r.sels) {
          if (!/\.studio-(chip|seg)\b/.test(sel)) continue;
          (now[`${f} ${r.at ? `${r.at} ` : ""}${sel}`] ??= []).push(r.decls);
        }
      }
    }
    expect(Object.keys(FIXTURE).length).toBeGreaterThan(30);
    expect(now).toEqual(FIXTURE);
  });

  it("and their pressed state is the same selection colour as the shared chip's", () => {
    expect(FIXTURE['app/globals.css .studio-chip[aria-pressed="true"]'][0]).toContain("border-color: var(--ds-focus)");
    expect(FIXTURE['app/(app)/app-redesign.css .studio-seg > button[aria-pressed="true"]'][0]).toContain("box-shadow: inset 0 -2px 0 var(--ds-focus)");
  });
});

describe("a thumb's worth on a phone", () => {
  it("keeps the segment keys and the chips 44px under a finger", () => {
    const coarse = rules(GLOBALS).filter((r) => r.at === "@media (pointer: coarse), (max-width: 40rem)");
    const minH = (sel: string) => coarse.filter((r) => r.sels.includes(sel)).flatMap((r) => r.decls);
    expect(minH(".ns-seg > button")).toContain("min-height: 44px");
    // The large switch sets its own 36px at (0,2,1); the phone rule must name it too, or it stays 36 (it did, at 390px).
    expect(minH('.ns-seg[data-size="lg"] > button')).toContain("min-height: 44px");
    expect(minH(".ns-chip:not([data-plain])")).toContain("min-height: 44px");
    expect(minH(".ns-chip[data-radio]")).toContain("min-height: 44px");
    expect(minH(".studio-seg > button")).toContain("min-height: 44px");
    expect(minH(":root")).toContain("--ns-chip-h: 44px");
    // The chip's own height still reads the token, so the coarse value above reaches it.
    expect(rules(GLOBALS).find((r) => r.at === "" && r.sels.length === 1 && r.sels[0] === ".ns-chip")!.decls).toContain("min-height: var(--ns-chip-h)");
  });
});

describe("one selection colour across the app (white behind the login), never amber", () => {
  // Every stylesheet the signed-in app loads. The public site (components/site/, the landing's .lp-*) is left out on purpose:
  // the owner kept it as it looked before 20 November (lib/skin.ts), amber included.
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".css") && !p.startsWith("components/site/")) files.push(p);
    }
  };
  walk("app");
  walk("components");

  // A person chose this: pressed, checked, selected, on, a ticked box. aria-current (a place, "you are here") is not a choice.
  const CHOSEN = /\[(aria-pressed|aria-checked|aria-selected|data-selected|data-on|data-checked)="true"\]|\.is-sel\b|\.is-selected\b|:checked/;
  const PAINT = /^(color|background|background-color|background-image|border|border-color|border-[a-z]+(-color)?|box-shadow|outline|outline-color|fill|stroke|accent-color)\s*:/;
  // The amber names and values (the canvas's and the timeline's --amber/--sel are lime by value, but a rule that reads an
  // "amber" name is one theme edit away from painting amber again), and the machine's blue.
  const AMBER = /--ns-amber|--amber\b|--amber-|--ns-select\b|--fs-amber|--ns-warm|#f29a1e|#ffa940|#ffb547|\b255 169 64\b|\b242 154 30\b|\b255 181 71\b/i;
  // (--ll-accent / --lt-accent: the live lane's and live timeline's names for --ds-accent; a pressed key read them after the merge.)
  const BLUE = /--ns-act\b|--ns-act-|--run\b|--ds-accent|--color-primary|--studio-cta-bg|--ns-cta-bg|--ll-accent|--lt-accent/;
  // Decided, each for a stated reason, and nothing else:
  const KEPT: Record<string, string> = {
    // The intelligence map's lit stage is the machine running (its lamp says "run"), not something a person chose.
    '.g4 .g4-map-node[data-on="true"]': "machine state",
    // The Create tabs underline in their own media kind's hue: type identity (SYSTEM.md §4), not a selection colour.
    '.cs-tab[aria-selected="true"]': "media type hue",
    '.cs-tab[aria-checked="true"]': "media type hue",
    // The composer's segment key in globals.css: every app page overrides it (app-redesign.css, app-glass.css: the lime line),
    // and the composer fixture above pins it as it was.
    '.studio-seg > button[aria-pressed="true"]': "overridden in the app, pinned",
  };

  const seen = new Set<string>();
  const offenders = () => {
    const out: string[] = [];
    for (const f of files) {
      for (const r of rules(read(f))) {
        for (const sel of r.sels) {
          if (!CHOSEN.test(sel) || /:focus/.test(sel)) continue;
          const bare = sel.replace(/^:where\(body:has\(\.app-shell\)\) /, "");
          if (bare in KEPT) {
            seen.add(bare);
            continue;
          }
          for (const d of r.decls) {
            if (!PAINT.test(d) && !/^--g-(tint|edge)/.test(d)) continue;
            if (AMBER.test(d) || BLUE.test(d)) out.push(`${f} ${sel} { ${d} }`);
          }
        }
      }
    }
    return out;
  };

  it("no chosen state anywhere in the app is painted in an amber name or value, or in the machine's blue", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(offenders()).toEqual([]);
    // Every exception still names a rule that exists, so the list cannot quietly outlive what it excused.
    expect([...seen].sort()).toEqual(Object.keys(KEPT).sort());
  });

  it("the ones that moved paint the selection tokens", () => {
    const LIME = /var\(--ds-focus\)|var\(--ds-select-soft\)|var\(--ds-glow-select\)|var\(--sel\)|var\(--sel-soft\)|var\(--glass-select\)/;
    const want: [string, string][] = [
      ["components/studio-canvas/studio-canvas.css", ".cv-node.is-sel"],
      ["components/studio-canvas/studio-canvas.css", ".cv-fcard.is-sel"],
      ["components/studio-canvas/studio-canvas.css", ".cv-pill.is-sel"],
      ["components/studio-canvas/studio-canvas.css", ".cv-master.is-sel .cv-master-btn::after"],
      ["components/studio-canvas/studio-canvas.css", ".cv-pill.is-sel::before"],
      ["components/studio-canvas/studio-canvas.css", '.cv-seg button[aria-pressed="true"]'],
      ["components/films/films.css", '.fs-pic[aria-pressed="true"]::after'],
      ["app/tokens.css", '.ds-toggle[aria-checked="true"]'],
      ["components/studio-canvas/studio-canvas.css", '.cv-kbtn[aria-pressed="true"]'],
      ["components/studio-timeline/studio-timeline.css", ".tl-root .tl-lane .tl-clip.is-sel"],
      ["components/studio-live/studio-live.css", ".lv-card.is-selected::before"],
      ["components/studio/desk.css", '.desk-strip-frame[aria-pressed="true"]'],
      ["components/studio/desk.css", '.desk-tool[aria-selected="true"]'],
      ["components/studio/studio-home.css", '.sc-pill[aria-pressed="true"]'],
      ["components/studio/studio-home.css", '.sh-mode[aria-checked="true"]'],
      ["components/prompt/start-box.css", '.sb-chip[aria-pressed="true"]'],
      ["components/films/films.css", '.fs-cell[aria-selected="true"]'],
      ["components/films/films.css", '.fs-pic[aria-pressed="true"]'],
      ["components/ads/ads.css", '.ads-pick[aria-pressed="true"]'],
      ["app/globals.css", '.studio-chip[aria-pressed="true"]'],
      ["app/globals.css", '.ns-chip[aria-pressed="true"]'],
      ["app/globals.css", '.usage-switch[data-on="true"]'],
      ["app/(app)/app-pages-g2.css", '.g2-switch[aria-checked="true"] .g2-switch-track'],
      ["app/(app)/app-redesign.css", '.studio-seg > button[aria-pressed="true"]'],
      // Chosen states that arrived from main in the machine's blue (merge of 2026-12-04).
      ["components/studio-live/studio-live.css", '.lv-scene-media .cv-kbtn[aria-pressed="true"]'],
      ["components/studio-live/live-lane.css", '.ll-master .cv-kbtn[aria-pressed="true"]'],
      ["components/studio-live/live-timeline.css", '.lt-piece[aria-pressed="true"]'],
      ["components/editor/editor-film-workspace.css", '.editor-clip-filters button[aria-pressed="true"]'],
      ["components/owner-console/owner-console.css", '.oc-audit-present .oa-chip[aria-pressed="true"]'],
      ["components/owner-console/owner-dashboard.css", '.oc-detail .oa-chip[aria-pressed="true"]'],
    ];
    for (const [f, sel] of want) {
      const decls = rules(read(f)).filter((r) => r.sels.includes(sel)).flatMap((r) => r.decls).filter((d) => PAINT.test(d));
      expect(decls.length, `${f} ${sel}`).toBeGreaterThan(0);
      expect(decls.some((d) => LIME.test(d)), `${f} ${sel}: ${decls.join("; ")}`).toBe(true);
    }
    // The timeline's selection names are the app's selection colour, in every theme (no second, hand-picked colour on paper).
    const tl = read("components/studio-timeline/studio-timeline.css");
    expect(tl).toMatch(/--sel: var\(--ds-focus\);/);
    expect(tl).toMatch(/--sel-soft: var\(--ds-select-soft\);/);
    expect(tl).not.toMatch(/--sel: #/);
  });

  it("no chosen state is drawn as the element's own outline: that shape is the focus ring's", () => {
    const out: string[] = [];
    for (const f of files) {
      for (const r of rules(read(f))) {
        const sels = r.sels.filter((s) => CHOSEN.test(s) && !/:focus/.test(s));
        if (!sels.length) continue;
        const outline = r.decls.find((d) => /^outline\s*:/.test(d) && !/:\s*(none|0)\b/.test(d));
        if (!outline) continue;
        // An outline drawn INSIDE a picture the card holds (offset below zero, on a descendant) is the card's own inner edge,
        // and leaves the card's outline to the ring.
        const offset = r.decls.find((d) => d.startsWith("outline-offset:"));
        if (offset && parseFloat(offset.split(":")[1]) < 0 && sels.every((s) => / \S+$/.test(s))) continue;
        out.push(`${f} ${sels.join(", ")} { ${outline} }`);
      }
    }
    expect(out).toEqual([]);
    // Where the focus ring sits 2px off the element, a 2px lime ring flush with the edge runs straight into it (one 4px band on a
    // focused, selected pill, measured in Chromium): those selections are drawn inside the element.
    // Those marks sit on an overlay (a pseudo-element above the picture, out of reach of state rules and arrival animations).
    const first = (f: string, sel: string) => rules(read(f)).find((r) => r.sels.includes(sel))!.decls.find((d) => d.startsWith("box-shadow:"))!;
    expect(first("components/studio-canvas/studio-canvas.css", ".cv-pill.is-sel::before")).toMatch(/^box-shadow: inset 0 0 0 2px var\(--ds-focus\)/);
    expect(first("components/studio-canvas/studio-canvas.css", ".cv-master.is-sel .cv-master-btn::after")).toMatch(/^box-shadow: inset 0 0 0 2px var\(--ds-focus\)/);
    expect(first("components/studio-live/studio-live.css", ".lv-card.is-selected::before")).toMatch(/^box-shadow: inset 0 0 0 2px var\(--ds-focus\)/);
    expect(first("components/films/films.css", '.fs-pic[aria-pressed="true"]::after')).toMatch(/^box-shadow: inset 0 0 0 2px var\(--ds-focus\), inset 0 0 0 4px var\(--ds-on-select\)/);
  });

  it("the selection colour reads as text and takes its own ink, the same as --ds-select: lime without the skin, mono behind the login", () => {
    const tokens = read("app/tokens.css");
    const focus = [...tokens.matchAll(/--ds-focus:\s*(#[0-9a-f]{6});/gi)].map((m) => m[1].toLowerCase());
    const select = [...tokens.matchAll(/--ds-select:\s*(#[0-9a-f]{6});/gi)].map((m) => m[1].toLowerCase());
    // The three base blocks (light, prefers-dark, explicit dark) for pages without the skin (/welcome), then the mono layer's three.
    expect(focus).toEqual(["#406a00", "#c8ff2e", "#c8ff2e", "#000000", "#ffffff", "#ffffff"]);
    // --ds-select is held to 4.5:1 as text on all four grounds (ds-tokens.test.tsx); the lit chip's words are --ds-focus.
    expect(focus).toEqual(select);
  });
});

/**
 * The cascade, for real: which rule wins a property on an element (or its ::before / ::after), by specificity and then order.
 * jsdom matches the selectors; the specificity is counted here (ids; classes, attributes and pseudo-classes, with :not/:is/:has
 * taking their argument's and :where nothing; elements). Enough for these stylesheets, and it catches a state rule that
 * out-ranks the selection, which reading "the first box-shadow" cannot.
 */
function specificity(sel: string): [number, number, number] {
  let s = sel.replace(/::?(before|after)\b/g, "");
  let a = 0, b = 0, c = 0;
  s = s.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "");
  const inner: string[] = [];
  s = s.replace(/:(?:not|is|has)\(((?:[^()]|\([^()]*\))*)\)/g, (_m, arg: string) => {
    inner.push(arg);
    return "";
  });
  for (const arg of inner) {
    const best = arg.split(/,(?![^(]*\))/).map((x) => specificity(x.trim())).sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2])[0];
    a += best[0]; b += best[1]; c += best[2];
  }
  a += (s.match(/#[\w-]+/g) ?? []).length;
  b += (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;
  c += (s.replace(/\[[^\]]+\]/g, "").match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  return [a, b, c];
}
function winner(files: string[], html: string, target: string, pseudo: "" | "::before" | "::after", prop: string) {
  document.body.innerHTML = html;
  const el = document.querySelector(target)!;
  let best: { spec: [number, number, number]; order: number; decl: string; sel: string } | null = null;
  let order = 0;
  for (const f of files) {
    for (const r of rules(read(f))) {
      if (r.at.startsWith("@media") || r.at.startsWith("@supports") || r.at.startsWith("@container")) continue;
      for (const sel of r.sels) {
        order++;
        const p = (sel.match(/::?(before|after)$/) ?? [""])[0].replace(/^:(?!:)/, "::");
        if (p !== pseudo) continue;
        const bare = sel.replace(/::?(before|after)$/, "").replace(/:(hover|focus-visible|focus|active)\b/g, "§");
        if (bare.includes("§")) continue;
        let ok = false;
        try {
          ok = el.matches(bare);
        } catch {
          ok = false;
        }
        if (!ok) continue;
        const decl = [...r.decls].reverse().find((d) => d.startsWith(`${prop}:`));
        if (!decl) continue;
        const spec = specificity(sel);
        const beats = !best || spec[0] - best.spec[0] || spec[1] - best.spec[1] || spec[2] - best.spec[2] || 1;
        if (!best || (typeof beats === "number" && beats > 0)) best = { spec, order, decl, sel };
      }
    }
  }
  return best;
}

describe("the timeline's selected clip shows its mark in every state, bright on the film-black clip", () => {
  const FILES = ["components/studio-canvas/studio-canvas.css", "components/studio-timeline/studio-timeline.css"];
  const clip = (cls: string) =>
    `<div class="cv-root tl-root"><div class="tl-lane"><div id="c" class="tl-clip ${cls}"><div class="tl-thumbs"></div><span class="tl-lb">x</span></div></div></div>`;

  it.each(["is-v1 is-sel", "is-v1 is-short is-sel", "is-v1 is-draft is-sel", "is-v1 is-draft is-short is-sel", "is-c1 is-sel", "is-a1 is-sel"])(
    "a %s clip: the winning ::after paints the two-tone edge",
    (cls) => {
      const w = winner(FILES, clip(cls), "#c", "::after", "box-shadow");
      expect(w, cls).not.toBeNull();
      expect(w!.decl).toBe("box-shadow: inset 0 0 0 2px var(--tl-mark), inset 0 0 0 3px var(--tl-mark-ink)");
      const z = winner(FILES, clip(cls), "#c", "::after", "z-index")!;
      // Above the thumbnails (no z-index, painted in order) and the label (z-index 2).
      expect(parseInt(z.decl.split(":")[1])).toBeGreaterThan(2);
    },
  );

  it("an unselected short clip still has no mark (the overlay is the selection's only)", () => {
    expect(winner(FILES, clip("is-v1 is-short"), "#c", "::after", "box-shadow")).toBeNull();
  });

  it.each(["is-v1 is-short is-sel", "is-v1 is-draft is-sel"])("a %s clip keeps the outer band: the selection out-ranks the state's box-shadow: none", (cls) => {
    const w = winner(FILES, clip(cls), "#c", "", "box-shadow")!;
    expect(w.sel).toBe(".tl-root .tl-lane .tl-clip.is-sel");
    // The band is 2px at most, so with the 3px ring 2px off the clip the two never merge into one band (and it goes under focus).
    // No glow since the mono decision (4 Dec 2026: "a faint highlight, never a glow"); the band and the inner edge carry it.
    expect(w.decl).toBe("box-shadow: 0 0 0 2px var(--sel-soft)");
  });

  it("the edge is white in both themes (the clips are film-black in both), with its black ink inside", () => {
    const css = read("components/studio-timeline/studio-timeline.css");
    expect([...css.matchAll(/--tl-mark:\s*([^;]+);/g)].map((m) => m[1])).toEqual(["#ffffff"]);
    expect([...css.matchAll(/--tl-mark-ink:\s*([^;]+);/g)].map((m) => m[1])).toEqual(["#000000"]);
    expect(css).toContain(".tl-clip.is-v1 { background: linear-gradient(180deg, rgb(255 255 255 / 0.14), rgb(255 255 255 / 0.05)), var(--film); }");
    // The V1 clip's top: white at 0.14 over the film #000, about #242424. Paper's black --sel would be 1.3:1 there.
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (x: string, y: string) => (Math.max(lum(x), lum(y)) + 0.05) / (Math.min(lum(x), lum(y)) + 0.05);
    expect(ratio("#ffffff", "#242424")).toBeGreaterThan(3);
    expect(ratio("#000000", "#242424")).toBeLessThan(3);
  });
});

describe("focus and selection keep a clean gap", () => {
  const G = read("app/globals.css");
  const GL = read("app/(app)/app-glass.css");
  const has = (css: string, sel: string, decl: string) => rules(css).some((r) => r.sels.includes(sel) && r.decls.includes(decl));

  it("a focused, chosen key drops the select glow while the ring is drawn", () => {
    expect(has(G, '.ns-chip:is([aria-pressed="true"], [role="radio"][aria-checked="true"]):focus-visible', "box-shadow: none")).toBe(true);
    expect(has(G, '.ns-seg > button:is([aria-pressed="true"], [aria-checked="true"], [aria-selected="true"]):focus-visible', "box-shadow: inset 0 0 0 1px var(--ds-focus)")).toBe(true);
    expect(has(GL, ':where(body:has(.app-shell)) .ns-chip:is([aria-pressed="true"], [role="radio"][aria-checked="true"]):focus-visible', "box-shadow: var(--g-ring)")).toBe(true);
    expect(GL).toMatch(/\.ns-seg\[data-indicator\]:has\(> button:is\(\[aria-pressed="true"\], \[aria-checked="true"\], \[aria-selected="true"\]\):focus-visible\)::before \{\s*box-shadow: inset 0 1px 0 var\(--glass-rim-hi\), inset 0 0 0 1px var\(--ds-focus\);/);
    expect(has(read("components/studio-canvas/studio-canvas.css"), ".cv-pill.is-sel:focus-visible", "box-shadow: none")).toBe(true);
    expect(has(read("components/studio-timeline/studio-timeline.css"), ".tl-root .tl-lane .tl-clip.is-sel:focus-visible", "box-shadow: none")).toBe(true);
  });

  it("a pressed chip keeps its glass rim at rest", () => {
    expect(has(GL, ':where(body:has(.app-shell)) .ns-chip[aria-pressed="true"]', "box-shadow: var(--g-ring), var(--g-shadow)")).toBe(true);
  });

  it("the film, canvas, timeline and live-board rings are 3px, and the explore pause key's is the app's focus colour", () => {
    const ring = (f: string, sel: string) => rules(read(f)).find((r) => r.sels.includes(sel))!.decls.find((d) => d.startsWith("outline:"));
    expect(ring("components/films/films.css", ".fs-root *:focus-visible")).toBe("outline: 3px solid var(--ns-focus)");
    expect(ring("components/studio-canvas/studio-canvas.css", ":is(.cv-root, .cv-tok) :focus-visible")).toBe("outline: 3px solid var(--ds-focus)");
    expect(ring("components/studio-canvas/studio-canvas.css", ".cv-pill:focus-visible")).toBe("outline: 3px solid var(--ds-focus)");
    expect(ring("components/studio-timeline/studio-timeline.css", ".tl-clip:focus-visible")).toBe("outline: 3px solid var(--focus)");
    expect(ring("components/studio-live/studio-live.css", ".lv-card:focus-visible")).toBe("outline: 3px solid var(--focus)");
    expect(ring("components/studio/studio-explore.css", ".sx .nx-clip-pause:focus-visible")).toBe("outline: 3px solid var(--ds-focus)");
    // The live board's plan view and the timeline's scene library (both arrived from main with 2px rings).
    for (const [f, sel] of [
      ["components/studio-live/studio-live.css", '.plan-switch [role="tab"]:focus-visible'],
      ["components/studio-live/studio-live.css", ".psc:has(.psc-key:focus-visible)"],
      ["components/studio-live/studio-live.css", ".plan-controls .react-flow__controls-button:focus-visible"],
      ["components/studio-live/studio-live.css", ".plan-inline-key:focus-visible"],
      ["components/studio-live/studio-live.css", ".plan-activity-summary:focus-visible"],
      ["components/studio-live/live-timeline.css", ".lt-seek:focus-visible"],
      ["components/studio-timeline/studio-timeline.css", ".tl-scene-library :focus-visible"],
    ]) expect(ring(f, sel), sel).toBe("outline: 3px solid var(--ds-focus)");
  });

  it("a chosen live-timeline piece keeps a 1px gap between its inner selection edge and the inset ring", () => {
    const r = rules(read("components/studio-live/live-timeline.css"));
    expect(r.find((x) => x.sels.includes('.lt-piece[aria-pressed="true"]'))!.decls).toContain("box-shadow: inset 0 0 0 2px var(--ds-focus)");
    // The edge is 1-3px in (inside the 1px border); the ring, 2px wide at -6px, is 4-6px in.
    expect(r.find((x) => x.sels.includes(".lt-piece:focus-visible"))!.decls).toEqual(expect.arrayContaining(["outline: 2px solid var(--text)", "outline-offset: -6px"]));
  });
});

describe("the selection colour on the canvas means only 'chosen'", () => {
  const C = read("components/studio-canvas/studio-canvas.css");
  it("a warning, a step that needs a person and a drag no longer read the canvas's selection --amber", () => {
    for (const sel of [".cv-lamp.is-warn", ".cv-node.s-needs", ".cv-node.is-dragging", ".cv-node.is-drop", ".cv-ghost", ".react-flow__handle.cv-port.valid::before"]) {
      const decls = rules(C).filter((r) => r.sels.includes(sel)).flatMap((r) => r.decls);
      expect(decls.length, sel).toBeGreaterThan(0);
      expect(decls.join("; "), sel).not.toMatch(/--amber/);
    }
    expect(rules(C).find((r) => r.sels.includes(".cv-lamp.is-warn"))!.decls.join("; ")).toMatch(/--ds-warning/);
    expect(rules(C).find((r) => r.sels.includes(".cv-node.s-needs"))!.decls.join("; ")).toMatch(/--ds-warning/);
    // A drag is a person's act in progress, not a choice made: the accent, neutral to the selection.
    for (const sel of [".cv-node.is-dragging", ".cv-node.is-drop", ".cv-ghost", ".react-flow__handle.cv-port.valid::before"]) {
      expect(rules(C).filter((r) => r.sels.includes(sel)).flatMap((r) => r.decls).join("; "), sel).toMatch(/--ds-accent/);
    }
  });
  it("the pressed canvas key's edge is the full selection colour (40% was 1.88:1 on white)", () => {
    expect(rules(C).find((r) => r.sels.includes('.cv-kbtn[aria-pressed="true"]'))!.decls).toContain("border-color: var(--ds-focus)");
  });
  it("the arrival glows respect reduced motion", () => {
    for (const sel of [".cv-pill.is-new", ".cv-master.is-new .cv-master-btn"]) {
      expect(rules(C).some((r) => r.at === "@media (prefers-reduced-motion: reduce)" && r.sels.includes(sel) && r.decls.includes("animation: none")), sel).toBe(true);
    }
  });
});

describe("Chip tones: lit is a choice, status is a state", () => {
  it("renders the new tone as data-tone, a plain readout and a key alike (the API only grew)", () => {
    expect(renderToStaticMarkup(createElement(Chip, { plain: true, tone: "status", children: "Approved" }))).toContain('data-tone="status"');
    expect(renderToStaticMarkup(createElement(Chip, { tone: "status", children: "Ready" }))).toMatch(/<button[^>]*data-tone="status"/);
    expect(renderToStaticMarkup(createElement(Chip, { pressed: true, tone: "lit", children: "16:9" }))).toMatch(/aria-pressed="true"[^>]*data-tone="lit"/);
  });
  it("styles status in the success colour, never the selection's", () => {
    const G = read("app/globals.css");
    expect(G).toMatch(/\.ns-chip\[data-tone="status"\],[^{]*\{ color: var\(--ds-success\); border-color: var\(--ds-success\); \}/);
    expect(read("app/(app)/app-glass.css")).toMatch(/\.ns-chip\[data-tone="status"\] \{ --g-edge-hi: var\(--ds-success\); --g-edge-lo: var\(--ds-success\); \}/);
  });
  it("the statuses and badges that are not choices no longer say lit", () => {
    expect(read("components/series/SeriesPlanView.tsx")).toMatch(/ready: "status",\s*storyboard: "status",\s*video: "status",/);
    expect(read("components/credits/DodoBuyCredits.tsx")).not.toMatch(/tone="lit"/);
    expect(read("components/ads/AdsWorkspace.tsx")).toMatch(/concept\.status === "approved" \? "status"/);
    expect(read("components/usage/UsageView.tsx")).not.toMatch(/tone="lit"/);
  });
});

describe("a phone: the switch scrolls instead of overflowing its groove", () => {
  it("scrolls sideways at <= 40rem, keys keep their width, and room is left for the focus ring", () => {
    const r = rules(read("app/globals.css")).filter((x) => x.at === "@media (max-width: 40rem)");
    const d = (sel: string) => r.filter((x) => x.sels.includes(sel)).flatMap((x) => x.decls);
    expect(d(".ns-seg")).toEqual(expect.arrayContaining(["overflow-x: auto", "scrollbar-width: none", "padding: 6px", "scroll-padding-inline: 6px", "max-width: 100%"]));
    expect(d(".ns-seg > button")).toContain("flex: none");
    expect(d(".ns-seg::-webkit-scrollbar")).toContain("display: none");
  });
});
