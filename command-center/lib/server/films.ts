import "server-only";
import { cache } from "react";
import { NextResponse } from "next/server";
import { createClient, getUser } from "@/lib/supabase/server";
import { isPlatformAdmin } from "@/lib/auth/org-roles";
import { getOrgContext } from "@/lib/orgs-server";
import { parseJsonCapped } from "@/lib/server/json-body";
import { rateRefusal, takeWebRate, type RateRule } from "@/lib/server/web-rate";
import {
  CREATE_LIMITS,
  FILM_LIST_COLUMNS,
  FILM_LIST_LIMIT,
  coerceFilmList,
  coerceFilmView,
  mapFilmDbError,
  parseFilmId,
  type FilmError,
  type FilmListItem,
  type FilmListScope,
  type FilmView,
} from "@/lib/films";

/**
 * Studio → Projects on the server (internal name: films; migration 0166, docs/FILM_STUDIO.md). Every call is the signed-in member's
 * own Supabase client (anon key + session cookie): RLS for the list, and 0166's four member functions, which check the role and the
 * organization again and write the audit row (film_events) themselves. Never the service key; 0166 does not even grant it these
 * functions. Nothing here prices, holds, starts or calls a vendor: P1 is drafts only.
 */

export const NO_STORE = { "cache-control": "no-store" };

/**
 * NIGHTSHIFT_FILM_STUDIO (server-side only, never a NEXT_PUBLIC value), default off:
 *   - `off` (unset, empty, anything unrecognised): the pages and the routes are a 404, and no navigation lists the section;
 *   - `admins`: only a platform owner/admin sees it (the operator trying the unfinished section in production); everyone else, 404;
 *   - `on` (also 1/true/yes): a member of a workspace whose own switch is on (org_film_settings.film_studio_enabled, migration
 *     0198, default false; filmStudioOrgOn), and for one project its own workspace as well (filmGateFor, filmStudioOpenFor).
 *     Without that, `on` would open the section to every workspace the moment the owner tried it for one, while start_film still
 *     refused them all: a section that answers "not open" on every click.
 * The platform switch (film_studio_settings, 0171) is not readable by any API role, so it is not read here: quote_film and
 * start_film enforce it themselves (both read 0198's film_studio_on_for, the platform's switch AND the workspace's), as before.
 */
export const FILM_STUDIO_FLAG = "NIGHTSHIFT_FILM_STUDIO";
export type FilmStudioMode = "off" | "admins" | "on";

export function filmStudioMode(raw: string | undefined = process.env.NIGHTSHIFT_FILM_STUDIO): FilmStudioMode {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "admins") return "admins";
  return ["on", "1", "true", "yes"].includes(v) ? "on" : "off";
}

/**
 * Is the section listed for this viewer? Presentation only: the pages and routes check again (filmStudioOpen / filmGate). `orgOn` is
 * the workspace answer (filmStudioViewerOn / filmStudioOpen), and counts only under `on`: `admins` is the operator's beta, whatever a
 * workspace's switch says.
 */
export function filmStudioListed(mode: FilmStudioMode, operator: boolean, orgOn: boolean): boolean {
  return mode === "on" ? orgOn : mode === "admins" && operator;
}

type OrgSwitchRow = { org_id: string; film_studio_enabled: boolean };

function isOrgSwitchRow(row: unknown): row is OrgSwitchRow {
  const r = row as Partial<OrgSwitchRow> | null;
  return !!r && typeof r === "object" && typeof r.org_id === "string" && typeof r.film_studio_enabled === "boolean";
}

function orgSwitchUnknown(orgIds: readonly string[], code: string) {
  // The organization ids and a closed code only: never the client, a header or the database's message.
  console.error("films: org_film_settings could not be read (org %s, %s); Film Studio is hidden", orgIds.join(",") || "none", code);
}

/**
 * Is Film Studio switched on for any of these workspaces (org_film_settings.film_studio_enabled, 0198)? Read with the member's own
 * client: 0198 grants authenticated `select (film_studio_enabled)` and 0171's org_film_settings_select (RLS) lets a member read only
 * their own workspaces' rows, so an id the caller is not in simply has no row. No row is false (every workspace starts off). A failed
 * read, a throw or an answer of the wrong shape is also false, logged once: an unknown is not a yes (CLAUDE.md rules 4 and 5).
 */
