import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ChevronDown } from "lucide-react";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { ALL_CHANNELS_SLUG, CHANNEL_COOKIE, channelPath, channelSlug, resolveSelection } from "@/lib/channels";
import { getChannelContext } from "@/lib/channels-server";
import type { Dictionary } from "@/lib/i18n";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { ownerLegacyTools, ownerSection, type OwnerSection } from "@/lib/owner-console/nav";
import { OwnerToolLink } from "./OwnerToolLink";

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

type ToolLink = { href: string; label: string };

function ToolLinks({ tools, prefetch, opening }: { tools: ToolLink[]; prefetch?: boolean; opening: string }) {
  return (
    <ul role="list" className="oc-tools">
      {tools.map(({ href, label }) => (
        <li key={href}><OwnerToolLink opening={opening} href={href} label={label} prefetch={prefetch} indicator="→" /></li>
      ))}
    </ul>
  );
}

async function WorkspaceTools({ tools, section, title, opening }: { tools: ToolLink[]; section: string; title: string; opening: string }) {
  const remembered = (await cookies()).get(CHANNEL_COOKIE)?.value;
  let channel = ALL_CHANNELS_SLUG;
  let channelName: string | null = null;
  if (remembered !== ALL_CHANNELS_SLUG) {
    const { channels } = await getChannelContext();
    // A deleted channel or a cookie from another workspace must resolve against this workspace's visible channels.
    const selected = resolveSelection(remembered, channels);
    const visible = channels.find((row) => row.channel_id === selected) ?? channels[0];
    if (visible) {
      channel = channelSlug(visible, channels);
      channelName = visible.name || visible.channel_id;
    }
  }
  return (
    <section className="oc-directory-workspace" aria-labelledby={`oc-workspace-tools-${section}`}>
      <h3 id={`oc-workspace-tools-${section}`}>{title}{channelName && <span>{channelName}</span>}</h3>
      <ToolLinks opening={opening} tools={tools.map((tool) => ({ ...tool, href: channelPath(channel, tool.href) }))} prefetch={false} />
    </section>
  );
}

/** Link dashboard drill-downs and tools whose data belongs to the current workspace. */
export function OwnerTools({ section, c, nav, note }: { section: OwnerSection; c: OwnerConsoleDictionary; nav: Dictionary["nav"]; note?: string }) {
  const tools = section.tools.map(({ key, href }) => ({ href: ownerToolHref(href), label: c.tools[key] }));
  const reports: ToolLink[] = [];
  const workspace: ToolLink[] = [];
  for (const { key, href } of ownerLegacyTools(section.key)) {
    const destination = ownerToolHref(href);
    if (tools.some((tool) => tool.href === destination)) continue;
    (destination === href ? workspace : reports).push({ href: destination, label: nav[key] });
  }
  if (section.key === "overview") reports.push({ href: ownerSection("ai").href, label: c.nav.ai });
  return (
    <section className="oc-card oc-owner-tools" aria-labelledby={`oc-tools-${section.key}`}>
      {note && <p className="oc-note">{note}</p>}
      <h2 className="oc-h2" id={`oc-tools-${section.key}`}>{c.toolsTitle}</h2>
      {tools.length > 0 && <ToolLinks opening={c.facts.openingTool} tools={tools} />}
      {(reports.length > 0 || workspace.length > 0) && (
        <details className="oc-advanced w-full" data-owner-tool-directory={section.key}>
          <summary><span>{c.facts.moreTools}</span><ChevronDown size={16} aria-hidden /></summary>
          <div className="oc-directory">
            {reports.length > 0 && <ToolLinks opening={c.facts.openingTool} tools={reports} prefetch={false} />}
            {workspace.length > 0 && (
              <Suspense fallback={null}>
                <WorkspaceTools opening={c.facts.openingTool} tools={workspace} section={section.key} title={c.workspaceTools} />
              </Suspense>
            )}
          </div>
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
