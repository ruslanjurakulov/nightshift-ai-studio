"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { ChannelMark } from "@/components/channels/ChannelMark";
import { PlatformLogo } from "@/components/social/PlatformLogo";
import {
  PICK_FLAG,
  candidateAction,
  formatCount,
  type ConfirmResult,
  type PickView,
  type YoutubeCandidateView,
} from "@/lib/connect-picker";

type Operation = { kind: "confirm"; key: string } | { kind: "cancel" };
type Feedback = { source: HTMLButtonElement; target: "error" | "channels" | "another" };

/**
 * The screen after the platform's own sign-in: choose the account to add.
 *
 * It holds no token and no pending id: the server keeps the authorisation, and
 * a press sends only WHICH listed account is meant. The server checks that id
 * against the list it holds, so a channel that was not offered cannot be
 * chosen from here whatever the page says.
 *
 * `view` is null when nothing is waiting (expired, another account, a refresh
 * after finishing): the page then says so and points back, never a dead end.
 */
export function ConnectPicker({ view }: { view: PickView | null }) {
  const { t, locale } = useI18n();
  const tc = t.connectPicker;
  const tp = tc.pick;
  const router = useRouter();
  const path = useChannelPath();
  const [operation, setOperation] = useState<Operation | null>(null);
  const locked = useRef(false);
  const [routing, navigate] = useTransition();
  const [error, setError] = useState<{ key: string; result: ConfirmResult } | null>(null);
  // The channel exists but its connection was not saved: nothing more to pick.
  const [done, setDone] = useState(false);
  // One account of a several-account sign-in was added; the rest of the list stays to pick from.
  const [addedOne, setAddedOne] = useState(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const channelsLink = useRef<HTMLAnchorElement>(null);
  const addedMessage = useRef<HTMLParagraphElement>(null);
  const feedback = useRef<Feedback | null>(null);
  const pending = operation !== null || routing;
  const busyKey = operation?.kind === "confirm" ? operation.key : null;

  const addPath = path("/channels/new");

  useEffect(() => {
    const next = feedback.current;
    if (!next) return;
    feedback.current = null;
    const active = document.activeElement;
    if (next.target === "error") {
      if (active === next.source) alert.current?.scrollIntoView?.({ block: "nearest" });
    } else if (active === next.source || active === document.body) {
      (next.target === "channels" ? channelsLink.current : addedMessage.current)?.focus();
    }
  }, [error, done, addedOne, operation]);

  if (!view) {
    return (
      <section className="ns-desk g2-desk g2-connect" aria-labelledby="connect-pick-title">
        <h2 id="connect-pick-title" className="g2-h2">
          {tp.expiredTitle}
        </h2>
        <p className="g2-note">{tp.expiredBody}</p>
        <Link href={addPath} className="btn-primary w-fit">
          {tp.startAgain}
        </Link>
      </section>
    );
  }

  function begin(next: Operation) {
    if (locked.current || routing) return false;
    locked.current = true;
    setOperation(next);
    return true;
  }

  function finish() {
    locked.current = false;
    setOperation(null);
  }

  function showError(key: string, result: ConfirmResult, source: HTMLButtonElement) {
    if (document.activeElement === source) {
      feedback.current = { source, target: result === "created_not_connected" ? "channels" : "error" };
    }
    setError({ key, result });
  }

  async function confirm(key: string, body: Record<string, string>, source: HTMLButtonElement) {
    if (done || !begin({ kind: "confirm", key })) return;
    setError(null);
    try {
      const res = await fetch("/api/connect/pending", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "confirm", ...body }),
      });
      const data = (await res.json().catch(() => ({}))) as { result?: ConfirmResult; remaining?: unknown };
      const result = data.result;
      if (result === "connected" && body.platform !== "youtube" && typeof data.remaining === "number" && data.remaining > 0) {
        if (document.activeElement === source) feedback.current = { source, target: "another" };
        setAddedOne(true);
        navigate(() => router.refresh());
        return;
      }
      if (result === "connected") {
        navigate(() => router.push(
          body.platform === "youtube"
            ? `${path("/channels")}?yt=connected`
            : `${path("/channels")}?social=connected&platform=${encodeURIComponent(body.platform ?? "")}`,
        ));
        return;
      }
      if (result === "created_not_connected") {
        // The channel exists, so a second press must not create another.
        showError(key, result, source);
        setDone(true);
        return;
      }
      showError(key, result ?? "failed", source);
    } catch {
      showError(key, "failed", source);
    } finally {
      finish();
    }
  }

  async function cancel() {
    if (!begin({ kind: "cancel" })) return;
    try {
      await fetch("/api/connect/pending", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "cancel" }),
      });
    } catch {
      /* the record expires by itself */
    }
    navigate(() => router.push(addPath));
    finish();
  }

  const errorText = error ? tp.errors[error.result as keyof typeof tp.errors] ?? tp.errors.failed : null;
  const rowError = (key: string) => !done && error?.key === key ? (
    <p ref={alert} className="g2-fail col-span-full [overflow-wrap:anywhere]" role="alert">{errorText}</p>
  ) : null;
  const errorLine = done ? (
    <div className="flex flex-col items-start gap-3">
      <p className="g2-fail" role="alert">{errorText}</p>
      <Link ref={channelsLink} href={path("/channels")} className="btn-primary">
        {tp.openChannels}
      </Link>
    </div>
  ) : null;
  const actions = (platform: "youtube" | "instagram" | "tiktok", again: string) => (
    <div className="g2-actions">
      <a
        href={`/api/oauth/${platform}/start?${PICK_FLAG}=1`}
        aria-disabled={pending || undefined}
        onClick={(event) => { if (locked.current || routing) event.preventDefault(); }}
        className="btn-quiet aria-disabled:opacity-50"
      >
        {again}
      </a>
      <button type="button" onClick={cancel} aria-disabled={pending || undefined} className="btn-quiet aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100">
        {operation?.kind === "cancel" ? tp.cancelling : tp.cancel}
      </button>
    </div>
  );

  if (view.platform === "youtube") {
    return (
      <section className="ns-desk g2-desk g2-connect" aria-labelledby="connect-pick-title">
        <header>
          <h2 id="connect-pick-title" className="g2-h2">
            {tp.youtubeTitle}
          </h2>
          <p className="g2-sub">{tp.youtubeLead}</p>
        </header>

        <ul className="g2-pick-list" aria-label={tp.listLabel}>
          {view.candidates.map((c) => (
            <CandidateRow
              key={c.id}
              c={c}
              locale={locale}
              connecting={busyKey === c.id}
              pending={pending}
              disabled={done}
              error={rowError(c.id)}
              onPick={(source) => confirm(c.id, { platform: "youtube", channel_id: c.id }, source)}
              managePath={path("/channels")}
            />
          ))}
        </ul>

        <p className="g2-note">{tp.brandHint}</p>
        {errorLine}
        {actions("youtube", tp.anotherGoogle)}
      </section>
    );
  }

  const platform = view.platform;
  const platformName = platform === "instagram" ? tc.instagram : tc.tiktok;
  const many = view.accounts.length > 1;
  const anyConnected = view.accounts.some((a) => a.connected);
  return (
    <section className="ns-desk g2-desk g2-connect" aria-labelledby="connect-pick-title">
      <header>
        <h2 id="connect-pick-title" className="g2-h2">
          {platform === "instagram" ? tp.instagramTitle : fmt(tp.socialTitle, { platform: platformName })}
        </h2>
        <p className="g2-sub">{platform === "instagram" ? tp.instagramLead : tp.socialLead}</p>
      </header>

      <ul className="g2-pick-list" aria-label={fmt(tp.socialListLabel, { platform: platformName })}>
        {view.accounts.map((a) => (
          <li key={a.externalId} className="g2-pick-row">
            <ChannelMark name={a.name} thumbnail={a.avatarUrl} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <PlatformLogo platform={platform} size={16} />
                <span className="truncate text-[17px] font-semibold">{a.name}</span>
              </div>
              {a.username && a.name !== `@${a.username}` && (
                <div className="tnum truncate text-[13px] text-[var(--color-muted)]">@{a.username}</div>
              )}
            </div>
            <button
              type="button"
              className="btn-primary g2-pick-btn aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100"
              disabled={done}
              aria-disabled={pending || undefined}
              onClick={(event) => confirm(a.externalId, { platform, external_id: a.externalId }, event.currentTarget)}
            >
              {busyKey === a.externalId ? tp.connecting : a.connected ? tp.reconnect : tp.confirm}
            </button>
            {rowError(a.externalId)}
          </li>
        ))}
      </ul>

      {addedOne && (
        <div className="flex flex-col items-start gap-2">
          <p ref={addedMessage} className="g2-ok" role="status" tabIndex={-1}>
            {tp.addedOne}
          </p>
          <Link href={`${path("/channels")}?social=connected&platform=${encodeURIComponent(platform)}`} className="btn-quiet">
            {tp.openChannels}
          </Link>
        </div>
      )}
      {anyConnected && <p className="g2-note">{tp.socialAlready}</p>}
      {(many || addedOne) && <p className="g2-note">{tp.instagramAgain}</p>}
      <p className="g2-note">
        {platform === "instagram" ? tp.instagramSwitchHint : fmt(tp.switchHint, { platform: platformName })}
      </p>
      {errorLine}
      {actions(platform, fmt(tp.anotherAccount, { platform: platformName }))}
    </section>
  );
}

