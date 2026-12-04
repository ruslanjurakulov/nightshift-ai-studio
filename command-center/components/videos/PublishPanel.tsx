"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { CheckCircle2, ExternalLink } from "lucide-react";
import { ErrorState } from "@/components/ReadError";
import { createClient } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { StatusPill } from "@/components/ui";
import { PlatformLogo, type LogoPlatform } from "@/components/social/PlatformLogo";
import { DownloadMenu, type DownloadMenuProps } from "@/components/videos/DownloadMenu";
import { atLeast, type Role } from "@/lib/auth/roles-shared";
import { accountLabel, isPublishable, type SocialAccount } from "@/lib/social-accounts";
import {
  PUBLISH_REQUEST_COLUMNS,
  coercePublishRequests,
  isLive,
  knownReason,
  latestByTarget,
  publishBlocker,
  targetKey,
  youtubeWatchUrl,
  type PublishRequestRow,
  type PublishStatus,
  type YoutubeTarget,
} from "@/lib/publish";

const TONE: Record<PublishStatus, "ok" | "run" | "fail" | "warn" | "idle"> = {
  queued: "idle",
  uploading: "run",
  processing: "run",
  published: "ok",
  failed: "fail",
  refused: "warn",
};

const PLATFORM_NAMES: Record<LogoPlatform, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
};

export interface PublishPanelProps {
  video: {
    video_id: string;
    channel_id: string;
    title: string | null;
    privacy: string | null;
    published_at: string | null;
    publish_state?: string | null;
    review_state: string;
    preview_path: string | null;
  };
  /** The channel the video was made on, for the YouTube row. */
  channelName: string;
  accounts: SocialAccount[];
  /** The organization's YouTube channels (the video's own included). */
  youtube: YoutubeTarget[];
  requests: PublishRequestRow[];
  /** Whether the publish targets can be selected with a readable request history. */
  available: boolean;
  socialReadFailed?: boolean;
  requestsReadFailed?: boolean;
  role: Role;
  /** Paid 720p / 1080p downloads (migration 0030). */
  downloads: Omit<DownloadMenuProps, "video" | "role">;
}

/**
 * A finished video's "Download" and "Publish to platforms".
 *
 * Download (components/videos/DownloadMenu.tsx): 480p is the stored review
 * copy via a short-lived signed URL; 720p / 1080p are bought with credits
 * (migration 0030) and served from the Nightshift server.
 *
 * Send writes publish_requests rows through /api/publish-requests and stops.
 * The queue worker uploads, after checking the publish gate and approvals
 * again; this panel only shows each request's status as the worker records it.
 *
 * YouTube: the video's own channel already has it (the pipeline uploaded it
 * there) and is never tickable. Another of the organization's channels gets a
 * NEW private upload of the master — never public from here.
 */