export async function filmStudioOrgOn(supabase: Client | null, orgIds: readonly string[]): Promise<boolean> {
  const ids = orgIds.map((id) => parseFilmId(id)).filter((id): id is string => id !== null);
  if (ids.length === 0) return false;
  if (!supabase) {
    orgSwitchUnknown(ids, "no_client");
    return false;
  }
  try {
    const { data, error } = await supabase.from("org_film_settings").select("org_id, film_studio_enabled").in("org_id", ids);
    if (error) {
      orgSwitchUnknown(ids, typeof error.code === "string" && error.code ? error.code : "error");
      return false;
    }
    if (!Array.isArray(data) || !data.every(isOrgSwitchRow)) {
      orgSwitchUnknown(ids, "unexpected_shape");
      return false;
    }
    return data.some((r) => r.film_studio_enabled === true && ids.includes(r.org_id.toLowerCase()));
  } catch {
    orgSwitchUnknown(ids, "threw");
    return false;
  }
}

/**
 * The open workspace's switch (getOrgContext's `current`), once per rendered request: React's cache() memoizes within one server
 * render only (never across requests, and not at all in a route handler, which then simply reads again), so the layout, the page and
 * a shelf share one read and, when it fails, one log line. No open workspace is off; a membership lookup that failed (getOrgContext
 * `unavailable`) is off too, and said.
 */
const currentOrgFilmOn = cache(async (): Promise<boolean> => {
  let ids: string[] = [];
  try {
    const ctx = await getOrgContext();
    if (ctx.unavailable) {
      orgSwitchUnknown(ids, "org_context_unavailable");
      return false;
    }
    if (!ctx.current) return false;
    ids = [ctx.current.id];
    return await filmStudioOrgOn(await createClient(), ids);
  } catch {
    orgSwitchUnknown(ids, "threw");
    return false;
  }
});

/**
 * The workspace answer for the navigation under `on` (no read under `off` or `admins`): the open workspace's own switch, in a channel
 * view and in the every-channel roll-up alike. Not "any of the viewer's workspaces" in the roll-up: every page and route behind the
 * entry checks the open workspace, so any other answer would list a link to a 404.
 */
export async function filmStudioViewerOn(mode: FilmStudioMode): Promise<boolean> {
  return mode === "on" ? currentOrgFilmOn() : false;
}

/** May this request open the section's pages? An unknown admin answer is "no" (isPlatformAdmin folds errors to false), and so is an unknown workspace switch. */
export async function filmStudioOpen(mode: FilmStudioMode = filmStudioMode()): Promise<boolean> {
  if (mode === "off") return false;
  if (mode === "on") return currentOrgFilmOn();
  return isPlatformAdmin();
}

function filmOrgUnknown(filmId: string, code: string) {
  console.error("films: the project's workspace could not be read (film %s, %s); it is closed", filmId, code);
}

/** Look up the project's workspace with the member's own client. RLS hides rows the caller cannot read. */
async function filmProjectOrg(supabase: Client | null, id: unknown): Promise<string | null> {
  const filmId = parseFilmId(id);
  if (!filmId || !supabase) return null;
  try {
    const { data, error } = await supabase.from("films").select("org_id").eq("id", filmId).maybeSingle();
    if (error) {
      filmOrgUnknown(filmId, typeof error.code === "string" && error.code ? error.code : "error");
      return null;
    }
    if (data === null) return null;
    const org = parseFilmId((data as { org_id?: unknown }).org_id);
    if (!org) filmOrgUnknown(filmId, "unexpected_shape");
    return org;
  } catch {
    filmOrgUnknown(filmId, "threw");
    return null;
  }
}

/** A permitted read of a named project also needs the project's own workspace switch. */
async function filmOrgOnFor(supabase: Client | null, id: unknown): Promise<boolean> {
  const orgId = await filmProjectOrg(supabase, id);
  return orgId !== null && filmStudioOrgOn(supabase, [orgId]);
}

/** filmStudioOpen for a page about one project: under `on`, the open workspace AND the project's own workspace are switched on. */
export async function filmStudioOpenFor(id: unknown, mode: FilmStudioMode = filmStudioMode()): Promise<boolean> {
  if (mode !== "on") return filmStudioOpen(mode);
  if (!(await currentOrgFilmOn())) return false;
  return filmOrgOnFor(await createClient(), id);
}

