import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Vendor sweep 4, the gates at runtime. The PR pins each configHints() call to its gate in the page SOURCE (D6 in
 * security-vendor-sweep4-env-names.test.tsx) because, without a Supabase session, a page stops before its hint and a render
 * test would pass for the wrong reason. Here the session is faked instead (a signed-in user, and the database's own answers
 * to is_platform_admin / owner_analytics_is_owner), and the REAL gates run: isOperator, guardOperatorPage and
 * requireOwnerConsole from lib/auth/org-roles.ts and lib/server/owner-console.ts are not mocked.
 *
 * What would break: a page that hands a member (or an operator whose check failed) a sentence naming one of our
 * configuration variables, in its text or in a prop a client component receives (which is what the RSC payload carries);
 * an operator page that lost its hint; config-hints.ts becoming importable from a client bundle.
 */
const s = vi.hoisted(() => ({
  user: { id: "u-1", email: "m@example.test" } as { id: string; email: string } | null,
  // The database's answers, per RPC; an Error makes the RPC fail (a lookup that could not be made).
  rpc: {} as Record<string, unknown>,
  orgRole: "viewer" as string,
  signing: false,
}));

vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "x" }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (p: string) => `/qa${p}` }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));

/** A stand-in for the signed-in person's Supabase client: rpc answers from `s.rpc`, every table read is empty. */
function fakeSupabase() {
  const empty = { data: [], error: null };
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "gte", "lte", "is", "neq"]) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.single = async () => ({ data: null, error: null });
  chain.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(empty).then(ok, bad);
  return {
    rpc: async (name: string) => {
      const v = s.rpc[name];
      if (v instanceof Error) return { data: null, error: { code: "XX000", message: v.message } };
      return { data: v ?? null, error: null };
    },
    from: () => chain,
    auth: { getUser: async () => ({ data: { user: s.user }, error: null }) },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(), getUser: async () => s.user }));
vi.mock("@/lib/orgs-server", () => ({
  getOrgContext: async () => ({ supported: true, current: { id: "org-1", name: "Acme", role: s.orgRole, is_default: false }, orgs: [] }),
}));
// The second factor is its own suite's (admin-mfa tests); here it must not stand between the gate and the page.
vi.mock("@/lib/security/admin-mfa-server", () => ({
  adminMfaMode: () => "off",
  readMfaState: async () => null,
  logPasswordOnlyAdmin: () => {},
}));
// The platform role (app_members): the owner for the operator, nothing for a member. Model keys asks it after the guard.
vi.mock("@/lib/auth/roles", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/roles")>()),
  requireRole: async () => (s.rpc.is_platform_admin === true ? "owner" : null),
  resolvePlatformRole: async () => (s.rpc.is_platform_admin === true ? "owner" : null),
}));

