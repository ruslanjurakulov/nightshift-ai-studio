"use client";

import { ownerToolHref, OWNER_TOOL_SECTIONS, type OwnerToolPath } from "@/lib/owner-console/tool-routes";
import Link from "next/link";
import { Bell, Search, ShieldCheck, X } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type MouseEventHandler, type RefObject } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { OWNER_SECTIONS } from "@/lib/owner-console/nav";
import { OwnerLinkStatus } from "./OwnerToolLink";

const searchId = "oc-page-search";

export function OwnerSearchButton({ onClick }: { onClick: MouseEventHandler<HTMLButtonElement> }) {
  const { t } = useI18n();
  const label = t.ownerConsole.shell.search;
  return (
    <button className="oc-icon-control" type="button" aria-label={label} aria-haspopup="dialog"
      aria-controls={searchId} title={label} onClick={onClick}>
      <Search size={16} aria-hidden />
    </button>
  );
}

export function OwnerDesktopControls({ onSearch }: { onSearch: MouseEventHandler<HTMLButtonElement> }) {
  const { t } = useI18n();
  const c = t.ownerConsole;
  return (
    <div className="oc-header-controls">
      <OwnerSearchButton onClick={onSearch} />
      <Link className="oc-icon-control" href={ownerToolHref("/alerts")} aria-label={c.tools.alerts} title={c.tools.alerts}>
        <OwnerLinkStatus opening={c.facts.openingTool} size={16} indicator={<Bell size={16} />} />
      </Link>
      <Link className="oc-icon-control oc-account-shortcut" href="/owner/settings" aria-label={c.sections.settings.title} title={c.sections.settings.title}>
        <OwnerLinkStatus opening={c.facts.openingTool} size={16} indicator={<ShieldCheck size={16} />} />
      </Link>
    </div>
  );
}

export function OwnerPageSearch({ dialog }: { dialog: RefObject<HTMLDialogElement | null> }) {
  const { t } = useI18n();
  const c = t.ownerConsole;
  const d = t.ownerAnalytics;
  const [query, setQuery] = useState("");
  const pathname = usePathname();
  const search = useSearchParams()?.toString();
  const current = search ? `${pathname}?${search}` : pathname;
  const finishSearch = useCallback(() => {
    if (!dialog.current?.open) return;
    dialog.current.close();
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [dialog]);
  // Keep the selected result in the dialog until the destination commits.
  useEffect(() => { finishSearch(); }, [current, finishSearch]);
  const normalized = normalizeQuery(query);
  const toolLabels: Record<OwnerToolPath, string> = {
    "/command-center": c.tools.commandCenter,
    "/owner-analytics": d.title,
    "/owner-analytics/users": c.tools.analyticsUsers,
    "/owner-analytics/usage": c.tools.analyticsUsage,
    "/owner-analytics/costs": d.tabCosts,
    "/owner-analytics/runway": d.tabRunway,
    "/owner-analytics/revenue": c.tools.analyticsRevenue,
    "/owner-analytics/forecast": d.tabForecast,
    "/owner-analytics/tax": d.tabTax,
    "/customers": c.tools.customers,
    "/providers": c.tools.providers,
    "/models": c.tools.modelRegistry,
    "/developers": t.nav.developers,
    "/model-keys": c.tools.modelKeys,
    "/margin": c.tools.margin,
    "/billing": c.tools.billing,
    "/alerts": c.tools.alerts,
    "/errors": c.tools.errors,
    "/logs": c.tools.logs,
    "/jobs": c.tools.jobs,
    "/security": c.tools.security,
    "/audit": c.tools.audit,
    "/design": t.nav.design,
  };
  const sections = OWNER_SECTIONS.map(({ key, href }) => ({ href, label: c.nav[key], group: "" }));
  const tools = (Object.entries(toolLabels) as [OwnerToolPath, string][]).map(([path, label]) => ({
    href: ownerToolHref(path),
    label,
    group: c.nav[OWNER_TOOL_SECTIONS[path]],
  }));
  const pages = normalized
    ? [...sections, ...tools].filter(({ label, group }) => normalizeQuery(`${label} ${group}`).includes(normalized))
    : sections;

  return (
    <dialog
      ref={dialog}
      id={searchId}
      className="oc-page-search"
      aria-labelledby="oc-page-search-title"
      onClose={() => setQuery("")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.currentTarget.close();
        }
      }}
    >
      <div className="oc-chart-head">
        <h2 id="oc-page-search-title" className="oc-h2">{c.shell.search}</h2>
        <button className="oc-icon-control" aria-label={c.shell.close} type="button" onClick={() => dialog.current?.close()}>
          <X size={16} aria-hidden />
        </button>
      </div>
      <label className="oc-table-search">
        <Search aria-hidden size={16} />
        <span className="sr-only">{c.shell.search}</span>
        <input type="search" autoFocus value={query} placeholder={c.shell.search} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {pages.length > 0 ? (
        <ul className="oc-nav">
          {pages.map(({ label, href, group }) => {
            const detail = group === label ? c.dashboard.details : group;
            return (
              <li key={href}>
                <Link href={href} className="oc-link oc-search-result" aria-label={detail ? `${label} ${detail}` : label}
                  onNavigate={() => { if (href === current) finishSearch(); }}>
                  <div className="grid min-w-0 gap-0.5">
                    <span>{label}</span>{detail && <small>{detail}</small>}
                  </div>
                  <OwnerLinkStatus opening={c.facts.openingTool} />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : <p className="oc-note" role="status">{c.shell.noPages}</p>}
    </dialog>
  );
}
