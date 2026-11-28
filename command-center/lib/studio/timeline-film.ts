import { parseFilmId } from "@/lib/films";

/** The old browser-wide entry has no owner, workspace or channel, so it cannot be resumed safely. */
export function timelineFilmKey(orgId: string | null, channel: string, userId: string | null): string | null {
  return orgId && userId ? `ns.studio.timeline.film.v1:${orgId}:${channel}:${userId}` : null;
}

export function lastTimelineFilm(key: string): string | null {
  try {
    return parseFilmId(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

/** Only clear the project we just checked. Another tab may have opened a different one. */
export function rememberTimelineFilm(key: string, filmId: string, available: boolean) {
  try {
    if (available) window.localStorage.setItem(key, filmId);
    else if (lastTimelineFilm(key) === filmId) window.localStorage.removeItem(key);
  } catch {
    // The project picker still works when storage is blocked.
  }
}
