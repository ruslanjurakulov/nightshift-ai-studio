import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LlmFailure } from "@/lib/server/brain/llm";
import { FAILURE_CODES, type FailureCode } from "@/lib/brain/failure";

/**
 * Migration 0275 (supabase/migrations/0275_ai_chat_failure_forgiveness.sql): why a turn that ended `vendor_error` failed, recorded on
 * its own call, and whether the database charged it.
 *
 * Forgiveness is the database's (ai_chat_call_charged: a vendor failure with no output costs no turn), never this file's: the label
 * only names the remedy. So a label that fails is logged and dropped, and the turn goes on: the code is lost, the forgiveness is not.
 * "Not charged" is said only on the database's own word (`charged: false` from ai_chat_call_failure), never assumed (rule 5).
 */

export { FAILURE_CODES, type FailureCode };

/**
 * The closed code an LlmFailure is stored as. Every failure a route finishes as `vendor_error` is its own name in 0275's set: nothing
 * is folded into another. The three a route finishes otherwise (not_configured, vendor_refused, output_too_long) have no code.
 */
export function failureCode(e: LlmFailure): FailureCode | null {
  return (FAILURE_CODES as readonly string[]).includes(e) ? (e as FailureCode) : null;
}

/** The function or the column is not there (0275 not applied): PostgREST's "no such function", or Postgres' own. */
const NOT_APPLIED = new Set(["PGRST202", "42883", "42703", "PGRST204"]);

export type Labelled =
  /** 0275 recorded the code; `charged` is the database's verdict on this call. */
  | { state: "labelled"; charged: boolean }
  /** 0275 is not applied: nothing recorded, and the call counts as every vendor_error did before it. */
  | { state: "not_applied" }
  /** Refused or lost: the code is not recorded; whether the call is charged is not known here. */
  | { state: "failed" };

/**
 * ai_chat_call_failure, right after the route's finish("vendor_error"). Never throws. The log line names the refusal word and the
 * code only (never a key, a prompt or a vendor body: rule 1).
 */
export async function labelFailure(supabase: SupabaseClient, callId: string, code: FailureCode | null): Promise<Labelled> {
  if (!code) return { state: "failed" };
  try {
    const r = await supabase.rpc("ai_chat_call_failure", { p_call: callId, p_code: code });
    if (r.error) {
      const e = r.error as { code?: string; message?: string };
      if (NOT_APPLIED.has(e.code ?? "")) return { state: "not_applied" };
      console.warn("brain: failure_label_refused", /^[a-z][a-z0-9_]{0,39}$/.test(e.message ?? "") ? e.message : (e.code ?? "unknown"), code);
      return { state: "failed" };
    }
    const charged = (r.data as { charged?: unknown } | null)?.charged;
    if (typeof charged !== "boolean") {
      console.warn("brain: failure_label_unread", code);
      return { state: "failed" };
    }
    return { state: "labelled", charged };
  } catch (e) {
    console.warn("brain: failure_label_lost", e instanceof Error ? e.name : "unknown", code);
    return { state: "failed" };
  }
}

export type Quota = { used: number; limit: number | null; trial_left: number | null; reserved?: number };

/** ai_chat_quota as the database counts it now (after the finish), or null when it cannot be read. */
export async function quotaNow(supabase: SupabaseClient, orgId: string): Promise<Quota | null> {
  try {
    const r = await supabase.rpc("ai_chat_quota", { p_org: orgId });
    if (r.error || !r.data || typeof r.data !== "object") return null;
    const d = r.data as { used?: unknown; limit?: unknown; trial_left?: unknown; reserved?: unknown };
    if (typeof d.used !== "number") return null;
    return {
      used: d.used,
      limit: typeof d.limit === "number" ? d.limit : null,
      trial_left: typeof d.trial_left === "number" ? d.trial_left : null,
      ...(typeof d.reserved === "number" ? { reserved: d.reserved } : {}),
    };
  } catch {
    return null;
  }
}