// Each page's own reads, as "nothing here" answers: what is under test is the gate in front of the hint, not the reads.
vi.mock("@/lib/server/model-switch", () => ({ modelSwitchOn: () => false, readModelSwitches: async () => ({ status: "not_enabled" }) }));
vi.mock("@/lib/server/model-discovery", () => ({
  readCustomerModels: async () => ({ status: "ok", models: [], pricesRead: true, probesRead: true }),
  readOperatorModels: async () => ({ status: "ok", models: [], pricesRead: true, probesRead: true }),
}));
vi.mock("@/lib/server/model-keys", () => ({ modelKeysOn: () => false }));
vi.mock("@/lib/server/media", () => ({
  loadMediaLibrary: async () => ({ available: true, assets: [], folders: [], uploads: [], host: { media: true, staging: true, signing: s.signing } }),
}));
vi.mock("@/lib/server/ai-tools", () => ({ loadAiToolAvailability: async () => null, loadImproveModels: async () => null }));
vi.mock("@/lib/server/credits", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/credits")>()),
  creditsEnforced: false,
  readCreditAccount: async () => ({ supported: true, failed: false, hasRow: true, account: { balance: 100, reserved: 0 } }),
  readCreditPrices: async () => ({ supported: true, failed: false, prices: {} }),
  readCreditPriceList: async () => ({ supported: true, failed: false, prices: {} }),
}));
vi.mock("@/lib/server/plans", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/plans")>()),
  readPlanCatalog: async () => ({ state: "unsupported" }),
  readBillingSummary: async () => ({ state: "unsupported" }),
  readCreditLots: async () => ({ state: "unsupported" }),
}));
vi.mock("@/lib/creative/registry", async (orig) => ({
  ...(await orig<typeof import("@/lib/creative/registry")>()),
  readSellableModels: async () => ({ status: "not_enabled" }),
}));
vi.mock("@/lib/server/friend-invites", () => ({ readMyInvite: async () => ({ state: "unsupported" }), readInviteAdmin: async () => ({ state: "unsupported" }) }));
vi.mock("@/lib/server/referrals", () => ({ readReferralAdmin: async () => ({ state: "unsupported" }) }));
vi.mock("@/lib/server/usage", () => ({ readUsageSummary: async () => ({ state: "unsupported" }) }));
vi.mock("@/lib/server/owner-rpc", () => ({ ownerRpcOn: () => false }));
vi.mock("@/lib/server/payments", () => ({ paymentsProvider: () => "paddle", paddleTestOrgs: () => new Set(), paddleClientFor: () => null }));
vi.mock("@/lib/server/models-hub", () => ({
  loadModelsHub: async () => ({
    state: "ok",
    doc: { asOf: "2026-12-05T00:00:00Z", models: [{ id: "m1" }], reads: {} },
  }),
}));

import * as ENV from "@/lib/server/config-env";
import { configHints } from "@/lib/server/config-hints";
import ModelsPage from "@/app/(app)/[channel]/models/page";
import CreditsPage from "@/app/(app)/[channel]/credits/page";
import LibraryPage from "@/app/(app)/[channel]/library/page";
import ModelKeysPage from "@/app/(app)/[channel]/model-keys/page";
import ProvidersPage from "@/app/(app)/[channel]/providers/page";
import OwnerModelsHub from "@/app/owner/models/page";

const NAMES: string[] = Object.values(ENV as Record<string, unknown>).filter((v): v is string => typeof v === "string");
const NAME_RE = new RegExp(`(?<![A-Za-z0-9_])(?:${NAMES.map((n) => (n.endsWith("_") ? n : `${n}(?![A-Za-z0-9_])`)).join("|")})`);
const HINTS = configHints("en")!;

/** Every string a server page's element tree holds: its text and every prop of every element, client components included. */
function strings(node: unknown, out: string[] = [], seen = new Set<unknown>()): string[] {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object" && !seen.has(node)) {
    seen.add(node);
    if (Array.isArray(node)) for (const n of node) strings(n, out, seen);
    else if ("props" in node) strings((node as { props: unknown }).props, out, seen);
    else for (const v of Object.values(node)) strings(v, out, seen);
  }
  return out;
}
/** The names of the components a tree hands props to (the client components the RSC payload would address). */
function typeNames(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) for (const n of node) typeNames(n, out);
  else if (node && typeof node === "object" && "props" in node) {
    const el = node as { type: unknown; props: { children?: unknown } };
    if (typeof el.type === "function") out.push((el.type as { name?: string }).name ?? "");
    typeNames(el.props.children, out);
  }
  return out;
}
const text = (tree: unknown) => strings(tree).join("\n");
const namesIn = (tree: unknown) => strings(tree).filter((x) => NAME_RE.test(x));

/** The digest Next's notFound() throws with: the page answered the 404 and nothing after the gate ran. */
async function notFoundOf(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e as { digest?: string },
  );
  return String(err?.digest ?? "");
}

const asMember = () => {
  s.rpc = { is_platform_admin: false, owner_analytics_is_owner: false };
  s.orgRole = "owner"; // the OWNER of a customer workspace: the most a customer can be, and still not our operator
};
const asOperator = () => {
  s.rpc = { is_platform_admin: true, owner_analytics_is_owner: true };
  s.orgRole = "owner";
};

beforeEach(() => {
  s.user = { id: "u-1", email: "m@example.test" };
  s.signing = false;
  asMember();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});

