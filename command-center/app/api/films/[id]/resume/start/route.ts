import { parseFilmId } from "@/lib/films";
import { filmFail, filmGateForWrite, filmRate, readFilmBody } from "@/lib/server/films";
import { existingRecovery, recoveryRefusal, recoveryRegion, recoveryResponse } from "@/lib/server/film-recovery";
import { requireSameOrigin } from "@/lib/server/same-origin";
import { FILM_CREATE_RATE } from "@/lib/server/web-rate";
import { coerceRecoveryReceipt, recoveryWord } from "@/lib/studio/filmRecovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = requireSameOrigin(async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await filmGateForWrite(id);
  if (!gate.ok) return gate.response;
  const filmId = parseFilmId(id);
  if (!filmId) return filmFail("not_found", 404);
  const receipt = coerceRecoveryReceipt(await readFilmBody(request, 1_000));
  if (!receipt) return filmFail("bad_request", 400);
  const limited = await filmRate(gate.userId, FILM_CREATE_RATE);
  if (limited) return limited;

  if (receipt.mode === "resume") {
    const region = await recoveryRegion(gate.supabase, filmId);
    if (region !== "clear" && !(await existingRecovery(gate.supabase, filmId, receipt))) {
      return region === "restricted" ? recoveryResponse({ error: "regional_recovery_unavailable" }, 451) : filmFail("failed", 502);
    }
  }
  const rpc = receipt.mode === "assembly" ? "rerun_film_assembly" : "start_film_resume";
  const { data, error } = await gate.supabase.rpc(rpc, { p_film: filmId, p_quote_id: receipt.quote_id, p_idempotency_key: receipt.idem });
  if (error) return recoveryRefusal(error);
  if (data?.ok === false) {
    const reason = recoveryWord(data.reason);
    return reason ? recoveryResponse({ start: { ok: false, reason } }) : filmFail("failed", 502);
  }
  const segment = parseFilmId(data?.id);
  if (data?.ok !== true || !segment || typeof data.replayed !== "boolean") return filmFail("failed", 502);
  return recoveryResponse({ start: { ok: true, id: segment, replayed: data.replayed } });
});