export function PublishPanel({
  video, channelName, accounts, youtube, requests, available, socialReadFailed, requestsReadFailed, role, downloads,
}: PublishPanelProps) {
  const { t } = useI18n();
  const tp = t.publish;
  const path = useChannelPath();
  const [rows, setRows] = useState<PublishRequestRow[]>(requests);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [statusReadFailed, setStatusReadFailed] = useState(false);
  const refreshRequest = useRef<AbortController | null>(null);

  const latest = useMemo(() => latestByTarget(rows), [rows]);
  const blocker = publishBlocker(video);
  const editor = atLeast(role, "editor");
  const anyLive = [...latest.values()].some((r) => isLive(r.status));

  const applyRows = useCallback((next: PublishRequestRow[]) => {
    setRows(next);
    setStatusReadFailed(false);
    const current = latestByTarget(next);
    setPicked((selection) => {
      const remaining = new Set([...selection].filter((id) => {
        const row = current.get(id);
        return !row || !isLive(row.status);
      }));
      return remaining.size === selection.size ? selection : remaining;
    });
  }, []);

  const refresh = useCallback(async (afterSend = false) => {
    if (refreshRequest.current && !afterSend) return;
    refreshRequest.current?.abort();
    const controller = new AbortController();
    refreshRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const supabase = createClient();
      if (!supabase) throw new Error("Publishing status client is unavailable");
      const { data, error, status } = await supabase
        .from("publish_requests")
        .select(PUBLISH_REQUEST_COLUMNS)
        .eq("video_id", video.video_id)
        .order("created_at", { ascending: false })
        .limit(50)
        .abortSignal(controller.signal);
      if (refreshRequest.current !== controller) return;
      if (error || controller.signal.aborted) {
        if (status === 401 || status === 403 || error?.code === "42501") setRows([]);
        setStatusReadFailed(true);
        return;
      }
      applyRows(coercePublishRequests(data));
    } catch {
      if (refreshRequest.current === controller) setStatusReadFailed(true);
    } finally {
      window.clearTimeout(timeout);
      if (refreshRequest.current === controller) refreshRequest.current = null;
    }
  }, [applyRows, video.video_id]);

  useEffect(() => {
    applyRows(requests);
    return () => {
      const controller = refreshRequest.current;
      refreshRequest.current = null;
      controller?.abort();
    };
  }, [applyRows, requests]);

  useEffect(() => {
    if (!anyLive || statusReadFailed || !available) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [anyLive, available, statusReadFailed, refresh]);

  async function send() {
    if (picked.size === 0 || !editor || blocker || !available || sending || statusReadFailed) return;
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch("/api/publish-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          video_id: video.video_id,
          account_ids: [...picked].filter((k) => !k.startsWith("youtube:")),
          channel_ids: [...picked].filter((k) => k.startsWith("youtube:")).map((k) => k.slice("youtube:".length)),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { errors?: { error: string }[]; error?: string };
      if (!res.ok && !body.errors?.length) setSendError(body.error ?? `HTTP ${res.status}`);
      else if (body.errors?.length) setSendError(body.errors.map((e) => e.error).join(", "));
      setPicked(new Set());
      await refresh(true);
    } catch {
      setSendError("network");
    } finally {
      setSending(false);
    }
  }

  function toggle(id: string) {
    if (statusReadFailed) return;
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function statusLine(r: PublishRequestRow) {
    const reason = knownReason(r.reason);
    return (
      <div className="mt-1 flex flex-col gap-0.5 text-xs text-[var(--color-muted)]">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={TONE[r.status]} label={tp.status[r.status]} live={isLive(r.status) && !statusReadFailed} />
          {r.status === "published" && r.privacy === "SELF_ONLY" && <span>{tp.privateOnTiktok}</span>}
          {r.status === "published" && r.platform === "youtube" && <span>{tp.privateOnYoutube}</span>}
          {r.result_url && (
            <a
              href={r.result_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[var(--color-primary)] underline"
            >
              {tp.openPost} <ExternalLink size={11} aria-hidden />
            </a>
          )}
        </div>
        {r.status === "published" && reason === "published_partially" && (
          <span className="text-[var(--color-warn)]">
            {tp.reasons.published_partially}
            {r.error ? ` — ${r.error}` : ""}
          </span>
        )}
        {(r.status === "failed" || r.status === "refused") && (
          <span>
            {reason ? tp.reasons[reason] : tp.reasons.worker_error}
            {r.error ? ` — ${r.error}` : ""}
          </span>
        )}
      </div>
    );
  }

  const held = blocker === "not_uploaded";
  const ownChannel = youtube.find((c) => c.channel_id === video.channel_id);
  const otherChannels = youtube.filter((c) => c.channel_id !== video.channel_id);
  const watchUrl = held ? null : youtubeWatchUrl(video.video_id);

  return (
    <section className="section-card flex flex-col gap-4" aria-labelledby="publish-title">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="publish-title" tabIndex={-1} className="t-panel">
          {tp.title}
        </h2>
        <DownloadMenu key={video.video_id} video={video} role={role} {...downloads} />
      </header>

      <div>
        <h3 className="text-xs font-semibold">{tp.publishTitle}</h3>
        {blocker && (
          <p className="mt-1 text-xs text-[var(--color-warn)]" role="status">
            {tp.blocker[blocker]}
          </p>
        )}
      </div>

      {statusReadFailed && (
        <ErrorState compact message={tp.statusReadFailed} onRetry={() => refresh()} retryFocusId="publish-title" />
      )}

      <ul className="flex flex-col gap-3">
        {/* YouTube: the video's own channel. Nothing is sent there from here —
            the video is already on it, with the privacy its rules gave it. */}
        <li className="flex items-start gap-3 px-2">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center">
            <PlatformLogo platform="youtube" size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-sm">
              <ChannelAvatar url={ownChannel?.avatarUrl ?? null} />
              <span className="[overflow-wrap:anywhere]">{ownChannel?.name ?? channelName}</span>
              {!held && <CheckCircle2 size={14} className="shrink-0 text-[var(--color-ok)]" aria-hidden />}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]">
              {held ? (
                tp.youtubeHeld
              ) : (
                <>
                  <span>{fmt(tp.youtubeHere, { privacy: video.privacy ?? "private" })}</span>
                  {watchUrl && (
                    <a
                      href={watchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--color-primary)] underline"
                    >
                      {tp.openOnYoutube} <ExternalLink size={11} aria-hidden />
                    </a>
                  )}
                </>
              )}
            </div>
          </div>
        </li>

        {/* The organization's OTHER YouTube channels: a new private upload. */}
        {available &&
          otherChannels.map((c) => {
            const key = targetKey({ account_id: null, target_channel_id: c.channel_id });
            const last = latest.get(key);
            const live = last ? isLive(last.status) : false;
            const disabled = !editor || Boolean(blocker) || !c.connected || !c.active || live || sending;
            return (
              <PublishTarget
                key={key}
                platform="youtube"
                name={c.name}
                avatarUrl={c.avatarUrl}
                connected={c.connected}
                checked={picked.has(key)}
                disabled={disabled}
                paused={statusReadFailed}
                onChange={() => toggle(key)}
              >
                {!c.connected ? (
                  <div className="text-xs text-[var(--color-warn)]">{tp.youtubeReconnect}</div>
                ) : !c.active ? (
                  <div className="text-xs text-[var(--color-warn)]">{tp.channelPaused}</div>
                ) : (
                  !last && (
                    <div className="text-xs text-[var(--color-muted)]">
                      {statusReadFailed ? tp.targetStatusUnknown : tp.youtubePrivate}
                    </div>
                  )
                )}
                {last && statusLine(last)}
              </PublishTarget>
            );
          })}

        {requestsReadFailed ? (
          <li><ErrorState compact message={tp.requestsReadFailed} retryFocusId="main" /></li>
        ) : !available ? (
          <li className="text-xs text-[var(--color-muted)]">{tp.notAvailable}</li>
        ) : socialReadFailed ? (
          <li><ErrorState compact message={tp.socialReadFailed} retryFocusId="main" /></li>
        ) : accounts.length === 0 ? (
          <li className="text-xs text-[var(--color-muted)]">
            {tp.noAccounts}{" "}
            <Link href={path("/channels")} className="text-[var(--color-primary)] underline">
              {tp.connectAccounts}
            </Link>
          </li>
        ) : (
          accounts.map((a) => {
            const last = latest.get(a.id);
            const live = last ? isLive(last.status) : false;
            // An old Instagram Login row reads "connected" in the table but can never post (0204): not offered.
            const usable = isPublishable(a);
            const disabled = !editor || Boolean(blocker) || !usable || live || sending;
            return (
              <PublishTarget
                key={a.id}
                platform={a.platform}
                name={accountLabel(a)}
                avatarUrl={a.avatar_url}
                connected={usable}
                checked={picked.has(a.id)}
                disabled={disabled}
                paused={statusReadFailed}
                onChange={() => toggle(a.id)}
              >
                {!usable && (
                  <div className="text-xs text-[var(--color-warn)]">{tp.reconnect}</div>
                )}
                {/* No row while the status read failed is "unknown", never "not sent yet". */}
                {!last && statusReadFailed ? (
                  <div className="text-xs text-[var(--color-muted)]">{tp.targetStatusUnknown}</div>
                ) : a.platform === "tiktok" && !last && (
                  <div className="text-xs text-[var(--color-muted)]">{tp.tiktokPrivate}</div>
                )}
                {last && statusLine(last)}
              </PublishTarget>
            );
          })
        )}
      </ul>

      {available && (accounts.length > 0 || otherChannels.length > 0) && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={send}
            disabled={!editor || Boolean(blocker) || picked.size === 0 || sending}
            aria-disabled={statusReadFailed ? true : undefined}
            className="btn-sky pill px-5 py-2 text-sm disabled:opacity-50 aria-disabled:opacity-50"
          >
            {sending ? tp.sending : picked.size ? fmt(tp.sendN, { n: picked.size }) : tp.send}
          </button>
          {!editor && <span className="text-xs text-[var(--color-muted)]">{tp.editorOnly}</span>}
          <span className="text-xs text-[var(--color-muted)]">{tp.sendNote}</span>
        </div>
      )}
      {sendError && <p className="tnum text-xs text-[var(--color-fail)]">{fmt(tp.sendFailed, { error: sendError })}</p>}
    </section>
  );
}

