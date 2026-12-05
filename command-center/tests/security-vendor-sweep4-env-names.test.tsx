// @vitest-environment jsdom
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Vendor sweep 4: our deployment's configuration NAMES (GITHUB_SECRETS_TOKEN, MEDIA_URL_SECRET, NIGHTSHIFT_MODEL_SWITCH, …,
 * lib/server/config-env.ts) were in the shared dictionary, the static chunk every signed-in page loads, in setup sentences on a
 * dozen screens. Names, not values; still our infrastructure's, which a customer can neither set nor needs.
 *
 * What would break: a dictionary sentence that names one again (D1), the guard not knowing one (D3, which runs the real
 * scripts/vendor-bundle-check.mjs on a stand-in build: on the base commit the old sentences passed it), a page handing a
 * customer the operator's sentence (D4), or a screen that shows the operator's sentence to nobody (D5).
 */
const h = vi.hoisted(() => ({ operator: false, guard: true }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "x" }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (p: string) => `/qa${p}` }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => null, getUser: async () => null }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => null }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: async () => ({ supported: true, current: { id: "org-1", is_default: false, role: "owner" } }) }));
vi.mock("@/lib/auth/org-roles", () => ({
  resolveCurrentOrgRole: async () => "owner",
  isOperator: async () => h.operator,
  guardOperatorPage: async () => h.guard,
}));
vi.mock("@/lib/auth/roles", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/roles")>()), requireRole: async () => null }));
vi.mock("@/lib/server/google-oauth", () => ({ isGoogleOAuthConfigured: false }));
vi.mock("@/lib/server/social-oauth", () => ({ socialConnectOpen: () => false }));
vi.mock("@/lib/server/github-secrets", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/github-secrets")>()),
  isGithubConfigured: false,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/qa/providers" }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/qa${p}` }));

import * as ENV from "@/lib/server/config-env";
import { configHints } from "@/lib/server/config-hints";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";
import { I18nProvider } from "@/lib/i18n/context";
import ProvidersPage from "@/app/(app)/[channel]/providers/page";
import NewChannelPage from "@/app/(app)/[channel]/channels/new/page";
import { ProvidersBoard } from "@/components/providers/ProvidersBoard";
import { ChannelTokenPanel } from "@/components/channels/ChannelTokenPanel";

const NAMES: string[] = Object.values(ENV as Record<string, unknown>).filter((v): v is string => typeof v === "string");
// A whole name, or a prefix as the start of one; not a longer name that merely ends in one of ours.
const NAME_RE = new RegExp(`(?<![A-Za-z0-9_])(?:${NAMES.map((n) => (n.endsWith("_") ? n : `${n}(?![A-Za-z0-9_])`)).join("|")})`);

function leaves(node: unknown, at: string, out: Array<[string, string]>) {
  if (typeof node === "string") out.push([at, node]);
  else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) leaves(v, at ? `${at}.${k}` : k, out);
}

/** Every string a server page's tree holds (its text and its props, which is what the RSC payload would carry). */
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

function propsOf(node: ReactNode, name: string): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = propsOf(n, name);
      if (hit) return hit;
    }
    return null;
  }
  if (node && typeof node === "object" && "props" in node) {
    const el = node as ReactElement<{ children?: ReactNode } & Record<string, unknown>>;
    if (typeof el.type === "function" && (el.type as { name?: string }).name === name) return el.props;
    return propsOf(el.props.children, name);
  }
  return null;
}

