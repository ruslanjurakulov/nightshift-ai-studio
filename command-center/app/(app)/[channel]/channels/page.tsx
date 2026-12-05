import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/config";
import { getChannelPath } from "@/lib/channels-path-server";
import { NotConfigured } from "@/components/NotConfigured";
import { EmptyState } from "@/components/ui";
import { ChannelCard } from "@/components/channels/ChannelCard";
import { ChannelComparison } from "@/components/channels/ChannelComparison";
import { getChannelContext } from "@/lib/channels-server";
import { channelHealth, channelSlug, channelStats, orgWide, scopeQuery } from "@/lib/channels";
import { getDictionary } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/ReadError";
import "../../app-pages-g2.css";
import type {
  ContentQueueRow,
  MetricsSnapshotRow,
  SystemEventRow,
  VideoRow,
} from "@/lib/types";
import { uploadedOnly } from "@/lib/heldVideos";
import { getOrgContext } from "@/lib/orgs-server";
import { isOperator, isPlatformAdmin, resolveCurrentOrgRole } from "@/lib/auth/org-roles";
import { getChannelSetupAccess } from "@/lib/server/channel-setup-access";
import { fetchTokenStatuses } from "@/lib/server/channel-tokens";
import { channelTokenSecret } from "@/lib/server/github-secrets";
import { configHints } from "@/lib/server/config-hints";
import { YOUTUBE_OAUTH_SCOPES, isGoogleOAuthConfigured } from "@/lib/server/google-oauth";
import { latestLiveVerdicts, operatorYoutubeState, parseVaultResult } from "@/lib/channel-tokens";
import { fetchSocialAccounts } from "@/lib/server/social-accounts";
import { socialConnectOpen } from "@/lib/server/social-oauth";
import { isSocialPlatform, parseSocialResult } from "@/lib/social-accounts";
import { SocialAccountsPanel } from "@/components/social/SocialAccountsPanel";
import { ChannelDnaSection } from "@/components/channels/ChannelDnaSection";
import { loadStyleContext } from "@/lib/server/style-kits";
import { loadDnaCharacters } from "@/lib/server/channel-dna";
import { dnaFromChannel } from "@/lib/channel-dna";
import { atLeast } from "@/lib/auth/roles";
import { publishOnApproveReleased, publishSwitchForCard } from "@/lib/server/release-flags";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Channel management: every channel, its configuration, its credential status
 * and its own health — plus the cross-channel comparison.
 *
 * Deliberately NOT scoped by the header switcher: this is the page where you
 * look at all of them side by side.
 */
