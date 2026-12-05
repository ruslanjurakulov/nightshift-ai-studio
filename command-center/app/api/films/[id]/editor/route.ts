import { NextResponse } from "next/server";
import { atLeast } from "@/lib/auth/roles-shared";
import { ALL_CHANNELS_SLUG, isScoped, isValidChannelId, resolveSelection, selectionSlug } from "@/lib/channels";
import { getChannelContext } from "@/lib/channels-server";
import { MAX_DOC_BYTES, docBytes, validateTimeline } from "@/lib/editor";
import { parseFilmId } from "@/lib/films";
import { getOrgContext } from "@/lib/orgs-server";
import { NO_STORE, filmGateFor, filmRate, readFilmBody, type FilmGate } from "@/lib/server/films";
import { requireSameOrigin } from "@/lib/server/same-origin";
import { EDITOR_SEND_RATE } from "@/lib/server/web-rate";
import { FILM_EDITOR_ERRORS, filmEditorChannelMatches, filmEditorError, type FilmEditorError } from "@/lib/studio/filmEditor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };
type CutArgs = { p_org: string; p_film: string; p_master: string };
type Client = Extract<FilmGate, { ok: true }>["supabase"];
type CutScope = { args: CutArgs; client: Client; userId: string };

const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });
const fail = (error: FilmEditorError) => json({ error }, FILM_EDITOR_ERRORS[error]);

function rpcRefusal(error: { code?: string; message?: string }) {
  if (error.code === "PGRST202" || error.code === "42883") return fail("not_available");
  if (error.message === "film_not_found") return fail("not_found");
  if (error.message === "invalid_doc") return fail("editor_cut_unsupported");
  if (error.message === "invalid_asset") return fail("editor_source_unavailable");
  if (error.code === "42501") return fail("forbidden");
  return fail(filmEditorError(error.message));
}

/** The body/query asserts the Studio view that rendered the action. Authority stays with the server workspace and film row. */
async function cutScope(filmId: string, input: Record<string, unknown>): Promise<CutScope | Response> {
  const gate = await filmGateFor(filmId);
  if (!gate.ok) return gate.response;
  const p_film = parseFilmId(filmId);
  if (!p_film) return fail("not_found");
  const orgId = parseFilmId(input.org_id);
  const p_master = parseFilmId(input.master_id);
  const channel = input.channel;
  if (!orgId || !p_master || typeof channel !== "string" || (channel !== ALL_CHANNELS_SLUG && !isValidChannelId(channel))) {
    return fail("bad_request");
  }
  const org = await getOrgContext();
  const current = org.supported ? org.current : null;
  if (!current || current.id !== orgId) return fail("not_found");
  const [channels, film] = await Promise.all([
    getChannelContext(),
    gate.supabase.from("films").select("org_id,channel_id").eq("id", p_film).eq("org_id", current.id).maybeSingle(),
  ]);
  if (film.error) return fail("failed");
  if (!film.data || film.data.org_id !== current.id) return fail("not_found");
  const selection = resolveSelection(channel, channels.channels);
  const filmChannelId = film.data.channel_id;
  if (selectionSlug(selection, channels.channels) !== channel
    || (filmChannelId !== null && !channels.channels.some((item) => item.channel_id === filmChannelId))
    || !filmEditorChannelMatches(filmChannelId, isScoped(selection) ? selection : null)) return fail("not_found");
  if (!atLeast(current.role, "editor")) return fail("forbidden");
  return { client: gate.supabase, userId: gate.userId, args: { p_org: current.id, p_film, p_master } };
}

/** Only the database's immutable cut is read here. A client never submits a timeline document. */
async function verifyCut(scope: CutScope): Promise<Response | null> {
  const { data, error } = await scope.client.rpc("get_film_editor_cut", scope.args);
  if (error) return rpcRefusal(error);
  if (!data || typeof data !== "object" || !parseFilmId(data.snapshot_id)) return fail("failed");
  const projectId = parseFilmId(data.project_id);
  if (data.project_id !== null && !projectId) return fail("failed");
  if (!projectId && (validateTimeline(data.doc).length || docBytes(data.doc) > MAX_DOC_BYTES)) return fail("editor_cut_unsupported");
  return null;
}

/** Shows the action only when this ready cut can be opened. No project or credit hold is written by a read. */
export async function GET(request: Request, { params }: RouteContext) {
  const { id } = await params;
  const input = Object.fromEntries(new URL(request.url).searchParams);
  try {
    const scope = await cutScope(id, input);
    if (scope instanceof Response) return scope;
    return await verifyCut(scope) ?? json({ available: true });
  } catch {
    return fail("failed");
  }
}

/** Opens an independently editable cut. The RPC repeats access/source checks and owns atomic creation and replay. */
export const POST = requireSameOrigin(async function POST(request: Request, { params }: RouteContext) {
  const { id } = await params;
  const body = await readFilmBody(request, 2_048);
  try {
    const scope = await cutScope(id, body ?? {});
    if (scope instanceof Response) return scope;
    const requestId = parseFilmId(body?.request_id);
    if (!requestId) return fail("bad_request");
    const limited = await filmRate(scope.userId, EDITOR_SEND_RATE);
    if (limited) return limited;
    const refusal = await verifyCut(scope);
    if (refusal) return refusal;
    const { data, error } = await scope.client.rpc("import_film_editor_cut", { ...scope.args, p_request: requestId });
    if (error) return rpcRefusal(error);
    const project_id = parseFilmId(data?.project_id);
    if (!project_id || typeof data?.created !== "boolean") return fail("failed");
    return json({ project_id, created: data.created }, data.created ? 201 : 200);
  } catch {
    return fail("failed");
  }
});
