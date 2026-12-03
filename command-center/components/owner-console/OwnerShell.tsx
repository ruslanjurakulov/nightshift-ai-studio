"use client";

import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Bell, ChevronDown, ScrollText, ShieldCheck } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { currentOwnerSection } from "@/lib/owner-console/nav";
import { AccountSwitcher } from "@/components/account/AccountSwitcher";
import { SkipLink } from "@/components/shell/SkipLink";
import { OwnerDesktopControls, OwnerPageSearch, OwnerSearchButton } from "./OwnerDesktopControls";
import { OwnerSectionLinks } from "./OwnerSectionLinks";
import { OwnerLinkStatus } from "./OwnerToolLink";
import { Wordmark } from "@/components/site/Wordmark";
import "./owner-console.css";
import "./owner-dashboard.css";
import "@/components/shell/workspace-palette.css";

/**
 * The Owner Console's frame: a narrow sidebar (from `lg`) with the seven sections and, at its foot, the account switcher;
 * below `lg` a top bar with the same sections as a scrolling row and the switcher behind the account button. Every
 * destination is a plain link (keyboard and middle-click work); the current one carries aria-current.
 */
export function OwnerShell({
  email,
  account = "owner",
  children,
}: {
  email: string | null;
  account?: "user" | "owner";
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const c = t.ownerConsole;
  const pathname = usePathname() ?? "/owner";
  const current = currentOwnerSection(pathname);
  const dashboard = current !== null && current !== "ai";
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const accountPanel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const mobileHeader = useRef<HTMLElement>(null);
  const row = useRef<HTMLElement>(null);
  const search = useRef<HTMLDialogElement>(null);

  function openSearch(event: MouseEvent<HTMLButtonElement>) {
    setOpen(false);
    // The native dialog restores the focus it finds when opening, including on a platform that doesn't focus a tapped button.
    event.currentTarget.focus();
    search.current?.showModal();
  }

  // Keep the current section visible as labels reflow. Scroll the row alone so the report keeps its vertical position.
  useEffect(() => {
    const nav = row.current;
    const list = nav?.firstElementChild;
    const selected = list?.querySelector("[aria-current]");
    if (!nav || !list || !selected) return;

    function revealSection(scroller: HTMLElement, link: Element) {
      if (!scroller.clientWidth) return;
      const bounds = scroller.getBoundingClientRect();
      const item = link.getBoundingClientRect();
      const gutter = parseFloat(getComputedStyle(scroller).scrollPaddingLeft) || 0;
      const before = item.left - bounds.left - gutter;
      const after = item.right - bounds.right + gutter;
      const shift = Math.min(0, before) || Math.max(0, after);
      if (shift) scroller.scrollBy({ left: shift, behavior: "instant" });
    }

    revealSection(nav, selected);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => revealSection(nav, selected));
    observer.observe(nav);
    observer.observe(list);
    return () => observer.disconnect();
  }, [current]);

  useEffect(() => {
    if (!open) return;
    accountPanel.current?.querySelector<HTMLButtonElement>('button[aria-current="true"]')?.focus();
    // Escape returns focus to the button that opened it (an outside click closes without moving focus).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onDown = (e: PointerEvent) => menu.current && !menu.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  useEffect(() => {
    const header = mobileHeader.current;
    if (!header) return;
    const root = document.documentElement;
    const measure = () => {
      const height = Math.ceil(header.getBoundingClientRect().height);
      // An enlarged header should scroll away when it would otherwise occupy much of the screen.
      const sticky = height > 0 && height <= window.innerHeight / 3;
      header.toggleAttribute("data-oc-top-sticky", sticky);
      root.style.setProperty("--oc-sticky-height", `${sticky ? height : 0}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(header);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      header.removeAttribute("data-oc-top-sticky");
      root.style.removeProperty("--oc-sticky-height");
    };
  }, []);

  const links = <OwnerSectionLinks nav={c.nav} opening={c.facts.openingTool} current={current} className="oc-link" />;

  return (
    <div className="oc-root" data-dashboard={dashboard || undefined} data-section={current ?? undefined}>
      <SkipLink />
      <aside className="oc-side">
        <Link href="/owner" className="oc-brand" aria-label={c.title}>
          <Wordmark height={23} />
        </Link>
        <nav aria-label={c.navLabel}>
          <ul role="list" className="oc-nav">
            {links}
          </ul>
        </nav>
        {dashboard && (
          <ul className="oc-nav oc-rail-utilities">
            <li><Link href={ownerToolHref("/alerts")} className="oc-link" aria-label={c.tools.alerts}><OwnerLinkStatus opening={c.facts.openingTool} indicator={<Bell size={15} />} />{c.tools.alerts}</Link></li>
            <li><Link href={ownerToolHref("/audit")} className="oc-link" aria-label={c.tools.audit}><OwnerLinkStatus opening={c.facts.openingTool} indicator={<ScrollText size={15} />} />{c.tools.audit}</Link></li>
          </ul>
        )}
        <div className="oc-foot">
          <span className="oc-owner-mark" aria-hidden><ShieldCheck size={17} /></span>
          <div className="min-w-0">
            <p className="oc-owner-name">{c.switcher.owner}</p>
            {email && <p className="oc-email" title={email}>{email}</p>}
          </div>
        </div>
      </aside>

      <header className="oc-top" ref={mobileHeader}>
        <div className="oc-top-row">
          <span className="oc-brand">
            <Wordmark mark height={23} />
            <span className="oc-brand-tx">{c.title}</span>
          </span>
          <div className="oc-top-actions">
            {dashboard && <OwnerSearchButton onClick={openSearch} />}
            <div
              className="relative"
              ref={menu}
              onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
              }}
            >
              <button
                ref={button}
                type="button"
                className="oc-acct"
                aria-expanded={open}
                aria-haspopup="dialog"
                aria-controls={open ? "oc-acct-pop" : undefined}
                aria-label={`${c.switcher.title}: ${c.switcher.owner}`}
                onClick={() => setOpen((o) => !o)}
                data-testid="owner-account-button"
              >
                {c.switcher.owner}
                <ChevronDown aria-hidden className="size-4" />
              </button>
              {open && (
                <div className="oc-pop" ref={accountPanel} id="oc-acct-pop" role="dialog" aria-label={c.switcher.title}>
                  <AccountSwitcher current={account} onDone={() => {
                    setOpen(false);
                    button.current?.focus();
                  }} />
                </div>
              )}
            </div>
          </div>
        </div>
        <nav aria-label={c.navLabel} className="oc-top-nav" ref={row}>
          <ul role="list" className="oc-nav-row">
            {links}
          </ul>
        </nav>
      </header>

      <div className="oc-content">
        <header className="oc-desktop-top">
          {dashboard
            ? (
                <div className="oc-context oc-account-heading">
                  <strong>Nightshift — {c.title}<ShieldCheck aria-hidden size={16} /></strong>
                  <span>{c.shell.subtitle}</span>
                </div>
              )
            : <div className="oc-context"><ShieldCheck aria-hidden size={17} />{c.title}</div>}
          <div className="oc-account-tools">
            <AccountSwitcher current={account} compact />
            {dashboard && <OwnerDesktopControls onSearch={openSearch} />}
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          className="oc-main"
          onFocus={(event) => {
            const header = mobileHeader.current;
            const target = event.target;
            if (!header || !(target instanceof HTMLElement) || getComputedStyle(header).position !== "sticky") return;
            // A focus target already within the viewport can still be covered by the sticky bar.
            const bottom = header.getBoundingClientRect().bottom;
            if (bottom > 0 && target.getBoundingClientRect().top < bottom) {
              target.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
            }
          }}
        >
          {children}
        </main>
      </div>
      {/* Keep the dialog mounted through navigation to Owner AI, which has its own header. */}
      <OwnerPageSearch dialog={search} />
    </div>
  );
}
