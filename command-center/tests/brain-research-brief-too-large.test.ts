import { describe, expect, it } from "vitest";
import { failureWords, failureClass, RESEARCH_REASONS } from "@/lib/brain/failure";
import { aiChatEn as en } from "@/lib/i18n/ai-chat/en";

/**
 * 0275 + 0276, whichever landed second: a first send that 0276 ended as brief_too_large (a paid turn whose plan was too big to keep)
 * is read back by research with that reason. What breaks without this: the reason is dropped as unknown, the panel offers Retry, and
 * every Retry is another paid turn that grows the same oversized plan.
 */
describe("research reads brief_too_large as a no-retry reason", () => {
  const w = { transient: "t", timeout: "o", operator: "p", interrupted: "i", unknown: "u", model_failing: "m", notCharged: "nc",
              refused: "r", too_large: "shorten it" };

  it("keeps the reason through history's filter", () => {
    expect(RESEARCH_REASONS.has("brief_too_large")).toBe(true);
  });

  it("offers no Retry and says to shorten the plan", () => {
    expect(failureClass("brief_too_large")).toBe("too_large");
    const r = failureWords(w, "brief_too_large", true);
    expect(r.retry).toBe(false);
    expect(r.text).toBe("shorten it");
  });

  it("never claims a paid turn was not counted, and falls back to the unknown words when none are given", () => {
    const { too_large: _omit, ...noWords } = w;
    expect(failureWords(noWords, "brief_too_large", null)).toEqual({ text: "u", retry: false, cls: "too_large" });
  });

  it("has customer copy for the panel to pass", () => {
    expect(typeof (en as { errors: Record<string, string> }).errors.brief_too_large).toBe("string");
  });
});