describe("control: the name pattern knows the hints it guards", () => {
  it("every sentence used below names at least one variable", () => {
    for (const h of [HINTS.modelSwitchOff, HINTS.credits.enforcedOff, HINTS.mediaNoSigning, HINTS.modelKeysOff, HINTS.modelsHub.switchOff, HINTS.providers.ytSetup]) {
      expect(h).toMatch(NAME_RE);
    }
  });
});

describe("Models (?view=switch, the server switch off): the real isOperator decides", () => {
  const page = async (view = "switch") => (await ModelsPage({ searchParams: Promise.resolve({ view }) })) as ReactElement;

  it("a customer workspace's owner asking for the switch view gets the browse view, with no variable name in it", async () => {
    const tree = await page();
    expect(namesIn(tree)).toEqual([]);
    expect(text(tree)).not.toContain(HINTS.modelSwitchOff);
  });

  it("an operator whose admin lookup FAILED is not an operator: no name (fail closed)", async () => {
    s.rpc = { is_platform_admin: new Error("timeout"), owner_analytics_is_owner: new Error("timeout") };
    expect(namesIn(await page())).toEqual([]);
  });

  it("the operator is told which server switch is off", async () => {
    asOperator();
    expect(text(await page())).toContain(HINTS.modelSwitchOff);
  });
});

describe("Credits: the operator tools' hints follow is_platform_admin, the database's answer", () => {
  it("a member's page carries no variable name, in text or in any client component's props", async () => {
    const tree = await CreditsPage();
    // The page really rendered past its early returns (the ledger is drawn after every read), not a "not migrated" note.
    expect(typeNames(tree)).toContain("CreditActivity");
    expect(namesIn(tree)).toEqual([]);
  });

  it("is_platform_admin erroring is not a yes: no name", async () => {
    s.rpc = { is_platform_admin: new Error("boom"), owner_analytics_is_owner: false };
    expect(namesIn(await CreditsPage())).toEqual([]);
  });

  it("the platform admin is told credits are not enforced, by the variable's name", async () => {
    asOperator();
    expect(text(await CreditsPage())).toContain(HINTS.credits.enforcedOff);
  });
});

describe("Library (previews unsigned): noSigningHint reaches MediaLibrary only for the operator", () => {
  const page = async () => (await LibraryPage({ searchParams: Promise.resolve({}) })) as ReactElement;
  const libProps = (tree: ReactElement) => (tree.props as { children: ReactElement[] }).children[1].props as Record<string, unknown>;

  it("a member: the prop is null and no name is anywhere in the tree", async () => {
    const tree = await page();
    expect(libProps(tree).noSigningHint).toBeNull();
    expect(namesIn(tree)).toEqual([]);
  });

  it("signed out (the session expired mid-visit): no name", async () => {
    s.user = null;
    s.rpc = { is_platform_admin: true, owner_analytics_is_owner: true }; // a stale answer must not outlive the session
    expect(libProps(await page()).noSigningHint).toBeNull();
  });

  it("the operator: the prop names the signing variable", async () => {
    asOperator();
    expect(libProps(await page()).noSigningHint).toBe(HINTS.mediaNoSigning);
  });

  it("the operator, with signing configured: nothing to explain, no hint", async () => {
    asOperator();
    s.signing = true;
    expect(libProps(await page()).noSigningHint).toBeNull();
  });
});