export default async function ChannelsPage({
  searchParams,
}: {
  searchParams: Promise<{ yt?: string; social?: string; platform?: string }>;
}) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t, locale } = await getDictionary();
  const sp = await searchParams;
  const ytResult = parseVaultResult(sp.yt);
  const socialWord = parseSocialResult(sp.social);
  const socialResult =
    socialWord && isSocialPlatform(sp.platform) ? { platform: sp.platform, word: socialWord } : null;
  const path = await getChannelPath();

  const { channels, credentials, credentialsReadFailed, notMigrated, channelListFailed, scope: viewScope } = await getChannelContext();
  const setup = notMigrated || channelListFailed ? null : await getChannelSetupAccess();
  const canAddChannel = setup?.canCreate || setup?.canYoutube;
  const header = (
    <PageHeader
      icon="channels"
      title={t.channels.title}
      subtitle={t.channels.subtitle}
      actions={
        canAddChannel ? (
          <Link href={path("/channels/new")} className="btn-primary">
            + {t.channels.add}
          </Link>
        ) : undefined
      }
    />
  );
  if (channelListFailed) {
    return (
      <div className="rhythm ns-open stagger-enter">
        {header}
        <ErrorState message={t.channels.listReadFailed} retryFocusId="main" />
      </div>
    );
  }
  // Every channel of the current organization — not every row RLS would hand
  // a platform admin, whose other tenants would otherwise fill these limits.
  const scope = orgWide(viewScope);
  const supabase = await createClient();

  let events: SystemEventRow[] | null = null;
  let videos: VideoRow[] | null = null;
  let snapshots: MetricsSnapshotRow[] | null = null;
  let queue: ContentQueueRow[] | null = null;

  if (supabase) {
    const [ev, vid, snap, q] = await Promise.all([
      scopeQuery(supabase.from("system_events").select("*"), scope).order("ts", { ascending: false }).limit(500),
      uploadedOnly(scopeQuery(supabase.from("videos").select("*"), scope)).order("published_at", { ascending: false }).limit(500),
      supabase.from("metrics_snapshots").select("*").order("snapshot_date", { ascending: false }).limit(500),
      scopeQuery(supabase.from("content_queue").select("*"), scope).limit(500),
    ]);
    events = ev.error ? null : (ev.data as SystemEventRow[]) ?? [];
    videos = vid.error ? null : (vid.data as VideoRow[]) ?? [];
    snapshots = snap.error ? null : (snap.data as MetricsSnapshotRow[]) ?? [];
    queue = q.error ? null : (q.data as ContentQueueRow[]) ?? [];
  }

  const metricsReadFailed = channels.length > 0 && (events === null || videos === null || snapshots === null || queue === null);
  const stats = channelStats(channels, videos, snapshots);
  const operator = await isOperator();
  // The Google OAuth variables' names, for the operator only (server-only copy; the shared dictionary says it in plain words).
  const channelHints = operator ? configHints(locale)?.channels : null;
  const tokenSetupHints = channelHints ? { needsClient: channelHints.needsClient, oauthNotConfigured: channelHints.oauthNotConfigured } : null;

  // A customer organization connects its own channels here (migration 0022); the
  // operator connects his own the same way (migration 0115) — Connect / Reconnect
  // for a platform owner/admin, status for everyone who can see the page. The
  // operator's panel never offers Disconnect (ChannelTokenPanel `operator`).
  const org = await getOrgContext();
  const connectable = Boolean(org.supported && org.current);
  const operatorOrg = Boolean(org.supported && org.current?.is_default);
  const [tokens, orgRoleHere, platformAdmin] = connectable
    ? await Promise.all([fetchTokenStatuses(), resolveCurrentOrgRole(), operatorOrg ? isPlatformAdmin() : Promise.resolve(false)])
    : [null, null, false];
  // Presentation only: the route and the database check the platform role again.
  const role = orgRoleHere === null ? null : operatorOrg ? (platformAdmin ? orgRoleHere : "viewer") : orgRoleHere;
  // What the bot last said about each channel's token (credential.health, the live check).
  let liveVerdicts = latestLiveVerdicts([]);
  if (operatorOrg && supabase) {
    const { data } = await supabase
      .from("system_events")
      .select("channel_id, event, ts, metadata")
      .eq("event", "credential.health")
      .order("ts", { ascending: false })
      .limit(100);
    liveVerdicts = latestLiveVerdicts((data as Parameters<typeof latestLiveVerdicts>[0]) ?? []);
  }

  // Instagram / TikTok belong to the organization, not to one channel
  // (migration 0028) — every organization, the operator's included.
  const orgId = org.supported && org.current ? org.current.id : null;
  const [social, orgRole] = await Promise.all([fetchSocialAccounts(orgId), role ?? resolveCurrentOrgRole()]);

  // Channel DNA (0056): each channel's look and voice, with the organization's
  // kits and characters (0047) to pick from. Read as the member (RLS); a
  // workspace without 0047 or 0056 says so instead of showing empty pickers.
  const [style, dnaChars] = await Promise.all([
    orgId ? loadStyleContext(orgId) : Promise.resolve(null),
    loadDnaCharacters(channels.map((c) => c.channel_id)),
  ]);
  const styleState = !style?.available ? "unavailable" : style.error ? "failed" : "ready";
  const kitChoices = (style?.kits ?? []).map((k) => ({ id: k.id, name: k.name }));
  const characterChoices = (style?.characters ?? []).map((c) => ({ id: c.id, name: c.name }));
  // Who may edit a channel is the database's question (0018); this only hides
  // the Edit button from someone it would refuse.
  const canEditDna = atLeast(orgRole, "editor");
  // The AI-content label settings that lower what is declared (never, own_clone) are the platform team's: the database
  // refuses everyone else (migration 0114), so only a platform administrator is offered them. An unknown reads as no.
  const canLowerAiLabel = await isPlatformAdmin();

  // "Publish when approved" can be turned ON only once released (server flag, default off). Until then a channel whose switch is
  // already on still shows it, and it can be turned off; no channel offers to turn it on.
  const released = publishOnApproveReleased();

  const thumbnails = Object.fromEntries(channels.map((c) => [c.channel_id, c.credential_ref?.youtube_thumbnail ?? null]));

  return (
    <div className="rhythm ns-open stagger-enter">
      {header}

      {ytResult && (
        <p className={ytResult === "connected" ? "g2-ok" : "g2-warn"} role="status">
          {t.channelTokens.results[ytResult]}
        </p>
      )}

      {metricsReadFailed && <ErrorState compact message={t.channels.metricsReadFailed} retryFocusId="main" />}

      {notMigrated ? (
        <section className="ns-desk g2-desk">
          <EmptyState>{t.channels.notMigrated}</EmptyState>
        </section>
      ) : channels.length === 0 ? (
        <section className="ns-desk g2-desk">
          <EmptyState>{t.channels.empty}</EmptyState>
        </section>
      ) : (
        <section className="ns-desk g2-desk" aria-labelledby="channels-compare-title">
          <div className="g2-stack-lg">
            <h2 id="channels-compare-title" className="g2-h2">
              {t.channels.compare}
            </h2>
            <ChannelComparison stats={stats} thumbnails={thumbnails} />
          </div>
        </section>
      )}

      <SocialAccountsPanel
        accounts={social.rows}
        available={social.available}
        readFailed={social.readFailed}
        hasOrg={Boolean(orgId)}
        role={orgRole}
        configured={{ instagram: socialConnectOpen("instagram", orgId), tiktok: socialConnectOpen("tiktok", orgId) }}
        result={socialResult}
      />

      {!notMigrated && channels.length > 0 && (
        <>
          <p className="g2-note">{t.channels.isolationNote}</p>

          <div className="g2-stack-lg">
            {channels.map((channel) => {
              const credential = credentials.find((c) => c.channel_id === channel.channel_id && c.provider === "youtube");
              const token = tokens?.rows.find((row) => row.channel_id === channel.channel_id) ?? null;
              const operatorState = operatorOrg ? operatorYoutubeState({
                token,
                credentialStatus: credential?.status,
                live: liveVerdicts.get(channel.channel_id),
              }) : undefined;
              return (
                <ChannelCard
                  key={channel.channel_id}
                  channel={publishSwitchForCard(channel, released)}
                  publishReleased={released}
                  slug={channelSlug(channel, channels)}
                  credential={credential}
                  credentialReadFailed={credentialsReadFailed}
                  health={events === null ? null : channelHealth(
                    channel,
                    events,
                    credentials.find((c) => c.channel_id === channel.channel_id),
                  )}
                  queued={
                    queue?.filter((q) => q.channel_id === channel.channel_id && q.status === "queued").length ?? null
                  }
                  videos={videos?.filter((v) => v.channel_id === channel.channel_id).length ?? null}
                  canControl={atLeast(orgRole, "admin")}
                  canEdit={canEditDna}
                  canLowerAiLabel={canLowerAiLabel}
                  // The operator's GitHub-secret path, for the operator only and only where the card draws it (no vault panel).
                  tokenSecret={operator && !(tokens && role) ? channelTokenSecret(channel.credential_ref?.ref || channel.channel_id) : undefined}
                  vault={
                    tokens && role
                      ? {
                          status: token,
                          available: tokens.available,
                          readFailed: tokens.readFailed || (credentialsReadFailed && operatorState === "not_connected"),
                          role,
                          oauthConfigured: isGoogleOAuthConfigured,
                          requiredScopes: YOUTUBE_OAUTH_SCOPES,
                          setupHints: tokenSetupHints,
                          operator: operatorOrg,
                          operatorState,
                        }
                      : undefined
                  }
                  dna={
                    <ChannelDnaSection
                      channelId={channel.channel_id}
                      dna={dnaFromChannel(channel, dnaChars.byChannel.get(channel.channel_id) ?? [])}
                      kits={kitChoices}
                      characters={characterChoices}
                      styleState={styleState}
                      available={dnaChars.available}
                      failed={dnaChars.failed}
                      canEdit={canEditDna}
                      standardVoice={channel.agent_config?.tts_provider === "edge"}
                      studioHref={path("/studio/look")}
                    />
                  }
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
