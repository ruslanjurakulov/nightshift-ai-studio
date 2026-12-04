#!/usr/bin/env node
/**
 * Browser check of the Studio form against 0272's parameter parity (docs/studio/S9_PARAM_PARITY.md §6, "The form"), Probe on #1269.
 * The quote refuses what the worker would refuse; the form must never offer it, or a person is shown a key that only ever answers
 * with a refusal (or, worse, a price for a clip the worker then refuses after the hold):
 *
 *   G2  MiniMax H3 animating a picture keeps the picture's own shape: no shape control, and no aspect_ratio in the quote request.
 *   G3  MiniMax H3 needs words on i2v: a prompt of zero-width characters only is no words: Generate is disabled, the reason names
 *       the model (en / ru / uz), and no quote is asked for the blank words.
 *   G4  Luma Ray 3.2 animates a picture into 5 s clips only: the Length control offers 5 s and nothing else, and the quote asks 5.
 *   G5  Pikaframes needs the last picture: the end-frame picker is open, marked "needed", has no "Remove", says why, and nothing
 *       is priced until the last picture is chosen.
 *
 * Each runs at 360 px and 1440 px, in en, ru and uz, on the real /{channel}/create page served by `next start`.
 *
 * Models: the stand-in Supabase (tools/visual-qa/fake-supabase.mjs) knows only its own two QA models, so this script puts a small
 * proxy in front of it that answers model_registry and sellable_models() with the three registry entries above, projected from
 * schemas/model_registry.json the way sellable_models() projects them (inputs and limits whole). Everything else is the fake's.
 * /api/creative/quote is answered by page.route: nothing reaches a database, a vendor or a credit.
 *
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   npx next start -p 3417 &          (this script starts the fake on 54398 and the proxy on 54399 itself)
 *   node tests/e2e/studio-param-parity.e2e.mjs --base http://localhost:3417
 *
 * Uses the preinstalled Chromium (/opt/pw-browsers/chromium); never installs one. Exit 1 on any failed check. Not part of vitest.
 */
import { createRequire } from "node:module";
import { readFileSync, statSync } from "node:fs";
import http from "node:http";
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
const PROXY_PORT = Number(arg("proxy-port", "54399"));
const FAKE_PORT = Number(arg("fake-port", "54398"));
const PROXY = `http://127.0.0.1:${PROXY_PORT}`;
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie, startFakeSupabase } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));
const exe = (() => {
  try { return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined; } catch { return undefined; }
})();

// --- the three registry entries, as the database projects them -------------------------------------------------------------
const REGISTRY = JSON.parse(readFileSync(path.join(REPO, "schemas", "model_registry.json"), "utf8")).models;
const IDS = ["minimax-h3", "luma-ray-3.2", "pika-pikaframes"];
const entry = (id) => {
  const m = REGISTRY.find((x) => x.id === id);
  if (!m) throw new Error(`${id} is not in schemas/model_registry.json`);
  return m;
};
const ROWS = IDS.map((id) => ({ id, display_name: entry(id).display_name, capabilities: entry(id).capabilities, availability: "ga", verified_at: "2026-11-01T00:00:00Z" }));
const SELLABLE = IDS.map((id) => {
  const m = entry(id);
  return {
    id,
    capabilities: m.capabilities,
    entitlement: null,
    spec: {
      inputs: m.inputs, limits: m.limits, aspect_ratios: m.aspect_ratios, aspect_ratios_by_capability: m.aspect_ratios_by_capability,
      durations_s: m.durations_s, resolutions: m.resolutions, default_resolution: m.default_resolution, end_frame: m.end_frame,
      price_variants_by: m.pricing?.variants?.by, quality_tier: 3, speed_tier: 2,
    },
  };
});
// The data the checks below rely on: if the registry moves, this script must say so rather than pass on a different model.
const h3 = entry("minimax-h3");
if (!Array.isArray(h3.aspect_ratios_by_capability?.i2v) || h3.aspect_ratios_by_capability.i2v.length !== 0) throw new Error("minimax-h3 i2v is no longer shapeless (G2)");
if (!h3.inputs?.prompt_required?.includes("i2v")) throw new Error("minimax-h3 no longer needs words on i2v (G3)");
if (JSON.stringify(entry("luma-ray-3.2").limits?.durations_s_by_capability?.i2v) !== "[5]") throw new Error("luma-ray-3.2 i2v is no longer 5 s only (G4)");
if (entry("pika-pikaframes").inputs?.end_frame_required !== true) throw new Error("pika-pikaframes no longer needs an end frame (G5)");

