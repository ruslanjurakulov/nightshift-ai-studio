/** The Studio URL context that can offer a film handoff. Every request repeats these checks on the server. */
export type FilmEditorScope = { orgId: string; userId: string; channel: string; channelId: string | null };

export const FILM_EDITOR_WORKSPACE = "film-edit-workspace";

/** Workspace-wide films have no channel restriction. A selected channel cannot act on another channel's film. */
export function filmEditorChannelMatches(filmChannelId: string | null, channelId: string | null): boolean {
  return filmChannelId === null || channelId === null || filmChannelId === channelId;
}

export const FILM_EDITOR_ERRORS = {
  bad_request: 400,
  session_expired: 401,
  forbidden: 403,
  not_found: 404,
  editor_snapshot_missing: 409,
  editor_source_unavailable: 409,
  editor_cut_unsupported: 409,
  editor_project_deleted: 409,
  idempotency_conflict: 409,
  limit_reached: 429,
  rate_limited: 429,
  failed: 502,
  not_available: 503,
} as const;

export type FilmEditorError = keyof typeof FILM_EDITOR_ERRORS;

export function filmEditorError(value: unknown): FilmEditorError {
  return typeof value === "string" && Object.hasOwn(FILM_EDITOR_ERRORS, value) ? (value as FilmEditorError) : "failed";
}
