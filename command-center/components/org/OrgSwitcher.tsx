"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Building2, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { useI18n } from "@/lib/i18n/context";
import { ALL_CHANNELS_SLUG } from "@/lib/channels";
import { submitOrganizationSwitch, switchOrganization } from "@/lib/context-switch";
import { navigate, needsDocumentLoad } from "@/lib/editor-nav";
import type { OrgSummary } from "@/lib/orgs";

export function OrgSwitcher({ orgs, currentId }: { orgs: OrgSummary[]; currentId: string | null }) {
  const router = useRouter();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const selecting = useRef(false);

  if (orgs.length < 2) return null;
  const current = orgs.find((org) => org.id === currentId);

  async function choose(id: string) {
    if (selecting.current) return;
    if (id === currentId) {
      setOpen(false);
      return;
    }
    const home = `/${ALL_CHANNELS_SLUG}`;
    if (needsDocumentLoad(home)) {
      // A form-post navigation lets the editor prompt about unsaved changes before a switch reaches the server.
      setOpen(false);
      submitOrganizationSwitch(id);
      return;
    }
    selecting.current = true;
    setBusy(true);
    setError(false);
    try {
      if (!(await switchOrganization(id))) {
        setError(true);
        return;
      }
      setOpen(false);
      if (navigate(home, router) === "client") router.refresh();
    } finally {
      selecting.current = false;
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t.org.switcherLabel}
          className="btn-sky is-quiet pill h-11 max-w-[104px] gap-2 px-3 sm:h-10 sm:max-w-[200px] sm:gap-3 sm:px-4"
        >
          <Building2 aria-hidden className="size-3.5 shrink-0 text-[var(--color-muted)]" />
          <span className="truncate text-sm font-light">{current?.name ?? t.org.switcherLabel}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-[var(--color-muted)]" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={12}
        aria-label={t.org.switcherLabel}
        className="flex max-h-[var(--radix-popover-content-available-height)] flex-col overflow-hidden p-2"
      >
        {busy && <p role="status" className="shrink-0 px-2 py-1 text-sm text-[var(--color-muted)]">{t.ux.loading}</p>}
        {error && <p role="alert" className="shrink-0 px-2 py-1 text-sm text-[var(--color-fail)]">{t.ownerShell.ctxFailed}</p>}
        <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain p-1">
          {orgs.map((org) => {
            const active = org.id === currentId;
            return (
              <li key={org.id}>
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  aria-disabled={busy || undefined}
                  onClick={() => void choose(org.id)}
                  className="btn-sky is-quiet pill min-h-11 w-full justify-start border-transparent px-3 py-2 text-left aria-disabled:opacity-60"
                  style={{ background: active ? "var(--color-panel-2)" : "transparent" }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium" style={{ color: active ? "var(--color-primary)" : undefined }}>
                      {org.name}
                    </span>
                    <span className="tnum block break-words text-xs text-[var(--color-muted)]">
                      {org.slug}
                      {org.is_default ? ` · ${t.org.defaultBadge}` : ""}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
