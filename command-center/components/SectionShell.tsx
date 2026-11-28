"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { ALL_SECTIONS, HOME } from "@/lib/navigation";
import { PageNav } from "@/components/navigation/PageNav";
import { SectionTabs } from "@/components/navigation/SectionTabs";
import { CustomerStudioNav } from "@/components/navigation/CustomerStudioNav";
import { StudioMovedNotice } from "@/components/studio-hub/StudioMovedNotice";
import { useShell } from "@/components/shell/ShellContext";
import { PageTransition } from "@/components/motion/PageTransition";
import { navigate } from "@/lib/editor-nav";

export { HOME };

/**
 * How a screen presents itself, following the direction's own two screens.
 *
 * The Command Center is the ground floor: a full-width card, nothing behind it
 * to go back to, so no close control.
 *
 * Every other section opened FROM it is presented the way the direction
 * presents its panel — a narrower surface centred over a dimmed ground,
 * arriving through <PageTransition> (after a click only; the first paint is
 * never held back), with the ✕ in its corner and a back arrow with breadcrumbs
 * opposite it. Escape closes it too, because a panel that only closes by mouse
 * is half a panel.
 */
export function SectionShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useI18n();
  const path = useChannelPath();
  const home = path(HOME);
  // Compared after the channel segment: every channel has its own ground floor.
  const isHome = pathname === home;
  const { operator } = useShell();
  // Below a section (/videos/<id>): the way back is worth a row of its own.
  const nested = pathname.split("/").filter(Boolean).length > 2;
  // "All sections" is a bottom-bar tab, not a panel opened from the Command Center: on a phone its back arrow,
  // trail and ✕ only repeat the tab bar, so that row is left out there. Only this page; every other keeps it.
  const tabPage = pathname === path(ALL_SECTIONS);
  // The Studio's workspace (/studio with no ?shelf=): Escape there closes what the Studio opened (a step's details, a menu), never the
  // page. Its list views (?shelf=) and its other pages (/studio/look) are pages like any other and keep the old behaviour.
  const studio = pathname === path("/studio");

  useEffect(() => {
    // A customer's screens are pages, not panels over a dashboard: Escape
    // has nothing to close, and must not eject them to the Command Center.
    if (isHome || !operator) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Read at the key press, not as a hook: the query is not a reason to re-render every section page.
      if (studio && !new URLSearchParams(window.location.search).has("shelf")) return;
      // Don't hijack Escape from a control that handles it itself — closing a
      // <select> dropdown, clearing an <input>, dismissing an open menu. On the
      // form-heavy panels (approvals, members, alerts) pressing Escape there
      // means "close this control", not "eject me to the dashboard".
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || el?.isContentEditable) return;
      if (e.defaultPrevented) return;
      // An open dialog (account menu, notifications, drawer, palette) owns
      // Escape: closing it must not also eject the reader from the page.
      if (document.querySelector('[role="dialog"]')) return;
      navigate(home, router);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isHome, home, router, operator, studio]);

  // Nightshift Studio is a workspace, not a panel: it fills the window beside the rail, for everyone, with no card, scrim or ✕
  // around it (the canvas has its own bar). Its list views (?shelf=) draw their own inset.
  if (pathname === path("/studio")) {
    return (
      <>
        <CustomerStudioNav />
        <StudioMovedNotice />
        {children}
      </>
    );
  }

  // The customer's frame: the page itself on the canvas, beside the sidebar —
  // no scrim, no ✕, no card around the whole screen. The sidebar says where
  // you are; the back arrow and trail appear once you are inside a section.
  if (!operator) {
    return (
      <PageTransition className="mx-auto w-full max-w-[1200px]">
        {nested && (
          <div className="mb-4">
            <PageNav />
          </div>
        )}
        <CustomerStudioNav />
        <SectionTabs />
        <StudioMovedNotice />
        {children}
      </PageTransition>
    );
  }

  if (isHome) {
    return (
      <PageTransition>
        <div className="section-card">{children}</div>
      </PageTransition>
    );
  }

  return (
    <>
      {/* The ground the panel opened over. Clicking it closes, as a scrim does.
          The ✕ in the panel's bar is the keyboard's way out, so the scrim is
          kept out of the tab order rather than announcing "Close" twice. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => navigate(home, router)}
        className="scrim-enter section-scrim fixed inset-0 z-0 cursor-default"
      />
      <PageTransition className="relative z-10 mx-auto w-full max-w-[1100px]">
        <div className="section-card relative">
          {/* The panel's own bar: where you are and the way back on the left,
              the ✕ on the right. In flow rather than pinned to the corners, so
              neither can sit on top of the page's title or its actions. */}
          <div className={`-mt-1 mb-5 items-center justify-between gap-3 sm:-mt-2 ${tabPage ? "hidden sm:flex" : "flex"}`}>
            <PageNav />
            <button
              type="button"
              onClick={() => navigate(home, router)}
              aria-label={t.ops.shortcutsClose}
              title={t.ops.shortcutsClose}
              className="sheet-close section-close shrink-0"
            >
              ✕
            </button>
          </div>
          <SectionTabs />
          <StudioMovedNotice />
          {children}
        </div>
      </PageTransition>
    </>
  );
}
