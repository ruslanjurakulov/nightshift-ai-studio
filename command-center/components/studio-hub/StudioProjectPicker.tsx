"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Activity, ArrowUpRight, ChevronRight, Clapperboard, Search, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import { useChannelPath } from "@/lib/channels-client";
import { LocalTime } from "@/components/ui/LocalTime";
import { clock, FILM_LIST_LIMIT, FILM_STATUSES, type FilmStatus } from "@/lib/films";
import { useFilmList } from "@/components/studio-timeline/useTimelineData";
import "./studio-project-picker.css";

function searchTitle(value: string, locale: string) {
  return value.trim().normalize("NFC").toLocaleLowerCase(locale).replace(/[ʻʼ‘’`]/gu, "'");
}

export function StudioProjectPicker({ view }: { view: "live" | "timeline" }) {
  const { t, locale, fmt } = useI18n();
  const c = t.studioTimeline;
  const filmCopy = filmStudioStrings(locale);
  const path = useChannelPath();
  const recent = useFilmList(true);
  const [searchAll, setSearchAll] = useState(false);
  const complete = useFilmList(searchAll, "all");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<FilmStatus | "">("");
  const { load, reload } = searchAll && (query.trim() || status) ? complete : recent;
  const search = useRef<HTMLInputElement>(null);
  const singleResult = useRef<HTMLAnchorElement>(null);
  const id = useId();
  const rows = load.state === "ready" ? load.films : [];
  const Icon = view === "live" ? Activity : Clapperboard;
  const term = searchTitle(query, locale);
  const matches = rows.filter((film) => (!status || film.status === status) && searchTitle(film.title, locale).includes(term));
  const saturated = recent.load.state === "ready" && recent.load.films.length >= FILM_LIST_LIMIT;
  const knownStatuses = new Set(rows.map((film) => film.status));
  const options = FILM_STATUSES.filter((value) => value !== "archived" && (saturated || knownStatuses.has(value)));
  function searchFullList() {
    if (saturated) setSearchAll(true);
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
        {recent.load.state === "ready" && recent.load.films.length > 1 && <div className="sfp-tools">
          <div className="sfp-search" role="search" aria-label={c.findProject}>
            <Search size={18} aria-hidden />
            <input ref={search} aria-label={c.findProject} placeholder={c.findProject} value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (e.target.value.trim()) searchFullList();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && singleResult.current) {
                  e.preventDefault();
                  singleResult.current.click();
                }
              }} />
            {query && <button type="button" aria-label={c.clearProjectSearch} onClick={clear}><X size={16} aria-hidden /></button>}
          </div>
          {options.length > 1 && <select className="sfp-filter" aria-label={c.filterStatus} value={status}
            onChange={(e) => { setStatus(e.target.value as FilmStatus | ""); if (e.target.value) searchFullList(); }}>
            <option value="">{c.allStatuses}</option>
            {options.map((value) => <option key={value} value={value}>{filmCopy.status[value]}</option>)}
          </select>}
        </div>}
        {load.state === "ready" && matches.length > 0 ? (
          <ul className="sfp-list">
            {matches.map((f) => (
              <li key={f.id}>
                <Link className="sfp-row" ref={matches.length === 1 ? singleResult : undefined} href={path(`/studio?view=${view}&film=${f.id}`)}>
                  <span className="sfp-format" data-aspect={f.aspect} aria-hidden="true"><i /></span>
                  <span className="sfp-project-text"><strong dir="auto">{f.title}</strong>
                    <span className="sfp-meta">{f.aspect} · {fmt(c.plannedLength, { t: clock(f.targetSeconds) })}</span>
                    {f.updatedAt && <span className="sfp-meta">{filmCopy.list.changed} <LocalTime iso={f.updatedAt} locale={locale} /></span>}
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
            {load.state === "ready" && status && <button className="sfp-projects" type="button" onClick={() => { setStatus(""); clear(); }}>{c.resetFilters}</button>}
            {load.state === "error" && <button className="sfp-projects" type="button" onClick={() => void reload()}>{c.retry}</button>}
            {load.state === "expired" && <Link className="sfp-projects" href={"/login?next=" + encodeURIComponent(path("/studio?view=" + view))}>{filmCopy.signIn}</Link>}
          </div>
        )}
      </section>
    </div>
  );
}
