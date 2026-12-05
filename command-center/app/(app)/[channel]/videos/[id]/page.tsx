import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getChannelPath } from "@/lib/channels-path-server";
import { ReviewPanel } from "@/components/review/ReviewPanel";
import { PublishPanel } from "@/components/videos/PublishPanel";
import { ShareReviewLink } from "@/components/videos/ShareReviewLink";
import { atLeast } from "@/lib/auth/roles-shared";
import { loadPublishPanel } from "@/lib/server/publish";
import { loadDownloads } from "@/lib/server/downloads";
import { getOrgContext } from "@/lib/orgs-server";
import { resolveCurrentOrgRole } from "@/lib/auth/org-roles";
import { accessFromWord, storedGate, type ApproveAccess } from "@/lib/videoApproval";
import { parseVisibilityRow, VISIBILITY_COLUMNS, type VisibilityRequestRow } from "@/lib/visibilityRequest";
import { publishOnApproveReleased } from "@/lib/server/release-flags";
import { CopyButton } from "@/components/feedback/CopyButton";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState, RestoreReadReloadFocus } from "@/components/ReadError";
import { Panel, StatCard, EmptyState, StatusPill } from "@/components/ui";
import { ViewsSparkline } from "@/components/videos/ViewsSparkline";
import { VideoLifecycle } from "@/components/videos/VideoLifecycle";
import { Storyboard } from "@/components/videos/Storyboard";
import { RepurposePanel } from "@/components/videos/RepurposePanel";
import { IntelligenceTrace } from "@/components/intel/IntelligenceTrace";
import { QualityGate } from "@/components/autonomy/QualityGate";
import { buildTrace } from "@/lib/decisions";
import { aiDisclosureFromEvents } from "@/lib/aiDisclosure";
import { AiDisclosureNote } from "@/components/review/AiDisclosureNote";
import { summarizeSceneRetention } from "@/lib/sceneRetention";
import {
  CLIP_COLUMNS,
  REQUEST_COLUMNS,
  clipMasterId,
  isRepurposedClip,
  parseClipRows,
  parseRequestRows,
  proposeClips,
  type RequestRow,
} from "@/lib/repurpose";
import { resolveRunBackend } from "@/lib/runBackend";
import { sceneRepairEligibility } from "@/lib/sceneRepair";
import { latestByScene, parseRegenRows, REGEN_COLUMNS, type RegenRow } from "@/lib/sceneRegenerate";
import {
  heldCause,
  heldCauseNote,
  heldEvidence,
  heldGate,
  heldState,
  heldStateLabel,
  isHeldVideo,
  parseEvidence,
} from "@/lib/heldVideos";
import { num, decimal, relativeTime, timeOfDay, statusTone } from "@/lib/format";
import { getDictionary } from "@/lib/i18n/server";
import { fetchChannelTopicScores, getChannelScope } from "@/lib/channels-server";
import { channelInScope } from "@/lib/channels";
import { fmt } from "@/lib/i18n";
import type { ChannelRow, FeedbackSignalRow, MetricsSnapshotRow, RetentionPointRow, ReviewIntentRow, SystemEventRow, TopicPerformanceRow, VideoRow } from "@/lib/types";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PIPELINE_HEADING = "video-pipeline-heading";
const ANALYTICS_HEADING = "video-analytics-heading";
const TRACE_HEADING = "video-trace-heading";
const STORYBOARD_HEADING = "video-storyboard-heading";
const REPURPOSE_HEADING = "video-repurpose-heading";

const TONE_COLOR: Record<string, string> = {
  ok: "var(--color-ok)",
  run: "var(--color-primary)",
  fail: "var(--color-fail)",
  idle: "var(--color-idle)",
};

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="text-xs text-[var(--color-muted)]">
        {label}
      </div>
      <div className="text-sm text-[var(--color-fg)] break-words">{value}</div>
    </div>
  );
}

