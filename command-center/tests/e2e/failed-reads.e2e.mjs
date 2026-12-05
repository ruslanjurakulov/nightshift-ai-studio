#!/usr/bin/env node
/**
 * Browser check that a failed read stays a failure all the way to the screen (rule 5), through the real server
 * routes and supabase-js, not a mocked component: PR #1266's review fixes, Probe.
 *
 * The unit suites render each component with a failed read handed to it. What they cannot show is that a 500 from
 * PostgREST, read server-side by /api/account or a page, still arrives as "unknown" and never as "none" or a
 * Connect button. This script puts a small fault proxy between the app and the stand-in Supabase: the signed-in
 * session's (unsigned) token carries `pf` (names of tables/RPCs answered 500); everything else is passed through.
 *
 * At 360px, dark, en/ru/uz:
 * - account menu: Instagram/TikTok read failed -> their rows offer no Connect and say nothing ("—"), with a Retry;
 *   the channel list failed -> no "Connect" on the YouTube row; Retry after the read recovers shows "connected";
 * - notification bell: a failed read shows "!" and a different accessible name from the read-and-empty bell;
 * - Usage: a failed balance read hides Buy credits and says so with a Retry;
 * - Research on all-channels: a failed channel list is an error with a Retry, not "no channels";
 * - Owner Console: a failed owner check offers Try again and a way back to the Command Center.
 *
 *   PORT=54399 node tools/visual-qa/fake-supabase.mjs &
 *   cd command-center && NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54600 NEXT_PUBLIC_SUPABASE_ANON_KEY=visual-qa-not-a-key npx next build
 *   # Usage offers Buy credits only where packs are sold: placeholder Dodo test-mode values, never a real key (nothing
 *   # is bought; no checkout is opened), selling only to the fake's organization.
 *   PAYMENTS_PROVIDER=dodo DODO_PAYMENTS_ENV=test DODO_PAYMENTS_API_KEY=dodo_test_qaplaceholderqaplaceholder \
 *     DODO_METADATA_SECRET=qa-placeholder-qa-placeholder-qa-placeholder DODO_PRODUCT_STARTER=pdt_qaStarter1 \
 *     DODO_TEST_ORG_IDS=00000000-0000-4000-8000-0000000000b1 npx next start -p 3417 &
 *   node tests/e2e/failed-reads.e2e.mjs --base http://localhost:3417 --fake http://127.0.0.1:54399 --proxy 54600
 *
 * The app is built against the proxy's port (NEXT_PUBLIC_* is inlined at build time); this script starts the proxy.
 * Uses the preinstalled Chromium; never installs one. Exit 1 on any failed check. Not part of vitest. Reads only:
 * the fake refuses writes, and the proxy forwards nothing anywhere but the fake on 127.0.0.1.
 */
import { createRequire } from "node:module";
import http from "node:http";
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
const FAKE = String(arg("fake", "http://127.0.0.1:54399")).replace(/\/$/, "");
const PROXY_PORT = Number(arg("proxy", "54600"));
const PROXY = `http://127.0.0.1:${PROXY_PORT}`;
const { chromium } = createRequire(path.join(APP, "noop.js"))("playwright");
const { sessionCookie } = await import(path.join(REPO, "tools/visual-qa/fake-supabase.mjs"));
const exe = (() => {
  try {
    return statSync("/opt/pw-browsers/chromium").isFile() ? "/opt/pw-browsers/chromium" : undefined;
  } catch {
    return undefined;
  }
})();