export function filmFail(error: FilmError, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return NextResponse.json({ error, ...extra }, { status, headers: { ...NO_STORE, ...headers } });
}

/** A database refusal as the route's answer: a closed word, its status, and the database's own sentence when it gave one. */
export function filmRefusal(error: { code?: string; message?: string; details?: string | null }) {
  const m = mapFilmDbError(error);
  return filmFail(m.error, m.status, m.detail ? { detail: m.detail } : {});
}

type Client = NonNullable<Awaited<ReturnType<typeof createClient>>>;
export type FilmGate = { ok: true; supabase: Client; userId: string } | { ok: false; response: NextResponse };

/**
 * The first lines of every /api/films route, in this order: the switch (404 before the session is read, so a switched-off route does
 * not tell a visitor whether they are signed in), the session (401), the admins-only check (404, the same answer as "off"), the client,
 * and under `on` the open workspace's own switch (404 again, so a workspace that is off cannot tell the section exists).
 *
 * A route that names a project uses filmGateFor, which also checks the project's own workspace.
 */
export async function filmGate(mode: FilmStudioMode = filmStudioMode()): Promise<FilmGate> {
  if (mode === "off") return { ok: false, response: filmFail("not_found", 404) };
  const user = await getUser();
  if (!user) return { ok: false, response: filmFail("session_expired", 401) };
  if (mode === "admins" && !(await isPlatformAdmin())) return { ok: false, response: filmFail("not_found", 404) };
  const supabase = await createClient();
  if (!supabase) return { ok: false, response: filmFail("not_configured", 503) };
  if (mode === "on" && !(await currentOrgFilmOn())) return { ok: false, response: filmFail("not_found", 404) };
  return { ok: true, supabase, userId: user.id };
}

/**
 * filmGate for a route that names a project (/api/films/[id]/*): the same order and answers, and under `on` the project's own
 * workspace must be switched on as well (filmOrgOnFor); a project that is missing, unreadable or in a workspace that is off is the same
 * 404 not_found. quote_film and start_film keep 0198's own check (film_studio_on_for, with the platform's switch) as well.
 */
export async function filmGateFor(id: string, mode: FilmStudioMode = filmStudioMode()): Promise<FilmGate> {
  const gate = await filmGate(mode);
  if (!gate.ok || mode !== "on") return gate;
  if (!(await filmOrgOnFor(gate.supabase, id))) return { ok: false, response: filmFail("not_found", 404) };
  return gate;
}

/** Saves and paid actions must still target the open workspace when the request arrives, even from a stale browser tab. */
export async function filmGateForWrite(id: string, mode: FilmStudioMode = filmStudioMode()): Promise<FilmGate> {
  const gate = await filmGate(mode);
  if (!gate.ok) return gate;
  const current = await currentFilmOrg();
  // Under `on`, filmGate already checked this workspace's switch. The database still checks the caller's role on every write.
  if (!current || await filmProjectOrg(gate.supabase, id) !== current.id) return { ok: false, response: filmFail("not_found", 404) };
  return gate;
}

/** The route's per-person limit (lib/server/web-rate), or the refusal to send. */
export async function filmRate(userId: string, rule: RateRule): Promise<NextResponse | null> {
  const decision = await takeWebRate(userId, rule);
  if (decision === "ok") return null;
  const r = rateRefusal(decision, rule);
  return filmFail(r.body.error as FilmError, r.status, {}, r.headers);
}

