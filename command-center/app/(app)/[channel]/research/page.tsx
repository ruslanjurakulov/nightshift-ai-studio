import Link from "next/link";
import { ErrorState } from "@/components/ReadError";
import { ArrowRight } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { Note } from "@/components/g3/Section";
import { ResearchBoard } from "@/components/research/ResearchBoard";
import { getChannelContext } from "@/lib/channels-server";
import { ALL_CHANNELS, channelPath, channelSlug } from "@/lib/channels";
import { aiChatEnv, aiChatOpenFor } from "@/lib/brain/flag";
import { getDictionary } from "@/lib/i18n/server";
import { resolveCurrentOrgRole } from "@/lib/auth/org-roles";
import { atLeast } from "@/lib/auth/roles-shared";
import { isMissingFunction } from "@/lib/orgs";
import {
  RESEARCH_CONVERSATION_PARAM,
  UUID_RE,
  parseCompetitors,
  parseOwn,
  parsePanel,
  parseThemes,
  parseTopic,
  unreadPanel,
  type Panel,
} from "@/lib/research";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Rpc = { data: unknown; error: { code?: string; message?: string } | null };

/** A reader's answer as a panel; a missing function (0202 not applied) is "not enabled here", any other failure is "could not read". */
function panelOf<T>(res: Rpc, parse: (d: unknown) => T | null): Panel<T> {
  if (res.error) return unreadPanel<T>(isMissingFunction(res.error));
  return parsePanel(res.data, parse);
}

/**
 * Channel research (migration 0202): the channel's own YouTube numbers, the competitors a person named, the channels YouTube lists
 * for a topic, and themes in the channel's own comments. Read with the signed-in member's own session through the four reader
 * functions (each checks the channel's organization itself). Nothing here calls YouTube or spends: Refresh writes a request row and
 * the queue worker fetches.
 */
export default async function ResearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t } = await getDictionary();
  const header = <PageHeader icon="research" title={t.research.title} subtitle={t.research.subtitle} />;
  const { selection, slug, channels, channelListFailed } = await getChannelContext();
  const query = await searchParams;
  const raw = query.topic;
  // As typed (trimmed, capped): the database normalizes it, the same way it did when the search was asked for.
  const topicQuery = typeof raw === "string" && raw.trim().length >= 2 ? raw.trim().slice(0, 80) : null;
  if (selection === ALL_CHANNELS) {
    const search = topicQuery ? `?${new URLSearchParams({ topic: topicQuery })}` : "";
    return (
      <div className="rhythm ns-open stagger-enter">
        {header}
        {channelListFailed ? (
          // A failed read is not an empty workspace: "no channels" would send someone to add one they already have.
          <ErrorState message={t.channels.listReadFailed} retryFocusId="main" />
        ) : channels.length > 0 ? (
          <section aria-labelledby="research-channel-title" className="flex flex-col gap-3">
            <h2 id="research-channel-title" className="m-0 text-base font-semibold">{t.research.pickChannel}</h2>
            <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
              {channels.map((channel) => (
                <li key={channel.channel_id} className="min-w-0">
                  <Link
                    href={channelPath(channelSlug(channel, channels), `/research${search}`)}
                    prefetch={false}
                    className="panel flex min-h-12 items-center justify-between gap-3 px-4 py-3 text-sm font-medium no-underline hover:bg-[var(--color-hover)]"
                  >
                    <span className="min-w-0 break-words">{channel.name}</span>
                    <ArrowRight className="size-4 shrink-0 text-[var(--color-primary)]" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <Note>{t.research.noChannels}</Note>
            <Link href={channelPath(slug, "/channels")} className="btn-quiet min-h-11 no-underline">{t.nav.channels}</Link>
          </div>
        )}
      </div>
    );
  }
  const supabase = await createClient();
  if (!supabase) return <NotConfigured />;

  // The only possible destination is that channel's Studio. The history route checks that the conversation belongs to the viewer.
  const requestedConversation = query[RESEARCH_CONVERSATION_PARAM];
  const orgId = channels.find((channel) => channel.channel_id === selection)?.org_id;
  const chatOpen = aiChatOpenFor(orgId, aiChatEnv());
  const conversation = typeof requestedConversation === "string" && UUID_RE.test(requestedConversation) && chatOpen
    ? requestedConversation
    : null;
  const channel = selection;
  const [own, competitors, topic, themes] = (await Promise.all([
    supabase.rpc("research_own_channel", { p_channel: channel }),
    supabase.rpc("research_competitors_view", { p_channel: channel }),
    supabase.rpc("research_topic_channels", { p_channel: channel, p_topic: topicQuery }),
    supabase.rpc("research_comment_themes", { p_channel: channel, p_days: 28 }),
  ])) as Rpc[];

  // Presentation only: every writer checks the role again in the database.
  const canEdit = atLeast(await resolveCurrentOrgRole(), "editor");
  return (
    <div className="rhythm ns-open stagger-enter">
      {header}
      {conversation && (
        <div className="sticky top-[var(--ns-header-h,4rem)] z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2">
          <p className="m-0 flex-1 basis-56 text-sm text-[var(--color-muted)]">{t.research.currentData}</p>
          <Link href={channelPath(slug, `/studio?brain=${encodeURIComponent(conversation)}`)}
            className="btn-quiet min-h-11 text-sm no-underline">{t.research.returnToConversation}</Link>
        </div>
      )}
      <ResearchBoard
        channel={channel}
        slug={slug}
        canEdit={canEdit}
        canPlanWithAI={canEdit && chatOpen}
        own={panelOf(own, parseOwn)}
        competitors={panelOf(competitors, parseCompetitors)}
        topic={panelOf(topic, parseTopic)}
        themes={panelOf(themes, parseThemes)}
        topicQuery={topicQuery}
        conversation={conversation}
        nowMs={Date.now()}
      />
    </div>
  );
}