describe("guardOperatorPage and requireOwnerConsole, unmocked: a member never reaches the hint", () => {
  it("Model API keys: a member gets the 404; the operator gets the switch's name", async () => {
    expect(await notFoundOf(ModelKeysPage())).toMatch(/404/);
    asOperator();
    expect(text(await ModelKeysPage())).toContain(HINTS.modelKeysOff);
  });

  it("Providers: a member gets the 404; the operator's page names the OAuth variables", async () => {
    const page = () => ProvidersPage({ params: Promise.resolve({ channel: "qa" }), searchParams: Promise.resolve({ yt: "not_configured" }) });
    expect(await notFoundOf(page())).toMatch(/404/);
    asOperator();
    expect(text(await page())).toContain(HINTS.providers.ytSetup);
  });

  it("Providers, signed out: redirected to /login before anything is read", async () => {
    s.user = null;
    const err = (await ProvidersPage({ params: Promise.resolve({ channel: "qa" }), searchParams: Promise.resolve({}) }).catch((e) => e)) as { digest?: string };
    expect(String(err?.digest)).toContain("/login");
  });

  it("Owner Console models hub: a platform admin who is not the owner gets the 404; the owner's hub gets the hints", async () => {
    s.rpc = { is_platform_admin: true, owner_analytics_is_owner: false };
    expect(await notFoundOf(OwnerModelsHub())).toMatch(/404/);
    asOperator();
    const tree = (await OwnerModelsHub()) as ReactElement;
    expect(text(tree)).toContain(HINTS.modelsHub.switchOff);
  });
});

// ─── config-hints.ts in a client bundle ─────────────────────────────────────────────────────────────────────────────

describe("config-hints.ts cannot be imported in a client environment", () => {
  const CC = process.cwd();
  // vitest.config.ts aliases server-only to its empty module for every test, so the guard is exercised here the way a
  // bundler would: resolve the package without the react-server condition, as a browser bundle does.
  const bundle = async (conditions: string[]) => {
    const out = await build({
      entryPoints: [path.join(CC, "lib/server/config-hints.ts")],
      bundle: true,
      write: false,
      platform: "browser",
      format: "iife",
      conditions,
      absWorkingDir: CC,
      tsconfig: path.join(CC, "tsconfig.json"),
      logLevel: "silent",
    });
    return out.outputFiles[0].text;
  };

  it("a browser bundle of it throws on load, with server-only's own message", async () => {
    const code = await bundle([]);
    expect(() => runInNewContext(code, {})).toThrow(/cannot be imported from a Client Component/);
  });

  it("control: the same bundle under the react-server condition loads", async () => {
    const code = await bundle(["react-server"]);
    expect(() => runInNewContext(code, {})).not.toThrow();
  });

  it("config-env.ts carries the same guard, and no 'use client' module imports either", () => {
    for (const f of ["lib/server/config-hints.ts", "lib/server/config-env.ts"]) {
      expect(readFileSync(path.join(CC, f), "utf8")).toMatch(/^import "server-only";/);
    }
    const offenders: string[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (name === "node_modules" || name.startsWith(".")) continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name)) {
          const src = readFileSync(p, "utf8");
          if (/^\s*["']use client["']/.test(src) && /^\s*import\s+(?!type\b)[^;]*["']@\/lib\/server\/config-(?:hints|env)["']/m.test(src)) offenders.push(path.relative(CC, p));
        }
      }
    };
    for (const d of ["app", "components", "lib"]) walk(path.join(CC, d));
    expect(offenders).toEqual([]);
  });
});

// ─── the real bundle checks, on the real build ──────────────────────────────────────────────────────────────────────

// Runs only when a `next build` output is present (CI's frontend job builds first). A missing build is reported as a
// failure of nothing; the checks are CI's own step as well.
const built = existsSync(path.join(process.cwd(), ".next", "app-build-manifest.json"));
describe.runIf(built)("the real vendor-bundle-check and public-bundle-check pass on this build", () => {
  for (const script of ["vendor-bundle-check.mjs", "public-bundle-check.mjs"]) {
    it(script, () => {
      const r = spawnSync(process.execPath, [path.join(process.cwd(), "scripts", script)], { cwd: process.cwd(), encoding: "utf8" });
      expect(r.status, `${r.stdout}${r.stderr}`.slice(-2000)).toBe(0);
    }, 120_000);
  }

  it("no static chunk names one of our configuration variables (independently of the script's own reading)", () => {
    const dir = path.join(process.cwd(), ".next", "static", "chunks");
    const hits: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = path.join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith(".js") && NAME_RE.test(readFileSync(p, "utf8"))) hits.push(path.relative(dir, p));
      }
    };
    walk(dir);
    expect(hits).toEqual([]);
  }, 120_000);
});
