import { parseFilmId } from "@/lib/films";

/** Only carry context used by Studio. A channel run or brief can return to Live even after visiting the film picker. */
export function workspaceContext(search: Pick<URLSearchParams, "getAll"> | null, project?: string | null) {
  const one = (key: string) => {
    const values = search?.getAll(key) ?? [];
    return values.length === 1 ? values[0] : null;
  };
  const params = new URLSearchParams();
  const film = parseFilmId(project) ?? parseFilmId(one("film"));
  const run = one("run");
  const channel = one("channel");
  const since = one("since");
  const hold = one("hold");
  const brain = parseFilmId(one("brain")) ?? parseFilmId(one("liveBrief"));
  if (film) params.set("film", film);
  else if (run && /^[1-9][0-9]{0,14}$/.test(run)) params.set("run", run);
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
