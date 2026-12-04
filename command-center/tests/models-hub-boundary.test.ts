/**
 * The Models hub's boundaries, read from the source.
 *
 * What would break: a hub control that writes through anything but the existing audited routes (a new route, a direct table
 * write, the Credits page's browser upsert of credit_prices while NIGHTSHIFT_OWNER_RPC is off); a customer's navigation or a
 * customer page linking to an owner-only page that carries vendor prices; a language missing a word, or Uzbek spelled with an
 * ASCII apostrophe.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "../lib/i18n/en";
import { ru } from "../lib/i18n/ru";
import { uz } from "../lib/i18n/uz";
import { navGroupsFor } from "../lib/navigation";

const ROOT = join(__dirname, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const p = join(dir, name);
    return statSync(join(ROOT, p)).isDirectory() ? walk(p) : /\.(tsx?|css)$/.test(name) ? [p] : [];
  });
}

/** Every file that is the hub itself. */
const HUB_FILES = [...walk("components/models-hub"), ...walk("app/owner/models"), "lib/models-hub.ts", "lib/models-hub-view.ts", "lib/server/models-hub.ts"];
/** The existing controls the hub mounts, each already posting to its own audited route. */
const REUSED = {
  "components/models/ModelAvailabilityBoard.tsx": ["/api/models/availability", "/api/models/terms"],
  "components/models/ModelSwitchBoard.tsx": ["/api/owner/model-switch"],
  "components/credits/OwnerPriceHistory.tsx": ["/api/owner/prices"],
};
const ALLOWED = ["/api/models/availability", "/api/owner/model-switch", "/api/models/terms", "/api/owner/prices", "/api/billing/refresh", "/api/owner-analytics/balance"];

