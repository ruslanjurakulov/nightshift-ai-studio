"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { fmt, LOCALES } from "@/lib/i18n/core";
import { useToast } from "@/components/feedback/ToastProvider";
import {
  CHANNEL_EVENTS,
  isChannelError,
  parseChannels,
  parsePreferences,
  type ChannelAction,
  type ChannelError,
  type ChannelRow,
  type PreferenceRow,
} from "@/lib/notify-channels";

const POLL_MS = 3000;

const actionButton = "btn-quiet px-5 text-sm aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100";
const languageSelect =
  "ns-field w-full max-w-[14rem] aria-disabled:focus-visible:opacity-100 " +
  "aria-disabled:focus-visible:[outline:3px_solid_var(--ns-focus)] aria-disabled:focus-visible:outline-offset-2";

/**
 * Settings → Notifications: link a Telegram chat, choose which events go there,
 * pause, test, disconnect. Every change is a request to /api/notifications/telegram
 * (the database functions of migration 0102 do the work and check who is asking).
 *
 * Linking: "Connect" asks for a one-time link, shows it, and polls the person's
 * own channel list until the chat appears (the person pressed Start and
 * confirmed in Telegram) or the link's 10 minutes pass. The link is only ever in
 * memory: never stored, logged or put in the URL of this page.
 */
