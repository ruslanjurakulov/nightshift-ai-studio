"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, CheckCircle2, Clapperboard, Flame, FolderOpen, ImageIcon, Loader2, Music2, Upload } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { coerceJobs, isActiveStatus } from "@/lib/creative/studio";
import { createHref } from "@/lib/customer/create";
import type { LibraryAsset } from "@/lib/media";
import { PROJECTS, TRENDS } from "@/lib/navigation";
import { StartBox, type StartChannel } from "@/components/prompt/StartBox";
import { UNKNOWN_START, type StartAvailable } from "@/lib/start-box";
import { Wordmark } from "@/components/site/Wordmark";
import "@/components/customer/customer.css";

export type HomeProject = { id: string; title: string; updatedAt: string | null };
/** Held videos and storyboards waiting for this person's decision; null = the read failed (never shown as 0). */
export type HomeWaiting = { videos: number | null; storyboards: number | null };
export type HomeProjectsReading = { state: "ok"; projects: HomeProject[] } | { state: "not_available" } | { state: "failed" };

/**
 * Personal Studio collects the workspace's recent projects and media, review queue and quick actions.
 * StartBox keeps the existing handoff to Create, the editor, channel video or Nightshift AI.
 */
export function HomeCreate({
  orgId,
  projects,
  media = null,
  waiting = { videos: 0, storyboards: 0 },
  agentOpen = false,
  available = UNKNOWN_START,
  channel = null,
}: {
  orgId: string | null;
  projects: HomeProjectsReading;
  media?: LibraryAsset[] | null;
  waiting?: HomeWaiting;
  /** Nightshift AI is open for this workspace, as the server's flag answered (lib/brain/flag.ts). */
  agentOpen?: boolean;
  /** Which kinds and the edit tab have something on sale (lib/start-box.ts startAvailability); unknown marks nothing. */
  available?: StartAvailable;
  /** The verified channel the start box's "Channel video" is for; null = none. */
  channel?: StartChannel | null;
}) {
  const { t } = useI18n();
  const h = t.customerApp.home;
  const path = useChannelPath();
  const working = useWorkingCount(orgId);
  const recent = projects.state === "ok" ? projects.projects.length : null;
  const pending = waiting.videos === null || waiting.storyboards === null ? null : waiting.videos + waiting.storyboards;
  const results = media?.filter((asset) => asset.source === "render" || asset.source === "generated");

  return (
    <div className="hc-screen" data-testid="home-create">
      <header className="hc-workspace-head">
        <h1>{h.studioTitle}</h1>
        <Link href={path(PROJECTS)} className="hc-projects-link">
          <FolderOpen aria-hidden size={16} /> {t.nav.projects} <ArrowUpRight aria-hidden size={14} />
        </Link>
      </header>
      <section aria-labelledby="hc-title" className="hc-hero">
        <div className="hc-hero-copy">
          <h2 id="hc-title" className="hc-title">{h.welcome}</h2>
          <p className="hc-lead">{h.lead}</p>
          <dl className="hc-stats">
            <HomeStat icon={<FolderOpen size={16} />} value={recent === null ? null : recent >= 100 ? "100+" : recent} label={h.recentProjects} />
            <HomeStat icon={<Clapperboard size={16} />} value={working} label={h.inProgress} />
            <HomeStat icon={<CheckCircle2 size={16} />} value={pending} label={h.readyToReview} />
          </dl>
        </div>
        <Wordmark mark className="hc-hero-mark" height={112} />
      </section>

      <section aria-labelledby="hc-quick" className="hc-section hc-quick">
        <h2 id="hc-quick" className="hc-h2">{h.quickCreate}</h2>
        <div className="hc-quick-grid">
          <a className="hc-quick-link" href="#hc-create"><Clapperboard aria-hidden size={18} /> {h.title}</a>
          {available.image !== false && <QuickLink href={path(createHref("image"))} icon={<ImageIcon size={18} />} title={h.makeImage} />}
          {available.video !== false && <QuickLink href={path(createHref("video"))} icon={<Clapperboard size={18} />} title={h.makeVideo} />}
          {available.audio !== false && <QuickLink href={path(createHref("audio"))} icon={<Music2 size={18} />} title={h.makeAudio} />}
          <QuickLink href={path(TRENDS)} icon={<Flame size={18} />} title={t.nav.trends} />
        </div>
      </section>

      <div className="hc-dashboard-grid">
        <section aria-labelledby="hc-continue" className="hc-section hc-panel hc-continue">
          <div className="hc-section-head">
            <h2 id="hc-continue" className="hc-h2">{h.recentProjects}</h2>
            <Link href={path(PROJECTS)} className="hc-panel-link">{t.nav.projects}<ArrowUpRight size={14} aria-hidden /></Link>
          </div>
          <ContinueRow projects={projects} working={working} />
        </section>

        <section aria-labelledby="hc-results" className="hc-section hc-panel">
          <div className="hc-section-head">
            <h2 id="hc-results" className="hc-h2">{h.recentResults}</h2>
            <Link href={path("/library")} className="hc-panel-link">{t.nav.library}<ArrowUpRight size={14} aria-hidden /></Link>
          </div>
          {results?.length ? <AssetStrip assets={results.slice(0, 4)} /> : <p className="hc-meta m-0">{media === null ? t.media.readFailed : h.noResults}</p>}
        </section>
      </div>

      <WaitingForYou waiting={waiting} />

      <section aria-labelledby="hc-media" className="hc-section hc-panel">
        <div className="hc-section-head">
          <h2 id="hc-media" className="hc-h2">{t.media.title}</h2>
          <Link href={path("/library")} className="hc-panel-link"><Upload aria-hidden size={16} /> {t.media.upload}</Link>
        </div>
        {media?.length ? <AssetStrip assets={media} /> : <p className="hc-meta m-0">{media === null ? t.media.readFailed : t.media.empty}</p>}
      </section>

      <section aria-labelledby="hc-create" className="hc-section hc-panel hc-composer">
        <h2 id="hc-create" tabIndex={-1} className="hc-h2">{h.title}</h2>
        <StartBox agentOpen={agentOpen} available={available} channel={channel} showTemplates={false} />
      </section>
    </div>
  );
}

