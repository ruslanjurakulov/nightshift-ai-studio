import fs from "node:fs";
import { test, expect, type Page } from "@playwright/test";

// Keyboard focus in the public header (components/legal/PublicMegaMenu.tsx, components/legal/PublicMenu.tsx) against a
// LOCAL production build with no backend: the Supabase URL points at a dead port. Opt-in, like e2e/live: it runs only when
// LOCAL_BASE_URL names a loopback server, and refuses anything else so it can never be aimed at production.
//
//   export NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy CSP_MODE=enforce
//   npx next build && npx next start -p 3921
//   LOCAL_BASE_URL=http://127.0.0.1:3921 npx playwright test e2e/local/menu-focus.spec.ts
//
// jsdom has no :focus-visible, no layout and no real Tab order, which is exactly what these cases depend on: a panel that
// keeps focus but loses its trigger, a hover panel pinned by a mouse press, a Tab that walks behind the phone sheet.

const BASE = (process.env.LOCAL_BASE_URL ?? "").replace(/\/+$/, "");
const IS_LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE);
const LANGS = ["en", "ru", "uz"] as const;
const home = (lang: (typeof LANGS)[number]) => (lang === "en" ? "/" : `/${lang}`);

// The pinned Playwright may expect another Chromium revision than the one preinstalled; never `playwright install`.
const CHROMIUM = process.env.PW_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium";
test.use({
  baseURL: BASE || undefined,
  launchOptions: fs.existsSync(CHROMIUM) ? { executablePath: CHROMIUM } : {},
});
test.skip(!IS_LOCAL, "set LOCAL_BASE_URL to a loopback server; never production");

// OPEN_DELAY_MS / CLOSE_DELAY_MS in PublicMegaMenu.tsx are 120 / 150: wait comfortably past both.
const SETTLE_MS = 450;

const active = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return {
      mm: a?.getAttribute("data-mm") ?? null,
      inPanel: Boolean(a?.closest(".st-mm")),
      inSheet: Boolean(a?.closest(".st-menu-sheet")),
      menuBtn: Boolean(a?.matches(".st-menu-btn")),
      tag: a?.tagName ?? null,
      text: (a?.textContent ?? "").trim().slice(0, 40),
    };
  });

/** Tab from the top of the page until `pred` holds; fails rather than looping forever. */
async function tabUntil(page: Page, pred: () => boolean, what: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(pred)) return;
  }
  throw new Error(`Tab never reached ${what}`);
}

const frameOpen = (page: Page) => page.locator(".st-mm").getAttribute("data-open");

/** Load and wait for hydration: a key pressed on the server-rendered button before React attaches does nothing. */
async function load(page: Page, path: string) {
  await page.goto(path);
  await page.waitForFunction(() =>
    [".st-menu-btn", ".st-mm-trigger"].every((sel) => {
      const el = document.querySelector(sel);
      return el !== null && Object.keys(el).some((k) => k.startsWith("__reactProps"));
    }),
  );
}

