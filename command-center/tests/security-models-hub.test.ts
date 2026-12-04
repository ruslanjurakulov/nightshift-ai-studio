/**
 * Breach, PR #1268 (Owner Console Models hub): the attacks tried against /owner/models that are not already pinned by
 * tests/models-hub-boundary.test.ts, tests/models-hub-page.test.tsx and tests/security-owner-console.test.ts. All of them
 * failed against this PR; each test names what would let the attack through if it ever regressed.
 *
 *   MH-1  ?model= as an open redirect or a script: a hostile id must stay a query value on /owner/models.
 *   MH-2  the hub's server render reads no ?model= (no crafted value reaches a database read or a server log).
 *   MH-3  the vendor top-up link is never built from data (a javascript: or off-site href from a row or the URL).
 *   MH-4  the batched switch-OFF sweep stays bounded and stops on an answer that stops nothing.
 *   MH-5  the screenshot backend's owner answers (owner_analytics_is_owner true) are never imported by the app.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODELS_HUB_PATH, modelsHubHref } from "../lib/models-hub-view";
import { BILLED_PROVIDERS } from "../lib/billing";

const ROOT = join(__dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const p = join(dir, name);
    return statSync(join(ROOT, p)).isDirectory() ? walk(p) : /\.(tsx?|mjs|js)$/.test(name) ? [p] : [];
  });
}

describe("MH-1: a crafted ?model= never leaves /owner/models", () => {
  const hostile = [
    "//evil.example/x",
    "https://evil.example",
    "javascript:alert(1)",
    "../../api/owner/prices",
    "x&model=y#frag",
    "\"><script>alert(1)</script>",
    "%2F%2Fevil.example",
    " \u0000",
  ];
  it.each(hostile)("%s is one encoded query value on the hub's own path", (id) => {
    const href = modelsHubHref(id);
    const u = new URL(href, "https://app.local");
    expect(u.origin).toBe("https://app.local");
    expect(u.pathname).toBe(MODELS_HUB_PATH);
    expect([...u.searchParams.keys()]).toEqual(["model"]);
    expect(u.searchParams.get("model")).toBe(id);
    expect(u.hash).toBe("");
  });

  it("the client builds its own links with encodeURIComponent and renders the id only as text", () => {
    const hub = read("components/models-hub/ModelsHub.tsx");
    expect(hub).toMatch(/\?model=\$\{encodeURIComponent\(id\)\}/);
    expect(hub).toMatch(/\?model=\$\{encodeURIComponent\(m\.id\)\}/);
    for (const f of walk("components/models-hub")) expect(read(f), f).not.toMatch(/dangerouslySetInnerHTML|innerHTML\s*=/);
  });
});

describe("MH-2: the hub's server side never reads ?model=", () => {
  it("the page takes no searchParams and the loader takes no model argument", () => {
    const page = read("app/owner/models/page.tsx");
    expect(page).not.toMatch(/searchParams|SEARCH_HEADER/);
    expect(read("lib/server/models-hub.ts")).toMatch(/export async function loadModelsHub\(nowMs: number = Date\.now\(\)\)/);
  });
});

describe("MH-3: the vendor top-up link is a constant, never data", () => {
  it("every billing URL in the build is https (no javascript:, no relative, no protocol-relative)", () => {
    for (const p of BILLED_PROVIDERS) {
      if (p.billingUrl === null) continue;
      expect(new URL(p.billingUrl).protocol, p.id).toBe("https:");
    }
  });
  it("topUpUrl comes only from BILLED_PROVIDERS", () => {
    const src = read("lib/models-hub.ts");
    const sets = src.match(/topUpUrl:[^\n]*/g) ?? [];
    expect(sets).toEqual(["topUpUrl: billed?.billingUrl ?? null,"]);
    expect(src).toMatch(/const billed = billingId \? BILLED_PROVIDERS\.find/);
  });
});

describe("MH-4: the switch-OFF sweep the hub mounts cannot run away", () => {
  const board = read("components/models/ModelSwitchBoard.tsx");
  it("is capped, and stops when nothing is left or a call stopped nothing", () => {
    const cap = Number(board.match(/const MAX_SWEEP_CALLS = (\d+);/)?.[1]);
    expect(cap).toBeGreaterThan(0);
    expect(cap).toBeLessThanOrEqual(60);
    expect(board).toMatch(/for \(let call = 0; call < MAX_SWEEP_CALLS; call\+\+\)/);
    expect(board).toMatch(/if \(remaining <= 0 \|\| batch <= 0\) break;/);
    // A non-number answer is 0, which ends the loop: a forged {remaining:"999"} cannot keep it going.
    expect(board).toMatch(/const batch = typeof out\.data\.jobs_stopped === "number" \? out\.data\.jobs_stopped : 0;/);
  });
  it("the hub targets the switch rows the server read, not anything from the URL", () => {
    const detail = read("components/models-hub/HubDetail.tsx");
    expect(detail).toMatch(/scope="provider"\s+id=\{sw\.provider\.provider\}/);
    expect(detail).toMatch(/scope="model"\s+id=\{sw\.model\.id\}/);
    expect(detail).not.toMatch(/useSearchParams/);
  });
});

describe("MH-5: the screenshot backend's owner answers stay out of the app", () => {
  it("no app, lib, component or middleware file imports tools/visual-qa", () => {
    const files = [...walk("app"), ...walk("lib"), ...walk("components"), "middleware.ts"];
    for (const f of files) expect(read(f), f).not.toMatch(/from\s+["'][^"']*visual-qa|import\(\s*["'][^"']*visual-qa|fake-supabase\.mjs["']/);
  });
});
