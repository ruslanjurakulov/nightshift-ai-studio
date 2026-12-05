import { parseFilmId } from "@/lib/films";
import { filmFail, filmGateForWrite, filmRate, readFilmBody } from "@/lib/server/films";
import { quoteForRecovery, recoveryRefusal, recoveryRegion, recoveryResponse } from "@/lib/server/film-recovery";
import { requireSameOrigin } from "@/lib/server/same-origin";
import { FILM_SAVE_RATE } from "@/lib/server/web-rate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = requireSameOrigin(async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await filmGateForWrite(id);
  if (!gate.ok) return gate.response;
  const filmId = parseFilmId(id);
  if (!filmId) return filmFail("not_found", 404);
  const version = (await readFilmBody(request, 1_000))?.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > 999_999_999) return filmFail("bad_request", 400);
  const limited = await filmRate(gate.userId, FILM_SAVE_RATE);
  if (limited) return limited;

  const { data, error } = await gate.supabase.rpc("quote_film_resume", { p_film: filmId, p_version: version });
  if (error) return recoveryRefusal(error);
  const quote = quoteForRecovery(data, filmId, version);
  if (!quote) return filmFail("failed", 502);
  if (quote.mode === "resume" && quote.startable) {
    const region = await recoveryRegion(gate.supabase, filmId);
    if (region === "unknown") return filmFail("failed", 502);
    if (region === "restricted") return recoveryResponse({ quote: { ...quote, startable: false, blockedBy: ["regional_recovery_unavailable"] } });
  }
  return recoveryResponse({ quote });
});