test.describe("desktop 1440: mega-menu panels", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const lang of LANGS) {
    test(`${lang}: Enter opens, Tab goes in, Escape closes and returns focus to the trigger`, async ({ page }) => {
      await load(page, home(lang));
      const triggers = page.locator(".st-mm-trigger");
      const n = await triggers.count();
      expect(n, "the bar has panel triggers").toBeGreaterThan(0);
      for (let i = 0; i < n; i++) {
        const id = await triggers.nth(i).getAttribute("data-mm");
        await triggers.nth(i).focus();
        await page.keyboard.press(i % 2 === 0 ? "Enter" : "Space");
        await expect(triggers.nth(i)).toHaveAttribute("aria-expanded", "true");
        await expect.poll(() => frameOpen(page)).toBe("true");
        await page.keyboard.press("Tab");
        const inside = await active(page);
        expect(inside.inPanel, `${id}: Tab goes into the open panel, got ${inside.tag} "${inside.text}"`).toBe(true);
        await page.keyboard.press("Escape");
        await expect(triggers.nth(i)).toHaveAttribute("aria-expanded", "false");
        await expect.poll(() => frameOpen(page)).toBe("false");
        expect((await active(page)).mm, `${id}: Escape returns focus to its trigger`).toBe(id);
      }
    });
  }

  test("reached by Tab from the page top, a trigger opens with Space and Escape returns to it", async ({ page }) => {
    await load(page, "/");
    await tabUntil(page, () => Boolean(document.activeElement?.matches(".st-mm-trigger")), "a panel trigger");
    const id = (await active(page)).mm;
    await page.keyboard.press("Space");
    await expect.poll(() => frameOpen(page)).toBe("true");
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    expect((await active(page)).inPanel).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => frameOpen(page)).toBe("false");
    expect((await active(page)).mm).toBe(id);
  });

  test("Tab past the last link of each panel closes the panel and moves on, not into a hidden link", async ({ page }) => {
    await load(page, "/");
    const triggers = page.locator(".st-mm-trigger");
    const n = await triggers.count();
    for (let i = 0; i < n; i++) {
      const id = await triggers.nth(i).getAttribute("data-mm");
      await triggers.nth(i).focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => frameOpen(page)).toBe("true");
      const links = await page.locator(`.st-mm-panel[data-panel="${id}"] .st-mm-col a[href]`).count();
      expect(links, `${id} has links`).toBeGreaterThan(0);
      for (let k = 0; k < links; k++) {
        await page.keyboard.press("Tab");
        expect((await active(page)).inPanel, `${id}: link ${k + 1}/${links} is in the panel`).toBe(true);
      }
      await page.keyboard.press("Tab");
      await expect.poll(() => frameOpen(page), `${id}: the panel closes behind the last link`).toBe("false");
      const after = await active(page);
      expect(after.inPanel, `${id}: focus left the panel`).toBe(false);
      expect(after.tag, `${id}: focus did not fall to <body>`).not.toBe("BODY");
      // Close whatever the next stop opened before the next round.
      await page.keyboard.press("Escape");
    }
  });

  test("a mouse press on a panel link does not pin the hover panel open after the pointer leaves", async ({ page }) => {
    await load(page, "/");
    const supportsHover = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
    test.skip(!supportsHover, "this browser reports no hover-capable pointer, so hover never opens a panel");
    const trigger = page.locator(".st-mm-trigger").first();
    const id = await trigger.getAttribute("data-mm");
    await trigger.hover();
    await expect.poll(() => frameOpen(page)).toBe("true");
    const link = page.locator(`.st-mm-panel[data-panel="${id}"] .st-mm-col a[href]`).first();
    await link.hover();
    // Press on the link and drag off it, out of the header: no click, no navigation, but Chrome focused the link on mousedown.
    await page.mouse.down();
    expect((await active(page)).inPanel, "Chrome put focus on the pressed link").toBe(true);
    const focusVisible = await page.evaluate(() => document.activeElement?.matches(":focus-visible"));
    expect(focusVisible, "a mouse press is not keyboard focus").toBe(false);
    await page.mouse.move(700, 880, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(SETTLE_MS);
    expect(await frameOpen(page), "the hover panel closed once the pointer left").toBe("false");
    expect(page.url(), "the drag did not follow the link").toBe(`${BASE}/`);
  });

  test("after a mouse press in one panel, hovering another trigger still switches panels", async ({ page }) => {
    await load(page, "/");
    const supportsHover = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
    test.skip(!supportsHover, "no hover-capable pointer");
    const triggers = page.locator(".st-mm-trigger");
    test.skip((await triggers.count()) < 2, "only one panel");
    const a = await triggers.nth(0).getAttribute("data-mm");
    const b = await triggers.nth(1).getAttribute("data-mm");
    await triggers.nth(0).hover();
    await expect.poll(() => frameOpen(page)).toBe("true");
    await page.locator(`.st-mm-panel[data-panel="${a}"] .st-mm-col a[href]`).first().hover();
    await page.mouse.down();
    // Back up through the frame onto the next trigger with the button still held, then release on it.
    await triggers.nth(1).hover();
    await page.mouse.up();
    await page.waitForTimeout(SETTLE_MS);
    await expect(triggers.nth(1)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(`.st-mm-panel[data-panel="${b}"]`)).toBeVisible();
  });

  test("keyboard focus in a panel still keeps it when the pointer crosses another trigger", async ({ page }) => {
    await load(page, "/");
    const triggers = page.locator(".st-mm-trigger");
    test.skip((await triggers.count()) < 2, "only one panel");
    const a = await triggers.nth(0).getAttribute("data-mm");
    await triggers.nth(0).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    expect((await active(page)).inPanel).toBe(true);
    await triggers.nth(1).hover();
    await page.mouse.move(700, 880, { steps: 5 });
    await page.waitForTimeout(SETTLE_MS);
    await expect(triggers.nth(0)).toHaveAttribute("aria-expanded", "true");
    expect((await active(page)).inPanel, "focus is still on the panel link").toBe(true);
    expect(await page.locator(`.st-mm-panel[data-panel="${a}"]`).isVisible()).toBe(true);
  });
});

