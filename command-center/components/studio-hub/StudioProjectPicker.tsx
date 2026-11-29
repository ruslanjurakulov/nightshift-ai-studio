"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Activity, ArrowUpRight, ChevronRight, Clapperboard, Search, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import { useChannelPath } from "@/lib/channels-client";
import { clock, FILM_LIST_LIMIT } from "@/lib/films";
import { useFilmList } from "@/components/studio-timeline/useTimelineData";
import "./studio-project-picker.css";

export function StudioProjectPicker({ view }: { view: "live" | "timeline" }) {
  const { t, locale, fmt } = useI18n();
  const c = t.studioTimeline;
  const filmCopy = filmStudioStrings(locale);
  const path = useChannelPath();
  const recent = useFilmList(true);
  const [searchAll, setSearchAll] = useState(false);
  const complete = useFilmList(searchAll, "all");
  const { load, reload } = searchAll ? complete : recent;
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const rows = load.state === "ready" ? load.films : [];
  const Icon = view === "live" ? Activity : Clapperboard;
  const term = query.trim().normalize("NFC").toLocaleLowerCase(locale);
  const matches = rows.filter((f) => f.title.normalize("NFC").toLocaleLowerCase(locale).includes(term));
  function changeQuery(value: string) {
    setQuery(value);
    // Most workspaces fit in the initial list. For larger ones read every title once, when search is first used.
    if (value.trim() && recent.load.state === "ready" && recent.load.films.length >= FILM_LIST_LIMIT) setSearchAll(true);
  }
  const clear = () => {
    setQuery("");
    search.current?.focus();
  };
  return (
    <div className="studio-film-picker-scroll">
      <section className="studio-film-picker" aria-labelledby={id} data-testid={view + "-project-picker"}>
        <header className="sfp-header">
          <div className="sfp-heading">
            <Icon aria-hidden className="sfp-icon" />
            <h1 id={id}>{view === "live" ? c.pickLive : c.pickTitle}</h1>
          </div>
          {load.state === "ready" && <Link className="sfp-projects" href={path("/create/projects")}>
            {c.pickOpen}<ArrowUpRight size={16} aria-hidden />
          </Link>}
        </header>
        {recent.load.state === "ready" && recent.load.films.length > 1 && <div className="sfp-search" role="search" aria-label={c.findProject}>
          <Search size={18} aria-hidden />
          <input ref={search} aria-label={c.findProject} placeholder={c.findProject} value={query} onChange={(e) => changeQuery(e.target.value)} />
          {query && <button type="button" aria-label={c.clearProjectSearch} onClick={clear}><X size={16} aria-hidden /></button>}
        </div>}
        {load.state === "ready" && matches.length > 0 ? (
          <ul className="sfp-list">
            {matches.map((f) => (
              <li key={f.id}>
                <Link className="sfp-row" href={path(`/studio?view=${view}&film=${f.id}`)}>
                  <span className="sfp-project-text"><strong dir="auto">{f.title}</strong>
                    <span className="sfp-meta">{f.aspect} · {fmt(c.plannedLength, { t: clock(f.targetSeconds) })}</span>
                  </span>
                  <span className="sfp-status" data-status={f.status}>{filmCopy.status[f.status]}</span>
                  <ChevronRight size={16} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="sfp-message" role="status" data-testid={view + "-" + (load.state === "ready" ? "pick-empty" : load.state)}>
            {load.state === "loading" ? filmCopy.loading : load.state === "missing" ? c.missing : load.state === "expired" ? c.sessionExpired
              : load.state === "error" ? c.pickFailed : rows.length ? c.pickNoResults : c.noSavedProjects}
            {load.state === "error" && <button className="sfp-projects" type="button" onClick={() => void reload()}>{c.retry}</button>}
            {load.state === "expired" && <Link className="sfp-projects" href={"/login?next=" + encodeURIComponent(path("/studio?view=" + view))}>{filmCopy.signIn}</Link>}
          </div>
        )}
      </section>
    </div>
  );
}
