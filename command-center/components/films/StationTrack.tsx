"use client";

import { fmt } from "@/lib/i18n";
import type { FilmStudioDictionary } from "@/lib/i18n/film-studio";
import { STATIONS, stationStates, type Film } from "@/lib/films";

/** The draft workflow is known. Beyond planning, the detailed stages and optional tracks are read in Live. */
export function StationTrack({ t, film }: { t: FilmStudioDictionary; film: Pick<Film, "status"> }) {
  if (film.status !== "draft" && film.status !== "planning") {
    return <p className="fs-small" data-testid="fs-project-status">{t.status[film.status]}</p>;
  }
  const states = stationStates();
  return (
    <nav className="fs-track" aria-label={t.stations.label} data-status={film.status}>
      <ol>
        {STATIONS.map((s, i) => {
          const st = states[s];
          const name = t.stations[s];
          const label = st === "later" ? name : fmt(st === "done" ? t.stations.done : t.stations.current, { station: name });
          // The segment into a station is lit only when that station is done or current: light flows up to where the project is.
          const lit = i > 0 && st !== "later";
          return (
            <li key={s} data-lit={lit ? "true" : undefined}>
              <span className="fs-node" data-s={st} aria-current={st === "current" ? "step" : undefined}>
                <span className="fs-dot" aria-hidden="true" />
                <span aria-hidden="true">{name}</span>
                <span className="fs-sr">{label}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