test.describe("phone 360: the menu sheet", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  for (const lang of LANGS) {
    test(`${lang}: Escape closes the sheet and returns focus to the menu button`, async ({ page }) => {
      await load(page, home(lang));
      await expect(page.locator(".st-mm-trigger").first()).toBeHidden();
      await tabUntil(page, () => Boolean(document.activeElement?.matches(".st-menu-btn")), "the menu button");
      await page.keyboard.press("Enter");
      await expect(page.locator(".st-menu-sheet")).toBeVisible();
      expect((await active(page)).inSheet, "opening moves focus into the sheet").toBe(true);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      await expect(page.locator(".st-menu-sheet")).toBeHidden();
      expect((await active(page)).menuBtn, "focus is back on the menu button").toBe(true);
      await expect(page.locator(".st-menu-btn")).toHaveAttribute("aria-expanded", "false");
    });
  }

  test("a section opens with Enter, and Escape inside it still returns to the menu button", async ({ page }) => {
    await load(page, "/");
    await page.locator(".st-menu-btn").focus();
    await page.keyboard.press("Enter");
    const sec = page.locator(".st-menu-sec-btn").first();
    await sec.focus();
    const was = await sec.getAttribute("aria-expanded");
    await page.keyboard.press("Enter");
    await expect(sec).toHaveAttribute("aria-expanded", was === "true" ? "false" : "true");
    if (was !== "true") {
      await page.keyboard.press("Tab");
      expect((await active(page)).inSheet).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".st-menu-sheet")).toBeHidden();
    expect((await active(page)).menuBtn).toBe(true);
  });

  for (const shift of [false, true]) {
    test(`${shift ? "Shift+Tab" : "Tab"} never leaves the open sheet, with every section expanded`, async ({ page }) => {
      await load(page, "/");
      await page.locator(".st-menu-btn").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".st-menu-sheet")).toBeVisible();
      // Expand every section so the trap is measured over the longest Tab order the sheet has.
      const secs = page.locator(".st-menu-sec-btn");
      for (let i = 0; i < (await secs.count()); i++) {
        if ((await secs.nth(i).getAttribute("aria-expanded")) !== "true") {
          await secs.nth(i).focus();
          await page.keyboard.press("Enter");
        }
      }
      const total = await page.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>(".st-menu-sheet a[href], .st-menu-sheet button:not([disabled])")].filter(
            (el) => !el.closest("[hidden]"),
          ).length,
      );
      const seen = new Set<string>();
      // Twice round, so the wrap at both ends is crossed.
      for (let i = 0; i < total * 2 + 2; i++) {
        await page.keyboard.press(shift ? "Shift+Tab" : "Tab");
        const a = await active(page);
        expect(a.inSheet, `step ${i + 1}: focus leaked behind the sheet to ${a.tag} "${a.text}"`).toBe(true);
        seen.add(`${a.tag}:${a.text}`);
      }
      expect(seen.size, "Tab walked through the sheet, not stuck on one item").toBeGreaterThan(3);
    });
  }
});