describe("the hub writes only through the existing routes", () => {
  it("names no route but the six existing ones", () => {
    for (const f of HUB_FILES) {
      const routes = [...read(f).matchAll(/["'`](\/api\/[^"'`?#\s]*)/g)].map((m) => m[1]);
      for (const r of routes) expect(ALLOWED, `${f}: ${r}`).toContain(r);
    }
    for (const [f, routes] of Object.entries(REUSED)) {
      const found = [...new Set([...read(f).matchAll(/["'`](\/api\/[^"'`?#\s]*)/g)].map((m) => m[1]))];
      expect(found.sort(), f).toEqual([...routes].sort());
    }
  });

  it("never touches a table from the browser, and never the price list directly", () => {
    for (const f of HUB_FILES.filter((x) => !x.startsWith("lib/server/"))) {
      const src = read(f);
      expect(src, f).not.toMatch(/credit_prices/);
      expect(src, f).not.toMatch(/@\/lib\/supabase\/client/);
      expect(src, f).not.toMatch(/\.(upsert|insert|update|delete)\(/);
    }
    // The server loader only reads: no write verb on any table, no write function.
    const loader = read("lib/server/models-hub.ts");
    expect(loader).not.toMatch(/\.(upsert|insert|update|delete)\(/);
    expect(loader).not.toMatch(/rpc\("(owner_set|owner_delete|owner_restore|approve|set_|owner_analytics_balance_enter)/);
  });

  it("mounts the price editor only in its owner-RPC mode, behind the switch", () => {
    const detail = read("components/models-hub/HubDetail.tsx");
    const editors = [...detail.matchAll(/<CreditPricesEditor[^>]*\/>/g)].map((m) => m[0]);
    expect(editors.length).toBe(1);
    // rpc always given: in that mode the editor saves and deletes through /api/owner/prices and nothing else.
    for (const e of editors) expect(e).toMatch(/rpc=\{\{ maxRatio:/);
    expect(detail).toMatch(/doc\.priceEdit\.state === "on" && doc\.priceList !== null \? \(/);
    // The loader hands the editor a list only while editing is on.
    expect(read("lib/server/models-hub.ts")).toMatch(/priceList: edit\.priceEdit\.state === "on" \? prices\.prices : null/);
  });
});

describe("customers never get a way to the hub", () => {
  const CUSTOMER_NAV = ["components/SideNav.tsx", "lib/navigation.ts", ...walk("components/customer"), ...walk("components/navigation")];

  it("no customer navigation names it", () => {
    for (const f of CUSTOMER_NAV) {
      const src = read(f);
      expect(src, f).not.toMatch(/\/owner\/models|modelsHubHref|HubLink|models-hub/);
    }
    for (const g of navGroupsFor(false)) for (const item of g.items) expect(item.href).not.toMatch(/^\/owner/);
  });

  it("every page outside the Owner Console that links here asks the owner check first", () => {
    const linking = walk("app")
      .filter((f) => !f.startsWith("app/owner/"))
      .filter((f) => /HubLink|modelsHubHref|\/owner\/models/.test(read(f)));
    expect(linking.map((f) => relative(".", f)).sort()).toEqual(
      [
        "app/(app)/[channel]/billing/page.tsx",
        "app/(app)/[channel]/credits/page.tsx",
        "app/(app)/[channel]/models/page.tsx",
        "app/(app)/[channel]/owner-analytics/runway/page.tsx",
      ].sort(),
    );
    for (const f of linking) {
      const src = read(f);
      // ownerAccess() is owner_analytics_is_owner(): the same check the hub's own gate makes. The runway tab is owner-only as a whole.
      expect(src, f).toMatch(/\(await ownerAccess\(\)\) === "owner"|access !== "owner"\) return/);
    }
  });

  it("the public site and the customer Studio never mention it", () => {
    for (const dir of ["app/studio", "app/pricing", "app/solutions", "app/(concepts)", "components/site"]) {
      for (const f of walk(dir)) expect(read(f), f).not.toMatch(/\/owner\/models|HubLink|models-hub/);
    }
  });

  it("the availability board's per-model link is off unless the page says the owner is looking", () => {
    const board = read("components/models/ModelAvailabilityBoard.tsx");
    expect(board).toMatch(/hubLinks = false/);
    expect(board).toMatch(/\{hubLink && <HubLink/);
    expect(read("app/(app)/[channel]/models/page.tsx")).toMatch(/const hubOwner = operator && \(await ownerAccess\(\)\) === "owner";/);
  });
});

describe("the hub's words", () => {
  const keys = (o: object, p = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`])).sort();
  const leaves = (o: object): [string, string][] =>
    Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? leaves(v).map(([kk, vv]) => [`${k}.${kk}`, vv] as [string, string]) : [[k, String(v)]]));

  it("exist in all three languages, key for key, none empty", () => {
    expect(keys(ru.modelsHub)).toEqual(keys(en.modelsHub));
    expect(keys(uz.modelsHub)).toEqual(keys(en.modelsHub));
    for (const d of [en, ru, uz]) for (const [k, v] of leaves(d.modelsHub)) expect(v.trim(), k).not.toBe("");
    expect(ru.ownerConsole.nav.models).toBeTruthy();
    expect(uz.ownerConsole.sections.models.title).toBeTruthy();
  });

  it("keep every {placeholder} in every language", () => {
    const holes = (v: string) => [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const enMap = new Map(leaves(en.modelsHub));
    for (const d of [ru, uz]) for (const [k, v] of leaves(d.modelsHub)) expect(holes(v), k).toEqual(holes(enMap.get(k) ?? ""));
  });

  it("write Uzbek oʻ/gʻ with U+02BB and the tutuq with U+02BC, never an ASCII apostrophe", () => {
    const all = leaves(uz.modelsHub).map(([, v]) => v).join("\n");
    expect(all).not.toMatch(/[A-Za-z]'/);
    expect(all).not.toMatch(/[‘]/);
    expect(all).not.toMatch(/[oOgG][ʼ’](?=[a-z])/);
    expect(all).toContain("ʻ");
    expect(all).toContain("ʼ");
  });
});