beforeEach(() => {
  h.operator = false;
  h.guard = true;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("D1: the shared dictionaries name none of our configuration variables", () => {
  it("config-env.ts lists the names Breach found, and more than a handful (the guard reads this file)", () => {
    for (const n of ["GITHUB_SECRETS_TOKEN", "GITHUB_SECRETS_REPO", "PAYMENTS_PROVIDER", "DODO_PAYMENTS_API_KEY", "DODO_TEST_ORG_IDS", "MEDIA_URL_SECRET", "RESEND_API_KEY", "SLACK_WEBHOOK_URL", "TELEGRAM_CHANNEL_BOT_TOKEN", "GOOGLE_OAUTH_CLIENT_SECRET", "NIGHTSHIFT_MODEL_KEYS", "NIGHTSHIFT_MODEL_SWITCH", "NIGHTSHIFT_OWNER_RPC"]) {
      expect(NAMES).toContain(n);
    }
    expect(NAMES.length).toBeGreaterThanOrEqual(18);
  });

  it.each([
    ["en", en],
    ["ru", ru],
    ["uz", uz],
  ] as const)("%s: no sentence of the whole dictionary (sub-dictionaries included) names one", (_l, dict) => {
    const all: Array<[string, string]> = [];
    leaves(dict, "", all);
    const hits = all.filter(([, text]) => NAME_RE.test(text)).map(([p]) => p);
    expect(hits).toEqual([]);
  });

  // The test above only knows the names config-env.ts lists, so a sentence naming a variable nobody added there passed it:
  // the Models hub's price note named NIGHTSHIFT_OWNER_RPC through the first round of this sweep. This one goes by shape,
  // so a new name fails here until it is either moved to config-hints.ts (and listed in config-env.ts) or shown below not to
  // be one of our variables.
  // Doc names pass only as a doc path (docs/X.md): the same word bare would read as a variable, and could become one.
  const DOC_NAMES = new Set(["ADMIN_MFA", "MODEL_SWITCH", "SOCIAL_SETUP"]);
  const NOT_OUR_VARIABLES: Record<string, string> = {
    SELF_ONLY: "TikTok's own privacy level, which the customer sees in TikTok",
  };
  const asDocPath = (text: string, at: number, name: string) =>
    /(?<![\w/])docs\/(?:[a-z0-9_-]+\/)*$/.test(text.slice(0, at)) && text.startsWith(".md", at + name.length);
  it.each([
    ["en", en],
    ["ru", ru],
    ["uz", uz],
  ] as const)("%s: no sentence names anything shaped like an environment variable (NIGHTSHIFT_*, *_API_KEY, *_URL, …)", (_l, dict) => {
    const all: Array<[string, string]> = [];
    leaves(dict, "", all);
    const hits: string[] = [];
    for (const [at, text] of all) {
      for (const m of text.matchAll(/(?<![A-Za-z0-9_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+_?/g)) {
        // NEXT_PUBLIC_* are in the browser by design (Next.js inlines them), so naming one gives nothing away.
        if (m[0].startsWith("NEXT_PUBLIC_") || m[0] in NOT_OUR_VARIABLES) continue;
        if (DOC_NAMES.has(m[0]) && asDocPath(text, m.index ?? 0, m[0])) continue;
        hits.push(`${at}: ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("a doc name passes only as a doc path", () => {
    expect(asDocPath("see docs/MODEL_SWITCH.md", 9, "MODEL_SWITCH")).toBe(true);
    expect(asDocPath("(docs/security/ADMIN_MFA.md)", 15, "ADMIN_MFA")).toBe(true);
    expect(asDocPath("set MODEL_SWITCH=on", 4, "MODEL_SWITCH")).toBe(false);
  });

  it("the shape check would have caught the price note as it was", () => {
    const old = "Price editing here needs the owner RPC switch (NIGHTSHIFT_OWNER_RPC). Until it is on, the price is read-only here.";
    expect(old.match(/(?<![A-Za-z0-9_])[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+_?/g)).toEqual(["NIGHTSHIFT_OWNER_RPC"]);
    expect(NAMES).toContain("NIGHTSHIFT_OWNER_RPC");
  });

  it("each name is one our server or pipeline really reads (a renamed variable would leave the guard watching a dead name)", () => {
    const cc = process.cwd();
    const repo = path.dirname(cc);
    const skip = new Set(["config-env.ts", "config-hints.ts"]);
    const files: string[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (name === "node_modules" || name === "i18n" || name.startsWith(".")) continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(?:ts|tsx|py)$/.test(name) && !skip.has(name)) files.push(p);
      }
    };
    for (const d of [path.join(cc, "lib"), path.join(cc, "app"), path.join(repo, "modules"), path.join(repo, "tools")]) walk(d);
    const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
    const dead = NAMES.filter((n) => !new RegExp(`(?<![A-Za-z0-9_])${n}`).test(text));
    expect(dead).toEqual([]);
    // It reads every source file in lib, app, modules and tools: under a loaded parallel run that outlasts the default 5 s.
  }, 30_000);
});

describe("D2: the operator's sentences say what the dictionary no longer does", () => {
  it("en and ru name the variables; Uzbek has none (the owner's copy says 'ask the developer', tests/owner-plain-copy.test.ts)", () => {
    expect(configHints("uz")).toBeNull();
    for (const l of ["en", "ru"] as const) {
      const c = configHints(l)!;
      expect(c.runs).toContain("GITHUB_SECRETS_TOKEN");
      expect(c.providers.ytSetup).toContain("GOOGLE_OAUTH_CLIENT_SECRET");
      expect(c.alerts).toContain("SLACK_WEBHOOK_URL");
      expect(c.credits.notConfiguredDodo).toContain("PAYMENTS_PROVIDER=dodo");
      expect(c.credits.notConfiguredDodo).toContain("DODO_PRODUCT_*");
      expect(c.mediaNoSigning).toContain("MEDIA_URL_SECRET");
      expect(c.modelSwitchOff).toContain("NIGHTSHIFT_MODEL_SWITCH");
      expect(c.marketing.fix.not_configured).toContain("TELEGRAM_CHANNEL_BOT_TOKEN");
    }
  });

  it("Uzbek owner-only screens send the owner to the developer; screens a customer can reach send them to the operator", () => {
    for (const text of [uz.modelKeys.off.body, uz.modelSwitch.off.body, uz.marketing.off.body]) {
      expect(text).toMatch(/dasturchi/i);
      expect(text).not.toMatch(NAME_RE);
    }
    const reachable = [uz.agents.runNotConfigured, uz.create.notConfigured, uz.providers.githubNotConfigured, uz.providers.ytSetup, uz.providers.ytNotConfigured, uz.providers.routingNotConfigured, uz.credits.buy.notConfigured, uz.credits.buy.notConfiguredDodo, uz.channelTokens.oauthNotConfigured, uz.media.noSigning];
    for (const text of reachable) {
      expect(text).toContain("xizmat operatoriga murojaat qiling");
      expect(text).not.toMatch(/dasturchi/i);
    }
  });

  it.each([
    ["en", en, "Ask the operator to set it up."],
    ["ru", ru, "Попросите оператора настроить."],
  ] as const)("%s: the plain 'not set up' sentences a customer can reach name the remedy (rule 6)", (_l, d, remedy) => {
    for (const text of [d.agents.runNotConfigured, d.create.notConfigured, d.credits.buy.notConfigured, d.channelTokens.oauthNotConfigured, d.media.noSigning]) {
      expect(text).toContain(remedy);
    }
  });
});

// ─── D3: the real guard, on a stand-in build ────────────────────────────────────────────────────────────────────────

const CC = process.cwd();
const SCRIPT = path.join(CC, "scripts", "vendor-bundle-check.mjs");
const { SIGNED_IN_SOURCES } = (await import("../scripts/vendor-bundle-check.mjs")) as { SIGNED_IN_SOURCES: string[] };
const SOURCES = ["lib/effects/effects.json", "lib/effects/catalog.ts", "lib/server/provider-names.ts", "lib/server/ledger-units.ts", ...SIGNED_IN_SOURCES];
const roots: string[] = [];

function fakeBuild(): string {
  const root = mkdtempSync(path.join(tmpdir(), "sweep4-"));
  roots.push(root);
  for (const rel of SOURCES) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    copyFileSync(path.join(CC, rel), path.join(root, rel));
  }
  const chunks = path.join(root, ".next", "static", "chunks");
  mkdirSync(path.join(chunks, "app", "pricing"), { recursive: true });
  for (let i = 0; i < 60; i++) writeFileSync(path.join(chunks, `${i}-filler.js`), `self.x${i}={a:1,b:"ok"};`);
  writeFileSync(path.join(chunks, "app", "pricing", "page-def.js"), "self.p=1;");
  writeFileSync(
    path.join(chunks, "70-desk.js"),
    'e("ul",{className:"fx-grid"});e("ul",{className:"cv-effects"});e("div",{id:"credit-prices"});' +
      'e("div",{className:"g2-key-field"});a=t.providers.routingAutopilot;b=t.create.voiceModelDropped;e("section",{id:"workflow-canvas"});t="00B / Direct model provider review"',
  );
  mkdirSync(path.join(root, ".next", "server", "app"), { recursive: true });
  writeFileSync(path.join(root, ".next", "server", "app", "_not-found.html"), "<html>404</html>");
  return root;
}
const put = (root: string, rel: string, data: string) => writeFileSync(path.join(root, ".next", "static", "chunks", rel), data);
const run = (root: string) => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("D3: scripts/vendor-bundle-check.mjs fails a build whose static chunks name one", () => {
  it("control: the stand-in build is clean", () => {
    const r = run(fakeBuild());
    expect(r.out).toContain("configuration names");
    expect(r.code).toBe(0);
  });

  // Sentences as the base commit's dictionary chunk carried them (2372-*.js): each passed the guard there.
  it.each([
    ["the Run now sentence", 'runNotConfigured:"On-demand runs aren\'t configured (set GITHUB_SECRETS_TOKEN and GITHUB_SECRETS_REPO)."'],
    ["the Dodo sentence", 'notConfiguredDodo:"Selling through Dodo Payments is switched on (PAYMENTS_PROVIDER=dodo) but not configured: set DODO_PAYMENTS_API_KEY"'],
    ["a product id prefix alone", 'x:"the DODO_PRODUCT_* ids"'],
    ["the library sentence", 'noSigning:"Previews are off on this server: MEDIA_URL_SECRET is not set."'],
    ["the alerts sentence", 'setupNote:"Set SLACK_WEBHOOK_URL and RESEND_API_KEY as GitHub Actions secrets"'],
    ["the marketing fix", 'not_configured:"Replace the secret TELEGRAM_CHANNEL_BOT_TOKEN (never paste it here)"'],
    ["a switch read by key", 'var o=e.env["NIGHTSHIFT_MODEL_SWITCH"];'],
    ["a name assembled by the compiler", 'var s="GOOGLE_OAUTH_".concat("CLIENT_SECRET");'],
  ])("catches %s", (_label, text) => {
    const root = fakeBuild();
    put(root, "2372-dict.js", text);
    const r = run(root);
    expect(r.out).toMatch(/configuration name [A-Z]/);
    expect(r.code).toBe(1);
  });

  it.each([
    ["an ordinary ALL_CAPS constant", 'var e="HTTP_STATUS",t="NOT_FOUND_ERROR";'],
    ["a public client name that ends in one of ours", 'n={token:"NEXT_PUBLIC_PADDLE_API_KEY_HINT"};'],
    ["a longer name that starts with one of ours", 'var p="PAYMENTS_PROVIDERS_LIST";'],
  ])("does not flag %s", (_label, text) => {
    const root = fakeBuild();
    put(root, "300-ok.js", text);
    expect(run(root).code).toBe(0);
  });

  it.each([
    ["en", en],
    ["ru", ru],
    ["uz", uz],
  ] as const)("the %s dictionary as it is now, serialized into a chunk, passes", (_l, dict) => {
    const root = fakeBuild();
    put(root, "2372-dict.js", `self.d=${JSON.stringify(dict)};`);
    const r = run(root);
    expect(r.out).not.toMatch(/configuration name [A-Z]/);
    expect(r.code).toBe(0);
  });
});

// ─── D4: what each page hands a viewer ──────────────────────────────────────────────────────────────────────────────

describe("D4: a page hands the operator's sentence only to the operator", () => {
  const providers = async () =>
    (await ProvidersPage({ params: Promise.resolve({ channel: "qa" }), searchParams: Promise.resolve({ yt: "not_configured" }) })) as ReactElement;

  it("Providers, for the operator the guard let through: the variable names, in the YouTube card, the banner and both panels", async () => {
    const tree = await providers();
    const text = strings(tree).join("\n");
    const c = configHints("en")!.providers;
    expect(text).toContain(c.ytSetup);
    expect(text).toContain(c.ytNotConfigured);
    expect(propsOf(tree, "ProvidersBoard")!.githubHint).toBe(c.github);
    expect(propsOf(tree, "PipelineRouting")!.routingSetupHint).toBe(c.routing);
  });

  it("Providers the guard could not vouch for (no Supabase, no one to check): plain words, no name anywhere in the tree", async () => {
    h.guard = false;
    const tree = await providers();
    const text = strings(tree).join("\n");
    expect(text).toContain(en.providers.ytSetup);
    expect(propsOf(tree, "ProvidersBoard")!.githubHint).toBeNull();
    expect(text).not.toMatch(NAME_RE);
  });

  it("a customer's new-channel page hands the wizard no forwarding sentence; the operator's does", async () => {
    const page = async () => propsOf((await NewChannelPage({ searchParams: Promise.resolve({}) })) as ReactElement, "AddChannelWizard")!;
    const customer = await page();
    expect(customer.keysSetupHint).toBeNull();
    expect(JSON.stringify(customer)).not.toMatch(NAME_RE);
    h.operator = true;
    expect((await page()).keysSetupHint).toContain("GITHUB_SECRETS_TOKEN");
  });
});

// ─── D5: what a screen draws ────────────────────────────────────────────────────────────────────────────────────────

describe("D5: the screens draw the operator's sentence when handed one, and plain words otherwise", () => {
  const inApp = (node: ReactNode) => render(<I18nProvider locale="en">{node}</I18nProvider>);

  it("the keys board with forwarding off", () => {
    const plain = inApp(<ProvidersBoard groups={[]} configured={[]} githubConfigured={false} />);
    expect(plain.container.textContent).toContain(en.providers.githubNotConfigured);
    expect(plain.container.textContent).not.toMatch(NAME_RE);
    cleanup();
    const op = inApp(<ProvidersBoard groups={[]} configured={[]} githubConfigured={false} githubHint={configHints("en")!.providers.github} />);
    expect(op.container.textContent).toContain("GITHUB_SECRETS_TOKEN");
  });

  it("a channel's YouTube panel when Google sign-in is not configured", () => {
    const props = { channelId: "c1", status: null, available: true, role: "admin" as const, oauthConfigured: false, requiredScopes: [] };
    const plain = inApp(<ChannelTokenPanel {...props} />);
    expect(plain.container.textContent).toContain(en.channelTokens.oauthNotConfigured);
    expect(plain.container.textContent).not.toMatch(NAME_RE);
    cleanup();
    const c = configHints("en")!.channels;
    const op = inApp(<ChannelTokenPanel {...props} setupHints={{ needsClient: c.needsClient, oauthNotConfigured: c.oauthNotConfigured }} />);
    expect(op.container.textContent).toContain("GOOGLE_OAUTH_CLIENT_ID");
  });
});

// ─── D6: every page that hands down an operator sentence gates it ───────────────────────────────────────────────────

describe("D6: each configHints() call in a page sits behind an operator or owner gate", () => {
  // Rendering these pages for a non-operator needs a Supabase session per page, and with none they stop before the hint is
  // reached, which would make a render test pass for the wrong reason. So the gate is pinned where it is written: each call
  // site, and the gate that variable comes from. A new call site fails here until it is added with its gate.
  const GATES: Record<string, { call: RegExp; gate: RegExp }> = {
    "app/(app)/[channel]/agents/page.tsx": { call: /\(await isOperator\(\)\) \? \(configHints\(/, gate: /from "@\/lib\/auth\/org-roles"/ },
    "app/(app)/[channel]/library/page.tsx": { call: /\(await isOperator\(\)\) \? \(configHints\(/, gate: /from "@\/lib\/auth\/org-roles"/ },
    "app/(app)/[channel]/credits/page.tsx": { call: /platformAdmin \? \(configHints\(/, gate: /const platformAdmin = admin\.data === true;/ },
    "app/(app)/[channel]/channels/page.tsx": { call: /operator \? configHints\(/, gate: /const operator = await isOperator\(\);/ },
    "app/(app)/[channel]/channels/new/page.tsx": { call: /operator \? \(configHints\(/, gate: /const operator = await isOperator\(\);/ },
    "app/(app)/[channel]/create/page.tsx": { call: /frame && !isRunNowConfigured \? \(configHints\(/, gate: /const frame = operator && / },
    "app/(app)/[channel]/models/page.tsx": { call: /if \(!switchOn\) return note\(configHints\(/, gate: /const switchView = operator && / },
    "app/(app)/[channel]/marketing/page.tsx": { call: /operator \? \(configHints\(/, gate: /const operator = await guardOperatorPage\(\);/ },
    "app/(app)/[channel]/providers/page.tsx": { call: /mayReadGithub \? \(configHints\(/, gate: /const mayReadGithub = await guardOperatorPage\(\);/ },
    "app/(app)/[channel]/model-keys/page.tsx": { call: /mayReadGithub \? configHints\(/, gate: /const mayReadGithub = await guardOperatorPage\(\);/ },
    "app/(app)/[channel]/alerts/page.tsx": { call: /mayReadGithub \? configHints\(/, gate: /const mayReadGithub = await guardOperatorPage\(\);/ },
    "app/owner/models/page.tsx": { call: /hints=\{configHints\(/, gate: /await requireOwnerConsole\(\);/ },
  };

  const calls: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(name)) {
        const rel = path.relative(CC, p).split(path.sep).join("/");
        for (const line of readFileSync(p, "utf8").split("\n")) if (line.includes("configHints(")) calls.push([rel, line]);
      }
    }
  };
  walk(path.join(CC, "app"));

  it("finds the call sites (the walk reads app/)", () => {
    expect(calls.length).toBeGreaterThanOrEqual(Object.keys(GATES).length);
  });

  it.each(Object.keys(GATES))("%s", (rel) => {
    const src = readFileSync(path.join(CC, rel), "utf8");
    const mine = calls.filter(([f]) => f === rel);
    expect(mine.length).toBeGreaterThan(0);
    for (const [, line] of mine) expect(line).toMatch(GATES[rel].call);
    expect(src).toMatch(GATES[rel].gate);
  });

  it("no page calls configHints() without an entry above", () => {
    expect([...new Set(calls.map(([f]) => f))].filter((f) => !(f in GATES))).toEqual([]);
  });
});