export default async function VideoDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { id } = await params;
  const { t, locale } = await getDictionary();
  const path = await getChannelPath();

  const supabase = await createClient();
  // "Publish when approved" (migration 0116): the channel's database switch and this video's newest request are ALWAYS read, here
  // on the server. The label and the request's state follow the switch: "Approve and publish" only on a channel whose switch is
  // ON, whatever the release flag says (a channel that already has it on must not say "Approve" over a button that publishes).
  // The flag (server, default off) hides only the entry points that turn it on (the Channels page): with the switch off and the
  // flag off the panel says "Approve" and shows nothing about the feature, as before the feature existed.
  const released = publishOnApproveReleased();
  let videoReadFailed = !supabase;
  let video: VideoRow | null = null;
  let snapshots: MetricsSnapshotRow[] = [];
  let events: SystemEventRow[] = [];
  let learningSignals: FeedbackSignalRow[] = [];
  let metricsFailed = false;
  let eventsFailed = false;
  let learningFailed = false;
  let topicPerf: TopicPerformanceRow[] = [];
  let autoPublish = false;
  let publishOnApprove = false;
  let visibilityRequest: VisibilityRequestRow | null = null;
  let pendingIntent: ReviewIntentRow | null = null;
  // May this person approve here? The database's own word (video_approve_access, migration 0112): the same function
  // approve_video_publish asks, so the key is offered to exactly the people it would accept. An error (0112 not applied)
  // reads as "no".
  let access: ApproveAccess = "not_admin";
  let retentionPoints: RetentionPointRow[] = [];
  let retentionReadFailed = false;
  let sceneRegens: RegenRow[] = [];
  let channelName = "";
  // Older workspaces without migration 0080 cannot offer repurposing.
  let repurposeRequests: RequestRow[] | "failed" | null = null;

  if (supabase) {
    const [vid, snap, ev, fs, ret] = await Promise.all([
      supabase.from("videos").select("*").eq("video_id", id).maybeSingle(),
      supabase
        .from("metrics_snapshots")
        .select("*")
        .eq("video_id", id)
        .order("snapshot_date", { ascending: true }),
      supabase
        .from("system_events")
        .select("*")
        .eq("video_id", id)
        .order("ts", { ascending: true }),
      supabase.from("feedback_signals").select("*").eq("video_id", id).limit(50),
      // Every snapshot of this video's curve; lib/sceneRetention keeps the
      // newest measured_date.
      supabase
        .from("retention_points")
        .select("elapsed_ratio,watch_ratio,measured_date")
        .eq("video_id", id)
        .order("measured_date", { ascending: false })
        .limit(1000),
    ]);
    videoReadFailed = Boolean(vid.error);
    if (!videoReadFailed) video = (vid.data as VideoRow | null) ?? null;
    // A video id is valid whatever channel is selected — but not across
    // organizations. RLS lets a platform admin read every tenant's video; the
    // page answers exactly as it does for a video that does not exist, and
    // renders none of what was fetched alongside it. Seeing it takes switching
    // to its organization.
    if (video && !channelInScope(video.channel_id, await getChannelScope())) video = null;
    if (video) {
      metricsFailed = Boolean(snap.error);
      eventsFailed = Boolean(ev.error);
      learningFailed = Boolean(fs.error);
      if (!metricsFailed) snapshots = (snap.data as MetricsSnapshotRow[]) ?? [];
      if (!eventsFailed) events = (ev.data as SystemEventRow[]) ?? [];
      if (!learningFailed) learningSignals = (fs.data as FeedbackSignalRow[]) ?? [];
      retentionReadFailed = Boolean(ret.error) && !isHeldVideo(video);
      if (!ret.error) retentionPoints = (ret.data as RetentionPointRow[]) ?? [];
    }
    // Scored against its OWN channel, not the switcher: a link to a video is
    // valid whatever channel is selected, and the score that explains this
    // video is the one its channel learned.
    if (video) {
      topicPerf = await fetchChannelTopicScores(supabase, video.channel_id);
      // The review panel needs two more facts: whether this channel publishes
      // on its own, and whether a request is already waiting on this video.
      const [ch, intent, regens, sw, vreq] = await Promise.all([
        supabase.from("channels").select("auto_publish, name").eq("channel_id", video.channel_id).maybeSingle(),
        // The panel's own old requests only: a per-scene request (below) must not read as the video's. Approving is
        // now a database function (0112) that consumes these, so what is still waiting here was never carried out.
        supabase
          .from("review_intents")
          .select("*")
          .eq("video_id", id)
          .in("action", ["approve", "regenerate", "regenerate_script"])
          .is("consumed_at", null)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        // This video's scene regenerations (migration 0076), read through
        // RLS. An error (0076 not applied) reads as none.
        supabase
          .from("scene_regenerations")
          .select(REGEN_COLUMNS)
          .eq("video_id", id)
          .order("created_at", { ascending: false })
          .limit(200),
        // "Publish when approved" (migration 0116): the channel's switch and this video's newest request, through RLS. Read
        // apart from the channel's other columns, so a database that has not applied 0116 yet answers with an error here and
        // nowhere else: that reads as "switch off, no request".
        supabase.from("channels").select("publish_on_approve").eq("channel_id", video.channel_id).maybeSingle(),
        supabase
          .from("video_visibility_requests")
          .select(VISIBILITY_COLUMNS)
          .eq("video_id", id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      publishOnApprove = !sw.error && (sw.data as { publish_on_approve?: unknown } | null)?.publish_on_approve === true;
      // A request is shown when the channel's switch is on, or the feature is released (then also a request of a switch turned off
      // since reads "not published, switched off"). Not released and the switch off: nothing about the feature.
      visibilityRequest = (released || publishOnApprove) && !vreq.error ? parseVisibilityRow(vreq.data) : null;
      autoPublish = Boolean((ch.data as Pick<ChannelRow, "auto_publish"> | null)?.auto_publish);
      channelName = (ch.data as { name?: string } | null)?.name || video.channel_id;
      pendingIntent = (intent.data as ReviewIntentRow | null) ?? null;
      const word = await supabase.rpc("video_approve_access", { p_video_id: video.video_id });
      access = word.error ? "not_admin" : accessFromWord(word.data);
      sceneRegens = regens.error ? [] : parseRegenRows(regens.data);
      if (!isRepurposedClip(video)) {
        // This video's repurpose requests and their clips, through RLS with the
        // person's own session.
        const [reqs, clips] = await Promise.all([
          supabase
            .from("repurpose_requests")
            .select(REQUEST_COLUMNS)
            .eq("video_id", id)
            .order("created_at", { ascending: false })
            .limit(5),
          supabase
            .from("repurpose_clips")
            .select(CLIP_COLUMNS)
            .eq("master_id", id)
            .order("created_at", { ascending: false })
            .limit(25),
        ]);
        if (!reqs.error) {
          repurposeRequests = parseRequestRows(reqs.data, clips.error ? [] : parseClipRows(clips.data));
        } else if (reqs.error.code !== "42P01" && reqs.error.code !== "PGRST205") {
          repurposeRequests = "failed";
        }
      }
    }
  }

  if (!video) {
    return (
      <div className="rhythm stagger-enter">
        <PageHeader
          icon="videos"
          title={videoReadFailed ? t.videoDetail.detailsTitle : t.videoDetail.notFound}
          subtitle={videoReadFailed ? undefined : (
            <>
              {t.videoDetail.notFoundBodyA} <span className="mono break-all text-[var(--color-fg)]">{id}</span>{" "}
              {t.videoDetail.notFoundBodyB}
            </>
          )}
          actions={<Link className="btn-quiet" href={path("/videos")}>{t.videoDetail.back}</Link>}
        />
        {videoReadFailed && <ErrorState message={t.videoDetail.readFailed} retryFocusId="main" />}
      </div>
    );
  }

  const latest = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;

  // "Repurpose into clips": proposals come from this video's own scene record
  // and, when it has one, its retention curve. Display only — the price, who
  // may press and every window are the database's decision.
  const isClip = isRepurposedClip(video);
  const clipMaster = isClip ? clipMasterId(video) : null;
  const clipHrefs: Record<string, string> = {};
  for (const r of Array.isArray(repurposeRequests) ? repurposeRequests : []) {
    for (const c of r.clips) {
      if (c.clipVideoId) clipHrefs[c.clipVideoId] = path(`/videos/${encodeURIComponent(c.clipVideoId)}`);
    }
  }
  const queueBackend = resolveRunBackend({ NIGHTSHIFT_RUN_BACKEND: process.env.NIGHTSHIFT_RUN_BACKEND }) === "queue";

  // "Regenerate scene" only where a repair run could carry it out: an uploaded
  // video's run checkpoint is gone (lib/sceneRepair). Display only — who may
  // file stays the database's decision.
  const repairable = sceneRepairEligibility(video, events).repairable;

  // `manifest` (migration 0013) is read untyped: the mapping only needs its
  // measured audio duration and parses it defensively.
  const sceneRetention = retentionReadFailed ? null : summarizeSceneRetention(
    video.scenes ?? null,
    (video as { manifest?: unknown }).manifest ?? null,
    retentionPoints,
  );

  // The gate's own words, read back from the event it emitted. A video with no
  // gate event has an unknown verdict — which the panel says, rather than
  // implying a pass.
  const gateEvent = [...events]
    .reverse()
    .find((e) => e.event === "publish.blocked" || e.event === "publish.allowed");
  const gateMeta = (gateEvent?.metadata ?? null) as
    | { allowed?: boolean; blocks?: string[]; warnings?: string[] }
    | null;
  const factEvent = [...events].reverse().find((e) => e.event.startsWith("fact_check"));
  const flaggedRaw = (factEvent?.metadata as { flagged?: unknown } | null)?.flagged;
  // A held run (lib/heldVideos) has no YouTube id, publish time, privacy or
  // metrics. Its gate events were emitted before the row existed, so they do
  // not name it; the verdict the gate recorded on the row stands in — the
  // gate's own words, never a guessed pass.
  const held = isHeldVideo(video);
  const heldVerdict = held ? heldGate(video) : null;
  // The verdict the pipeline stored WITH the cut (migration 0112) is the one an approval binds to, so it comes first; the
  // gate's events do not name an uploaded video (they are emitted before it exists), then the held run's own.
  const cutVerdict = storedGate(video);
  const flagged = typeof flaggedRaw === "number" ? flaggedRaw : null;
  // The online source check (modules/grounding.py): a held run keeps it on the row, a run that went on to upload only
  // has it in the gate event it emitted. No record reads null (older videos), never "no sources".
  const evidence =
    heldEvidence(video) ??
    parseEvidence((gateEvent?.metadata as { fact_check?: { grounding?: unknown } } | null | undefined)?.fact_check?.grounding);
  const gate = cutVerdict
    ? { allowed: cutVerdict.allowed && cutVerdict.blocks.length === 0, reasons: [...cutVerdict.blocks, ...cutVerdict.warnings], flagged }
    : gateMeta
      ? {
          allowed: Boolean(gateMeta.allowed),
          reasons: [...(gateMeta.blocks ?? []), ...(gateMeta.warnings ?? [])],
          flagged,
        }
      : heldVerdict
        ? { allowed: heldVerdict.allowed, reasons: [...heldVerdict.blocks, ...heldVerdict.warnings], flagged: null }
        : null;

  // "Publish to platforms": the organization's Instagram / TikTok accounts,
  // its YouTube channels and this video's requests (migrations 0028/0029),
  // read through RLS.
  const org = await getOrgContext();
  const [publishData, orgRole, downloads] = await Promise.all([
    loadPublishPanel(video.video_id, video.channel_id, org.supported && org.current ? org.current.id : null),
    resolveCurrentOrgRole(),
    loadDownloads(video.video_id, video.channel_id),
  ]);

  return (
    <div className="flex flex-col gap-4 [overflow-wrap:anywhere]">
      <RestoreReadReloadFocus />
      <ReviewPanel
        video={video}
        autoPublish={autoPublish}
        gate={gate}
        staleRequest={pendingIntent}
        access={access}
        channelName={channelName || video.channel_id}
        publishOnApprove={publishOnApprove}
        request={visibilityRequest}
        evidence={evidence}
      />
      {video.preview_path && atLeast(orgRole, "admin") && <ShareReviewLink key={video.video_id} videoId={video.video_id} />}
      <AiDisclosureNote
        view={aiDisclosureFromEvents(events)}
        uploaded={Boolean(video.published_at)}
        readFailed={eventsFailed}
      />
      <PublishPanel
        key={`${video.video_id}:${publishData.available ? (publishData.socialReadFailed ? "partial" : "ready") : "unavailable"}`}
        video={video}
        channelName={channelName || video.channel_id}
        accounts={publishData.accounts}
        youtube={publishData.youtube}
        requests={publishData.requests}
        available={publishData.available}
        socialReadFailed={publishData.socialReadFailed}
        requestsReadFailed={publishData.requestsReadFailed}
        role={orgRole}
        downloads={downloads}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Link
            href={path("/videos")}
            className="tap-link tnum text-xs text-[var(--color-primary)] hover:underline"
          >
            {t.videoDetail.back}
          </Link>
          <p className="t-lead mt-2">
            {video.topic ?? t.videoDetail.noTopic} ·{" "}
            {held
              ? video.held_at
                ? fmt(t.held.heldAt, { t: relativeTime(video.held_at, locale) })
                : t.held.notUploaded
              : fmt(t.videoDetail.published, { t: relativeTime(video.published_at, locale) })}
          </p>
        </div>
        {held ? (
          <StatusPill tone="warn" label={t.held.badge.toUpperCase()} />
        ) : (
          <StatusPill
            tone={video.privacy === "public" ? "ok" : "idle"}
            label={(video.privacy ?? t.videoDetail.unknown).toUpperCase()}
          />
        )}
      </div>

      {held && (
        <Panel title={t.held.detailTitle}>
          <div className="flex flex-col gap-3 p-4">
            <div className="text-sm font-semibold text-[var(--color-warn)]">
              {isClip ? t.repurpose.clipState : heldStateLabel(heldState(video), t.held, heldCause(video))}
            </div>
            {!isClip && heldCauseNote(heldCause(video), t.held) && (
              <p className="m-0 text-xs leading-relaxed text-[var(--color-fg)]">
                {heldCauseNote(heldCause(video), t.held)}
                {video.preview_path ? ` ${t.held.uploadFailedWatch}` : ""}
              </p>
            )}
            <p className="m-0 text-xs leading-relaxed text-[var(--color-muted)]">{t.held.detailNote}</p>
            {heldVerdict ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  label={t.held.gateBlocks}
                  value={heldVerdict.blocks.length ? <span className="mono text-xs">{heldVerdict.blocks.join(", ")}</span> : t.common.dash}
                />
                <Field
                  label={t.held.gateWarnings}
                  value={heldVerdict.warnings.length ? <span className="mono text-xs">{heldVerdict.warnings.join(", ")}</span> : t.common.dash}
                />
              </div>
            ) : (
              <p className="m-0 text-xs text-[var(--color-muted)]">{t.held.noGateDetail}</p>
            )}
          </div>
        </Panel>
      )}

      {isClip && (
        <Panel title={t.repurpose.clipNoteTitle}>
          <div className="flex flex-col gap-2 p-4">
            <p className="m-0 text-xs leading-relaxed text-[var(--color-muted)]">{t.repurpose.clipNote}</p>
            {clipMaster && (
              <Link
                href={path(`/videos/${encodeURIComponent(clipMaster)}`)}
                className="tap-link tnum text-xs text-[var(--color-primary)] hover:underline"
              >
                {t.repurpose.clipOpenMaster}
              </Link>
            )}
          </div>
        </Panel>
      )}

      <Panel title={t.videoDetail.content}>
        <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field label={t.videoDetail.fTitle} value={video.title ?? t.common.na} />
          <Field label={t.videoDetail.fTopic} value={video.topic ?? t.common.na} />
          <Field label={t.videoDetail.fSlug} value={video.slug ?? t.common.na} />
          <Field label={t.videoDetail.fPrivacy} value={video.privacy ?? (held ? t.held.notUploaded : t.common.na)} />
          <Field
            label={t.videoDetail.fPublished}
            value={
              video.published_at ? (
                <span className="tnum text-sm">{video.published_at}</span>
              ) : held ? (
                t.held.notUploaded
              ) : (
                t.common.na
              )
            }
          />
          <Field
            label={t.videoDetail.fVideoId}
            value={
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                <span className="mono min-w-0 truncate text-sm">{video.video_id}</span>
                <CopyButton value={video.video_id} label={t.videoDetail.fVideoId} />
              </span>
            }
          />
        </div>
      </Panel>

      <Panel title={t.videoDetail.storyboard} titleFocusId={STORYBOARD_HEADING}>
        {retentionReadFailed && (
          <ErrorState compact message={t.videoDetail.storyboardRetentionReadFailed} retryFocusId={STORYBOARD_HEADING} />
        )}
        <Storyboard
          scenes={video.scenes ?? null}
          scriptText={video.script_text}
          retention={sceneRetention}
          regenerate={repairable ? {
            videoId: video.video_id,
            latest: latestByScene(sceneRegens),
            labels: t.sceneRegen,
            extraOffNote: t.usage.refusal.extraOffShort,
          } : null}
          repairUnavailable={repairable ? null : t.sceneRegen.reasons.published}
          labels={{
            empty: t.videoDetail.storyboardEmpty,
            scene: t.videoDetail.storyboardScene,
            scenes: t.videoDetail.storyboardScenes,
            runtime: t.videoDetail.storyboardRuntime,
            approx: t.videoDetail.storyboardApprox,
            keywords: t.videoDetail.storyboardKeywords,
            claims: t.videoDetail.storyboardClaims,
            claimsNeedReview: t.videoDetail.storyboardClaimsNeedReview,
            claimsAdvisory: t.videoDetail.storyboardClaimsAdvisory,
            claimStatus: {
              likely_accurate: t.videoDetail.storyboardClaimAccurate,
              likely_inaccurate: t.videoDetail.storyboardClaimInaccurate,
              unverifiable: t.videoDetail.storyboardClaimUnverifiable,
              not_checked: t.videoDetail.storyboardClaimNotChecked,
            },
            retention: {
              title: t.videoDetail.storyboardRetention,
              note: t.videoDetail.storyboardRetentionNote,
              noCurve: t.videoDetail.storyboardRetentionNoCurve,
              noTiming: t.videoDetail.storyboardRetentionNoTiming,
              unknown: t.videoDetail.storyboardRetentionUnknown,
              points: t.videoDetail.storyboardRetentionPoints,
              perMin: t.videoDetail.storyboardRetentionPerMin,
              worst: t.videoDetail.storyboardRetentionWorst,
            },
          }}
        />
      </Panel>

      {repurposeRequests !== null && (
        <Panel title={t.repurpose.title} titleFocusId={REPURPOSE_HEADING}>
          {repurposeRequests === "failed" ? (
            <ErrorState compact message={t.repurpose.requestsReadFailed} retryFocusId={REPURPOSE_HEADING} reloadIfStalled />
          ) : (
            <RepurposePanel
              videoId={video.video_id}
              proposals={proposeClips((video as { manifest?: unknown }).manifest ?? null, retentionPoints)}
              retentionReadFailed={retentionReadFailed}
              queue={queueBackend}
              requests={repurposeRequests}
              hrefs={clipHrefs}
              labels={t.repurpose}
              extraOffNote={t.usage.refusal.extraOffShort}
            />
          )}
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title={t.auto.gateTitle}>
          {eventsFailed ? (
            <p className="p-4 text-sm text-[var(--color-muted)]">{t.videoDetail.pipelineReadFailed}</p>
          ) : (
            <QualityGate events={events} />
          )}
        </Panel>

        <Panel title={t.ops.lifecycleTitle}>
          <VideoLifecycle
            events={eventsFailed ? null : events}
            hasMetrics={metricsFailed ? null : snapshots.length > 0}
            hasLearning={learningFailed ? null : learningSignals.length > 0}
          />
        </Panel>
        <Panel title={t.intel.traceTitle} titleFocusId={TRACE_HEADING}>
          {learningFailed && (
            <ErrorState compact message={t.videoDetail.learningReadFailed} retryFocusId={TRACE_HEADING} />
          )}
          <IntelligenceTrace
            unavailable={{
              decision: eventsFailed,
              generation: eventsFailed,
              published: eventsFailed,
              metrics: metricsFailed,
              signals: learningFailed,
            }}
            steps={buildTrace(
              video.video_id,
              video.topic,
              events,
              snapshots.length,
              learningSignals,
              topicPerf.find((p) => p.topic === video.topic) ?? null,
            )}
          />
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title={t.videoDetail.pipeline} titleFocusId={PIPELINE_HEADING}>
          {eventsFailed ? (
            <ErrorState compact message={t.videoDetail.pipelineReadFailed} retryFocusId={PIPELINE_HEADING} />
          ) : events.length === 0 ? (
            <EmptyState>{t.videoDetail.noPipeline}</EmptyState>
          ) : (
            <ol className="divide-y divide-[var(--color-border)]">
              {events.map((e) => {
                const tone = statusTone(e.status);
                return (
                  <li key={e.event_key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="tnum w-16 shrink-0 text-xs text-[var(--color-muted)]">
                      {timeOfDay(e.ts)}
                    </span>
                    <span
                      className="glow-dot size-1.5 shrink-0 rounded-full"
                      style={{ color: TONE_COLOR[tone], background: TONE_COLOR[tone] }}
                    />
                    <span className="tnum shrink-0 text-xs text-[var(--color-primary)]">
                      {e.agent ?? t.common.system}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[var(--color-fg)]">
                      {e.event}
                    </span>
                    {e.status && (
                      <span
                        className="shrink-0 text-xs"
                        style={{ color: tone === "idle" ? "var(--color-muted)" : TONE_COLOR[tone] }}
                      >
                        {e.status}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>

        <Panel title={t.videoDetail.analytics} titleFocusId={ANALYTICS_HEADING}>
          {metricsFailed ? (
            <ErrorState compact message={t.videoDetail.analyticsReadFailed} retryFocusId={ANALYTICS_HEADING} />
          ) : latest === null ? (
            <EmptyState>{t.videoDetail.noAnalytics}</EmptyState>
          ) : (
            <div className="flex flex-col gap-4 p-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatCard label={t.videoDetail.views} value={num(latest.views)} tone="ok" />
                <StatCard label={t.videoDetail.likes} value={num(latest.likes)} />
                <StatCard label={t.videoDetail.comments} value={num(latest.comment_count)} />
                <StatCard
                  label={t.videoDetail.watchTime}
                  value={decimal(latest.watch_time_minutes)}
                />
                <StatCard
                  label={t.videoDetail.avgView}
                  value={decimal(latest.average_view_duration_seconds)}
                />
                <StatCard
                  label={t.videoDetail.snapshots}
                  value={num(snapshots.length)}
                  sub={fmt(t.videoDetail.latestT, { t: relativeTime(latest.snapshot_date, locale) })}
                />
              </div>

              {snapshots.length >= 2 && (
                <div className="flex flex-col gap-2">
                  <div className="text-xs text-[var(--color-muted)]">
                    {t.videoDetail.viewsOverTime}
                  </div>
                  <ViewsSparkline
                    label={t.videoDetail.viewsOverTime}
                    locale={locale}
                    points={snapshots.map((s) => ({
                      date: s.snapshot_date,
                      views: s.views,
                    }))}
                  />
                </div>
              )}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