function claimsOf(req) {
  const m = /^Bearer\s+[^.]+\.([^.]+)\./.exec(String(req.headers.authorization || ""));
  if (!m) return {};
  try {
    return JSON.parse(Buffer.from(m[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) || {};
  } catch {
    return {};
  }
}
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-expose-headers": "content-range" };
// The fake refuses every RPC it does not know with 403, channel_token_status included, which the app rightly reads as
// "connection unknown". `tok: "ok"` answers it with one connected channel so the ready state can be told apart.
const TOKEN_ROW = { channel_id: "night-owl", connected: true, youtube_channel_id: "UC_visual_qa_fake", youtube_channel_title: "Night Owl", google_account_email: null, scopes: [], connected_at: "2026-09-01T08:00:00Z", connected_by_email: null, revoked_at: null };
const proxy = http.createServer((req, res) => {
  const c = claimsOf(req);
  const name = (new URL(req.url, PROXY).pathname.match(/^\/rest\/v1\/(?:rpc\/)?([a-z_0-9]+)/) || [])[1];
  const fail = String(c.pf || "").split(",").filter(Boolean);
  if (name && fail.includes(name)) {
    res.writeHead(500, { "content-type": "application/json", ...CORS });
    return res.end(JSON.stringify({ code: "XX000", message: "failed-reads e2e: injected failure" }));
  }
  if (name === "channel_token_status" && c.tok === "ok") {
    res.writeHead(200, { "content-type": "application/json", ...CORS });
    return res.end(JSON.stringify([TOKEN_ROW]));
  }
  const body = [];
  req.on("data", (d) => body.push(d));
  req.on("end", () => {
    const up = http.request(FAKE + req.url, { method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", () => {
      res.writeHead(502);
      res.end();
    });
    up.end(Buffer.concat(body));
  });
});
await new Promise((resolve) => proxy.listen(PROXY_PORT, "127.0.0.1", resolve));

const browser = await chromium.launch({ executablePath: exe });
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  process.stdout.write(`${ok ? "ok  " : "FAIL"} ${what}\n`);
};

async function open(route, { loc, state = "sub62", extra = {}, width = 360 }) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: "dark", reducedMotion: "reduce", hasTouch: true, isMobile: true });
  const cookie = (x) => ({ ...sessionCookie(PROXY, state, 0, x), url: BASE });
  await context.addCookies([{ name: "chronos_locale", value: loc, url: BASE }, cookie(extra)]);
  const page = await context.newPage();
  await page.goto(BASE + route, { waitUntil: "load", timeout: 120_000 });
  await page.waitForTimeout(1500);
  return { context, page, resetSession: (x) => context.addCookies([cookie(x)]) };
}

/** The account menu's three platform rows: name, the line under it, and whether the row offers anything to press. */
async function accountRows(page) {
  await page.locator("header button[aria-haspopup=dialog]").last().click();
  await page.waitForTimeout(1500);
  return page.locator("[role=dialog]").last().evaluate((dlg) => {
    const out = {};
    for (const li of dlg.querySelectorAll("li")) {
      const lines = li.innerText.split("\n").map((s) => s.trim()).filter(Boolean);
      const platform = lines.find((l) => l === "YouTube" || l === "Instagram" || l === "TikTok");
      if (!platform || out[platform]) continue;
      out[platform] = { lines, actions: li.querySelectorAll("a, button").length };
    }
    return { rows: out, retry: [...dlg.querySelectorAll("button")].some((b) => b.previousElementSibling?.getAttribute("role") === "status") };
  });
}

