/**
 * BR-L-226 (copy): a workflow step whose job the worker's last gate ended carries the database's own word: 0124's
 * model_temporarily_off or 0273's provider_unavailable. The run page says which, in en, ru and uz, and never falls back to the
 * generic "could not be completed", and never names the vendor's money.
 */
import { describe, expect, it } from "vitest";
import { dictionaries } from "@/lib/i18n";
import { coerceQuote, stepFailureReason, stepsRefusedFor } from "@/lib/workflows";

const MONEY = /fund|balance|top.?up|out of money|(provider|vendor)(.s)? credit|баланс|средств|пополн|mablag|balans/i;

describe("workflow step errors for the last gate's words", () => {
  for (const code of ["provider_unavailable", "model_temporarily_off"]) {
    it(`${code} has its own clause in every language`, () => {
      for (const loc of ["en", "ru", "uz"] as const) {
        const d = dictionaries[loc];
        const said = stepFailureReason(d, code);
        expect(said, loc).toBe((d.workflows.stepErrors as Record<string, string>)[code]);
        expect(said, loc).not.toBe(stepFailureReason(d, "something_else"));
        expect(said, loc).not.toMatch(MONEY);
      }
    });
  }

  it("the two words say different things, and the Uzbek uses the modifier letters", () => {
    const en = dictionaries.en.workflows.stepErrors as Record<string, string>;
    expect(en.provider_unavailable).not.toBe(en.model_temporarily_off);
    const uz = dictionaries.uz.workflows.stepErrors as Record<string, string>;
    expect(uz.provider_unavailable).toContain("ʻ");
    expect(uz.provider_unavailable).not.toContain("'");
  });
});

describe("the run panel names a step on a refused vendor (Lens M1)", () => {
  const quote = coerceQuote({
    workflow_id: "wf-1",
    version: 1,
    priced: false,
    total: null,
    available: 100,
    steps: [
      { step_index: 0, priced: true, credits: 2 },
      { step_index: 1, priced: false, reason: "provider_unavailable" },
      { step_index: 2, priced: false, reason: "acknowledgement_required" },
      { step_index: 3, priced: false, reason: "unpriced" },
    ],
  });

  it("lists exactly the steps refused for that reason, 1-based", () => {
    expect(quote).not.toBeNull();
    expect(stepsRefusedFor(quote, "provider_unavailable")).toBe("2");
    expect(stepsRefusedFor(quote, "acknowledgement_required")).toBe("3");
    expect(stepsRefusedFor(null, "provider_unavailable")).toBe("");
  });

  it("has its own sentence in every language: later or another model, never a price and never the vendor's money", () => {
    for (const loc of ["en", "ru", "uz"] as const) {
      const r = dictionaries[loc].workflows.run as Record<string, string>;
      expect(r.providerStepsWhy, loc).toContain("{steps}");
      expect(r.providerStepsWhy, loc).not.toBe(r.noTotalWhy);
      expect(r.providerStepsWhy, loc).not.toMatch(MONEY);
    }
  });
});
