"use client";

import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import Link from "next/link";
import { Bell, Search, ShieldCheck, X } from "lucide-react";
import { useRef, useState } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { OWNER_SECTIONS } from "@/lib/owner-console/nav";

export function OwnerDesktopControls() {
  const { t } = useI18n();
  const c = t.ownerConsole;
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const normalized = normalizeQuery(query);
  const pages = OWNER_SECTIONS.filter(({ key }) => normalizeQuery(c.nav[key]).includes(normalized));

  return (
    <div className="oc-header-controls">
      <button className="oc-icon-control" type="button" aria-label={c.shell.search} aria-haspopup="dialog"
        title={c.shell.search} onClick={() => dialog.current?.showModal()}>
        <Search size={16} aria-hidden />
      </button>
      <Link className="oc-icon-control" href={ownerToolHref("/alerts")} aria-label={c.tools.alerts} title={c.tools.alerts}>
        <Bell size={16} aria-hidden />
      </Link>
      <Link className="oc-icon-control oc-account-shortcut" href="/owner/settings" aria-label={c.sections.settings.title} title={c.sections.settings.title}>
        <ShieldCheck size={16} aria-hidden />
      </Link>
      <dialog
        ref={dialog}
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
            {pages.map(({ key, href }) => (
              <li key={key}><Link href={href} className="oc-link" onClick={() => dialog.current?.close()}>{c.nav[key]}</Link></li>
            ))}
          </ul>
        ) : <p className="oc-note" role="status">{c.shell.noPages}</p>}
      </dialog>
    </div>
  );
}