try {
  for (const loc of ["en", "ru", "uz"]) {
    // ── account menu ──
    {
      const { context, page } = await open("/night-owl/home", { loc, extra: { tok: "ok" } });
      const { rows } = await accountRows(page);
      check(rows.YouTube?.lines.length === 3 && rows.YouTube.actions === 0, `${loc} account ready: YouTube row is the connected channel, nothing to press`);
      await context.close();
    }
    {
      const { context, page, resetSession } = await open("/night-owl/home", { loc, extra: { tok: "ok", pf: "social_accounts" } });
      const { rows, retry } = await accountRows(page);
      for (const p of ["Instagram", "TikTok"]) {
        check(rows[p]?.actions === 0 && rows[p]?.lines.includes("—"), `${loc} account social read failed: ${p} offers no Connect and claims nothing (got ${JSON.stringify(rows[p])})`);
      }
      check(retry, `${loc} account social read failed: a Retry beside the failure line`);
      // The read recovers: Retry re-reads instead of keeping the failure.
      await resetSession({ tok: "ok" });
      await page.locator("[role=dialog]").last().locator("[role=status] + button").click();
      await page.waitForTimeout(2000);
      const after = await page.locator("[role=dialog]").last().evaluate((d) => ({ status: !!d.querySelector("[role=status]"), dash: [...d.querySelectorAll("li")].some((li) => /^(Instagram|TikTok)\n—$/.test(li.innerText.trim())) }));
      check(!after.status && !after.dash, `${loc} account: Retry after the read recovers clears the failure`);
      await context.close();
    }
    {
      const { context, page } = await open("/night-owl/home", { loc, extra: { tok: "ok", pf: "channels" } });
      const { rows, retry } = await accountRows(page);
      check(rows.YouTube?.actions === 0 && rows.YouTube?.lines.includes("—"), `${loc} account channel list failed: YouTube row offers no Connect and is not "no channel" (got ${JSON.stringify(rows.YouTube)})`);
      check(retry, `${loc} account channel list failed: a Retry`);
      await context.close();
    }

    // ── notification bell ──
    const bellOf = async (extra) => {
      const { context, page } = await open("/night-owl/home", { loc, extra });
      // The visible header triggers that open a dialog are search, credits, the bell and the account menu, in that
      // order; the bell is the one before the account menu (the language picker is hidden at this width).
      const triggers = () => [...document.querySelectorAll("header button[aria-haspopup=dialog]")].filter((x) => x.getBoundingClientRect().width > 0);
      await page.waitForFunction(`(${triggers})().length >= 4`, null, { timeout: 15_000 }).catch(() => {});
      const bell = await page.evaluate(`(() => { const b = (${triggers})(); const el = b.length >= 4 ? b[b.length - 2] : null;
        return el ? { label: el.getAttribute("aria-label"), badge: (el.textContent || "").trim() } : null; })()`);
      await context.close();
      return bell;
    };
    const empty = await bellOf({ tok: "ok" });
    const failed = await bellOf({ tok: "ok", pf: "notifications" });
    check(empty?.badge === "" && failed?.badge === "!", `${loc} bell: empty read has no badge, failed read shows "!" (got ${JSON.stringify([empty, failed])})`);
    check(Boolean(failed?.label) && failed.label !== empty?.label, `${loc} bell: a failed read is named differently from an empty bell`);

    // ── usage: balance read failed ──
    // Buy credits exists only where the server sells packs, so the read-and-ok page must show it first; otherwise the
    // failure case would pass for the wrong reason.
    for (const [name, extra] of [["read", { tok: "ok" }], ["failed", { tok: "ok", pf: "credit_accounts" }]]) {
      const { context, page } = await open("/night-owl/usage", { loc, extra });
      const r = await page.evaluate(() => ({
        topups: !!document.querySelector('main a[href$="#topups"]'),
        alertRetry: [...document.querySelectorAll("main [role=alert][data-read-error]")].some((a) => a.querySelector("button, a")),
      }));
      if (name === "read") check(r.topups && !r.alertRetry, `${loc} usage balance read: Buy credits shown, no error (the server must sell packs, see the header)`);
      else check(!r.topups && r.alertRetry, `${loc} usage balance failed: no Buy credits, an error with a Retry (got ${JSON.stringify(r)})`);
      await context.close();
    }

    // ── research, all channels, channel list failed ──
    {
      const { context, page } = await open("/all-channels/research", { loc, extra: { tok: "ok", pf: "channels" } });
      const r = await page.evaluate(() => ({
        alert: [...document.querySelectorAll("main [role=alert][data-read-error]")].some((a) => a.querySelector("button, a")),
        addChannel: !!document.querySelector('main a[href$="/channels"]'),
      }));
      check(r.alert && !r.addChannel, `${loc} research all-channels list failed: error with Retry, no "add a channel" (got ${JSON.stringify(r)})`);
      await context.close();
    }

    // ── owner console: owner check failed ──
    {
      const { context, page } = await open("/owner", { loc, state: "owner", extra: { oc: "fail" } });
      const hrefs = await page.evaluate(() => [...document.querySelectorAll("a")].filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.getAttribute("href")));
      check(hrefs.includes("/owner") && hrefs.includes("/command-center"), `${loc} owner check failed: Try again and Back to the Command Center (got ${JSON.stringify(hrefs)})`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  proxy.close();
}
if (failures.length) {
  process.stdout.write(`\n${failures.length} failed\n`);
  process.exit(1);
}
process.stdout.write("\nall checks passed\n");
