import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import type { Dictionary } from "@/lib/i18n";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { ownerLegacyTools, ownerSection, type OwnerSection } from "@/lib/owner-console/nav";

/**
 * One Owner Console page: the title, an optional subtitle and toolbar, and the body. Server-safe, so a page can read its
 * data on the server and render inside it. S8 fills the sections' bodies; until then a section shows OwnerTools.
 */
export function OwnerPage({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="oc-page">
      <div className="oc-head">
        <div className="min-w-0">
          <h1 className="oc-h1">{title}</h1>
          {subtitle && <p className="oc-sub">{subtitle}</p>}
        </div>
        {actions && <div className="oc-actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/**
 * A section that is not built yet says so, and lists the existing owner tools that already hold its data, so the owner is
 * never left at a dead end. No figure is drawn here: an unbuilt page never shows a number.
 */
export function OwnerTools({ section, c, nav, note }: { section: OwnerSection; c: OwnerConsoleDictionary; nav: Dictionary["nav"]; note?: string }) {
  const tools = section.tools.map(({ key, href }) => ({ href, label: c.tools[key] }));
  const extra = ownerLegacyTools(section.key).filter(({ href }) => !tools.some((tool) => tool.href === href))
    .map(({ key, href }) => ({ href, label: nav[key] }));
  if (section.key === "overview") extra.push({ href: ownerSection("ai").href, label: c.nav.ai });
  return (
    <section className="oc-card oc-owner-tools" aria-labelledby={`oc-tools-${section.key}`}>
      <p className="oc-note">{note ?? c.notBuilt}</p>
      {tools.length > 0 && (
        <>
          <h2 className="oc-h2" id={`oc-tools-${section.key}`}>
            {c.toolsTitle}
          </h2>
          <ul role="list" className="oc-tools">
            {tools.map((tool) => (
              <li key={tool.href}>
                <Link href={ownerToolHref(tool.href)} className="oc-tool">
                  {tool.label}
                  <span aria-hidden>→</span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {extra.length > 0 && (
        <details className="oc-advanced w-full" data-owner-tool-directory={section.key}>
          <summary><span>{c.facts.moreTools}</span><ChevronDown size={16} aria-hidden /></summary>
          <ul role="list" className="oc-tools px-3 py-2">
            {extra.map(({ href, label }) => <li key={href}><Link href={ownerToolHref(href)} className="oc-tool" prefetch={false}>{label}<span aria-hidden>→</span></Link></li>)}
          </ul>
        </details>
      )}
    </section>
  );
}

export function OwnerDetails({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details className="oc-advanced">
      <summary><span>{label}</span><ChevronDown size={16} aria-hidden /></summary>
      <div className="oc-stack">{children}</div>
    </details>
  );
}
