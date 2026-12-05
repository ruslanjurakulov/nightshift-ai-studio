"use client";

import { useEffect, useRef, useState, useTransition, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { usePublicI18n } from "@/lib/i18n/public-context";
import { StateBlock } from "@/components/states/StateBlock";

export const SLOW_RETRY_MS = 8_000;
const RELOAD_FOCUS_KEY = "nightshiftReadRetryReload";
const RELOAD_FOCUS_EXPIRY_MS = 5 * 60_000;

export function reloadPageWithFocus(focusId?: string) {
  if (focusId) {
    window.history.replaceState({
      ...window.history.state,
      [RELOAD_FOCUS_KEY]: {
        href: window.location.href,
        expiresAt: Date.now() + RELOAD_FOCUS_EXPIRY_MS,
        focusId,
      },
    }, "");
  }
  window.location.reload();
}

/** Restore the keyboard position after a user chooses the full-page fallback. */
export function RestoreReadReloadFocus({ fallbackFocusId }: { fallbackFocusId?: string }) {
  useEffect(() => {
    const saved = window.history.state?.[RELOAD_FOCUS_KEY];
    if (!saved) return;
    const state = { ...window.history.state };
    delete state[RELOAD_FOCUS_KEY];
    window.history.replaceState(state, "");
    if (saved.href !== window.location.href || saved.expiresAt < Date.now()) return;
    const savedTarget = document.getElementById(saved.focusId);
    const target = savedTarget && !savedTarget.matches(":disabled")
      ? savedTarget
      : fallbackFocusId ? document.getElementById(fallbackFocusId) : null;
    if (target && document.activeElement === document.body) {
      target.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (target === document.activeElement) target.scrollIntoView({ block: "center", behavior: "instant" });
      });
    }
  }, [fallbackFocusId]);
  return null;
}

/**
 * The one "could not read this" state. It replaces a list, a table or a figure
 * whose read failed — never sits beside one that pretends to be empty — and
 * offers Retry. A server page retries by re-running itself (router.refresh());
 * a client load passes its own `onRetry`.
 */
export function ErrorState({
  message,
  onRetry,
  compact = false,
  retryFocusId,
  reloadIfStalled,
  reloadWarning,
}: {
  /** A more specific, already-translated line; defaults to the generic one. */
  message?: string;
  onRetry?: () => void | Promise<void>;
  compact?: boolean;
  /** Focusable element that remains on the page when a successful server retry replaces the error. */
  retryFocusId?: string;
  /** Offer a full-page refresh if the in-place read never finishes. */
  reloadIfStalled?: boolean;
  /** Text for callers with unsaved choices affected by reloading. */
  reloadWarning?: string;
}) {
  const { t } = usePublicI18n();
  const reloadAfterStall = reloadIfStalled ? {
    label: t.common.retryReloadPage,
    message: reloadWarning ?? t.common.retryReloadDelayed,
    onReload: (focused: boolean) => reloadPageWithFocus(focused ? retryFocusId : undefined),
  } : undefined;

  return (
    <StateBlock
      role="alert"
      data-read-error
      tone="warn"
      compact={compact}
      title={t.common.readFailedTitle}
      actions={<ReadRetryButton onRetry={onRetry} retryFocusId={retryFocusId} reloadAfterStall={reloadAfterStall} />}
    >
      {message ?? t.common.readFailedBody}
    </StateBlock>
  );
}

/** Re-read the current page with the same keyboard behavior as the standard read error. */
export function ReadRetryButton({
  onRetry,
  retryFocusId,
  reloadAfterStall,
}: {
  onRetry?: () => void;
  retryFocusId?: string;
  reloadAfterStall?: { label: string; message: string; onReload: (focused: boolean) => void };
}) {
  const { t } = usePublicI18n();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [stalled, setStalled] = useState(false);
  const [reloading, setReloading] = useState(false);
  const pendingRetry = useRef<{ page: string; focusId: string } | null>(null);
  const canReload = Boolean(reloadAfterStall);
  const reload = pending && stalled ? reloadAfterStall : undefined;
  const busy = reloading || (pending && !reload);

  useEffect(() => {
    if (!pending) pendingRetry.current = null;
  }, [pending]);

  useEffect(() => {
    if (!pending || !canReload) return;
    const timeout = window.setTimeout(() => setStalled(true), SLOW_RETRY_MS);
    return () => window.clearTimeout(timeout);
  }, [canReload, pending]);

  useEffect(() => () => {
    const destination = pendingRetry.current;
    if (!destination) return;
    requestAnimationFrame(() => {
      if (window.location.href === destination.page && document.activeElement === document.body) {
        const target = document.getElementById(destination.focusId);
        if (target) target.focus({ preventScroll: target === document.querySelector("main") });
      }
    });
  }, []);

  function retry(event: MouseEvent<HTMLButtonElement>) {
    if (busy) return;
    const focused = event.currentTarget === document.activeElement;
    if (reload) {
      setReloading(true);
      reload.onReload(focused);
      return;
    }
    if (onRetry && !retryFocusId) {
      void onRetry();
      return;
    }
    if (retryFocusId && focused) {
      pendingRetry.current = { page: window.location.href, focusId: retryFocusId };
    }
    setStalled(false);
    start(onRetry ?? (() => router.refresh()));
  }

  return (
    <>
      <button
        type="button"
        onClick={retry}
        disabled={busy && !retryFocusId}
        aria-disabled={busy && retryFocusId ? true : undefined}
        className="btn-quiet disabled:opacity-40 aria-disabled:opacity-40"
      >
        {busy ? t.common.retrying : reload?.label ?? t.common.retry}
      </button>
      {canReload && (
        <p role="status" className={reload ? "text-sm text-[var(--color-muted)]" : "sr-only"}>{reload?.message}</p>
      )}
    </>
  );
}
