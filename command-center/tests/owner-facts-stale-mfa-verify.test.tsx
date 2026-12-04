/**
 * An Owner page's "enter the code" link, followed to /login/verify, must end on the code form for a session whose code the
 * database calls stale — not bounce back to the same refusal.
 *
 * What would break: admin_aal_ok() answers false for an aal2 session whose code is older than recent_mfa_minutes (0107), the
 * page draws needsSecondFactor with a link to /login/verify?next=/owner/health, and a verify page that sends every aal2 session
 * straight to `next` closes the loop (the /owner/ai bug, PR #882). The link is taken from the rendered page, not rebuilt here,
 * so a page that changes how it links is caught too.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dictionaries } from "../lib/i18n";

vi.mock("server-only", () => ({}));

const s = vi.hoisted(() => ({
  locale: "en" as "en" | "ru" | "uz",
  user: null as null | { id: string; factors?: Array<{ status: string; factor_type: string }> },
  aal: "aal2",
  /** Minutes since the session's TOTP was typed (the token's amr). */
  codeAgeMinutes: 481,
  security: { admin_aal2_required: true, recent_mfa_minutes: 480 } as null | { admin_aal2_required: boolean; recent_mfa_minutes: number },
}));

vi.mock("@/lib/i18n/server", async () => {
  const { dictionaries } = await import("../lib/i18n");
  return { getDictionary: async () => ({ locale: s.locale, t: dictionaries[s.locale] }), getLocale: async () => s.locale };
});
vi.mock("@/lib/config", () => ({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon", isSupabaseConfigured: true }));
vi.mock("@/lib/supabase/server", () => ({
  getUser: async () => s.user,
  createClient: async () => ({
    auth: {
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: {
            currentLevel: s.aal,
            currentAuthenticationMethods: [{ method: "totp", timestamp: Math.floor((Date.now() - s.codeAgeMinutes * 60_000) / 1000) }],
          },
        }),
      },
    },
    rpc: async (fn: string) => {
      if (fn !== "owner_security_get" || !s.security) return { data: null, error: { code: "42501", message: "only a platform owner" } };
      return { data: { ok: true, settings: s.security, caller: {} }, error: null };
    },
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
vi.mock("@/lib/server/owner-console", () => ({ requireOwnerConsole: async () => undefined }));
// What buildOwnerFacts() turns admin_aal_ok() = false into (app/owner/_facts.ts): the stale session's refusal.
vi.mock("@/app/owner/_facts", () => ({ loadOwnerFacts: async () => ({ ok: false, kind: "second_factor" }) }));
vi.mock("@/components/auth/MfaChallenge", () => ({ MfaChallenge: () => null }));

const { default: OwnerHealth } = await import("../app/owner/health/page");
const { default: VerifyPage } = await import("../app/login/verify/page");

const VERIFIED = [{ status: "verified", factor_type: "totp" }];

/** The refusal's link as a person would follow it: the page's href, decoded, split into path and `next`. */
async function followRefusal(): Promise<{ html: string; path: string; next: string | undefined }> {
  const html = renderToStaticMarkup((await OwnerHealth({})) as ReactElement).replace(/&amp;/g, "&");
  const href = html.match(/href="(\/login\/verify[^"]*)"/)?.[1];
  expect(href, "the refusal links to the code page").toBeTruthy();
  const url = new URL(href!, "https://cc.example");
  return { html, path: url.pathname, next: url.searchParams.get("next") ?? undefined };
}

beforeEach(() => {
  s.locale = "en";
  s.user = { id: "owner", factors: VERIFIED };
  s.aal = "aal2";
  s.codeAgeMinutes = 481;
  s.security = { admin_aal2_required: true, recent_mfa_minutes: 480 };
  vi.unstubAllEnvs();
  vi.stubEnv("NIGHTSHIFT_ADMIN_MFA", "");
});

describe("/owner/health refusal → /login/verify, for a stale aal2 session", () => {
  it.each(["en", "ru", "uz"] as const)("%s: the refusal asks for the code and its button says so", async (loc) => {
    s.locale = loc;
    const { html } = await followRefusal();
    const f = dictionaries[loc].ownerConsole.facts;
    expect(html).toContain(f.needsSecondFactor);
    expect(html).toContain(f.verify);
  });

  it("the link lands on the code form, which returns to /owner/health (no bounce back to the refusal)", async () => {
    const { path, next } = await followRefusal();
    expect(path).toBe("/login/verify");
    expect(next).toBe("/owner/health");
    const el = (await VerifyPage({ searchParams: Promise.resolve({ next }) })) as { props: { next: string } };
    expect(el.props.next).toBe("/owner/health");
  });

  it("a code typed inside the database's window is let through (the refusal was not about staleness)", async () => {
    s.codeAgeMinutes = 479;
    const { next } = await followRefusal();
    await expect(VerifyPage({ searchParams: Promise.resolve({ next }) })).rejects.toThrow("NEXT_REDIRECT:/owner/health");
  });
});
