import { createClient } from "@/lib/supabase/server";
import { ErrorState } from "@/components/ReadError";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { StatCard, Panel, EmptyState } from "@/components/ui";
import { VideoTable } from "@/components/videos/VideoTable";
import { isToday, num, relativeTime } from "@/lib/format";
import { getDictionary } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { getChannelScope } from "@/lib/channels-server";
import { scopeQuery } from "@/lib/channels";
import { getChannelPath } from "@/lib/channels-path-server";
import { heldCause, heldOnly, heldState, heldStateLabel, uploadedOnly } from "@/lib/heldVideos";
import { listWaitingStoryboards } from "@/lib/server/storyboards";
import { minutesLabel, type StoryboardView } from "@/lib/storyboardReview";
import { fmt } from "@/lib/i18n";
import Link from "next/link";
import type { MetricsSnapshotRow, VideoRow } from "@/lib/types";

export interface VideoWithMetrics extends VideoRow {
  metrics: MetricsSnapshotRow | null;
}

const HELD_HEADING = "held-videos-heading";
const LIBRARY_HEADING = "video-library-heading";

/**
 * Nightshift Studio's Videos shelf (/{channel}/studio?shelf=videos): what /videos listed, unchanged —
 * the KPIs, the storyboards that wait for a person, the held runs and the uploaded library. /videos
 * itself now redirects here (lib/studioRoutes.ts). `header` is off on Studio home, whose own header
 * names the page.
 */
