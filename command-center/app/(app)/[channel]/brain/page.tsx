import Link from "next/link";
import { Suspense } from "react";
import { Brain, ChartNoAxesCombined, Radio, Telescope } from "lucide-react";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { getOrgContext } from "@/lib/orgs-server";
import { getDictionary } from "@/lib/i18n/server";
import { readBrainFacts } from "@/lib/server/brain-facts";
import { BrainDashboard, BrainProjectCard } from "@/components/brain/BrainDashboard";
import { readBrainChannel } from "@/lib/server/brain-channel";
import { ALL_CHANNELS, channelPath, channelSlug, inSelection, selectionSlug, type ChannelScope } from "@/lib/channels";
import { getChannelContext } from "@/lib/channels-server";
import { resolveCurrentOrgRole } from "@/lib/auth/org-roles";
import { atLeast } from "@/lib/auth/roles-shared";
import { readBrainProject } from "@/lib/server/brain-project";
import { aiChatEnv, aiChatOpenFor } from "@/lib/brain/flag";
import { CHANNEL_RESEARCH_STUDIO } from "@/lib/brain/research-starter";
import { RESULTS_DASHBOARD_PATH } from "@/lib/navigation";
import { resultsDashboardEnabled } from "@/lib/resultsDashboard/flag";
import "@/components/brain/brain-dashboard.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The customer's Nightshift Brain: their channel, their credits and how long
 * they last, what they made and what the Brain remembers, on one screen.
 *
 * Everything is read as the signed-in person: brain_org_facts (migration 0201)
 * answers for the open workspace only. The channel's numbers come from S10's
 * research readers (research_own_channel, research_comment_themes); before
 * they are deployed that section says so, never a 0. Nothing on this page renders, charges or publishes (CLAUDE.md
 * rule 3): the one button that asks for fresh numbers writes a request row and
 * stops.
 */
export default async function BrainPage() {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t } = await getDictionary();
  const td = t.brainDash;
  const header = { icon: "brain" as const, title: td.title, subtitle: td.subtitle };
  const org = await getOrgContext();
  if (!org.supported || !org.current) {
    return (
      <div className="rhythm ns-open">
        <PageHeader {...header} />
        <div className="panel p-5 text-sm text-[var(--color-muted)]">{org.supported ? td.noOrg : t.org.notMigrated}</div>
      </div>
    );
  }
  const context = getChannelContext();
  const [read, channel, role, { selection, slug, scope, channels }] = await Promise.all([
    readBrainFacts(org.current.id),
    context.then(({ scope }) => readBrainChannel(scope)),
    resolveCurrentOrgRole(),
    context,
  ]);
  const canEdit = atLeast(role, "editor");
  const monitoredChannel = channel.state === "ok"
    && inSelection(channel.channelId, scope)
    && channels.some((c) => c.channel_id === channel.channelId && c.org_id === org.current?.id)
    ? selectionSlug(channel.channelId, channels)
    : null;
  const researchHref = monitoredChannel && canEdit && aiChatOpenFor(org.current.id, aiChatEnv())
    ? channelPath(monitoredChannel, CHANNEL_RESEARCH_STUDIO)
    : null;
  const researchChannel = selection === ALL_CHANNELS ? monitoredChannel : slug;
  const videoHrefs = read.state === "ok" ? Object.fromEntries(read.facts.recentVideos.flatMap(({ videoId, channelId }) => {
    const owner = channelId ? channels.find((c) => c.channel_id === channelId && c.org_id === org.current?.id) : undefined;
    // Older facts may omit the channel. A supplied channel must still be present in the current workspace.
    const videoSlug = owner ? channelSlug(owner, channels) : channelId === null ? slug : null;
    if (!videoSlug || videoId === "." || videoId === "..") return [];
    return [[videoId, channelPath(videoSlug, `/videos/${encodeURIComponent(videoId)}`)]];
  })) : {};
  return (
    <div className="brain-hub">
      <header className="brain-header">
        <div className="brain-heading">
          <span className="brain-icon" aria-hidden><Brain size={25} /></span>
          <div><h1>{td.title}</h1><p>{td.subtitle}</p></div>
        </div>
        <div className="brain-actions">
          {resultsDashboardEnabled() && (
            <Link href={channelPath(slug, RESULTS_DASHBOARD_PATH)} className="btn-quiet min-h-11 text-sm no-underline">
              <ChartNoAxesCombined size={16} aria-hidden />{t.resultsDashboard.title}
            </Link>
          )}
          <Link href={channelPath(slug, "/channels")} className="btn-quiet min-h-11 text-sm no-underline">
            <Radio size={16} aria-hidden />{t.nav.channels}
          </Link>
          {researchChannel && (
            <Link href={channelPath(researchChannel, "/research")} className="btn-quiet min-h-11 text-sm no-underline">
              <Telescope size={16} aria-hidden />{t.nav.research}
            </Link>
          )}
        </div>
      </header>
      <BrainDashboard
        key={`${org.current.id}:${scope.selection}`}
        read={read}
        channel={channel}
        renderedAt={new Date().toISOString()}
        canRefresh={canEdit}
        researchHref={researchHref}
        videoHrefs={videoHrefs}
        activeProject={(
          <Suspense key={`${org.current.id}:${scope.selection}`} fallback={null}>
            <WorkspaceProject orgId={org.current.id} scope={scope} />
          </Suspense>
        )}
      />
    </div>
  );
}

async function WorkspaceProject({ orgId, scope }: { orgId: string; scope: ChannelScope }) {
  const read = await readBrainProject(orgId, scope);
  return <BrainProjectCard read={read} />;
}