function CandidateRow({
  c,
  locale,
  connecting,
  pending,
  disabled,
  error,
  onPick,
  managePath,
}: {
  c: YoutubeCandidateView;
  locale: string;
  connecting: boolean;
  pending: boolean;
  disabled: boolean;
  error: ReactNode;
  onPick: (source: HTMLButtonElement) => void;
  managePath: string;
}) {
  const { t } = useI18n();
  const tp = t.connectPicker.pick;
  const subs = formatCount(c.subscribers, locale);
  const vids = formatCount(c.videos, locale);
  const state = candidateAction(c);
  return (
    <li className="g2-pick-row" data-state={state}>
      <ChannelMark name={c.title} thumbnail={c.thumbnail} />
      <div className="min-w-0">
        <div className="truncate text-[17px] font-semibold">{c.title}</div>
        <div className="tnum truncate text-[13px] text-[var(--color-muted)]">
          {[c.handle, subs === null ? tp.subscribersHidden : fmt(tp.subscribers, { n: subs }), vids === null ? null : fmt(tp.videos, { n: vids })]
            .filter(Boolean)
            .join(" · ")}
        </div>
        {c.linkedTo && <div className="g2-ok mt-1">{tp.alreadyConnected} · {fmt(tp.linkedAs, { name: c.linkedTo.name })}</div>}
      </div>
      {state === "connected" ? (
        <Link href={managePath} className="btn-quiet g2-pick-btn">
          {tp.openChannels}
        </Link>
      ) : state === "other" ? (
        <p className="g2-note g2-pick-btn">{tp.notSelectable}</p>
      ) : (
        <button
          type="button"
          className="btn-primary g2-pick-btn aria-disabled:opacity-50 aria-disabled:focus-visible:opacity-100"
          disabled={disabled}
          aria-disabled={pending || undefined}
          onClick={(event) => onPick(event.currentTarget)}
        >
          {connecting ? tp.connecting : tp.useChannel}
        </button>
      )}
      {error}
    </li>
  );
}

