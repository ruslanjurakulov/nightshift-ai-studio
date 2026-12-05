import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parsePaddleTestOrgs, paddleSellsTo, resolvePaddleClient } from "../lib/paddle";
import { paddleTestOrgsFromEnv, paddleWebhookEnvFromEnv } from "../../supabase/functions/_shared/paddle";

/**
 * PADDLE_TEST_ORG_IDS / PADDLE_WEBHOOK_ENV as an owner actually types them. The
 * Command Center (who is offered a checkout) and the webhook (who is credited)
 * parse the list separately; if they disagree, a test workspace pays and is
 * refused for good, or a customer is offered a checkout the webhook rejects.
 */

vi.mock("server-only", () => ({}));

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const LISTS: string[] = [
  "",
  " ",
  ",",
  `${A},`,
  `,${A}`,
  `${A},,${B}`,
  `  ${A}\t,\n${B}\r\n`,
  `${A} ${A.toUpperCase()} ${A}`,
  `${A};${B}`,
  `"${A},${B}"`,
  `{${A}}`,
  `urn:uuid:${A}`,
  `${A} ${B}`,
  `${A}​`,
  `${A.slice(0, -1)}g`,
  `${A}0`,
  "ＡＡＡＡＡＡＡＡ-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "😀,ü,ß",
];

describe("the app and the webhook read PADDLE_TEST_ORG_IDS identically", () => {
  it.each(LISTS.map((l) => [JSON.stringify(l), l]))("%s", (_label, raw) => {
    expect([...parsePaddleTestOrgs(raw)].sort()).toEqual([...paddleTestOrgsFromEnv(raw)].sort());
  });

  it("whitespace, case, duplicates and a trailing comma collapse to the distinct lower-case uuids", () => {
    expect([...parsePaddleTestOrgs(`  ${A.toUpperCase()} ,\t${B},, ${A},\n`)]).toEqual([A, B]);
  });

  it("a uuid glued to junk (semicolon, quotes, braces, zero-width space) is skipped, never half-matched", () => {
    for (const raw of [`${A};${B}`, `"${A}"`, `{${A}}`, `${A}​`, `urn:uuid:${A}`]) {
      expect(parsePaddleTestOrgs(raw).size).toBe(0);
    }
  });

  it("a non-breaking space separates like any white space (String.trim/\\s cover it)", () => {
    expect([...parsePaddleTestOrgs(`${A} ${B}`)]).toEqual([A, B]);
  });

  it("a huge list (100k entries, half junk) parses quickly and keeps only the valid uuids", () => {
    const ids = Array.from({ length: 50_000 }, (_, i) => `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`);
    const raw = ids.flatMap((id, i) => [i % 2 ? id.toUpperCase() : id, `junk${i}`]).join(",\n ");
    const t0 = performance.now();
    const app = parsePaddleTestOrgs(raw);
    const hook = paddleTestOrgsFromEnv(raw);
    expect(performance.now() - t0).toBeLessThan(2_000);
    expect(app.size).toBe(50_000);
    expect(hook.size).toBe(50_000);
    expect(paddleSellsTo({ environment: "sandbox" }, ids[49_999].toUpperCase(), app)).toBe(true);
    expect(paddleSellsTo({ environment: "sandbox" }, C, app)).toBe(false);
  });

  it("an organization id carrying white space is not trimmed into a match (fail closed)", () => {
    expect(paddleSellsTo({ environment: "sandbox" }, ` ${A}`, new Set([A]))).toBe(false);
  });
});

describe("environment values with odd casing or white space", () => {
  it("the webhook: trims and folds case, anything else is unknown (grants nothing, 503)", () => {
    expect(paddleWebhookEnvFromEnv("Production ")).toBe("production");
    expect(paddleWebhookEnvFromEnv("\tPRODUCTION\n")).toBe("production");
    expect(paddleWebhookEnvFromEnv("SANDBOX")).toBe("sandbox");
    expect(paddleWebhookEnvFromEnv(" Sandbox\r\n")).toBe("sandbox");
    for (const raw of ["production​", "pro duction", "production,sandbox", '"production"', "'sandbox'", "PRODUCTİON", "live", "0", "true"]) {
      expect(paddleWebhookEnvFromEnv(raw)).toBe("unknown");
    }
  });

  it("the app: the same spellings resolve the same way, and an unrecognised one sells nothing", () => {
    expect(resolvePaddleClient({ NEXT_PUBLIC_PADDLE_ENV: "Production ", NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "live_abcdefghijkl" })?.environment).toBe("production");
    expect(resolvePaddleClient({ NEXT_PUBLIC_PADDLE_ENV: "SANDBOX", NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "test_abcdefghijkl" })?.environment).toBe("sandbox");
    for (const raw of ["production​", '"production"', "PRODUCTİON", "live"]) {
      expect(resolvePaddleClient({ NEXT_PUBLIC_PADDLE_ENV: raw, NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "live_abcdefghijkl" })).toBeNull();
    }
    // A sandbox token mislabelled production must not become a production client that sells to everyone.
    expect(resolvePaddleClient({ NEXT_PUBLIC_PADDLE_ENV: "PRODUCTION", NEXT_PUBLIC_PADDLE_CLIENT_TOKEN: "test_abcdefghijkl" })).toBeNull();
  });
});

