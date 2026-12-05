"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { revealCurrentTab } from "@/components/navigation/SectionTabs";
import { useCustomerCurrent } from "@/components/navigation/useCustomerCurrent";
import { revealHiddenStudioAi } from "@/lib/brain/dock-nav";
import { ICONS } from "@/components/navigation/navIcons";
import { MenuGlyph, NavGlyph } from "@/components/navigation/NavGlyph";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { ALL_SECTIONS, customerTabbar, HOME, NIGHTSHIFT_AI_ENTRY, OPERATOR_TABS, navGroupsFor, operatorTabCurrent, tabsFor, type NavKey, type OperatorTab } from "@/lib/navigation";
import { CustomerSidebar } from "@/components/shell/CustomerSidebar";
import { useShell } from "@/components/shell/ShellContext";
import { type AccountPlan } from "@/lib/account";
import { nav as MNav } from "motion/react-m";
import { Plate, SharedLayout } from "@/components/motion/SharedLayout";
import { OwnerSectionLinks } from "@/components/owner-console/OwnerSectionLinks";
import { legacyOwnerSection, type OwnerPrimaryKey } from "@/lib/owner-console/nav";

/**
 * The app's primary navigation, as a left rail — icon + label, grouped.
 *
 * The order is deliberate: the daily loop (the Command Center, Nightshift
 * Studio — every creative tool behind one entry — the Inbox and Analytics) sits
 * at the top with no group heading, the way a product surfaces its main tabs.
 * Everything else is grouped and calm below, so the rail reads as a product's
 * navigation rather than a wall of admin links. Every route is still one click
 * away, and Cmd-K still reaches them all by name.
 *
 * On wide screens it is a sticky rail. Below `lg` the operator gets a bottom
 * tab bar (OperatorBottomBar: Home, Studio, Billing, Alerts and More, where
 * More is a visible page listing every section) — never a hamburger or a drawer
 * hiding the main navigation.
 *
 * The routes and their order live in lib/navigation (the breadcrumbs and tab
 * titles read them too); the icons are shared (navigation/navIcons).
 *
 * That rail is the operator's. A customer gets the creative-app sidebar
 * (shell/CustomerSidebar) on wide screens and the bottom bar on a phone.
 */
export { ICONS };

/** Is a rail entry the current place? Studio and Settings also own their tabs' screens. */
export function useIsActive() {
  const pathname = usePathname();
  const section = "/" + pathname.split("/").slice(2).join("/");
  const group = tabsFor(pathname.split("/")[2] ?? "")?.rail;
  return (href: string, key?: NavKey) => {
    // A rail entry can carry a query (Projects is /studio?shelf=projects): the section path has none, so match its path.
    const bare = href.split("?")[0];
    return section === bare || section.startsWith(bare + "/") || (key !== undefined && key === group);
  };
}

