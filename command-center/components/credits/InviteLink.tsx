"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { copyText } from "@/lib/feedback";
import { coerceMyInvite, type MyInvite } from "@/lib/friend-invites";

export function useInviteCreation(orgId: string, onCreated: (invite: MyInvite) => void) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focusLink, setFocusLink] = useState(false);
  const pending = useRef(false);
  const errorId = useId();

  async function create(event: MouseEvent<HTMLButtonElement>) {
    if (pending.current) return;
    const button = event.currentTarget;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const supabase = createClient();
      const result = await supabase?.rpc("create_friend_invite", { p_org: orgId });
      const next = result && !result.error ? coerceMyInvite(result.data) : null;
      if (!next?.link) {
        setFailed(true);
        return;
      }
      setFocusLink(document.activeElement === button);
      onCreated(next);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { create, busy, failed, errorId, focusLink };
}

type LinkLabels = { linkLabel: string; copy: string; copied: string; copyFailed: string };
type CopyState = "idle" | "copying" | "copied" | "failed";

export function InviteLink({
  url, labels, focusLink = false, children,
}: {
  url: string;
  labels: LinkLabels;
  focusLink?: boolean;
  children?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyPending = useRef(false);
  const didFocus = useRef(false);
  const [copy, setCopy] = useState<CopyState>("idle");
  const statusId = useId();
  const feedback = copy === "copied" ? labels.copied : copy === "failed" ? labels.copyFailed : "";

  // Let the readonly field grow to the wrapped link at the current font size.
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    let disposed = false;
    let width = input.clientWidth;
    const fit = () => {
      if (disposed) return;
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
    };
    fit();
    void document.fonts?.ready.then(fit);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fit();
    }) : null;
    observer?.observe(input);
    window.addEventListener("resize", fit);
    return () => {
      disposed = true;
      observer?.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [url]);

  useEffect(() => {
    if (!focusLink || !url || didFocus.current) return;
    didFocus.current = true;
    field.current?.focus();
  }, [focusLink, url]);

  useEffect(() => {
    setCopy("idle");
    return () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    };
  }, [url]);

  async function onCopy(event: MouseEvent<HTMLButtonElement>) {
    if (!url || copyPending.current) return;
    const button = event.currentTarget;
    const initialFocus = document.activeElement;
    copyPending.current = true;
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    setCopy("copying");

    try {
      let ok = await copyText(url, navigator.clipboard);
      const input = field.current;
      if (!input || input.value !== url) return;
      if (!ok && document.activeElement === initialFocus) {
        // If copying fails, the selected link is ready for manual copy.
        input.focus({ preventScroll: true });
        input.select();
        input.setSelectionRange(0, url.length);
        ok = document.execCommand("copy");
        if (ok && document.activeElement === input) button.focus();
        else if (!ok) input.scrollIntoView?.({ block: "nearest" });
      }
      setCopy(ok ? "copied" : "failed");
      if (ok) copyTimer.current = setTimeout(() => setCopy("idle"), 2500);
    } catch {
      if (field.current?.value === url) setCopy("failed");
    } finally {
      copyPending.current = false;
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor="invite-link" className="text-xs text-[var(--color-muted)]">{labels.linkLabel}</label>
      <textarea
        id="invite-link"
        ref={field}
        readOnly
        rows={2}
        value={url}
        onFocus={(event) => event.currentTarget.select()}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-describedby={copy === "failed" ? statusId : undefined}
        className="mono min-h-11 min-w-0 resize-none overflow-y-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2 text-base leading-snug text-[var(--color-fg)] outline-none [overflow-wrap:anywhere] focus:border-[var(--color-primary)] sm:text-sm"
      />
      <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
        <button
          type="button"
          onClick={onCopy}
          disabled={!url}
          aria-disabled={copy === "copying" || undefined}
          aria-busy={copy === "copying" || undefined}
          aria-describedby={feedback ? statusId : undefined}
          className="btn-quiet min-h-12 gap-2 px-4 text-sm disabled:opacity-40 sm:min-w-[7.5rem]"
        >
          {copy === "copied" ? <Check aria-hidden className="size-4 shrink-0" /> : <Copy aria-hidden className="size-4 shrink-0" />}
          {copy === "copied" ? labels.copied : labels.copy}
        </button>
        {children}
      </div>
      <p id={statusId} role="status" className="min-h-[1.1em] text-xs" style={{ color: copy === "failed" ? "var(--color-fail)" : "var(--color-ok)" }}>
        {feedback}
      </p>
    </div>
  );
}
