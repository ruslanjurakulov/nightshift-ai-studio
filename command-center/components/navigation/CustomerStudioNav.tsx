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
import { hasLiveTarget, workspaceContext, workspaceHref } from "@/lib/studio/workspaceNavigation";
import { PROJECTS, TRENDS } from "@/lib/navigation";
import { useCustomerCurrent } from "./useCustomerCurrent";
import "./studio-workspace-nav.css";

type Destination = { href: string; label: string; icon: LucideIcon; current: boolean };

function StudioLinks() {
  const pathname = usePathname();
  const search = useSearchParams();
  const path = useChannelPath();
  const { t } = useI18n();
  const { features } = useShell();
  const inStudio = useCustomerCurrent() === "studio";
  if (!inStudio) return null;

  const [, , section, detail, id] = pathname.split("/");
  const shelf = section === "studio" && !detail && search.has("shelf");
  const compactDestinations = shelf || (!detail && ["create", "library", "trends"].includes(section)) ||
    (section === "videos" && Boolean(detail) && !id);
  const workbench = section === "studio" && !detail && !shelf;
  const requested = search.get("view");
  const view = workbench ? (requested === "timeline" || requested === "live" ? requested : "canvas") : null;
  const project = section === "create" && detail === "projects" ? parseFilmId(id) : null;
  const context = workbench || project ? workspaceContext(search, project) : new URLSearchParams();
  const modes: Destination[] = [
    { href: path(workspaceHref("canvas", context)), label: t.studioCanvas.viewCanvas, icon: Workflow, current: view === "canvas" },
  ];
  // The storyboard has its own project links, which keep pending edits open while opening the saved film.
  if (!project && (features.filmStudio || view === "live" || hasLiveTarget(context, features.aiChat)))
    modes.push({ href: path(workspaceHref("live", context)), label: t.studioLive.label, icon: Activity, current: view === "live" });
  if (!project && (features.filmStudio || view === "timeline"))
    modes.push({ href: path(workspaceHref("timeline", context)), label: t.studioCanvas.timeline, icon: SlidersHorizontal, current: view === "timeline" });

  const projects = section === "videos" || (section === "editor" && detail !== "image") ||
    (section === "create" && detail === "projects") || shelf;
  const places: Destination[] = [
    { href: path("/create"), label: t.nav.create, icon: Clapperboard, current: section === "create" && detail !== "projects" },
    { href: path(PROJECTS), label: t.nav.projects, icon: FolderOpen, current: projects },
    { href: path("/library"), label: t.nav.library, icon: Images, current: section === "library" || (section === "editor" && detail === "image") },
    { href: path(TRENDS), label: t.trends.templatesLabel, icon: LayoutTemplate, current: section === "trends" },
  ];
  const place = places.find((item) => item.current);
  const PlaceIcon = place?.icon ?? Grid2X2;

  return (
    <nav aria-label={t.studioCanvas.rail.label} className="studio-workspace-nav" data-workbench={workbench ? "" : undefined}>
      <div
        className="studio-workspace-bar"
        data-single-mode={modes.length === 1 ? "" : undefined}
        data-compact-destinations={compactDestinations ? "" : undefined}
      >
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
            <PopoverContent align="end" aria-label={t.studioCanvas.rail.label} className="studio-workspace-menu"
              data-workbench={workbench ? "" : undefined}
              data-shelf={shelf ? "" : undefined}>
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
