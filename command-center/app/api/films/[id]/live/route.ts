import { NextResponse } from "next/server";
import { FILM_CAPTION_COLUMNS, namesFilmCaptions } from "@/lib/media";
import { NO_STORE, currentFilmOrg, filmFail, filmGateFor, readFilm, type FilmGate } from "@/lib/server/films";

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
 * its final file and its credits, and 0246's assembly percent), each take's stored money and error word (and 0246's vendor percent and
 * status word), and 0248's typical take durations. A read of either that fails is null in the answer
 * ("not known"), never an empty list: an assembly that cannot be read must not look like one that has not started (CLAUDE.md rule 5).
 * Nothing here starts, prices or retries anything.
 */
/**
 * 0246's figures say how far a RUNNING take or assembly is. The columns keep their last value after it ends (clearing them would
 * mean replacing 0171's bodies), so a completed take could read 45 and a failed assembly 100: outside "running" they are null,
 * "not known" (CLAUDE.md rule 5). A row whose status was not read keeps nothing either.
 */
function onlyWhileRunning(rows: unknown[] | null, statusKey: string, keys: string[]): unknown[] | null {
  if (!rows) return rows;
  return rows.map((row) => {
    if (!row || typeof row !== "object") return row;
    const r = row as Record<string, unknown>;
    if (!keys.some((k) => k in r) || r[statusKey] === "running") return r;
    const out = { ...r };
    for (const k of keys) if (k in out) out[k] = null;
    return out;
  });
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gate = await filmGateFor(id);
  if (!gate.ok) return gate.response;
  const read = await readFilm(gate.supabase, id);
  if (!read.ok) return filmFail(read.error, read.status);
  const film = read.view.film;
  const filmId = film.id;
  // The recovery panel (FilmRecovery) is shown only to an owner or admin of the open workspace, and only for that workspace's film;
  // the id scopes the tab's pending confirmation to this person. quote_film_resume and start_film_resume decide who may spend.
  const org = film.status === "paused" ? await currentFilmOrg() : null;
  const viewerId = org?.id === film.orgId && (org.role === "owner" || org.role === "admin") ? gate.userId : null;
  const topicRead = realtimeTopic(gate.supabase, filmId);

  // 0246's assembly_progress first; a database without it answers the shape before it (the progress then reads "not known").
  let segments: unknown[] | null = null;
  const segmentBase = "id,status,assembly_status,assembly_asset_id,confirmed_credits,captured_credits,assembly_confirmed_credits,assembly_charged_credits,created_at";
  for (const columns of [`${segmentBase},assembly_progress,assembly_progress_at`, segmentBase]) {
    try {
      const s = await gate.supabase.from("film_segments").select(columns).eq("film_id", filmId).order("n", { ascending: false }).limit(MAX_SEGMENTS);
      if (!s.error && Array.isArray(s.data)) {
        segments = s.data;
        break;
      }
    } catch {
      /* the next shape, or null */
    }
  }

  // The money columns are 0171's (and charge_basis); without them the error words (0166) are still worth having, so a refused read tries once more
  // without the money, and the money then reads as "not recorded".
  let takes: unknown[] | null = null;
  // charge_basis (0171) tells a retry's superseded first attempt from any other superseding (lib/studio/liveGraph pickSlot).
  // progress, vendor_state, progress_at (0246): the vendor's own percent and status word of a running take, null when not known.
  for (const columns of [
    "id,status,error_code,confirmed_credits,charged_credits,charge_basis,progress,vendor_state,progress_at",
    "id,error_code,confirmed_credits,charged_credits,charge_basis",
    "id,error_code,confirmed_credits,charged_credits",
    "id,error_code",
  ]) {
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
  // final video's panel, and whether it names its own captions file (S4 G3: only a flag goes out, never the file's id). A read that
  // fails is null: the view says the record could not be read.
  let master: { asset_id: string; mix_format: unknown; sound: unknown; has_captions?: true } | null = null;
  const newest = (segments ?? []).find((s) => typeof (s as { assembly_asset_id?: unknown }).assembly_asset_id === "string") as
    | { assembly_asset_id: string }
    | undefined;
  if (newest) {
    try {
      const m = await gate.supabase
        .from("media_assets")
        .select(`id,kind,source,mix_format:provenance->mix_format,sound:provenance->sound,${FILM_CAPTION_COLUMNS}`)
        .eq("id", newest.assembly_asset_id)
        .maybeSingle();
      if (!m.error && m.data) {
        const d = m.data as unknown as Record<string, unknown>;
        master = {
          asset_id: newest.assembly_asset_id,
          mix_format: d.mix_format ?? null,
          sound: d.sound ?? null,
          ...(namesFilmCaptions(d) ? { has_captions: true as const } : {}),
        };
      }
    } catch {
      master = null;
    }
  }


  // 0248: how long a take of each of this film's models usually takes (basis yours | nightshift | null; no ids). Only the named
  // fields pass, and n only for "yours": Nightshift's own figure never says how many takes it rests on. Null when not readable.
  let typical: unknown[] | null = null;
  try {
    const m = await gate.supabase.rpc("film_take_typical_seconds", { p_film: filmId });
    if (!m.error && Array.isArray(m.data)) {
      typical = m.data.map((row: unknown) => {
        const r = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
        const base = { model: r.model, capability: r.capability };
        if (r.basis === "yours") return { ...base, basis: "yours", median_s: r.median_s, n: r.n };
        if (r.basis === "nightshift") return { ...base, basis: "nightshift", median_s: r.median_s };
        return { ...base, basis: null };
      });
    }
  } catch {
    typical = null;
  }

  const realtime_topic = await topicRead;
  return NextResponse.json(
    {
      film: read.raw,
      segments: onlyWhileRunning(segments, "assembly_status", ["assembly_progress", "assembly_progress_at"]),
      takes: onlyWhileRunning(takes, "status", ["progress", "vendor_state", "progress_at"]),
      master,
      typical,
      viewer_id: viewerId,
      ...(realtime_topic ? { realtime_topic } : {}),
    },
    { headers: NO_STORE },
  );
}
