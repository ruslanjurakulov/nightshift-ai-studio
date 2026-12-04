"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { WorkspacePicker } from "@/components/shell/WorkspacePicker";
import { ALL_CHANNELS_SLUG } from "@/lib/channels";
import { submitOrganizationSwitch, switchOrganization } from "@/lib/context-switch";
import { navigate, needsDocumentLoad } from "@/lib/editor-nav";
import type { OrgSummary } from "@/lib/orgs";

/**
 * Organization selector for the header.
 *
 * Switching asks the server (/api/org/select), which checks the choice against
 * the caller's memberships before remembering it — and every page re-checks
 * that memory anyway. It then lands on "all channels" of the new org: the
 * channel in the current URL belongs to the org being left.
 *
 * Renders nothing with one organization or none, exactly like the channel
 * switcher: a single-org operator sees the header they always saw.
 */
export function OrgSwitcher({
  orgs,
  currentId,
  workspacePicker = false,
}: {
  orgs: OrgSummary[];
  currentId: string | null;
  workspacePicker?: boolean;
}) {
  const router = useRouter();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || workspacePicker) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, workspacePicker]);

  if (orgs.length < 2) return null;
  const current = orgs.find((o) => o.id === currentId) ?? null;

  async function choose(id: string) {
    setOpen(false);
    if (id === currentId || busy) return;
    const home = `/${ALL_CHANNELS_SLUG}`;
    if (needsDocumentLoad(home)) {
      // Out of the editor's page: the switch is a form-post navigation, so its unsaved-changes prompt comes first
      // and a cancel sends nothing (lib/context-switch.ts submitOrganizationSwitch).
      submitOrganizationSwitch(id);
      return;
    }
    setBusy(true);
    setError(false);
    if (await switchOrganization(id)) {
      // The bare segment lands on the first channel (app/(app)/[channel]/page.tsx).
      if (navigate(home, router) === "client") router.refresh();
    } else {
      setError(true);
    }
    setBusy(false);
  }

  const triggerClass = "btn-sky is-quiet pill h-10 max-w-[104px] gap-2 px-3 disabled:opacity-60 sm:max-w-[200px] sm:gap-3 sm:px-4";
  const trigger = (
    <>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="size-3.5 shrink-0 text-[var(--color-muted)]">
        <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
        <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
        <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
      </svg>
      <span className="truncate text-sm font-light" style={{ color: error ? "var(--color-fail)" : undefined }}>
        {current?.name ?? t.org.switcherLabel}
      </span>
      {busy ? (
        <LoaderCircle size={16} aria-hidden className="shrink-0 motion-safe:animate-spin" />
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5 shrink-0 text-[var(--color-muted)]">
          <path d="m6 9 6 6 6-6" />
        </svg>
      )}
    </>
  );

  if (workspacePicker) {
    return (
      <WorkspacePicker
        label={t.org.switcherLabel}
        value={current?.id ?? ""}
        choices={orgs.map((org) => ({
          value: org.id,
          label: org.name,
          detail: org.is_default ? `${org.slug} · ${t.org.defaultBadge}` : org.slug,
        }))}
        className={triggerClass}
        onChoose={choose}
        busy={busy}
        error={error ? t.org.switchFailed : null}
      >
        {trigger}
      </WorkspacePicker>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t.org.switcherLabel}
        title={error ? t.org.switchFailed : undefined}
        disabled={busy}
        aria-busy={busy || undefined}
        className={triggerClass}
      >
        {trigger}
      </button>
      {/* The Studio bar keeps this list. A tooltip and a red name were its only sign of a failed switch, and neither
          reaches a touch screen or a screen reader: say it in words, as the WorkspacePicker does. Always mounted, so
          the live region exists before the message arrives and is announced. */}
      <p role="status" className="workspace-picker-status">{error ? t.org.switchFailed : ""}</p>

      {open && (
        <ul
          role="listbox"
          aria-label={t.org.switcherLabel}
          className="drawer-enter fixed inset-x-3 top-full z-50 mt-3 overflow-hidden sm:absolute sm:inset-x-auto sm:right-0 sm:w-64 rounded-2xl border border-[var(--color-border)] bg-[var(--color-panel)] p-2 shadow-[var(--shadow-elevated)]"
        >
          {orgs.map((o) => {
            const active = o.id === currentId;
            return (
              <li key={o.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => choose(o.id)}
                  className="btn-sky is-quiet pill w-full justify-start gap-2.5 border-transparent px-4 py-2.5 text-left"
                  style={{ background: active ? "var(--color-panel-2)" : "transparent" }}
                >
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-sm font-light"
                      style={{ color: active ? "var(--color-primary)" : "var(--color-fg)" }}
                    >
                      {o.name}
                    </span>
                    <span className="tnum block truncate text-xs text-[var(--color-muted)]">
                      {o.slug}
                      {o.is_default ? ` · ${t.org.defaultBadge}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
