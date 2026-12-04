import "server-only";

import { channelInScope, isScoped, type ChannelScope } from "@/lib/channels";
import { coerceFilmList, FILM_LIST_COLUMNS, mapFilmDbError, parseFilmId, type FilmStatus } from "@/lib/films";
import type { BrainProjectRead } from "@/lib/brain/dashboard";
import { filmGate, filmStudioMode } from "@/lib/server/films";
import { viewingAsOperator } from "@/lib/server/owner-view";

const ACTIVE_STATUSES: readonly FilmStatus[] = ["draft", "planning", "planned", "queued", "running", "draining", "paused", "assembling", "failed"];

/** The most recently changed Studio film the viewer can continue in this workspace and channel. */
export async function readBrainProject(orgId: string, scope: ChannelScope): Promise<BrainProjectRead> {
  const channelId = isScoped(scope.selection) ? scope.selection : null;
  if (!parseFilmId(orgId) || (channelId && !channelInScope(channelId, scope))) return { state: "hidden" };

  try {
    const mode = filmStudioMode();
    if (mode === "admins" && !(await viewingAsOperator())) return { state: "hidden" };
    const gate = await filmGate(mode);
    if (!gate.ok) return { state: gate.response.status === 503 ? "failed" : "hidden" };

    let query = gate.supabase.from("films").select(`org_id, ${FILM_LIST_COLUMNS}`)
      .eq("org_id", orgId).is("archived_at", null).in("status", ACTIVE_STATUSES);
    if (channelId) query = query.eq("channel_id", channelId);
    const { data, error } = await query.order("updated_at", { ascending: false }).order("id")
      .limit(1).abortSignal(AbortSignal.timeout(5000));
    if (error) return { state: mapFilmDbError(error).error === "not_available" ? "not_available" : "failed" };
    if (!Array.isArray(data)) return { state: "failed" };
    if (data.length === 0) return { state: "empty" };

    const row = data[0];
    const project = coerceFilmList([row])[0];
    if (row?.org_id !== orgId || !project || !ACTIVE_STATUSES.includes(project.status) || (channelId && project.channelId !== channelId)) {
      return { state: "failed" };
    }
    return { state: "ok", project };
  } catch {
    return { state: "failed" };
  }
}
