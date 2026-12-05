"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, Link2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import type { ReviewLinkDictionary } from "@/lib/i18n/review-link/en";
import { CopyButton } from "@/components/feedback/CopyButton";
import { ErrorState } from "@/components/ReadError";
import {
  REVIEW_LINK_DAYS,
  REVIEW_LINK_DEFAULT_DAYS,
  coerceReviewLinks,
  isReviewLinkId,
  reviewLinkState,
  type ReviewLinkDays,
  type ReviewLinkRow,
} from "@/lib/review-link";

type ErrorKey = keyof ReviewLinkDictionary["errors"];

const DAY_LABEL: Record<ReviewLinkDays, "d1" | "d3" | "d7" | "d14" | "d30"> = { 1: "d1", 3: "d3", 7: "d7", 14: "d14", 30: "d30" };
const LIST_HEADING = "review-link-list-title";

/**
 * "Share a preview" (migration 0101): a private, view-only link to this video's
 * review copy for someone with no account.
 *
 * It makes, lists and turns off links through /api/review-links, which run as
 * the signed-in person, so the database decides who may. The address is shown
 * once, when it is made (the database keeps only its hash). Nothing here
 * publishes, approves or spends: a link only lets a visitor watch the preview.
 * The language the link opens in is the one this person is using now.
 */
