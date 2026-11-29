"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { Activity, Check, ChevronDown, Clapperboard, FolderOpen, Grid2X2, Images, LayoutTemplate, SlidersHorizontal, Workflow, type LucideIcon } from "lucide-react";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { useShell } from "@/components/shell/ShellContext";
import { useChannelPath } from "@/lib/channels-client";
import { useI18n } from "@/lib/i18n/context";
import { parseFilmId } from "@/lib/films";
import { PROJECTS, TRENDS } from "@/lib/navigation";
import { useCustomerCurrent } from "./useCustomerCurrent";
import "./studio-workspace-nav.css";

type Destination = { href: string; label: string; icon: LucideIcon; current: boolean };

/** Only carry context used by Studio. A channel run or brief can return to Live even after visiting the film picker. */
function workspaceContext(search: Pick<URLSearchParams, "getAll">, project: string | null) {
  const one = (key: string) => {
    const values = search.getAll(key);
    return values.length === 1 ? values[0] : null;
  };
  const params = new URLSearchParams();
  const film = project ?? parseFilmId(one("film"));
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

function StudioLinks() {
  const pathname = usePathname();
  const search = useSearchParams();
  const path = useChannelPath();
  const { t } = useI18n();
  const { features } = useShell();
  const inStudio = useCustomerCurrent() === "studio";
  if (!inStudio) return null;

  const [, , section, detail, id] = pathname.split("/");
  const shelf = search.has("shelf");
  const workbench = section === "studio" && !detail && !shelf;
  const requested = search.get("view");
  const view = workbench ? (requested === "timeline" || requested === "live" ? requested : "canvas") : null;
  const project = section === "create" && detail === "projects" ? parseFilmId(id) : null;
  const context = workbench || project ? workspaceContext(search, project) : new URLSearchParams();
  const liveTarget = context.has("run") || context.has("channel") || (features.aiChat && context.has("brain"));
  const href = (viewName: "canvas" | "live" | "timeline") => {
    const query = new URLSearchParams();
    if (viewName !== "canvas") query.set("view", viewName);
    // On Canvas, ?brain= opens the assistant. Keep the brief for returning to Live without reopening chat.
    context.forEach((value, key) => query.set(key === "brain" && viewName === "canvas" ? "liveBrief" : key, value));
    const params = query.toString();
    return path(params ? `/studio?${params}` : "/studio");
  };
  const modes: Destination[] = [
    { href: href("canvas"), label: t.studioCanvas.viewCanvas, icon: Workflow, current: view === "canvas" },
  ];
  // The storyboard has its own project links, which keep pending edits open while opening the saved film.
  if (!project && (features.filmStudio || view === "live" || liveTarget))
    modes.push({ href: href("live"), label: t.studioLive.label, icon: Activity, current: view === "live" });
  if (!project && (features.filmStudio || view === "timeline"))
    modes.push({ href: href("timeline"), label: t.studioCanvas.timeline, icon: SlidersHorizontal, current: view === "timeline" });

  const projects = section === "videos" || (section === "editor" && detail !== "image") ||
    (section === "create" && detail === "projects") || (section === "studio" && !detail && shelf);
  const places: Destination[] = [
    { href: path("/create"), label: t.nav.create, icon: Clapperboard, current: section === "create" && detail !== "projects" },
    { href: path(PROJECTS), label: t.nav.projects, icon: FolderOpen, current: projects },
    { href: path("/library"), label: t.nav.library, icon: Images, current: section === "library" || (section === "editor" && detail === "image") },
    { href: path(TRENDS), label: t.trends.templatesLabel, icon: LayoutTemplate, current: section === "trends" },
  ];
  const place = places.find((item) => item.current);
  const PlaceIcon = place?.icon ?? Grid2X2;

  return (
    <nav aria-label={t.studioCanvas.rail.label} className="studio-workspace-nav">
      <div className="studio-workspace-bar" data-single-mode={modes.length === 1 ? "" : undefined}>
        <div className="studio-workspace-modes">
          {modes.map(({ href, label, icon: Icon, current }) => (
            <Link key={href} href={href} className="studio-workspace-link" aria-current={current ? "page" : undefined}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </Link>
          ))}
        </div>
        <div className="studio-workspace-places">
          {places.map(({ href, label, icon: Icon, current }) => (
            <Link key={href} href={href} className="studio-workspace-link" aria-current={current ? "page" : undefined}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </Link>
          ))}
        </div>
        <div className="studio-workspace-more">
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className="studio-workspace-link" data-current={place ? "" : undefined}
                aria-label={`${place?.label ?? t.nav.more} · ${t.studioCanvas.rail.label}`}>
                <PlaceIcon aria-hidden="true" />
                <span>{place?.label ?? t.nav.more}</span><ChevronDown aria-hidden="true" className="studio-workspace-chevron" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" aria-label={t.studioCanvas.rail.label} className="studio-workspace-menu">
              {places.map(({ href, label, icon: Icon, current }) => (
                <PopoverClose asChild key={href}>
                  <Link href={href} className="studio-workspace-link" aria-current={current ? "page" : undefined}>
                    <Icon aria-hidden="true" /><span>{label}</span>{current && <Check aria-hidden="true" />}
                  </Link>
                </PopoverClose>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </nav>
  );
}

export function CustomerStudioNav() {
  const { operator } = useShell();
  if (operator) return null;
  return (
    <Suspense fallback={null}>
      <StudioLinks />
    </Suspense>
  );
}
