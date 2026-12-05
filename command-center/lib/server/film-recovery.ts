import "server-only";
import { NextResponse } from "next/server";
import { blockedCountriesOf } from "@/lib/geo/blocked";
import { NO_STORE, filmRefusal, type FilmGate } from "@/lib/server/films";
import { parseFilmId } from "@/lib/films";
import { coerceQuote } from "@/lib/studio/timeline";
import { coerceRecoveryQuote, recoveryWord, type RecoveryQuote, type RecoveryReceipt } from "@/lib/studio/filmRecovery";

type RecoveryClient = Extract<FilmGate, { ok: true }>["supabase"];

export function quoteForRecovery(raw: unknown, filmId: string, version: number): RecoveryQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const q = raw as Record<string, unknown>;
  if (q.film_id !== filmId || q.version !== version || q.purpose !== "resume" || typeof q.rerun !== "boolean"
      || !Array.isArray(q.lines) || !Array.isArray(q.carried) || !Array.isArray(q.blocked_by) || !Array.isArray(q.refusals)) return null;
  const money = coerceQuote(q);
  if (!money || (q.priced === true && !money.quoteId?.startsWith(`fq-${version}-`))) return null;
  if (q.rerun && (q.lines.length !== 1 || q.lines[0]?.line !== "assembly")) return null;
  const blockedBy = [...new Set([...q.blocked_by, ...q.refusals].map((item) => recoveryWord(item?.reason) ?? "failed"))];
  if (!money.mayStart && !blockedBy.includes("not_a_member")) blockedBy.push("forbidden");
  if (q.rerun && q.assembly_retryable !== true && !blockedBy.includes("assembly_not_retryable")) blockedBy.push("assembly_not_retryable");
  return coerceRecoveryQuote({
    mode: q.rerun ? "assembly" : "resume",
    from: q.resumed_from,
    total: money.total,
    quoteId: money.quoteId,
    carried: q.carried.length,
    exempt: money.exempt,
    startable: money.startable && !blockedBy.length,
    blockedBy,
  });
}

const RECOVERY_REFUSALS = new Map<string, ReadonlySet<string>>([
  // The model words are named so the panel says "this model is not available, nothing is swapped in" (rule 4) instead of "failed".
  ["NS400", new Set(["not_a_member", "asset_not_usable", "reference_missing", "model_not_offered", "model_not_available", "model_not_set",
    "model_temporarily_off", "model_not_sellable", "adult_only_service", "adult_attestation_required"])],
  ["NS409", new Set(["film_not_resumable", "nothing_to_resume", "assembly_not_retryable", "not_assembly_failure", "film_studio_disabled"])],
]);

export function recoveryRefusal(error: { code?: string; message?: string; details?: string | null }) {
  const code = error.code ?? "";
  const word = error.message?.trim() ?? "";
  if (RECOVERY_REFUSALS.get(code)?.has(word)) return recoveryResponse({ error: word }, code === "NS409" ? 409 : 400);
  if (code === "NS400" && word === "country_blocked") return recoveryResponse({ error: word }, 451);
  // A resume never sends a signed country, so 0266's country_unverified here is not a VPN or a reload the person can fix: it is
  // the country-listed film the route refuses as regional_recovery_unavailable (when the route's own check could not tell). Its
  // remedy (a new project from the storyboard) is the one that works; "turn off your VPN and reload" would not.
  if (code === "NS400" && word === "country_unverified") return recoveryResponse({ error: "regional_recovery_unavailable" }, 451);
  return filmRefusal(error);
}

export function recoveryResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * Before 0244 can carry a signed country into a worker's generation calls, a film with
 * a country-listed model must not place a new hold via general recovery. Check the saved
 * configuration in the requester's session. Assembly-only retry makes no model calls, and
 * its dedicated SQL function refuses anything beyond assembly using already-made assets.
 */
export async function recoveryRegion(supabase: RecoveryClient, id: string): Promise<"clear" | "restricted" | "unknown"> {
  try {
    const { data, error } = await supabase.rpc("film_json", { p_film: id });
    if (error || data?.film?.id !== id || !Array.isArray(data.scenes)) return "unknown";
    const modelFields = [data.film.keyframe_model, data.film.clip_model, data.film.voice?.model,
      ...data.scenes.flatMap((s: { keyframe_model?: unknown; clip_model?: unknown }) => [s.keyframe_model, s.clip_model])];
    return modelFields.some((model) => typeof model === "string" && blockedCountriesOf(model).length > 0) ? "restricted" : "clear";
  } catch {
    return "unknown";
  }
}

/** An exact existing resume segment can only replay through 0215; it cannot place a hold. */
export async function existingRecovery(supabase: RecoveryClient, filmId: string, receipt: RecoveryReceipt): Promise<boolean> {
  try {
    const { data, error } = await supabase.from("film_segments").select("id")
      .eq("film_id", filmId).eq("purpose", "resume").eq("quote_id", receipt.quote_id)
      .eq("idempotency_key", receipt.idem).maybeSingle();
    return !error && parseFilmId(data?.id) !== null;
  } catch {
    return false;
  }
}
