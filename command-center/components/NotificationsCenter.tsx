"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { inSelection, orgWide, scopeQuery, type ChannelScope } from "@/lib/channels";
import { buildNotifications, type Notification, type NotificationKind } from "@/lib/intelligence";
import { useI18n } from "@/lib/i18n/context";
import { fmt, type Dictionary } from "@/lib/i18n";
import type { FeedbackSignalRow, SystemEventRow } from "@/lib/types";
import { relativeTime, storedMs } from "@/lib/format";
import { useOverlay } from "@/components/a11y/useOverlay";
import { useChannelPath } from "@/lib/channels-client";
import { useShell } from "@/components/shell/ShellContext";
import "@/app/(app)/app-pages-g5.css";

const SEEN_KEY = "chronos_notif_seen";
const CLEARED_KEY = "chronos_notif_cleared";

type Feed = {
  state: "loading" | "ready" | "stale" | "error";
  events: SystemEventRow[];
  signals: FeedbackSignalRow[];
};

function temporaryReadFailure(status: number) {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

const KIND_LABEL: Record<NotificationKind, keyof Dictionary["ops"]> = {
  published: "notifPublished",
  error: "notifError",
  learning: "notifLearning",
  anomaly: "notifAnomaly",
  storyboard: "notifStoryboard",
};
/** Each kind is a lamp (never colour alone: the kind's words sit beside it). */
const KIND_TONE: Record<NotificationKind, "ok" | "fail" | "warn" | "info" | "run"> = {
  published: "ok",
  error: "fail",
  learning: "info",
  anomaly: "warn",
  storyboard: "run",
};

/**
 * Header notifications derived from real rows only — published videos,
 * failures, and HIGH_/LOW_ learning signals. Live via Realtime; unread is
 * tracked against a per-device "last seen" timestamp, and Clear hides
 * everything up to now (also per-device). Nothing is fabricated.
 */
export function NotificationsCenter({ scope }: { scope: ChannelScope }) {
  // A workspace change may reuse the header. Its previous feed must never be
  // rendered in the new scope, even while the next read is pending.
  const scopeKey = JSON.stringify(orgWide(scope));
  return <OperatorNotifications key={scopeKey} scopeKey={scopeKey} />;
}

function OperatorNotifications({ scopeKey }: { scopeKey: string }) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const { operator } = useShell();
  const supabase = useMemo(() => createClient(), []);
  const current = useMemo(() => JSON.parse(scopeKey) as ChannelScope, [scopeKey]);
  const [feed, setFeed] = useState<Feed>(() => ({ state: supabase ? "loading" : "error", events: [], signals: [] }));
  const [reading, setReading] = useState(false);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<number>(0);
  const [cleared, setCleared] = useState<number>(0);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const panelId = useId();
  const activeRead = useRef<{ controller: AbortController; arrivals: SystemEventRow[] } | null>(null);

  const refresh = useCallback(async () => {
    if (!supabase || activeRead.current) return;
    const read = { controller: new AbortController(), arrivals: [] as SystemEventRow[] };
    activeRead.current = read;
    setReading(true);

    function fail(temporary: boolean) {
      if (!temporary && (document.activeElement === listRef.current || document.activeElement === clearRef.current)) {
        panelRef.current?.focus();
      }
      setFeed((previous) => temporary && (previous.state === "ready" || previous.state === "stale")
        ? { ...previous, state: "stale" }
        : { state: "error", events: [], signals: [] });
    }

    try {
      const { signal } = read.controller;
      const [events, signals] = await Promise.all([
        scopeQuery(supabase.from("system_events").select("*"), current, { nullIsGlobal: true })
          .order("ts", { ascending: false }).limit(100).abortSignal(signal),
        scopeQuery(supabase.from("feedback_signals").select("*"), current)
          .order("analyzed_date", { ascending: false }).limit(100).abortSignal(signal),
      ]);
      if (activeRead.current !== read) return;
      if (events.error || signals.error) {
        fail([events, signals].every((result) => !result.error || temporaryReadFailure(result.status)));
        return;
      }
      const rowsByKey = new Map<string, SystemEventRow>();
      // A live notification can arrive while the fetch is in progress.
      for (const row of [...read.arrivals, ...((events.data as SystemEventRow[]) ?? [])]) {
        if (!rowsByKey.has(row.event_key)) rowsByKey.set(row.event_key, row);
      }
      if (document.activeElement === retryRef.current) panelRef.current?.focus();
      setFeed({ state: "ready", events: [...rowsByKey.values()].slice(0, 200), signals: (signals.data as FeedbackSignalRow[]) ?? [] });
    } catch {
      if (activeRead.current === read) fail(true);
    } finally {
      if (activeRead.current === read) {
        activeRead.current = null;
        setReading(false);
      }
    }
  }, [supabase, current]);

  useEffect(() => {
    try {
      setSeen(Number(localStorage.getItem(SEEN_KEY) ?? 0));
      setCleared(Number(localStorage.getItem(CLEARED_KEY) ?? 0));
    } catch {
      // ignore
    }
    if (!supabase) return;
    void refresh();
    const channel = supabase
      .channel(`chronos_notifications:${panelId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "system_events" }, (payload) => {
        const row = payload.new as SystemEventRow;
        // Realtime can include every tenant for a platform admin.
        if (!inSelection(row.channel_id, current, { nullIsGlobal: true })) return;
        const read = activeRead.current;
        if (read) read.arrivals = [row, ...read.arrivals].slice(0, 200);
        setFeed((previous) => {
          if ((previous.state !== "ready" && previous.state !== "stale") || previous.events.some((event) => event.event_key === row.event_key)) {
            return previous;
          }
          return { ...previous, events: [row, ...previous.events].slice(0, 200) };
        });
      })
      .subscribe();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);

    return () => {
      const pending = activeRead.current;
      activeRead.current = null;
      pending?.controller.abort();
      void supabase.removeChannel(channel);
      window.removeEventListener("focus", onFocus);
    };
  }, [current, panelId, refresh, supabase]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Escape closes, focus moves into the panel and comes back to the bell.
  useOverlay(open, { onClose: () => setOpen(false), container: panelRef, opener: buttonRef });

  const notifications = useMemo(
    // A row whose time cannot be read is kept as the newest: Clear must not make it vanish unseen.
    () => buildNotifications(feed.events, feed.signals, 30).filter((n) => (storedMs(n.ts) ?? Number.POSITIVE_INFINITY) > cleared),
    [feed.events, feed.signals, cleared],
  );
  const unread = useMemo(() => notifications.filter((n) => (storedMs(n.ts) ?? 0) > seen).length, [notifications, seen]);

  // A feed that failed (or only kept an older read) cannot say how many are unread: never an empty-looking bell.
  const countUnknown = feed.state === "error" || feed.state === "stale";

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      const now = Date.now();
      setSeen(now);
      try {
        localStorage.setItem(SEEN_KEY, String(now));
      } catch {
        // ignore
      }
    }
  }

  function clearAll() {
    if (feed.state !== "ready") return;
    const now = Date.now();
    if (document.activeElement === clearRef.current) panelRef.current?.focus();
    setCleared(now);
    try {
      localStorage.setItem(CLEARED_KEY, String(now));
    } catch {
      // ignore
    }
  }

  return (
    <div ref={ref} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        // The badge is hidden from screen readers, so the name carries the count, as the customer bell's does (Probe #1273).
        aria-label={countUnknown ? t.notifications.bellUnreadUnknown : unread > 0 ? fmt(t.notifications.bellUnread, { n: unread }) : t.ops.notifTitle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className="btn-sky is-quiet pill relative grid size-10 place-items-center"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {(countUnknown || unread > 0) && (
          <span
            aria-hidden
            className="absolute -right-1 -top-1 grid min-w-[16px] place-items-center rounded-full px-1 text-xs font-bold text-[var(--color-on-accent)]"
            style={{ background: "var(--color-primary)" }}
          >
            {countUnknown ? "!" : unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open && (
        // Below sm the header's own width is the only room there is: the bell is
        // not at the right edge, so an anchored w-80 panel started off-screen.
        // The header's backdrop-filter is the containing block for `fixed`.
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label={t.ops.notifTitle}
          tabIndex={-1}
          className="g5-notif drawer-enter fixed inset-x-3 top-full z-50 mt-3 overflow-hidden rounded-[var(--ns-r-panel)] border border-[var(--color-border)] bg-[var(--color-panel)] outline-none sm:absolute sm:inset-x-auto sm:right-0 sm:w-96"
        >
          <div className="g5-notif-head">
            <span className="g5-notif-title">{t.ops.notifTitle}</span>
            <span className="flex items-center gap-1">
              {notifications.length > 0 && (
                <button
                  ref={clearRef}
                  type="button"
                  aria-disabled={feed.state !== "ready" || undefined}
                  onClick={clearAll}
                  className="btn-sky is-quiet pill px-4 py-2 text-sm font-normal aria-disabled:opacity-50"
                >
                  {t.ops.notifClear}
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.ops.shortcutsClose}
                className="sheet-close size-11 text-[15px]"
              >
                ✕
              </button>
            </span>
          </div>
          {feed.state === "loading" && (
            <div className="g5-notif-empty">
              <p role="status">{t.notifications.loading}</p>
            </div>
          )}
          {(feed.state === "error" || feed.state === "stale") && (
            <div className="g5-notif-empty">
              <p role="status">{feed.state === "stale" ? t.notifications.refreshError : t.notifications.loadError}</p>
              {supabase && (
                <button
                  ref={retryRef}
                  type="button"
                  aria-disabled={reading || undefined}
                  onClick={() => void refresh()}
                  className="btn-sky is-quiet pill min-h-[44px] max-w-full whitespace-normal break-words px-4 py-2 text-sm"
                >
                  {reading ? t.notifications.loading : t.notifications.retry}
                </button>
              )}
            </div>
          )}
          {feed.state === "ready" && notifications.length === 0 && (
            <div className="g5-notif-empty">
              <p>{t.ops.notifEmpty}</p>
              {/* The log is the operator's screen: a customer is not offered a link the app would bounce. */}
              {operator && (
                <Link href={path("/logs")} className="g5-link" onClick={() => setOpen(false)}>
                  {t.ops.notifOpenLog}
                </Link>
              )}
            </div>
          )}
          {notifications.length > 0 && (
            <ul ref={listRef} tabIndex={0} aria-label={t.ops.notifTitle} className="g5-notif-list scroll-focus max-h-[60vh] overflow-y-auto overscroll-contain">
              {notifications.map((n: Notification) => (
                <li key={n.id} className="g5-notif-item">
                  <span aria-hidden className="ns-lamp" data-tone={KIND_TONE[n.kind]} />
                  <div className="min-w-0">
                    <div className="g5-notif-kind">{String(t.ops[KIND_LABEL[n.kind]])}</div>
                    <div className="g5-notif-subject">{n.subject}</div>
                  </div>
                  <span className="g5-notif-time">{relativeTime(n.ts, locale)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