export async function VideosShelf({ header = false }: { header?: boolean } = {}) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t, locale } = await getDictionary();
  // Scope channel-owned queries to the selected channel (view control;
  // RLS still decides what may be read at all).
  const scope = await getChannelScope();
  const path = await getChannelPath();

  const supabase = await createClient();
  let videos: VideoRow[] = [];
  let held: VideoRow[] | null = null;
  let snapshots: MetricsSnapshotRow[] = [];
  // Runs stopped at "Storyboard ready" (0057). Null = the read failed.
  let storyboards: StoryboardView[] | null = [];
  let metricsFailed = false;
  // The KPIs: a count is a number only when the read behind it worked.
  let videosFailed = !supabase;

  if (supabase) {
    // The library is what reached YouTube; a held run (lib/heldVideos) has no
    // publish time, would sort FIRST in this descending order, and has no
    // metrics — it is listed on its own, below, never as a published video.
    const [vid, heldFirst, waiting] = await Promise.all([
      uploadedOnly(scopeQuery(supabase.from("videos").select("*"), scope))
        .order("published_at", { ascending: false })
        .limit(100),
      heldOnly(scopeQuery(supabase.from("videos").select("*"), scope))
        .order("held_at", { ascending: false, nullsFirst: false })
        .limit(50),
      listWaitingStoryboards(supabase, scope),
    ]);
    storyboards = waiting;
    videosFailed = Boolean(vid.error);
    videos = videosFailed ? [] : ((vid.data as VideoRow[]) ?? []);
    // Without migration 0016 there is no held_at to order by; read the held
    // rows unordered rather than not at all.
    const heldRes = heldFirst.error
      ? await heldOnly(scopeQuery(supabase.from("videos").select("*"), scope)).limit(50)
      : heldFirst;
    held = heldRes.error ? null : ((heldRes.data as VideoRow[]) ?? []);

    const ids = videos.map((v) => v.video_id);
    if (ids.length > 0) {
      const snap = await supabase
        .from("metrics_snapshots")
        .select("*")
        .in("video_id", ids)
        .order("snapshot_date", { ascending: false });
      metricsFailed = Boolean(snap.error);
      snapshots = metricsFailed ? [] : ((snap.data as MetricsSnapshotRow[]) ?? []);
    }
  }

  // Latest snapshot per video_id: snapshots are ordered snapshot_date desc, so
  // the first one seen for each video_id is the most recent.
  const latestByVideo = new Map<string, MetricsSnapshotRow>();
  for (const s of snapshots) {
    if (!latestByVideo.has(s.video_id)) latestByVideo.set(s.video_id, s);
  }

  const rows: VideoWithMetrics[] = videos.map((v) => ({
    ...v,
    metrics: latestByVideo.get(v.video_id) ?? null,
  }));

  const totalViews = rows.reduce((sum, r) => sum + (r.metrics?.views ?? 0), 0);
  const hasAnyViews = rows.some((r) => r.metrics?.views != null);
  const viewsUnknown = videosFailed || metricsFailed;
  const publishedToday = rows.filter((r) => isToday(r.published_at)).length;

  return (
    <div className="rhythm" data-studio-shelf="videos">
      {header && <PageHeader icon="videos" title={t.videos.title} subtitle={t.videos.subtitle} />}

      <div className="grid min-w-0 grid-cols-1 gap-3 [overflow-wrap:anywhere] sm:grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))]">
        <StatCard
          label={t.videos.videosShown}
          value={videosFailed ? t.common.unknown : num(rows.length)}
          tone={videosFailed ? "idle" : undefined}
          sub={videosFailed ? t.common.couldNotRead : t.videos.latest100}
        />
        <StatCard
          label={t.videos.totalViews}
          value={viewsUnknown ? t.common.unknown : hasAnyViews ? num(totalViews) : t.common.na}
          // No video has a view count yet: neutral, not the colour of a good measurement.
          tone={viewsUnknown ? "idle" : hasAnyViews ? "ok" : undefined}
          sub={viewsUnknown ? t.common.couldNotRead : t.videos.acrossShown}
        />
        <StatCard
          label={t.videos.publishedToday}
          value={videosFailed ? t.common.unknown : num(publishedToday)}
          tone={videosFailed ? "idle" : "ok"}
          sub={videosFailed ? t.common.couldNotRead : t.videos.videosLive}
        />
      </div>

      {storyboards === null ? (
        <ErrorState message={t.storyboardReview.waitingReadErr} />
      ) : (
        storyboards.length > 0 && (
          <Panel
            title={t.storyboardReview.waitingTitle}
            right={<span className="t-label">{num(storyboards.length)}</span>}
          >
            <p className="px-4 pt-3 text-xs leading-relaxed text-[var(--color-muted)]">
              {t.storyboardReview.waitingNote}
            </p>
            <ul className="m-0 flex list-none flex-col p-0" data-testid="waiting-storyboards">
              {storyboards.map((sb, i) => (
                <li
                  key={sb.id}
                  className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-border)]/50 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-[var(--color-fg)]">{sb.title ?? sb.topic}</div>
                    <div className="mt-0.5 text-xs text-[var(--color-muted)]">
                      {fmt(t.storyboardReview.total, { n: sb.scenes.length, m: minutesLabel(sb.durationS) })}
                      {sb.createdAt ? ` · ${relativeTime(sb.createdAt, locale)}` : ""}
                    </div>
                  </div>
                  <Link href={path(`/videos/storyboard/${sb.id}`)} className={`${i === 0 ? "btn-primary" : "btn-quiet"} shrink-0`}>
                    {t.storyboardReview.review}
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        )
      )}

      <Panel
        title={t.held.title}
        titleFocusId={HELD_HEADING}
        right={held !== null && <span className="t-label">{num(held.length)}</span>}
      >
        {held === null ? (
          <ErrorState compact message={t.held.readFailed} retryFocusId={HELD_HEADING} />
        ) : held.length === 0 ? (
          <p className="px-4 py-3 text-sm text-[var(--color-muted)]">{t.held.empty}</p>
        ) : (
          <>
            <p className="px-4 pt-3 text-xs leading-relaxed text-[var(--color-muted)]">{t.held.note}</p>
            <div
              className="overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-primary)]"
              role="region"
              aria-labelledby={HELD_HEADING}
              tabIndex={0}
            >
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--color-border)] text-left text-xs text-[var(--color-muted)]">
                    <th className="px-4 py-2 font-semibold">{t.videos.thTitle}</th>
                    <th className="px-4 py-2 font-semibold">{t.videos.thTopic}</th>
                    <th className="px-4 py-2 font-semibold">{t.held.thState}</th>
                    <th className="px-4 py-2 font-semibold">{t.held.thHeld}</th>
                  </tr>
                </thead>
                <tbody>
                  {held.map((v) => (
                    <tr key={v.video_id} className="border-b border-[var(--color-border)]/50">
                      <td className="px-4 py-2 text-[var(--color-fg)]">
                        <Link href={path(`/videos/${v.video_id}`)} className="hover:text-[var(--color-primary)]">
                          {v.title ?? v.topic ?? v.video_id}
                        </Link>
                        <span
                          className="ml-2 rounded border px-1.5 py-0.5 align-middle text-xs font-semibold"
                          style={{ borderColor: "var(--color-warn)", color: "var(--color-warn)" }}
                        >
                          {t.held.badge}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-[var(--color-muted)]">{v.topic ?? t.common.na}</td>
                      <td className="px-4 py-2 text-[var(--color-fg)]">{heldStateLabel(heldState(v), t.held, heldCause(v))}</td>
                      <td className="px-4 py-2 tnum text-xs text-[var(--color-muted)]">
                        {v.held_at ? relativeTime(v.held_at, locale) : t.common.na}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>

      <Panel title={t.videos.library} titleFocusId={LIBRARY_HEADING}>
        {metricsFailed && (
          <ErrorState compact message={t.videos.metricsReadErr} retryFocusId={LIBRARY_HEADING} />
        )}
        {videosFailed ? (
          <ErrorState message={t.videos.readErr} retryFocusId={LIBRARY_HEADING} />
        ) : rows.length === 0 ? (
          <EmptyState>{t.videos.empty}</EmptyState>
        ) : (
          <VideoTable rows={rows} />
        )}
      </Panel>
    </div>
  );
}