function HomeStat({ icon, value, label }: { icon: React.ReactNode; value: number | string | null; label: string }) {
  const { t, locale } = useI18n();
  return (
    <div className="hc-stat">
      <dt>{label}</dt>
      <dd><span aria-hidden>{icon}</span>{value === null ? t.common.unknown : typeof value === "number" ? value.toLocaleString(locale) : value}</dd>
    </div>
  );
}

function QuickLink({ href, icon, title }: { href: string; icon: React.ReactNode; title: string }) {
  return <Link href={href} className="hc-quick-link"><span aria-hidden>{icon}</span>{title}</Link>;
}

function AssetStrip({ assets }: { assets: LibraryAsset[] }) {
  const { t } = useI18n();
  return (
    <ul className="hc-assets" role="list">
      {assets.map((asset) => {
        const Icon = asset.kind === "video" ? Clapperboard : asset.kind === "audio" ? Music2 : ImageIcon;
        const name = asset.name ?? t.media.kinds[asset.kind];
        const card = (
          <>
            <span className="hc-asset-art" aria-hidden>
              {asset.thumbUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={asset.thumbUrl} alt="" width={160} height={90} loading="lazy" decoding="async" />
              ) : <Icon size={23} />}
            </span>
            <span className="hc-asset-name" title={name}>{name}</span>
          </>
        );
        return <li key={asset.id}>{asset.viewUrl
          ? <a className="hc-asset" href={asset.viewUrl} target="_blank" rel="noopener noreferrer">{card}</a>
          : <div className="hc-asset">{card}</div>}
        </li>;
      })}
    </ul>
  );
}

