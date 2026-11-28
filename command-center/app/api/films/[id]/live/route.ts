import { NextResponse } from "next/server";
import { NO_STORE, filmFail, filmGateFor, readFilm, type FilmGate } from "@/lib/server/films";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bounded reads: a film has at most a few dozen takes and a handful of funding segments. */
const MAX_TAKES = 500;
const MAX_SEGMENTS = 20;

async function realtimeTopic(supabase: Extract<FilmGate, { ok: true }>["supabase"], filmId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("film_realtime_topic", { p_film: filmId });
    return !error && data === `film:${filmId}` ? data : null;
  } catch {
    return null;
  }
}

/**
 * GET: one project as the Studio's live view reads it (lib/studio/liveGraph.ts). Read-only, with the person's own session (RLS, never
 * the service key): 0166's film_json, plus what film_json does not carry. That is the film's funding segments (0171: the assembly,
 * its final file and its credits) and each take's stored money and error word. A read of either that fails is null in the answer
 * ("not known"), never an empty list: an assembly that cannot be read must not look like one that has not started (CLAUDE.md rule 5).
 * Nothing here starts, prices or retries anything.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await filmGateFor(id);
  if (!gate.ok) return gate.response;
  const read = await readFilm(gate.supabase, id);
  if (!read.ok) return filmFail(read.error, read.status);
  const filmId = read.view.film.id;
  const topicRead = realtimeTopic(gate.supabase, filmId);

  let segments: unknown[] | null = null;
  try {
    const s = await gate.supabase
      .from("film_segments")
      .select("id,status,assembly_status,assembly_asset_id,confirmed_credits,captured_credits,assembly_confirmed_credits,assembly_charged_credits,created_at")
      .eq("film_id", filmId)
      .order("created_at", { ascending: false })
      .limit(MAX_SEGMENTS);
    if (!s.error && Array.isArray(s.data)) segments = s.data;
  } catch {
    segments = null;
  }

  // The money columns are 0171's (and charge_basis); without them the error words (0166) are still worth having, so a refused read tries once more
  // without the money, and the money then reads as "not recorded".
  let takes: unknown[] | null = null;
  // charge_basis (0171) tells a retry's superseded first attempt from any other superseding (lib/studio/liveGraph pickSlot).
  for (const columns of ["id,error_code,confirmed_credits,charged_credits,charge_basis", "id,error_code,confirmed_credits,charged_credits", "id,error_code"]) {
    try {
      const t = await gate.supabase.from("film_takes").select(columns).eq("film_id", filmId).limit(MAX_TAKES);
      if (!t.error && Array.isArray(t.data)) {
        takes = t.data;
        break;
      }
    } catch {
      /* the next shape, or null */
    }
  }

  // The finished file's own record of its sound (S2: modules/film_assembly.py sound_record, on the master's provenance), for the
  // final video's panel. Only those two keys are read. A read that fails is null: the view says the record could not be read.
  let master: { asset_id: string; mix_format: unknown; sound: unknown } | null = null;
  const newest = (segments ?? []).find((s) => typeof (s as { assembly_asset_id?: unknown }).assembly_asset_id === "string") as
    | { assembly_asset_id: string }
    | undefined;
  if (newest) {
    try {
      const m = await gate.supabase
        .from("media_assets")
        .select("id,mix_format:provenance->mix_format,sound:provenance->sound")
        .eq("id", newest.assembly_asset_id)
        .maybeSingle();
      if (!m.error && m.data) {
        const d = m.data as { mix_format?: unknown; sound?: unknown };
        master = { asset_id: newest.assembly_asset_id, mix_format: d.mix_format ?? null, sound: d.sound ?? null };
      }
    } catch {
      master = null;
    }
  }

  const realtime_topic = await topicRead;
  return NextResponse.json({ film: read.raw, segments, takes, master, ...(realtime_topic ? { realtime_topic } : {}) }, { headers: NO_STORE });
}