function NavList({ operator, onNavigate }: { operator: boolean; onNavigate?: () => void }) {
  const { t } = useI18n();
  const isActive = useIsActive();
  const path = useChannelPath();
  // A section behind a server-side switch (Ads) is in the rail only while the layout says that switch is on.
  const { features } = useShell();
  return (
    <nav className="flex flex-col gap-5">
      {navGroupsFor(operator, features).map((group, gi) => (
        <div key={group.label ?? `g${gi}`} className="flex flex-col gap-0.5">
          {group.label && (
            <div className="px-3 pb-1 pt-1 text-xs font-semibold text-[var(--color-muted)]">
              {t.nav[group.label]}
            </div>
          )}
          {group.items.map(({ href, key }) => {
            const active = isActive(href, key);
            return (
              <Link
                key={href}
                href={path(href)}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                data-active={active ? "true" : undefined}
                className="side-link"
              >
                <NavGlyph name={key} variant={active ? "filled" : "regular"} className="size-5 shrink-0" />
                <span className="truncate">{t.nav[key]}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/**
 * `operator` is the platform owner/admin (lib/auth/org-roles.ts isOperator):
 * they get the full console. Everyone else gets the customer's lean rail
 * (lib/navigation.ts CUSTOMER_NAV_KEYS). Presentation only — the layout
 * redirects operator-only URLs, and RLS and each route guard the data.
 */
export function SideNav({
  operator = false,
  ownerMenu = false,
  email = null,
  avatarV = null,
  plan = null,
}: {
  operator?: boolean;
  ownerMenu?: boolean;
  /** For the customer sidebar's user card. */
  email?: string | null;
  /** The photo's version (avatar_v), or null for none. */
  avatarV?: number | null;
  plan?: AccountPlan | null;
}) {
  const pathname = usePathname();
  const path = useChannelPath();
  const studio = pathname === path("/studio");
  if (operator && ownerMenu && !studio) return <OwnerToolNavigation section={legacyOwnerSection(pathname)} />;
  return (
    <>
      {operator && studio ? (
        <StudioRail />
      ) : operator ? (
        <aside className="sticky top-[72px] z-30 hidden h-[calc(100dvh-72px)] w-[236px] shrink-0 overflow-y-auto border-r border-[var(--color-border)] px-3 py-5 lg:block">
          <NavList operator />
        </aside>
      ) : (
        <CustomerSidebar email={email} avatarV={avatarV} plan={plan} />
      )}

      {!operator && <BottomBar />}

      {/* The owner's phone: the same bottom-bar idea, with the owner's five destinations. */}
      {operator && <OperatorBottomBar />}
    </>
  );
}

function OwnerToolNavigation({ section }: { section: OwnerPrimaryKey | null }) {
  const { t } = useI18n();
  const mobileNav = useRef<HTMLElement>(null);

  useEffect(() => {
    const nav = mobileNav.current;
    const list = nav?.firstElementChild;
    if (!nav || !list) return;
    const reveal = () => {
      if (nav.clientWidth) revealCurrentTab(nav, false);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    observer.observe(list);
    return () => observer.disconnect();
  }, [section]);

  const links = <OwnerSectionLinks nav={t.ownerConsole.nav} opening={t.ownerConsole.facts.openingTool} current={section} className="side-link whitespace-nowrap" detailed />;
  return (
    <>
      <aside className="sticky top-[72px] z-30 hidden h-[calc(100dvh-72px)] w-[236px] shrink-0 overflow-y-auto border-r border-[var(--color-border)] px-3 py-5 lg:block">
        <nav aria-label={t.ownerConsole.navLabel} data-owner-tool-nav><ul className="flex flex-col gap-0.5" role="list">{links}</ul></nav>
      </aside>
      <nav
        ref={mobileNav}
        aria-label={t.ownerConsole.navLabel}
        data-owner-tool-nav
        className="owner-tool-nav-mobile overflow-x-auto border-b border-[var(--color-border)] px-2 py-1 lg:hidden"
        onFocus={(event) => {
          if (event.target instanceof HTMLAnchorElement && event.target.matches(":focus-visible")) {
            revealCurrentTab(event.currentTarget, false, event.target);
          }
        }}
      >
        <ul className="flex w-max gap-1" role="list">{links}</ul>
      </nav>
    </>
  );
}

/** Compact operator shortcuts while working on the Studio canvas. */
function StudioRail() {
  const { t } = useI18n();
  const path = useChannelPath();
  const isActive = useIsActive();
  const current = useCustomerCurrent();
  const { features } = useShell();
  const r = t.studioCanvas.rail;
  const items: { href: string; key: NavKey; label: string }[] = [
    { href: HOME, key: "command", label: r.command },
    { href: "/studio", key: "studio", label: r.studio },
    ...(features.aiChat ? [{ ...NIGHTSHIFT_AI_ENTRY, label: r.nightshiftAi }] : []),
    { href: "/inbox", key: "inbox", label: r.inbox },
    { href: "/analytics", key: "analytics", label: r.analytics },
  ];
  return (
    <nav aria-label={r.label} className="cv-rail is-operator" data-studio-rail="">
      <Link href={path(HOME)} className="cv-rail-logo" aria-label={t.brand.name} title={t.brand.name}>
        N
      </Link>
      {items.map(({ href, key, label }) => {
        const active = key === "nightshiftAi" ? current === key : !(key === "studio" && current === "nightshiftAi") && isActive(href, key);
        return (
          <Link key={href} href={path(href)} aria-current={active ? "page" : undefined} title={t.nav[key]}>
            <NavGlyph name={key} variant={active ? "filled" : "regular"} className="size-5" />
            <span className="cv-rail-label">{label}</span>
          </Link>
        );
      })}
      <span className="cv-rail-sp" />
      <Link href={path(ALL_SECTIONS)} title={t.nav.allSections}>
        <MenuGlyph className="size-5" />
        <span className="cv-rail-label">{r.admin}</span>
      </Link>
    </nav>
  );
}

function BottomBar() {
  const { t } = useI18n();
  const current = useCustomerCurrent();
  const path = useChannelPath();
  const ordered = customerTabbar(useShell().features);
  const pathname = usePathname();
  return (
    <SharedLayout id="customer-tabbar">
      {/* layoutRoot: the bar is fixed to the viewport, so the tab plate measures
          against the bar, not against how far the page has scrolled. */}
      <MNav
        layoutRoot
        aria-label={t.nav.menu}
        className="ns-tabbar fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <ul className="mx-auto grid max-w-[520px] auto-cols-fr grid-flow-col items-end px-2 pt-1">
          {ordered.map(({ href, key }) => {
            const active = current === key;
            const label = t.nav[key];
            const shortLabel = key === "studio" || key === "nightshiftAi" || key === "brain" ? t.studioCanvas.rail[key] : label;
            return (
              <li key={key} className="flex min-w-0 justify-center">
                <Link href={path(href)} onNavigate={key === "nightshiftAi" ? revealHiddenStudioAi : undefined}
                  aria-current={active ? (pathname === path(href.split("?")[0]) ? "page" : "location") : undefined}
                  className="ns-tab w-full min-w-0" aria-label={label}>
                  <span className={active ? "ns-tab-icon ns-plate-host" : "ns-tab-icon"}>
                    {active && <Plate id="tab-current" className="is-tab" />}
                    <NavGlyph name={key} variant={active ? "filled" : "regular"} className="size-[22px]" />
                  </span>
                  {/* Icons only on the bar (the reference's); the link's aria-label is its name, the short label stays for the
                      reader of a narrow screen with a zoomed bar, never shown. */}
                  <span className="sr-only">{shortLabel}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </MNav>
    </SharedLayout>
  );
}

/**
 * The platform owner's phone bar: five visible tabs, no drawer. Home first (money, failures and what waits
 * for them at a glance), then Studio (the videos and every creative tool), Billing and Alerts, and More: a tab to the page listing every section
 * (app/(app)/[channel]/sections), so no screen is hidden behind a button. Hidden from `lg`, where the rail
 * shows the whole list. The same bar chrome, tabs and sliding plate as the customer's (BottomBar).
 */
function OperatorBottomBar() {
  const { t } = useI18n();
  const pathname = usePathname();
  const path = useChannelPath();
  const { features } = useShell();
  const studioCurrent = useCustomerCurrent();
  const current = operatorTabCurrent("/" + pathname.split("/").slice(2).join("/"));
  const showAi = features.aiChat && pathname === path("/studio");
  const label: Record<OperatorTab["key"], string> = {
    home: t.ownerShell.tabHome,
    studio: t.ownerShell.tabStudio,
    billing: t.ownerShell.tabBilling,
    alerts: t.ownerShell.tabAlerts,
    more: t.ownerShell.tabMore,
  };
  return (
    <SharedLayout id="operator-tabbar">
      <MNav
        layoutRoot
        aria-label={t.ownerShell.tabsLabel}
        data-operator-tabbar=""
        className="ns-tabbar fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        <ul className="mx-auto grid max-w-[520px] auto-cols-fr grid-flow-col items-end px-1 pt-1">
          {(showAi ? [
            ...OPERATOR_TABS.slice(0, 2),
            { ...NIGHTSHIFT_AI_ENTRY, key: "nightshiftAi", icon: "nightshiftAi" } as const,
            ...OPERATOR_TABS.slice(2),
          ] : OPERATOR_TABS).map(({ href, key, icon }) => {
            const active = studioCurrent === "nightshiftAi" ? key === "nightshiftAi" : current === key;
            return (
              <li key={key} className="flex min-w-0 justify-center">
                <Link href={path(href)} aria-current={active ? "page" : undefined} className="ns-tab w-full min-w-0">
                  <span className={active ? "ns-tab-icon ns-plate-host" : "ns-tab-icon"}>
                    {active && <Plate id="tab-current" className="is-tab" />}
                    {icon === "sections" ? <MenuGlyph className="size-[22px]" /> : <NavGlyph name={icon} variant={active ? "filled" : "regular"} className="size-[22px]" />}
                  </span>
                  {/* Icons only (the reference's bar): the name is still the link's text, read by a screen reader and by voice control. */}
                  <span className="sr-only">{key === "nightshiftAi" ? t.studioCanvas.rail.nightshiftAi : label[key]}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </MNav>
    </SharedLayout>
  );
}