/** Count only the jobs returned for this workspace, and never carry a count into another workspace while it loads. */
function useWorkingCount(orgId: string | null): number | null {
  const [reading, setReading] = useState<{ orgId: string; count: number } | null>(null);
  useEffect(() => {
    if (!orgId) return;
    const ctl = new AbortController();
    fetch(`/api/creative/jobs?org_id=${encodeURIComponent(orgId)}`, { signal: ctl.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return;
        const body = (await res.json()) as { jobs?: unknown };
        if (!ctl.signal.aborted && Array.isArray(body.jobs)) {
          setReading({ orgId, count: coerceJobs(body.jobs).filter((job) => isActiveStatus(job.status)).length });
        }
      })
      .catch(() => undefined);
    return () => ctl.abort();
  }, [orgId]);
  return reading?.orgId === orgId ? reading.count : null;
}

function ContinueRow({ projects, working }: { projects: HomeProjectsReading; working: number | null }) {
  const { t, fmt, locale } = useI18n();
  const h = t.customerApp.home;
  const path = useChannelPath();
  const when = (iso: string | null) => {
    const at = iso ? Date.parse(iso) : NaN;
    if (!Number.isFinite(at)) return h.updatedUnknown;
    return fmt(h.updated, { when: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at) });
  };
  const items: React.ReactNode[] = [];
  if (working && working > 0)
    items.push(
      <Link key="working" href={path("/create")} className="hc-card" data-testid="continue-working">
        <span className="inline-flex items-center gap-2 font-medium">
          <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
          {fmt(h.working, { n: working })}
        </span>
        <span className="hc-meta">{t.customerApp.create.title}</span>
      </Link>,
    );
  if (projects.state === "ok")
    for (const p of projects.projects.slice(0, 4))
      items.push(
        // A full load into the editor's project page: it must get its own Permissions-Policy (lib/editor-nav.ts).
        <a key={p.id} href={path(`/editor/${p.id}`)} className="hc-card">
          <span className="inline-flex min-w-0 items-center gap-2 font-medium"><FolderOpen className="shrink-0" aria-hidden size={16} /><span className="truncate">{p.title}</span></span>
          <span className="hc-meta">{when(p.updatedAt)}</span>
        </a>,
      );
  if (projects.state === "failed" && items.length === 0) return <p role="alert" className="hc-meta m-0">{h.continueFailed}</p>;
  // Not readable here (no organization, or the editor migration not applied): unknown, never "nothing to continue".
  if (projects.state === "not_available" && items.length === 0) return <p className="hc-meta m-0">{h.continueUnknown}</p>;
  if (items.length === 0)
    return (
      <p className="hc-meta m-0">
        {h.continueEmpty}{" "}
        <Link href={path(PROJECTS)} className="tap-link text-[var(--color-primary)]">
          {t.nav.projects}
        </Link>
      </p>
    );
  return <div className="hc-row">{items}</div>;
}

/** Held videos and storyboards, each linking to where it is reviewed. */
function WaitingForYou({ waiting }: { waiting: HomeWaiting }) {
  const { t, fmt } = useI18n();
  const h = t.customerApp.home;
  const path = useChannelPath();
  const unread = waiting.videos === null || waiting.storyboards === null;
  const items: React.ReactNode[] = [];
  if (waiting.videos && waiting.videos > 0)
    items.push(
      <Link key="v" href={path("/videos")} className="hc-card" data-testid="waiting-videos">
        <span className="font-medium">{fmt(h.waitingVideos, { n: waiting.videos })}</span>
        <span className="hc-meta">{h.waitingVideosBody}</span>
      </Link>,
    );
  if (waiting.storyboards && waiting.storyboards > 0)
    items.push(
      <Link key="s" href={path("/videos")} className="hc-card" data-testid="waiting-storyboards">
        <span className="font-medium">{fmt(h.waitingBoards, { n: waiting.storyboards })}</span>
        <span className="hc-meta">{h.waitingBoardsBody}</span>
      </Link>,
    );
  if (items.length === 0 && !unread) return null;
  return (
    <section aria-labelledby="hc-waiting" className="hc-section hc-panel" data-testid="home-waiting">
      <h2 id="hc-waiting" className="hc-h2">{h.waitingTitle}</h2>
      {items.length > 0 && <div className="hc-row">{items}</div>}
      {unread && (
        <p role="status" className="hc-meta m-0">
          {h.waitingUnknown}
        </p>
      )}
    </section>
  );
}
