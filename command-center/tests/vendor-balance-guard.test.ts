/**
 * Migration 0273's word, `provider_unavailable`, on every surface that reads it: the vendor behind a model is known to be empty or
 * below its floor, so the database refused before any hold. A person is told the model is temporarily unavailable from its
 * provider (try later or choose another), never anything about the vendor's money (BR-L-021), in en, ru and uz.
 */
import { describe, expect, it } from "vitest";
import { ownerAlerts } from "@/lib/alert-count";
import { STUDIO_REMEDIES } from "@/lib/api/mcp";
import { oauthRefusalText } from "@/lib/api/mcp-oauth";
import { openApiSpec } from "@/lib/api/openapi";
import { CREATIVE_ERRORS, mapCreativeError } from "@/lib/creative/operations";
import { failureReason } from "@/lib/creative/studio";
import { dictionaries } from "@/lib/i18n";
import { isProviderDown, startRemedy } from "@/lib/studio/useFilmStart";

const MONEY = /fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|баланс|средств|пополн|mablag|balans/i;

describe("provider_unavailable (0273)", () => {
  it("the database's NS400 word becomes a 503 with its own code, and the detail is kept", () => {
    expect(CREATIVE_ERRORS).toContain("provider_unavailable");
    const out = mapCreativeError({
      code: "NS400",
      message: "provider_unavailable",
      details: "img-rw is temporarily unavailable from its provider: try again later or choose another model",
    });
    // Never the generic invalid_params a word this build did not know would read as.
    expect(out).toEqual({
      status: 503,
      body: { error: "provider_unavailable", detail: "img-rw is temporarily unavailable from its provider: try again later or choose another model" },
    });
  });

  it("has a sentence in every language that names no money", () => {
    for (const loc of ["en", "ru", "uz"] as const) {
      const text = (dictionaries[loc].creative.errors as Record<string, string>).provider_unavailable;
      expect(text, loc).toBeTruthy();
      expect(text, loc).not.toMatch(MONEY);
      if (loc !== "en") expect(text).not.toBe((dictionaries.en.creative.errors as Record<string, string>).provider_unavailable);
    }
    expect((dictionaries.uz.creative.errors as Record<string, string>).provider_unavailable).toContain("ʻ");
  });

  it("a job the last gate ended reads as the service's, not as the person's settings", () => {
    const t = dictionaries.en;
    expect(failureReason(t, { status: "failed", error_code: "provider_unavailable" })).toBe(t.gen.reasons.service);
  });

  it("a film refused at start says wait, and counts as a provider that is down (no substitute is offered)", () => {
    expect(startRemedy("provider_unavailable")).toBe("wait");
    expect(isProviderDown("provider_unavailable")).toBe(true);
  });

  it("the public API documents the code, and both assistants' sentences say what to do without the vendor's money", () => {
    expect(JSON.stringify(openApiSpec("https://x.example"))).toContain('"provider_unavailable"');
    const mcp = STUDIO_REMEDIES.provider_unavailable;
    expect(mcp).toContain("list_models");
    expect(mcp).not.toMatch(MONEY);
    const oauth = oauthRefusalText(
      { ok: false, status: 503, code: "provider_unavailable", message: "x", details: {} } as Parameters<typeof oauthRefusalText>[0],
      "https://app.example",
      { studio: "create" },
    );
    expect(oauth).toContain("list_creative_models");
    expect(oauth).toContain("Nothing was quoted or charged");
    expect(oauth).not.toMatch(MONEY);
  });

  it("the owner's alert count collapses the guard's repeated rows per kind, title and day", () => {
    const at = "2026-12-04T10:00:00Z";
    const rows = [
      { kind: "provider.balance_refused", title: "runway: new jobs refused (credits empty)", at },
      { kind: "provider.balance_refused", title: "runway: new jobs refused (credits empty)", at: "2026-12-04T11:00:00Z" },
      { kind: "provider.balance_unknown", title: "runway: balance unknown, jobs run unverified", at },
      { kind: "provider.balance_unknown", title: "runway: balance unknown, jobs run unverified", at: "2026-12-04T11:00:00Z" },
      { kind: "provider.balance_refused", title: "elevenlabs: new jobs refused (credits low)", at },
    ];
    expect(ownerAlerts(rows)).toHaveLength(3);
  });
});