export function ShareReviewLink({ videoId }: { videoId: string }) {
  const { t, locale } = useI18n();
  const r = t.reviewLink;
  const [days, setDays] = useState<ReviewLinkDays>(REVIEW_LINK_DEFAULT_DAYS);
  const [links, setLinks] = useState<ReviewLinkRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ id: string; url: string } | null>(null);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const readRequest = useRef<AbortController | null>(null);
  const mutation = useRef<string | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    readRequest.current?.abort();
    const controller = new AbortController();
    readRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const res = await fetch(`/api/review-links?video_id=${encodeURIComponent(videoId)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { links?: unknown };
      if (!Array.isArray(body.links) || controller.signal.aborted) throw new Error("Review links could not be read");
      if (readRequest.current === controller) {
        setLinks(coerceReviewLinks(body.links));
        setLoadFailed(false);
      }
    } catch {
      if (readRequest.current === controller) {
        setLinks(null);
        setLoadFailed(true);
      }
    } finally {
      window.clearTimeout(timeout);
      if (readRequest.current === controller) readRequest.current = null;
    }
  }, [videoId]);

  useEffect(() => {
    void load();
    return () => {
      const controller = readRequest.current;
      readRequest.current = null;
      controller?.abort();
      mutation.current = null;
    };
  }, [load]);

  useEffect(() => {
    if (fresh && document.activeElement === createButton.current) address.current?.focus();
  }, [fresh]);

  function errorKey(code: unknown): ErrorKey {
    return typeof code === "string" && code in r.errors ? (code as ErrorKey) : "failed";
  }

  async function create() {
    if (mutation.current) return;
    mutation.current = "create";
    setBusy("create");
    setError(null);
    setRevoked(false);
    try {
      const res = await fetch("/api/review-links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ video_id: videoId, days, locale }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: unknown; url?: unknown; error?: unknown };
      if (mutation.current !== "create") return;
      if (!res.ok || !isReviewLinkId(body.id) || typeof body.url !== "string") {
        setError(errorKey(body.error));
      } else {
        setCopyFailed(false);
        setFresh({ id: body.id, url: body.url });
        await load();
      }
    } catch {
      if (mutation.current === "create") setError("failed");
    } finally {
      if (mutation.current === "create") {
        mutation.current = null;
        setBusy(null);
      }
    }
  }

  async function revoke(id: string, button: HTMLButtonElement) {
    if (mutation.current) return;
    mutation.current = id;
    setBusy(id);
    setError(null);
    setRevoked(false);
    try {
      const res = await fetch(`/api/review-links/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (mutation.current !== id) return;
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        if (mutation.current !== id) return;
        setError(res.status === 404 ? "link_unavailable" : errorKey(body.error));
        if (res.status !== 404) return;
      } else {
        setRevoked(true);
      }
      if (document.activeElement === button) listHeading.current?.focus();
      setFresh((current) => current?.id === id ? null : current);
      await load();
    } catch {
      if (mutation.current === id) setError("failed");
    } finally {
      if (mutation.current === id) {
        mutation.current = null;
        setBusy(null);
      }
    }
  }

  const fmtDate = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
    } catch {
      return iso;
    }
  };

  return (
    <section className="section-card flex flex-col gap-4" aria-labelledby="share-review-title">
      <div className="flex items-start gap-3">
        <Link2 aria-hidden className="mt-1 size-5 shrink-0 text-[var(--color-muted)]" />
        <div className="min-w-0">
          <h2 id="share-review-title" className="m-0 text-lg font-semibold">
            {r.title}
          </h2>
          <p className="m-0 mt-2 text-sm leading-relaxed text-[var(--color-muted)]">{r.intro}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-[var(--color-muted)]">
          {r.expiryLabel}
          <span className="relative">
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as ReviewLinkDays)}
              disabled={busy !== null}
              className="min-h-11 appearance-none rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel-2)] ps-3 pe-9 text-sm text-[var(--color-fg)]"
            >
              {REVIEW_LINK_DAYS.map((d) => (
                <option key={d} value={d}>
                  {r.days[DAY_LABEL[d]]}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2" aria-hidden />
          </span>
        </label>
        <button
          ref={createButton}
          type="button"
          onClick={create}
          aria-disabled={busy !== null || undefined}
          className="btn-sky pill px-4 py-2 text-sm aria-disabled:opacity-50"
        >
          {busy === "create" ? r.creating : r.create}
        </button>
      </div>

      {error && (
        <p role="alert" className="m-0 text-sm text-[var(--color-fail)]">
          {r.errors[error]}
        </p>
      )}

      {fresh && (
        <div className="flex flex-col gap-2 rounded-[14px] border border-[var(--color-border)] p-3">
          <div className="text-sm font-semibold">{r.newTitle}</div>
          <p className="m-0 text-xs text-[var(--color-muted)]">{r.newNote}</p>
          <div className="flex items-center gap-2">
            <input
              ref={address}
              readOnly
              value={fresh.url}
              aria-label={r.linkField}
              onFocus={(e) => e.currentTarget.select()}
              className="mono min-h-11 min-w-0 flex-1 rounded-[12px] border border-[var(--color-border)] bg-[var(--color-panel-2)] px-3 text-xs"
            />
            <CopyButton
              key={fresh.id}
              value={fresh.url}
              label={r.linkField}
              onCopyResult={(copied, trigger) => {
                if (address.current?.value !== fresh.url) return;
                setCopyFailed(!copied);
                if (!copied && document.activeElement === trigger) address.current.focus();
              }}
            />
          </div>
          <p role="status" className={copyFailed ? "m-0 text-xs text-[var(--color-muted)]" : "sr-only"}>
            {copyFailed ? r.copyManually : ""}
          </p>
          <button
            type="button"
            onClick={(event) => {
              if (document.activeElement === event.currentTarget) createButton.current?.focus();
              setFresh(null);
            }}
            className="btn-sky ghost pill self-start px-4 py-1.5 text-xs"
          >
            {r.dismiss}
          </button>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <h3 ref={listHeading} id={LIST_HEADING} tabIndex={-1} className="m-0 text-sm font-semibold">{r.listTitle}</h3>
        {revoked && <p role="status" className="m-0 text-sm text-[var(--color-ok)]">{r.revokedNotice}</p>}
        {loadFailed ? (
          <ErrorState compact message={r.loadFailed} onRetry={load} retryFocusId={LIST_HEADING} />
        ) : links === null ? (
          <p role="status" className="m-0 text-sm text-[var(--color-muted)]">{r.loading}</p>
        ) : links.length === 0 ? (
          <p className="m-0 text-sm text-[var(--color-muted)]">{r.empty}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {links.map((l) => {
              const state = reviewLinkState(l);
              return (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--color-border)] px-3 py-2">
                  <div className="min-w-0 text-xs text-[var(--color-muted)]">
                    <span className="font-semibold" style={{ color: state === "live" ? "var(--color-ok)" : "var(--color-muted)" }}>
                      {r.state[state]}
                    </span>
                    {" · "}
                    {fmt(r.made, { when: fmtDate(l.createdAt) })}
                    {" · "}
                    {fmt(r.until, { when: fmtDate(l.expiresAt) })}
                    {" · "}
                    {fmt(r.views, { n: l.views })}
                  </div>
                  {state === "live" && (
                    <button
                      type="button"
                      onClick={(event) => void revoke(l.id, event.currentTarget)}
                      aria-disabled={busy !== null || undefined}
                      aria-label={fmt(r.revokeLabel, { when: fmtDate(l.createdAt) })}
                      className="btn-sky ghost pill px-4 py-1.5 text-xs aria-disabled:opacity-50"
                    >
                      {busy === l.id ? r.revoking : r.revoke}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