describe("the webhook's boot lines", () => {
  const ENTRY = readFileSync(new URL("../../supabase/functions/paddle-webhook/index.ts", import.meta.url), "utf8");

  it("an unrecognised PADDLE_WEBHOOK_ENV names the accepted values, and the normal sandbox state is a warning, not an error", () => {
    expect(ENTRY).toContain("PADDLE_WEBHOOK_ENV must be exactly `production` or `sandbox` (not `live`, not empty)");
    expect(ENTRY).toMatch(/console\.warn\(`paddle-webhook: SANDBOX/);
    expect(ENTRY).not.toMatch(/console\.error\(`paddle-webhook: SANDBOX/);
  });

  it("interpolate counts only, never the list or an id", () => {
    const lines = ENTRY.split("\n").filter((l) => /console\.(log|info|warn|error)\(/.test(l));
    const interpolations = lines.flatMap((l) => [...l.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1].trim()));
    expect(interpolations.sort()).toEqual(["listedTokens - testOrgs.size", "testOrgs.size"].sort());
  });

  // The skipped count, evaluated from the function's own expression: duplicates and a trailing comma are not "skipped".
  const expr = ENTRY.match(/const listedTokens = (.+);\n/)?.[1];
  const skipped = (raw: string) => {
    const env = (name: string) => (name === "PADDLE_TEST_ORG_IDS" ? raw : undefined);
    const listed = new Function("env", `return ${expr};`)(env) as number;
    return listed - paddleTestOrgsFromEnv(raw).size;
  };

  it("counts a typo, not a duplicate, a case variant or a trailing comma", () => {
    expect(expr).toBeTruthy();
    expect(skipped(`${A}, ${A.toUpperCase()},\n${B},`)).toBe(0);
    expect(skipped(`${A},${A.slice(0, -1)}g,junk,`)).toBe(2);
    expect(skipped("")).toBe(0);
    // Two workspaces glued by a semicolon are two lost workspaces, not one (the boot count must not undercount them).
    expect(skipped(`${A};${B}`)).toBe(2);
    expect(skipped(`${A};${B},${C}`)).toBe(2);
  });
});

// ── the top-up route ──────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({ environment: "sandbox" as "sandbox" | "production", created: [] as unknown[] }));
vi.mock("@/lib/paddle", async (orig) => ({
  ...(await orig<typeof import("@/lib/paddle")>()),
  get paddleClient() {
    return { environment: h.environment, clientToken: h.environment === "sandbox" ? "test_0123456789abcdef" : "live_0123456789abcdef" };
  },
}));
vi.mock("@/lib/server/paddle-api", () => ({
  paddleApi: { apiKey: "k", productId: "pro_01apitopup00000000000000", baseUrl: "https://sandbox-api.paddle.com" },
  createTopupTransaction: async (_cfg: unknown, body: unknown) => {
    h.created.push(body);
    return { ok: true, id: "txn_01h000000000000000000000aa" };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => ({ id: "11111111-1111-4111-8111-111111111111", email: "owner@example.com" }),
  createClient: async () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { activated_at: "2026-01-01T00:00:00Z" }, error: null }) };
    return { from: () => q };
  },
}));
vi.mock("@/lib/auth/org-roles", () => ({ requireOrgRole: async () => ({ ok: true, role: "owner" }) }));
vi.mock("@/lib/server/audit", () => ({ logAudit: async () => {} }));

describe("API top-up route, sandbox gating", () => {
  const add = async (orgId: string) => {
    const topup = await import("../app/api/developers/topup/route");
    return topup.POST(
      new Request("http://test.local/api/developers/topup", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://test.local" },
        body: JSON.stringify({ org_id: orgId, amount_cents: 2500 }),
      }),
    );
  };
  beforeEach(() => {
    h.environment = "sandbox";
    h.created = [];
    vi.stubEnv("PAYMENTS_PROVIDER", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("403 is exactly { error: 'test_mode_only' } as JSON, and names neither the list nor any listed id", async () => {
    vi.stubEnv("PADDLE_TEST_ORG_IDS", `${A},${B}`);
    const res = await add(C);
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "test_mode_only" });
    expect(text).not.toContain(A);
    expect(text).not.toContain("PADDLE_TEST_ORG_IDS");
    expect(h.created).toHaveLength(0);
  });

  it("a list typed with spaces, case, duplicates and a trailing comma still sells to the listed workspace", async () => {
    vi.stubEnv("PADDLE_TEST_ORG_IDS", `  ${B} ,\n${A.toUpperCase()},, ${A},`);
    expect((await add(A)).status).toBe(200);
    expect(h.created).toHaveLength(1);
  });

  it("the org id in the request in upper case matches a lower-case list (the webhook folds case too)", async () => {
    vi.stubEnv("PADDLE_TEST_ORG_IDS", A);
    expect((await add(A.toUpperCase())).status).toBe(200);
  });

  it("a mistyped list entry for this workspace refuses it: fail closed", async () => {
    vi.stubEnv("PADDLE_TEST_ORG_IDS", `${A.slice(0, -1)}g`);
    expect((await add(A)).status).toBe(403);
    expect(h.created).toHaveLength(0);
  });

  it("production with the list set still sells to an unlisted workspace (the list is sandbox-only)", async () => {
    h.environment = "production";
    vi.stubEnv("PADDLE_TEST_ORG_IDS", B);
    expect((await add(A)).status).toBe(200);
  });

  it("duplicate submits from a listed workspace each go to Paddle (no gating-side cache); unlisted ones never do", async () => {
    vi.stubEnv("PADDLE_TEST_ORG_IDS", A);
    const results = await Promise.all([add(A), add(A), add(C), add(C)]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 403, 403]);
    expect(h.created).toHaveLength(2);
  });
});
