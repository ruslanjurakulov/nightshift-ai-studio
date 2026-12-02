"use client";

import { useEffect, useRef, useTransition, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { usePublicI18n } from "@/lib/i18n/public-context";
import { StateBlock } from "@/components/states/StateBlock";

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
  keepRetryFocus = false,
}: {
  /** A more specific, already-translated line; defaults to the generic one. */
  message?: string;
  onRetry?: () => void;
  compact?: boolean;
  /** A page-level retry may replace the error with its contents. Keep keyboard focus on the page. */
  keepRetryFocus?: boolean;
}) {
  const { t } = usePublicI18n();
  const router = useRouter();
  const [pending, start] = useTransition();
  const pendingPage = useRef<string | null>(null);

  useEffect(() => {
    if (!pending) pendingPage.current = null;
  }, [pending]);

  useEffect(() => () => {
    const page = pendingPage.current;
    if (!page) return;
    requestAnimationFrame(() => {
      if (window.location.href === page && document.activeElement === document.body) {
        document.getElementById("main")?.focus({ preventScroll: true });
      }
    });
  }, []);

  function retry(event: MouseEvent<HTMLButtonElement>) {
    if (pending) return;
    if (onRetry) {
      onRetry();
      return;
    }
    if (keepRetryFocus && event.currentTarget === document.activeElement) {
      pendingPage.current = window.location.href;
    }
    start(() => router.refresh());
  }

  return (
    <StateBlock
      role="alert"
      data-read-error
      tone="warn"
      compact={compact}
      title={t.common.readFailedTitle}
      actions={
        <button
          type="button"
          onClick={retry}
          disabled={pending && !keepRetryFocus}
          aria-disabled={pending && keepRetryFocus ? true : undefined}
          className="btn-quiet disabled:opacity-40 aria-disabled:opacity-40"
        >
          {pending ? t.common.retrying : t.common.retry}
        </button>
      }
    >
      {message ?? t.common.readFailedBody}
    </StateBlock>
  );
}
