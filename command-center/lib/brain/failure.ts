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
 * request that held the turn died. unknown: anything else (vendor_error, an outcome): a Retry may help, nothing is promised.
 */
export type FailureClass = "transient" | "timeout" | "operator" | "interrupted" | "unknown";

const TRANSIENT = new Set(["vendor_rate_limited", "vendor_unavailable"]);
// not_configured is an outcome, not a code, but research reads it as the reason of a call that ended so: our setup, not theirs.
const OPERATOR = new Set(["vendor_auth", "vendor_quota", "model_not_found", "vendor_region", "fake_vendor_unflagged", "not_configured"]);

export function failureClass(reason: unknown): FailureClass {
  if (typeof reason !== "string") return "unknown";
  if (TRANSIENT.has(reason)) return "transient";
  if (reason === "timeout") return "timeout";
  if (OPERATOR.has(reason)) return "operator";
  if (reason === "interrupted") return "interrupted";
  return "unknown";
}

export type FailedWords = {
  transient: string; timeout: string; operator: string; interrupted: string; unknown: string; model_failing: string; notCharged: string;
};

/**
 * The words for a failed turn, and whether a Retry is offered. "This didn't use a turn" is added only when the server said the
 * database did not charge it (`charged === false`); unknown (null, absent) says nothing either way (rule 5).
 */
export function failureWords(w: FailedWords, reason: unknown, charged: unknown): { text: string; retry: boolean; cls: FailureClass } {
  const cls = failureClass(reason);
  const base = w[cls];
  return { text: charged === false ? `${base} ${w.notCharged}` : base, retry: cls !== "operator", cls };
}

/** The reasons research_attempt may carry (0275): a code, `interrupted`, or the call's own outcome. Anything else is dropped. */
export const RESEARCH_REASONS = new Set<string>([
  ...FAILURE_CODES, "interrupted", "not_sent", "not_configured", "vendor_refused", "refused", "invalid_output", "output_too_long", "ok",
]);
