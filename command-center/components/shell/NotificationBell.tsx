"use client";

import Link from "next/link";
import { PageLink } from "@/components/navigation/PageLink";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { useOverlay } from "@/components/a11y/useOverlay";
import { Presence, PresenceItem } from "@/components/motion/Presence";
import { formatCredits } from "@/lib/credits";
import {
  INBOX_LIMIT,
  ageParts,
  badgeText,
  channelIdentity,
  describeNotification,
  parseInbox,
  type InboxRow,
  type NotificationView,
} from "@/lib/notifications";
import { channelPath, channelSlug } from "@/lib/channels";
import { LOCALE_SYNC_KEY, localeSyncNeeded } from "@/lib/email-prefs";
import type { ChannelRow } from "@/lib/types";

/** The table is not there (PostgREST schema-cache miss, or Postgres's own). */
function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

/** Re-read while the page is open, in case a live update is missed. */
const POLL_MS = 60_000;

type Load = "loading" | "ready" | "stale" | "error" | "absent";

function temporaryReadFailure(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

function keepLastRead(previous: Load): Load {
  return previous === "ready" || previous === "stale" ? "stale" : "error";
}

/**
 * The customer's bell: the person's own notifications for the current
 * organization (migration 0064), with the unread count on the bell.
 *
 * Everything shown is read through the member's own session and the table's
 * row-level security — only the person's own rows come back, and a person who
 * has left the organization gets none — so there is nothing to filter here
 * beyond the organization the bell is for. The only writes are the two
 * mark-read functions. Nothing on this surface spends, renders or publishes:
 * each notification is a link to the screen where the person decides.
 *
 * It stays quiet and honest when there is nothing to show: no Supabase or no
 * organization renders nothing, a failed read says so and offers a retry
 * rather than showing an empty inbox as if it were fine.
 */
export function NotificationBell({ orgId, channels = [] }: { orgId: string | null; channels?: ChannelRow[] }) {
  return orgId ? <WorkspaceNotificationBell key={orgId} orgId={orgId} channels={channels} /> : null;
}

function WorkspaceNotificationBell({ orgId, channels }: { orgId: string; channels: ChannelRow[] }) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<InboxRow[]>([]);
  // Null is "not known": before the first read, after a failed one, or when the count came back without a number.
  const [unread, setUnread] = useState<number | null>(null);
  const [load, setLoad] = useState<Load>("loading");
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [markError, setMarkError] = useState(false);
  const mounted = useRef(false);
  const activeRead = useRef<symbol | null>(null);
  const markingAll = useRef(false);
  const retryInFlight = useRef(false);
  const marking = useRef(new Set<string>());
  const refreshQueued = useRef(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();
  // One client for the life of the bell; null when Supabase is not configured.
  const supabase = useMemo(() => createClient(), []);

  const refresh = useCallback(async (afterBulk = false) => {
    if (!supabase || !mounted.current) return;
    if (marking.current.size || (markingAll.current && !afterBulk)) {
      refreshQueued.current = true;
      return;
    }
    refreshQueued.current = false;
    const read = Symbol();
    activeRead.current = read;
    try {
      const [list, count] = await Promise.all([
        supabase
          .from("notifications")
          .select("id, org_id, kind, ref, data, created_at, read_at")
          .eq("org_id", orgId)
          .order("created_at", { ascending: false })
          .limit(INBOX_LIMIT),
        supabase.from("notifications").select("id", { count: "exact", head: true }).eq("org_id", orgId).is("read_at", null),
      ]);
      if (activeRead.current !== read) return;
      if (list.error || count.error) {
        const absent = isMissingTable(list.error) || isMissingTable(count.error);
        if (!absent && (!list.error || temporaryReadFailure(list.status)) && (!count.error || temporaryReadFailure(count.status))) {
          setLoad(keepLastRead);
        } else {
          // An access or schema change should not leave the previous inbox visible.
          setRows([]);
          setUnread(null);
          setLoad(absent ? "absent" : "error");
        }
        return;
      }
      setRows(parseInbox(list.data));
      setUnread(typeof count.count === "number" ? count.count : null);
      setLoad("ready");
    } catch {
      if (activeRead.current === read) setLoad(keepLastRead);
    } finally {
      if (activeRead.current === read) activeRead.current = null;
    }
  }, [supabase, orgId]);

  useEffect(() => {
    if (!supabase) return;
    mounted.current = true;
    void refresh();
    // A new row for this person arrives live (Realtime delivers only what the
    // person's own select policy allows); the poll and the focus read cover a
    // missed message.
    const channel = supabase
      .channel(`notifications:${orgId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `org_id=eq.${orgId}` }, () => {
        void refresh();
      })
      .subscribe();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      mounted.current = false;
      activeRead.current = null;
      supabase.removeChannel(channel);
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [supabase, orgId, refresh]);

  // The language the person last used, told to the database once per language (migration 0103): the account
  // stores none, and the e-mails are written in it. A failure (0103 not applied) is silent and tried again
  // next visit; nothing is shown and nothing here can fail the bell.
  useEffect(() => {
    if (!supabase || !orgId) return;
    let last: string | null = null;
    try {
      last = window.localStorage.getItem(LOCALE_SYNC_KEY);
    } catch {
      /* storage blocked: sync on every visit instead */
    }
    if (!localeSyncNeeded(last, locale)) return;
    void supabase.rpc("email_prefs_set", { p_ready: null, p_weekly: null, p_locale: locale }).then(({ error }) => {
      if (error) return;
      try {
        window.localStorage.setItem(LOCALE_SYNC_KEY, locale);
      } catch {
        /* nothing to remember it in */
      }
    });
  }, [supabase, orgId, locale]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const close = useCallback(() => setOpen(false), []);
  // Escape closes, focus moves into the panel and comes back to the bell.
  useOverlay(open, { onClose: close, container: panelRef, opener: buttonRef });

  // A read started before a write could return the original unread count.
  // Queue one fresh read when the writes have settled.
  function deferActiveRead() {
    if (!activeRead.current) return;
    activeRead.current = null;
    refreshQueued.current = true;
  }

  async function markRead(id: string) {
    if (!supabase || markingAll.current || marking.current.has(id) || !rows.some((row) => row.id === id && row.read_at === null)) return;
    deferActiveRead();
    marking.current.add(id);
    setPendingCount(marking.current.size);
    setMarkError(false);
    const reducedCount = unread !== null && unread > 0;
    const readAt = new Date().toISOString();
    setRows((prev) => prev.map((row) => row.id === id ? { ...row, read_at: readAt } : row));
    if (reducedCount) setUnread((n) => (n === null ? null : Math.max(0, n - 1)));
    try {
      const { data, error } = await supabase.rpc("mark_notification_read", { p_id: id });
      if (error) throw error;
      if (data === false) refreshQueued.current = true;
    } catch {
      if (mounted.current) {
        setRows((prev) => prev.map((row) => row.id === id ? { ...row, read_at: null } : row));
        if (reducedCount) setUnread((n) => (n === null ? null : n + 1));
        setMarkError(true);
      }
    } finally {
      marking.current.delete(id);
      if (mounted.current) {
        setPendingCount(marking.current.size);
        if (refreshQueued.current && !marking.current.size) void refresh();
      }
    }
  }

  const markAllBlocked = busy || pendingCount > 0 || unread === 0 || load !== "ready";

  async function markAll() {
    if (!supabase || markAllBlocked || markingAll.current || marking.current.size) return;
    deferActiveRead();
    markingAll.current = true;
    setBusy(true);
    setMarkError(false);
    try {
      const { error } = await supabase.rpc("mark_all_notifications_read", { p_org: orgId });
      if (error) throw error;
      refreshQueued.current = true;
    } catch {
      if (mounted.current) setMarkError(true);
    } finally {
      if (mounted.current && refreshQueued.current) await refresh(true);
      markingAll.current = false;
      if (mounted.current) {
        setBusy(false);
        if (refreshQueued.current) void refresh();
      }
    }
  }

  async function retryLoad() {
    if (retryInFlight.current) return;
    retryInFlight.current = true;
    setRetrying(true);
    try {
      await refresh();
    } finally {
      retryInFlight.current = false;
      if (mounted.current) setRetrying(false);
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      void refresh();
    }
  }

  // Nowhere to read from, or nobody to read for: no bell, not an empty one.
  if (!supabase || load === "absent") return null;

  // A failed or stale read, or a count without a number, is shown as unknown, never as an empty bell.
  const countUnknown = load === "error" || load === "stale" || (load === "ready" && unread === null);
  const badge = countUnknown ? "!" : unread === null ? null : badgeText(unread);
  const label = countUnknown
    ? t.notifications.bellUnreadUnknown
    : unread !== null && unread > 0
      ? fmt(t.notifications.bellUnread, { n: unread })
      : t.notifications.bell;
  const views = rows.map(describeNotification);
  const showRows = load !== "error" && views.length > 0;
  const showRetry = load === "error" || load === "stale";

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="btn-sky is-quiet pill relative grid size-10 place-items-center"
      >
        <Bell aria-hidden className="size-4" />
        {badge && (
          <span
            aria-hidden
            className="absolute -right-1 -top-1 grid min-w-[16px] place-items-center rounded-full px-1 text-xs font-bold text-[var(--color-on-accent)]"
            style={{ background: "var(--color-primary)" }}
          >
            {badge}
          </span>
        )}
      </button>

      <Presence>
      {open && (
        // Below sm the bar's own width is the only room there is, so the panel
        // is pinned to the screen's edges instead of anchored to the bell.
        <PresenceItem
          kind="popover"
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-topbar-popup="notifications"
          tabIndex={-1}
          className="fixed inset-x-3 top-[var(--ns-shell-h,4rem)] z-50 mt-3 overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] shadow-[var(--shadow-elevated)] outline-none sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:w-96"
        >
          <div className="notification-popup-header flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
            <span id={titleId} className="text-xs font-bold text-[var(--color-fg)]">
              {t.notifications.title}
            </span>
            <span className="notification-popup-actions flex items-center gap-1">
              <button
                type="button"
                onClick={markAll}
                aria-disabled={markAllBlocked}
                aria-busy={busy}
                className="btn-sky is-quiet pill min-h-11 px-3 py-1 text-xs font-light aria-disabled:opacity-50"
              >
                {t.notifications.markAll}
              </button>
              <button type="button" onClick={close} aria-label={t.notifications.close} className="sheet-close text-[15px]">
                ✕
              </button>
            </span>
          </div>

          {markError && (
            <p role="alert" className="border-b border-[var(--color-border)] px-3 py-2 text-xs text-[var(--color-fail)]">
              {t.notifications.markError}
            </p>
          )}

          {showRetry && (
            <div className={showRows
              ? "flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2"
              : "flex flex-col items-center gap-2 p-4 text-center"}>
              <p role="alert" className="text-xs text-[var(--color-fail)]">
                {showRows ? t.notifications.refreshError : t.notifications.loadError}
              </p>
              <button
                ref={restorePanelFocus}
                type="button"
                onClick={() => void retryLoad()}
                className="btn-sky is-quiet pill min-h-11 px-3 py-1 text-xs aria-disabled:opacity-50"
                aria-busy={retrying}
                aria-disabled={retrying}
              >
                {t.notifications.retry}
              </button>
              {retrying && <p role="status" className="text-xs text-[var(--color-muted)]">{t.notifications.loading}</p>}
            </div>
          )}

          {load === "loading" && !showRows ? (
            <p role="status" className="p-4 text-center text-xs text-[var(--color-muted)]">
              {t.notifications.loading}
            </p>
          ) : load === "ready" && !showRows ? (
            <div className="p-5 text-center">
              <p className="text-sm text-[var(--color-fg)]">{t.notifications.empty}</p>
              <p className="mt-1 text-xs text-[var(--color-muted)]">{t.notifications.emptyHint}</p>
            </div>
          ) : showRows ? (
            <ul ref={restorePanelFocus} tabIndex={0} aria-label={t.notifications.title} className="scroll-focus max-h-[60vh] overflow-y-auto overscroll-contain">
              {views.map((v) => (
                <li key={v.id} className="border-b border-[var(--color-border)]/60 last:border-0">
                  <Item
                    view={v}
                    {...linksFor(v, channels, path)}
                    locale={locale}
                    onOpen={() => (v.unread ? void markRead(v.id) : undefined)}
                    onClose={close}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </PresenceItem>
      )}
      </Presence>
    </div>
  );
}

/** A replaced retry button or list can take the current keyboard target with it. */
function restorePanelFocus(region: HTMLElement | null) {
  if (!region) return;
  return () => {
    if (!region.contains(document.activeElement)) return;
    const panel = region.closest<HTMLElement>('[role="dialog"]');
    window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) panel?.focus();
    });
  };
}

/**
 * Where a notification leads, and which channel it is about. A row that names a channel opens in THAT channel
 * (the one open in the address bar may be another), and shows its name and avatar; a row about the workspace
 * opens where the current channel's path says, as before.
 */
function linksFor(
  v: NotificationView,
  channels: ChannelRow[],
  path: (section: string) => string,
): { href: string; anotherHref: string | null; channel: { name: string; avatar: string | null } | null } {
  const ch = v.channelId ? channels.find((c) => c.channel_id === v.channelId) : undefined;
  const build = (section: string) => (ch ? channelPath(channelSlug(ch, channels), section) : path(section));
  return {
    href: build(v.section),
    anotherHref: v.another ? build(v.another) : null,
    channel: channelIdentity(ch),
  };
}

function Item({
  view,
  href,
  anotherHref,
  channel,
  locale,
  onOpen,
  onClose,
}: {
  view: NotificationView;
  href: string;
  anotherHref: string | null;
  channel: { name: string; avatar: string | null } | null;
  locale: string;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const copy = t.notifications[view.copy];
  const age = ageParts(view.createdAt);
  const when =
    age.unit === "now"
      ? t.notifications.ageNow
      : fmt({ m: t.notifications.ageM, h: t.notifications.ageH, d: t.notifications.ageD }[age.unit], { n: age.n });
  const amount = view.amount ? fmt(t.notifications[view.amount.key], { n: formatCredits(view.amount.n, locale) }) : null;
  return (
    <div className="hover:bg-[var(--color-fg)]/5 focus-within:bg-[var(--color-fg)]/5">
      {/* An export-done notification opens the editor's project page: as a new document (PageLink). */}
      <PageLink
        href={href}
        onClick={() => {
          onOpen();
          onClose();
        }}
        className="flex items-start gap-2.5 px-3 py-2.5"
      >
        {view.unread ? (
          <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: "var(--color-primary)" }}>
            <span className="sr-only">{t.notifications.unread}</span>
          </span>
        ) : (
          <span aria-hidden className="mt-1.5 size-2 shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          <span className={`block text-sm text-[var(--color-fg)] ${view.unread ? "font-semibold" : ""}`}>{copy.title}</span>
          {channel && <ChannelChip name={channel.name} avatar={channel.avatar} label={t.notifications.channelLabel} />}
          <span className="block text-xs text-[var(--color-muted)]">{copy.body}</span>
          {amount && <span className="tnum block text-xs text-[var(--color-muted)]">{amount}</span>}
        </span>
        <span className="tnum shrink-0 text-xs text-[var(--color-muted)]">{when}</span>
      </PageLink>
      {anotherHref && (
        // The two things a returning person wants next to a finished video: look at it, or make the next one.
        <div className="flex flex-wrap gap-2 px-3 pb-2.5 pl-[26px]">
          <PageLink
            href={href}
            onClick={() => {
              onOpen();
              onClose();
            }}
            className="btn-sky pill px-3 py-1 text-xs"
          >
            {t.notifications.openAction}
          </PageLink>
          <Link href={anotherHref} onClick={onClose} className="btn-sky is-quiet pill px-3 py-1 text-xs">
            {t.notifications.makeAnother}
          </Link>
        </div>
      )}
    </div>
  );
}

/** A channel's avatar (or its first letter) and name: the same identity the e-mails show. */
function ChannelChip({ name, avatar, label }: { name: string; avatar: string | null; label: string }) {
  const letter = Array.from(name.trim())[0]?.toLocaleUpperCase() ?? "·";
  return (
    <span className="my-0.5 flex min-w-0 items-center gap-1.5 text-xs text-[var(--color-fg)]">
      {avatar ? (
        // eslint-disable-next-line @next/next/no-img-element -- the channel's public YouTube avatar
        <img src={avatar} alt="" width={20} height={20} referrerPolicy="no-referrer" className="size-5 shrink-0 rounded-md object-cover" />
      ) : (
        <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-md bg-[var(--color-fg)]/10 text-[10px] font-bold">
          {letter}
        </span>
      )}
      <span className="sr-only">{label}: </span>
      <span className="truncate font-medium">{name}</span>
    </span>
  );
}
