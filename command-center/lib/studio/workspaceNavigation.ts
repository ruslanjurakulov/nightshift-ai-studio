import { parseFilmId } from "@/lib/films";

type Search = Pick<URLSearchParams, "getAll"> | null;
type FilmView = "live" | "timeline";

function one(search: Search, key: string) {
  const values = search?.getAll(key);
  return values?.length === 1 ? values[0] : null;
}

/** Read only a single scene on the exact film view. A changing route can temporarily render the previous film. */
export function filmSceneFromSearch(search: Search, view: FilmView, filmId: string | null): string | null | undefined {
  if (!filmId || one(search, "view") !== view || parseFilmId(one(search, "film")) !== filmId) return undefined;
  return parseFilmId(one(search, "scene"));
}

/** Next integrates native replaceState with useSearchParams. It updates links and refresh/back without adding history entries. */
export function replaceFilmScene(path: string, view: FilmView, filmId: string, scene: string | null): boolean {
  const url = new URL(window.location.href);
  if (url.pathname !== path || filmSceneFromSearch(url.searchParams, view, filmId) === undefined) return false;
  const previous = url.searchParams.getAll("scene");
  if (scene === null ? previous.length === 0 : previous.length === 1 && previous[0] === scene) return false;
  if (scene) url.searchParams.set("scene", scene);
  else url.searchParams.delete("scene");
  window.history.replaceState(null, "", url);
  return true;
}

/** Only carry context used by Studio. A channel run or brief can return to Live even after visiting the film picker. */
export function workspaceContext(search: Search, project?: string | null) {
  const params = new URLSearchParams();
  const urlFilm = parseFilmId(one(search, "film"));
  const film = parseFilmId(project) ?? urlFilm;
  const run = one(search, "run");
  const channel = one(search, "channel");
  const since = one(search, "since");
  const hold = one(search, "hold");
  const brain = parseFilmId(one(search, "brain")) ?? parseFilmId(one(search, "liveBrief"));
  if (film) {
    params.set("film", film);
    const scene = film === urlFilm ? parseFilmId(one(search, "scene")) : null;
    if (scene) params.set("scene", scene);
  } else if (run && /^[1-9][0-9]{0,14}$/.test(run)) params.set("run", run);
  else if (channel && /^[a-z0-9][a-z0-9-]{0,63}$/.test(channel) && since && Number.isFinite(Date.parse(since))) {
    params.set("channel", channel);
    params.set("since", since);
    if (hold && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,79}$/.test(hold)) params.set("hold", hold);
  } else if (brain) params.set("brain", brain);
  return params;
}

export function hasLiveTarget(context: URLSearchParams, aiChat: boolean | undefined): boolean {
  return context.has("run") || context.has("channel") || (aiChat === true && context.has("brain"));
}

export function workspaceHref(viewName: "canvas" | "live" | "timeline", context: URLSearchParams): string {
  const query = new URLSearchParams();
  if (viewName !== "canvas") query.set("view", viewName);
  // On Canvas, ?brain= opens the assistant. Keep the brief for returning to Live without reopening chat.
  context.forEach((value, key) => query.set(key === "brain" && viewName === "canvas" ? "liveBrief" : key, value));
  const params = query.toString();
  return params ? `/studio?${params}` : "/studio";
}