function PublishTarget({
  platform, name, avatarUrl, connected, checked, disabled, paused, onChange, children,
}: {
  platform: LogoPlatform;
  name: string;
  avatarUrl: string | null;
  connected: boolean;
  checked: boolean;
  disabled: boolean;
  paused: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <li>
      <label
        className={`tap-row flex min-h-8 items-center gap-[12px]! rounded-md px-[8px] py-1
          has-[:checked]:bg-[var(--color-hover)] has-[:focus-visible]:outline-2
          has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ns-focus)]
          ${disabled || paused ? "" : "cursor-pointer hover:bg-[var(--color-hover)]"}`}
      >
        <input
          type="checkbox"
          className="size-[18px] shrink-0 aria-disabled:opacity-55"
          checked={checked}
          disabled={disabled}
          aria-disabled={!disabled && paused ? true : undefined}
          aria-describedby={descriptionId}
          onChange={onChange}
        />
        <span className="grid size-[20px] shrink-0 place-items-center">
          <PlatformLogo platform={platform} size={20} />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          <ChannelAvatar url={avatarUrl} />
          <span className="[overflow-wrap:anywhere]">{name}</span>
          {connected && <CheckCircle2 size={14} className="shrink-0 text-[var(--color-ok)]" aria-hidden />}
        </span>
      </label>
      <div id={descriptionId} className="pe-[8px] ps-[70px] [overflow-wrap:anywhere]">
        <span className="sr-only">{PLATFORM_NAMES[platform]}</span>
        {children}
      </div>
    </li>
  );
}

/** A small round avatar; only an https URL from the platform is rendered. */
function ChannelAvatar({ url }: { url: string | null }) {
  if (!url || !url.startsWith("https://")) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      width={18}
      height={18}
      referrerPolicy="no-referrer"
      className="h-[18px] w-[18px] rounded-full object-cover"
    />
  );
}
