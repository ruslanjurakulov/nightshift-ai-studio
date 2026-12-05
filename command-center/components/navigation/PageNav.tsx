"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { ALL_CHANNELS_SLUG } from "@/lib/channels";
import { breadcrumbs, type Crumb } from "@/lib/navigation";
import type { Dictionary } from "@/lib/i18n";
import { useNavigation } from "./NavigationProvider";
import { filmStudioStrings } from "@/lib/i18n/film-studio";

function crumbLabel(crumb: Crumb, t: Dictionary, channelName: (slug: string) => string | null, locale = "en"): string {
  switch (crumb.kind) {
    case "channel":
      return crumb.slug === ALL_CHANNELS_SLUG ? t.channels.allChannels : channelName(crumb.slug) ?? crumb.slug;
    case "section":
      return t.nav[crumb.key];
    case "detail":
      if (crumb.parent === "analytics" && crumb.segment === "results") return t.resultsDashboard.title;
      if (crumb.parent === "channels" && crumb.segment === "new") return t.channels.add;
      if (crumb.parent === "channels" && crumb.segment === "connect") return t.connectPicker.crumb;
      // Studio → Projects (lib/navigation STUDIO_PROJECTS) sits under /create without being a rail entry of its own.
      if (crumb.parent === "create" && crumb.segment === "projects") return filmStudioStrings(locale).section;
      // A section the sidebar does not list names itself by its URL; anything
      // below a section (a video's id) is a detail page, and an id is not a name.
      if (crumb.parent === null && crumb.segment === "presets") return t.presets.title;
      // Brand look moved under Nightshift Studio: /studio/look.
      if (crumb.parent === "studio" && crumb.segment === "look") return t.nav.brandLook;
      return crumb.parent === null ? crumb.segment.replace(/-/g, " ") : t.navigation.details;
  }
}

/**
 * The top-left of an opened panel: a back arrow and where you are.
 *
 * The arrow goes where the browser's back would when the page behind is one of
 * ours, and to the section's parent otherwise — a pasted link or a fresh tab
 * must not be sent out of the app by an arrow drawn inside it.
 */
export function PageNav() {
  const pathname = usePathname();
  const { t, locale } = useI18n();
  const { goBack, channelName, showChannel } = useNavigation();
  const crumbs = breadcrumbs(pathname).filter((c) => c.kind !== "channel" || showChannel);

  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={goBack}
        aria-label={t.navigation.back}
        title={t.navigation.back}
        className="nav-back shrink-0"
      >
        <ArrowLeft aria-hidden className="size-4" />
      </button>
      <nav aria-label={t.navigation.breadcrumb} className="min-w-0">
        <ol className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-[var(--color-muted)]">
          {crumbs.map((crumb, i) => {
            const last = i === crumbs.length - 1;
            const label = crumbLabel(crumb, t, channelName, locale);
            // Middle crumbs give way first on a narrow screen; the page you are
            // on is the one worth keeping legible.
            const hideOnPhone = !last && i < crumbs.length - 2;
            return (
              <li
                key={`${crumb.kind}:${i}`}
                className={`${hideOnPhone ? "hidden sm:flex" : "flex"} min-w-0 max-w-full items-center gap-1`}
              >
                {i > 0 && <ChevronRight aria-hidden className="size-3 shrink-0 opacity-60" />}
                {last ? (
                  <span aria-current="page" className="min-w-0 text-[var(--color-fg)] [overflow-wrap:anywhere]">
                    {label}
                  </span>
                ) : crumb.kind === "channel" ? (
                  <span className="min-w-0 max-w-[10rem] [overflow-wrap:anywhere]">{label}</span>
                ) : (
                  <Link
                    href={crumb.href}
                    className="min-w-0 max-w-[12rem] rounded py-[0.8125rem] transition-colors [overflow-wrap:anywhere] max-sm:min-w-11 sm:py-0 pointer-coarse:min-w-11 pointer-coarse:py-[0.8125rem] hover:text-[var(--color-fg)]"
                  >
                    {label}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    </div>
  );
}