export function NotificationChannels({
  initialChannels,
  initialPreferences,
}: {
  initialChannels: ChannelRow[];
  initialPreferences: PreferenceRow[];
}) {
  const { t, locale } = useI18n();
  const n = t.notifyChannels;
  const toast = useToast();
  const [channels, setChannels] = useState(initialChannels);
  const [prefs, setPrefs] = useState(initialPreferences);
  const [waiting, setWaiting] = useState<{ url: string; expiresAt: number; known: string } | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const alive = useRef(true);
  const connectButton = useRef<HTMLButtonElement>(null);
  const openTelegramLink = useRef<HTMLAnchorElement>(null);
  const waitingPanel = useRef<HTMLDivElement>(null);
  const keepChatButton = useRef<HTMLButtonElement>(null);
  const restoreLinkActionFocus = useRef(false);
  const titleId = useId();

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!restoreLinkActionFocus.current) return;
    restoreLinkActionFocus.current = false;
    if (document.activeElement === document.body) {
      (waiting ? openTelegramLink.current : connectButton.current)?.focus();
    }
  }, [channels, waiting]);

  useEffect(() => {
    if (asking && document.activeElement?.id === `${titleId}-disconnect-${asking}`) {
      keepChatButton.current?.focus();
    }
  }, [asking, titleId]);

  const closeLinkInstructions = useCallback(() => {
    restoreLinkActionFocus.current = waitingPanel.current?.contains(document.activeElement) ?? false;
    setWaiting(null);
  }, []);

  const say = useCallback(
    (code: unknown) => {
      const key: ChannelError = isChannelError(code) ? code : "failed";
      setInfo(null);
      setError(n.errors[key]);
    },
    [n],
  );

  const refresh = useCallback(async (beforeUpdate?: (rows: ChannelRow[]) => void): Promise<ChannelRow[] | null> => {
    try {
      const res = await fetch("/api/notifications/telegram", { cache: "no-store" });
      if (!res.ok) return null;
      const body = await res.json();
      const rows = parseChannels(body.channels);
      if (!alive.current) return rows;
      beforeUpdate?.(rows);
      setChannels(rows);
      setPrefs(parsePreferences(body.preferences));
      return rows;
    } catch {
      return null;
    }
  }, []);

  // While waiting for the person in Telegram: look for the new chat, stop at expiry.
  useEffect(() => {
    if (!waiting) return;
    const id = window.setInterval(async () => {
      if (Date.now() > waiting.expiresAt) {
        closeLinkInstructions();
        setExpired(true);
        return;
      }
      const rows = await refresh();
      if (rows && signature(rows) !== waiting.known) {
        closeLinkInstructions();
        setExpired(false);
        setError(null);
        setInfo(n.connectedNow);
        toast.success(n.connectedNow);
      }
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [waiting, refresh, n.connectedNow, toast, closeLinkInstructions]);

  async function post(path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    try {
      const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { ok: res.ok && body.ok === true, body };
    } catch {
      return { ok: false, body: { error: "failed" } };
    }
  }

  async function connect() {
    if (busy) return;
    setBusy("connect");
    setError(null);
    setInfo(null);
    setExpired(false);
    const { ok, body } = await post("/api/notifications/telegram", { locale });
    if (!alive.current) return;
    setBusy(null);
    if (!ok || typeof body.url !== "string") return say(body.error);
    const exp = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
    restoreLinkActionFocus.current = connectButton.current?.matches(":focus") ?? false;
    setWaiting({ url: body.url, expiresAt: Number.isFinite(exp) ? exp : Date.now() + 10 * 60 * 1000, known: signature(channels) });
  }

  async function act(id: string, action: ChannelAction, extra: Record<string, unknown> = {}) {
    if (busy) return;
    setBusy(`${id}:${action}`);
    setError(null);
    setInfo(null);
    const { ok, body } = await post("/api/notifications/telegram/channel", { id, action, ...extra });
    if (!alive.current) return;
    const onDisconnect = action === "disconnect" ? (rows: ChannelRow[]) => {
      if (rows.some((row) => row.id === id)) return;
      if (document.activeElement?.id === `${titleId}-disconnect-${id}`) {
        restoreLinkActionFocus.current = true;
      }
      setAsking(null);
    } : undefined;
    if (!ok) {
      say(body.error);
      if (body.error === "not_found") await refresh(onDisconnect);
    } else {
      if (action === "test") {
        setInfo(n.testQueued);
        toast.success(n.testQueued);
      }
      // The server confirmed the disconnect: say so, and close the question, even if the re-read below fails and
      // the row is still on screen. Otherwise a done disconnect looks like one that did nothing.
      if (action === "disconnect") setInfo(n.disconnected);
      await refresh(onDisconnect);
      if (action === "disconnect" && alive.current) setAsking(null);
    }
    if (alive.current) setBusy(null);
  }

  async function toggle(event: PreferenceRow["event"], enabled: boolean) {
    if (busy) return;
    const before = prefs;
    setPrefs((p) => p.map((r) => (r.event === event ? { ...r, enabled } : r)));
    setBusy(`pref:${event}`);
    setError(null);
    setInfo(null);
    const { ok, body } = await post("/api/notifications/telegram/preference", { event, enabled });
    if (!alive.current) return;
    setBusy(null);
    if (!ok) {
      setPrefs(before);
      say(body.error);
    }
  }

  const when = (iso: string | null) => {
    const d = iso ? new Date(iso) : null;
    return d && Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(d) : null;
  };

  return (
    <section className="panel flex flex-col gap-6 p-5 sm:p-6" aria-labelledby={titleId} data-testid="notify-channels">
      <div>
        <h2 id={titleId} className="t-section">
          {n.title}
        </h2>
        <p className="g5-sub">{n.sub}</p>
      </div>

      <div className="flex flex-col gap-4">
        <h3 className="g5-h">{n.telegram}</h3>

        {channels.map((c) => {
          const last = when(c.last_ok_at);
          const statusAction = c.status === "paused" ? "resume" : "pause";
          const confirmingDisconnect = asking === c.id;
          const disconnectId = `${titleId}-disconnect-${c.id}`;
          const confirmHintId = `${disconnectId}-hint`;
          return (
            <div key={c.id} className="flex flex-col gap-3 border-t border-[var(--ns-rule)] pt-4 first:border-t-0 first:pt-0" data-testid="notify-channel">
              <p className="g5-note">
                <strong className="g5-v">{c.label ? fmt(n.connectedAs, { name: c.label }) : n.connected}</strong>
                {" · "}
                <span data-testid="notify-channel-status">{n.status[c.status]}</span>
              </p>
              {c.status === "blocked" && <p className="g5-note g5-fail-text">{n.blockedHelp}</p>}
              {c.status === "paused" && <p className="g5-note">{n.pausedHelp}</p>}
              <p className="g5-note">{last ? fmt(n.lastDelivered, { when: last }) : n.neverDelivered}</p>
              <label className="flex flex-col gap-1 text-sm">
                <span className="g5-note">{n.language}</span>
                <select
                  className={languageSelect}
                  value={LOCALES.some((l) => l.code === c.locale) ? c.locale : "en"}
                  aria-disabled={busy !== null || undefined}
                  onChange={(e) => void act(c.id, "locale", { locale: e.target.value })}
                >
                  {LOCALES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="g5-note">{n.languageHint}</p>
              <div className="g5-actions">
                <button
                  type="button"
                  className={actionButton}
                  disabled={c.status !== "active"}
                  aria-disabled={busy !== null || undefined}
                  onClick={() => void act(c.id, "test")}
                >
                  {n.sendTest}
                </button>
                {(c.status === "active" || c.status === "paused") && (
                  <button type="button" className={actionButton} aria-disabled={busy !== null || undefined} onClick={() => void act(c.id, statusAction)}>
                    {n[statusAction]}
                  </button>
                )}
                {confirmingDisconnect && <span id={confirmHintId} className="g5-note" role="status">{n.disconnectAsk}</span>}
                <button
                  id={disconnectId}
                  type="button"
                  className={actionButton}
                  aria-expanded={confirmingDisconnect}
                  aria-describedby={confirmingDisconnect ? confirmHintId : undefined}
                  aria-disabled={busy !== null || undefined}
                  onClick={() => {
                    if (busy) return;
                    if (confirmingDisconnect) void act(c.id, "disconnect");
                    else setAsking(c.id);
                  }}
                >
                  {confirmingDisconnect ? n.disconnectYes : n.disconnect}
                </button>
                {confirmingDisconnect && (
                  <button
                    ref={keepChatButton}
                    type="button"
                    className={actionButton}
                    aria-disabled={busy !== null || undefined}
                    onClick={(event) => {
                      if (busy) return;
                      if (event.currentTarget.matches(":focus")) document.getElementById(disconnectId)?.focus();
                      setAsking(null);
                    }}
                  >
                    {n.keep}
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {waiting && (
          <div ref={waitingPanel} className="flex flex-col gap-3" role="status" data-testid="notify-waiting">
            <p className="g5-note">
              <strong className="g5-v">{n.waitingTitle}</strong>
            </p>
            <p className="g5-note">{n.waitingBody}</p>
            <div className="g5-actions">
              <a ref={openTelegramLink} href={waiting.url} target="_blank" rel="noopener noreferrer" className="btn-quiet px-5 text-sm">
                {n.openTelegram} <span className="sr-only">{n.newTab}</span>
              </a>
              <button type="button" className="btn-quiet px-5 text-sm" onClick={closeLinkInstructions}>
                {n.cancel}
              </button>
            </div>
          </div>
        )}

        {expired && !waiting && (
          <p className="g5-note" role="status">
            {n.expired}
          </p>
        )}

        {!waiting && (
          <div className="flex flex-col gap-2">
            <div className="g5-actions">
              <button ref={connectButton} type="button" className={actionButton} aria-disabled={busy !== null || undefined} onClick={() => void connect()}>
                {busy === "connect" ? n.opening : channels.length > 0 ? n.connectAnother : n.connect}
              </button>
            </div>
            <p className="g5-note">{n.consent}</p>
          </div>
        )}

        {error && (
          <p role="alert" className="g5-note g5-fail-text" data-testid="notify-error">
            {error}
          </p>
        )}
        {info && (
          <p role="status" className="g5-note">
            {info}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t border-[var(--ns-rule)] pt-6">
        <h3 className="g5-h">{n.eventsTitle}</h3>
        {channels.length === 0 && <p className="g5-note">{n.eventsNeedChat}</p>}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {CHANNEL_EVENTS.map((event) => {
            const on = prefs.find((p) => p.event === event)?.enabled ?? false;
            const labelId = `${titleId}-${event}`;
            return (
              <li key={event} className="flex items-center justify-between gap-4">
                <span id={labelId} className="text-sm">
                  {n.events[event]}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={labelId}
                  disabled={channels.length === 0}
                  aria-disabled={busy !== null || undefined}
                  onClick={() => void toggle(event, !on)}
                  className="btn-quiet shrink-0 px-4 py-2 text-sm disabled:opacity-50 aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100"
                  style={{ borderColor: on ? "var(--color-ok)" : "var(--color-border)", color: on ? "var(--color-ok)" : "var(--color-muted)" }}
                >
                  {on ? "✓" : "–"}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** A comparable fingerprint of the chats: a new or re-linked chat changes it. */
function signature(rows: ChannelRow[]): string {
  return rows.map((r) => `${r.id}:${r.status}:${r.verified_at ?? ""}`).sort().join("|");
}