/** A JSON object body under a byte cap, or undefined (a 400, not a 500). */
export async function readFilmBody(request: Request, maxBytes: number): Promise<Record<string, unknown> | undefined> {
  try {
    const body = await parseJsonCapped(request, maxBytes);
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The workspace the app has open: a project is created in it, and the list reads it. */
export async function currentFilmOrg(): Promise<{ id: string; role: string } | null> {
  const ctx = await getOrgContext();
  return ctx.current ? { id: ctx.current.id, role: ctx.current.role } : null;
}

export { FILM_LIST_LIMIT };

export type FilmListRead = { ok: true; films: FilmListItem[] } | { ok: false; error: "not_available" | "read_failed" };

/** The workspace's projects, newest change first: the open ones, or the archived ones. A failed read is said, never an empty list. */
export async function listFilms(supabase: Client, orgId: string, archived: boolean, scope: FilmListScope = "recent"): Promise<FilmListRead> {
  if (!parseFilmId(orgId)) return { ok: false, error: "read_failed" };
  try {
    let q = supabase.from("films").select(FILM_LIST_COLUMNS).eq("org_id", orgId);
    q = archived ? q.eq("status", "archived") : q.neq("status", "archived");
    const limit = scope === "all" ? CREATE_LIMITS.max_films_total : FILM_LIST_LIMIT;
    const { data, error } = await q.order("updated_at", { ascending: false }).limit(limit);
    if (error) return { ok: false, error: mapFilmDbError(error).error === "not_available" ? "not_available" : "read_failed" };
    return { ok: true, films: coerceFilmList(data) };
  } catch {
    return { ok: false, error: "read_failed" };
  }
}

export type FilmRead = { ok: true; view: FilmView; raw: unknown } | { ok: false; error: FilmError; status: number };

/**
 * Every model a project's start can price (migration 0266): the project's key-frame and clip models and its narration voice model,
 * and each scene's own key-frame and clip models. The start route sends the server-signed country (lib/server/geo-claim.ts) only
 * when one of them has a country list, exactly as Run now does for a workflow's steps; start_film reads that claim, refuses a model
 * the country may not use, and records the country the project's takes carry.
 *   `{ ok: true, models }`  read;
 *   `{ ok: false, missing: true }`  no such project for this member (the route answers 404, as film_json would);
 *   `{ ok: false, missing: false }`  the read failed: the route starts without a claim and lets the database decide (a gated project
 *     is refused country_unverified with nothing held, an ungated one starts as before; Lens L1).
 */
export type FilmModels = { ok: true; models: string[] } | { ok: false; missing: boolean };

export async function filmModels(supabase: Client, filmId: string): Promise<FilmModels> {
  try {
    const film = await supabase.from("films").select("keyframe_model, clip_model, voice").eq("id", filmId).maybeSingle();
    if (film.error) return { ok: false, missing: false };
    if (!film.data) return { ok: false, missing: true };
    const scenes = await supabase.from("film_scenes").select("keyframe_model, clip_model").eq("film_id", filmId);
    if (scenes.error || !Array.isArray(scenes.data)) return { ok: false, missing: false };
    const f = film.data as { keyframe_model?: unknown; clip_model?: unknown; voice?: unknown };
    const voice = f.voice && typeof f.voice === "object" ? (f.voice as { model?: unknown }).model : undefined;
    const all = [f.keyframe_model, f.clip_model, voice,
      ...(scenes.data as { keyframe_model?: unknown; clip_model?: unknown }[]).flatMap((s) => [s.keyframe_model, s.clip_model])];
    return { ok: true, models: [...new Set(all.filter((m): m is string => typeof m === "string" && m.length > 0))] };
  } catch {
    return { ok: false, missing: false };
  }
}

/** One project through film_json (viewer and up; another workspace's project reads exactly like a missing one). */
export async function readFilm(supabase: Client, id: string): Promise<FilmRead> {
  const filmId = parseFilmId(id);
  if (!filmId) return { ok: false, error: "not_found", status: 404 };
  try {
    const { data, error } = await supabase.rpc("film_json", { p_film: filmId });
    if (error) {
      const m = mapFilmDbError(error);
      // film_json answers 42501 only when there is no signed-in caller: an ended session, not a missing right.
      return m.error === "forbidden" ? { ok: false, error: "session_expired", status: 401 } : { ok: false, error: m.error, status: m.status };
    }
    const view = coerceFilmView(data);
    return view ? { ok: true, view, raw: data } : { ok: false, error: "failed", status: 502 };
  } catch {
    return { ok: false, error: "failed", status: 502 };
  }
}

/** A write's answer: the film's new read model (0166's functions all return film_read), checked before it is passed on. */
export function filmAnswer(data: unknown, status = 200) {
  if (!coerceFilmView(data)) return filmFail("failed", 502);
  return NextResponse.json({ film: data }, { status, headers: NO_STORE });
}
