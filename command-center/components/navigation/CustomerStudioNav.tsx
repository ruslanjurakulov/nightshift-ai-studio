"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { useShell } from "@/components/shell/ShellContext";
import { useChannelPath } from "@/lib/channels-client";
import { useI18n } from "@/lib/i18n/context";
import { PROJECTS, TRENDS } from "@/lib/navigation";
import { revealCurrentTab } from "./SectionTabs";
import { useCustomerCurrent } from "./useCustomerCurrent";

function StudioLinks() {
  const pathname = usePathname();
  const search = useSearchParams();
  const path = useChannelPath();
  const { t } = useI18n();
  const [, , section, detail] = pathname.split("/");
  const inStudio = useCustomerCurrent() === "studio";
  const shelf = search.has("shelf");
  const view = search.get("view");
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    if (nav.current) revealCurrentTab(nav.current, false);
  }, [pathname, inStudio, shelf, view]);

  if (!inStudio) return null;
  const projects = section === "videos" || (section === "editor" && detail !== "image") ||
    (section === "create" && detail === "projects") || (section === "studio" && !detail && shelf);
  const links = [
    { href: "/studio", label: t.studioCanvas.viewCanvas, current: section === "studio" && !detail && !shelf && !view },
    { href: "/create", label: t.nav.create, current: section === "create" && detail !== "projects" },
    { href: PROJECTS, label: t.nav.projects, current: projects },
    { href: "/library", label: t.nav.library, current: section === "library" || (section === "editor" && detail === "image") },
    { href: TRENDS, label: t.trends.templatesLabel, current: section === "trends" },
  ];

  return (
    <nav
      ref={nav}
      aria-label={t.studioCanvas.rail.label}
      className="ns-tabs mb-3 max-w-full overflow-x-auto"
      onFocus={(event) => revealCurrentTab(event.currentTarget, false, event.target)}
    >
      <ul className="ns-tabs-track flex w-max gap-1">
        {links.map(({ href, label, current }) => (
          <li key={href}>
            <Link href={path(href)} aria-current={current ? "page" : undefined} className="ns-tabs-link">
              {label}
            </Link>
          </li>
        ))}
      </ul>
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