const fake = await startFakeSupabase(FAKE_PORT);
const proxy = http.createServer((req, res) => {
  const u = new URL(req.url, PROXY);
  const json = (body) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method === "GET" && u.pathname === "/rest/v1/model_registry") return json(ROWS);
  if (u.pathname === "/rest/v1/rpc/sellable_models") { req.resume(); return json(SELLABLE); }
  const fwd = http.request({ host: "127.0.0.1", port: FAKE_PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${FAKE_PORT}` } }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  fwd.on("error", () => { res.writeHead(502); res.end(); });
  req.pipe(fwd);
});
await new Promise((r) => proxy.listen(PROXY_PORT, "127.0.0.1", r));

// --- copy, from lib/i18n/{en,ru,uz}.ts (gen.*, gen.blocked.*) -----------------------------------------------------------
const COPY = {
  en: { shape: "Shape", length: "Length", five: "5 s", needed: "needed", remove: "Remove end frame",
        motion: "MiniMax H3 needs a description of the motion: write what happens in the shot to see the price.",
        needEnd: "Choose the last picture to see the price.",
        endNote: "Pika 2.5 Pikaframes makes a clip between two pictures: choose the last one to see the price." },
  ru: { shape: "Формат", length: "Длина", five: "5 с", needed: "нужна", remove: "Убрать последний кадр",
        motion: "MiniMax H3 нужно описание движения: напишите, что происходит в кадре, чтобы увидеть цену.",
        needEnd: "Выберите последнюю картинку, чтобы увидеть цену.",
        endNote: "Pika 2.5 Pikaframes делает ролик между двумя картинками: выберите последнюю, чтобы увидеть цену." },
  uz: { shape: "Shakl", length: "Davomiylik", five: "5 s", needed: "kerak", remove: "Oxirgi kadrni olib tashlash",
        motion: "MiniMax H3 uchun harakat tavsifi kerak: narxni koʻrish uchun kadrda nima boʻlishini yozing.",
        needEnd: "Narxni koʻrish uchun oxirgi rasmni tanlang.",
        endNote: "Pika 2.5 Pikaframes ikki rasm orasida rolik yasaydi: narxni koʻrish uchun oxirgisini tanlang." },
};
const SLUG = "night-owl";
const PICTURE = "0c000000-0000-4000-8000-0000000000a1"; // the fake's "Fox at dawn" (CANVAS_ASSETS, session state "low")
const url = (model) => `/${SLUG}/create?tool=i2v&source=${PICTURE}&model=${model}`;
const VIEWS = [{ width: 360, height: 780 }, { width: 1440, height: 900 }];
const ZW = "​​⁠﻿"; // zero-width only: btrim() and String.trim() both see words here (BR-0272-01)

const browser = await chromium.launch({ executablePath: exe, args: ["--no-sandbox"] });
const bad = [];
const lines = [];
let checks = 0;
const expectThat = (ok, what) => { checks += 1; if (!ok) bad.push(what); };

async function open(v, locale, model) {
  const phone = v.width < 700;
  const ctx = await browser.newContext({ viewport: v, colorScheme: "dark", reducedMotion: "reduce", isMobile: phone, hasTouch: phone });
  await ctx.addCookies([{ name: "chronos_locale", value: locale, url: BASE }, { ...sessionCookie(PROXY, "low"), url: BASE }]);
  await ctx.addInitScript(() => { try { window.sessionStorage.clear(); window.localStorage.clear(); } catch { /* none */ } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const quotes = [];
  await page.route("**/api/creative/quote", async (r) => {
    quotes.push(JSON.parse(r.request().postData() || "{}"));
    await r.fulfill({ json: { quote: { credits: 1 } } });
  });
  await page.goto(`${BASE}${url(model)}`, { waitUntil: "load", timeout: 120_000 });
  const name = page.getByTestId("gen-model-name").first();
  await name.waitFor({ state: "attached", timeout: 60_000 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${model}-${locale}-${v.width}.png`, fullPage: true });
  // The Generate key: the only PriceButton described by the panel's status line.
  const key = page.locator('button[aria-describedby^="gen-status"]').first();
  const box = page.locator("textarea").first();
  return { ctx, page, errors, quotes, name, key, box };
}
const settle = (page) => page.waitForTimeout(900); // the panel debounces its quote; this outlasts it
const overflowOf = (page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const v of VIEWS) {
  for (const locale of ["en", "ru", "uz"]) {
    const c = COPY[locale];
    const at = `${locale}@${v.width}`;

    // G2 + G3: MiniMax H3, i2v.
    {
      const s = await open(v, locale, "minimax-h3");
      expectThat((await s.name.textContent() ?? "").includes("MiniMax H3"), `${at} h3: the picked model is not MiniMax H3 (the link's model was dropped)`);
      expectThat((await s.page.getByRole("group", { name: c.shape, exact: true }).count()) === 0, `${at} h3: a Shape control is offered for i2v`);
      await s.box.fill("a slow push in on the fox");
      await settle(s.page);
      const last = s.quotes.at(-1);
      expectThat(!!last, `${at} h3: no quote was asked for words that are there`);
      if (last) {
        expectThat(last.model === "minimax-h3" && last.capability === "i2v", `${at} h3: quote asked for ${last.model}/${last.capability}`);
        expectThat(!("aspect_ratio" in (last.params ?? {})), `${at} h3: the quote request carries aspect_ratio=${last.params?.aspect_ratio}`);
      }
      expectThat(await s.key.isEnabled(), `${at} h3: Generate is disabled with words and a price`);
      const before = s.quotes.length;
      await s.box.fill(ZW);
      await settle(s.page);
      expectThat(await s.key.isDisabled(), `${at} h3: Generate is enabled on zero-width-only words`);
      expectThat(await s.page.getByText(c.motion, { exact: true }).first().isVisible().catch(() => false), `${at} h3: the need-words reason is not shown in ${locale}`);
      expectThat(s.quotes.length === before, `${at} h3: ${s.quotes.length - before} quote(s) asked for zero-width-only words`);
      const ov = await overflowOf(s.page);
      expectThat(ov <= 0, `${at} h3: ${ov}px horizontal overflow`);
      expectThat(!s.errors.length, `${at} h3: page errors: ${s.errors.join(" | ")}`);
      lines.push(`${at} h3: quotes=${s.quotes.length} overflow=${ov}`);
      await s.ctx.close();
    }

    // G4: Luma Ray 3.2, i2v: 5 s only.
    {
      const s = await open(v, locale, "luma-ray-3.2");
      expectThat((await s.name.textContent() ?? "").includes("Luma Ray 3.2"), `${at} luma: the picked model is not Luma Ray 3.2`);
      const group = s.page.getByRole("group", { name: c.length, exact: true }).first();
      const shown = (await group.count()) ? await group.getByRole("button").allInnerTexts() : [];
      // A select (more than six lengths) would also be a failure here: Luma i2v offers exactly one.
      expectThat(shown.length === 1 && shown[0].trim().split("\n").at(-1).trim() === c.five, `${at} luma: lengths offered ${JSON.stringify(shown)}, want only ${c.five}`);
      await s.box.fill("the fox turns its head");
      await settle(s.page);
      const last = s.quotes.at(-1);
      expectThat(!!last && last.params?.duration_s === 5, `${at} luma: quote asked duration_s=${last?.params?.duration_s}`);
      expectThat(s.quotes.every((q) => q.params?.duration_s === 5), `${at} luma: some quote asked a length other than 5 s`);
      const ov = await overflowOf(s.page);
      expectThat(ov <= 0, `${at} luma: ${ov}px horizontal overflow`);
      expectThat(!s.errors.length, `${at} luma: page errors: ${s.errors.join(" | ")}`);
      lines.push(`${at} luma: lengths=${JSON.stringify(shown)} quotes=${s.quotes.length}`);
      await s.ctx.close();
    }

    // G5: Pikaframes needs its last picture.
    {
      const s = await open(v, locale, "pika-pikaframes");
      expectThat((await s.name.textContent() ?? "").includes("Pikaframes"), `${at} pika: the picked model is not Pikaframes`);
      const end = s.page.getByTestId("gen-end-frame").first();
      expectThat((await end.count()) === 1, `${at} pika: no end-frame block`);
      if (await end.count()) {
        const text = await end.innerText();
        expectThat(text.includes(c.needed), `${at} pika: the end frame is not marked "${c.needed}"`);
        expectThat(text.includes(c.endNote), `${at} pika: the end-frame note does not say why`);
        expectThat((await end.getByRole("button", { name: c.remove, exact: true }).count()) === 0, `${at} pika: a "${c.remove}" button is offered`);
      }
      await s.box.fill("the fox walks to the gate");
      await settle(s.page);
      expectThat(await s.key.isDisabled(), `${at} pika: Generate is enabled without the last picture`);
      expectThat(await s.page.getByText(c.needEnd, { exact: true }).first().isVisible().catch(() => false), `${at} pika: need_end_frame is not shown in ${locale}`);
      expectThat(s.quotes.length === 0, `${at} pika: ${s.quotes.length} quote(s) asked without the last picture`);
      const ov = await overflowOf(s.page);
      expectThat(ov <= 0, `${at} pika: ${ov}px horizontal overflow`);
      expectThat(!s.errors.length, `${at} pika: page errors: ${s.errors.join(" | ")}`);
      lines.push(`${at} pika: quotes=${s.quotes.length} overflow=${ov}`);
      await s.ctx.close();
    }
  }
}
await browser.close();
proxy.close();
fake.close();
console.log(lines.join("\n"));
if (bad.length) {
  console.error(`\nFAIL (${bad.length} of ${checks})\n${bad.join("\n")}`);
  process.exit(1);
}
console.log(`\nok: ${checks} checks`);
