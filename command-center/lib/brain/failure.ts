/**
 * Why a Nightshift AI turn got no answer, by remedy (migration 0275). Shared by the server (which records and returns the code) and
 * the panel (which words it). The model and its provider are hidden from customers: a code names the REMEDY class, never the vendor.
 */

/** 0275's closed ai_chat_calls.error_code set: every LlmFailure a route finishes as vendor_error, each under its own name. */
export const FAILURE_CODES = [
  "vendor_auth", "vendor_quota", "vendor_rate_limited", "vendor_unavailable", "timeout", "model_not_found", "vendor_region",
  "vendor_error", "fake_vendor_unflagged",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/**
 * transient: clears by itself, so a Retry in a minute is the remedy. timeout: the same, or a shorter ask. operator: our side's
 * provider account or configuration (no Retry: the same press meets the same failure until someone fixes it). interrupted: the
 * request that held the turn died. refused: the model or the plan's own safety rule refused the request (vendor_refused, refused):
 * the same words meet the same refusal, so no Retry, and the turn route's content_refused words. unknown: anything else
 * (vendor_error, an outcome): a Retry may help, nothing is promised. too_large: 0276's brief_too_large, a paid turn whose plan was too
 * big to keep; the same ask grows the same plan, so no Retry, and the words say to shorten or split it.
 */
export type FailureClass = "transient" | "timeout" | "operator" | "interrupted" | "refused" | "too_large" | "unknown";

const TRANSIENT = new Set(["vendor_rate_limited", "vendor_unavailable"]);
// not_configured is an outcome, not a code, but research reads it as the reason of a call that ended so: our setup, not theirs.
const OPERATOR = new Set(["vendor_auth", "vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged", "not_configured"]);
// Outcomes, not codes: research reads them as the reason of a first send the model refused (Lens L-M1). On the Free trial each is
// counted (0275), so a Retry would spend another message on the same refusal.
const REFUSED = new Set(["vendor_refused", "refused"]);

export function failureClass(reason: unknown): FailureClass {
  if (typeof reason !== "string") return "unknown";
  if (TRANSIENT.has(reason)) return "transient";
  if (reason === "timeout") return "timeout";
  if (OPERATOR.has(reason)) return "operator";
  if (reason === "interrupted") return "interrupted";
  if (REFUSED.has(reason)) return "refused";
  if (reason === "brief_too_large") return "too_large";
  return "unknown";
}

export type FailedWords = {
  transient: string; timeout: string; operator: string; interrupted: string; unknown: string; model_failing: string; notCharged: string;
  /** The turn route's content_refused words, passed in by the panel (one text for one refusal, wherever it is read). */
  refused?: string;
  /** The turn route's brief_too_large words (0276), passed in by the panel. */
  too_large?: string;
};

/**
 * The words for a failed turn, and whether a Retry is offered. "This message wasn't counted" is added only when the server said the
 * database did not charge it (`charged === false`); unknown (null, absent) says nothing either way (rule 5).
 */
export function failureWords(w: FailedWords, reason: unknown, charged: unknown): { text: string; retry: boolean; cls: FailureClass } {
  const cls = failureClass(reason);
  const base = cls === "refused" ? (w.refused ?? w.unknown) : cls === "too_large" ? (w.too_large ?? w.unknown) : w[cls];
  // Only "not charged" is ever said, and only on the database's `charged: false`; a charged turn's words say nothing about turns.
  return { text: charged === false ? `${base} ${w.notCharged}` : base, retry: cls !== "operator" && cls !== "refused" && cls !== "too_large", cls };
}

/** The reasons research_attempt may carry (0275): a code, `interrupted`, or the call's own outcome. Anything else is dropped. */
export const RESEARCH_REASONS = new Set<string>([
  ...FAILURE_CODES, "interrupted", "not_sent", "not_configured", "vendor_refused", "refused", "invalid_output", "output_too_long", "brief_too_large", "ok",
]);
