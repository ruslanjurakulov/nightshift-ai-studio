"use client";

import { useId, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronUp, Globe } from "lucide-react";
import { Select } from "radix-ui";
import { isLocale, LOCALES } from "@/lib/i18n/core";
import { usePublicI18n } from "@/lib/i18n/public-context";
import "./workspace-picker.css";

type WorkspaceChoice = {
  value: string;
  label: string;
  detail?: string;
  suffix?: string;
  tone?: "active" | "idle";
};

export function WorkspacePicker({
  label,
  value,
  choices,
  className,
  children,
  onChoose,
  busy = false,
  error,
  compact = false,
}: {
  label: string;
  value: string;
  choices: WorkspaceChoice[];
  className: string;
  children: ReactNode;
  onChoose: (value: string) => void;
  busy?: boolean;
  error?: string | null;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selectionId = useId();
  const current = choices.find((choice) => choice.value === value);

  return (
    <div className="workspace-picker relative">
      <Select.Root
        value={value}
        open={open}
        onOpenChange={(next) => { if (!next || !busy) setOpen(next); }}
        onValueChange={(next) => { if (!busy) onChoose(next); }}
      >
        <Select.Trigger
          aria-label={label}
          aria-describedby={current ? selectionId : undefined}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          title={error ?? undefined}
          className={className}
          onKeyDown={(event) => {
            // Typing in the closed trigger must not switch workspaces or write a new language cookie.
            if (event.key.length === 1 && event.key !== " " && !event.altKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
            }
          }}
        >
          {children}
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            aria-label={label}
            position="popper"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="workspace-picker-list"
            data-compact={compact || undefined}
          >
            <Select.ScrollUpButton className="workspace-picker-scroll">
              <ChevronUp size={16} aria-hidden />
            </Select.ScrollUpButton>
            <Select.Viewport>
              {choices.map((choice) => (
                <Select.Item key={choice.value} value={choice.value} className="workspace-picker-option">
                  {choice.tone && <span aria-hidden className="workspace-picker-dot" data-tone={choice.tone} />}
                  <span className="workspace-picker-text">
                    <Select.ItemText>{choice.label}</Select.ItemText>
                    {choice.detail && <small>{choice.detail}</small>}
                  </span>
                  {choice.suffix && <span aria-hidden className="workspace-picker-suffix">{choice.suffix}</span>}
                  <span aria-hidden className="workspace-picker-check">
                    <Select.ItemIndicator><Check size={16} /></Select.ItemIndicator>
                  </span>
                </Select.Item>
              ))}
            </Select.Viewport>
            <Select.ScrollDownButton className="workspace-picker-scroll">
              <ChevronDown size={16} aria-hidden />
            </Select.ScrollDownButton>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
      {current && <span id={selectionId} className="sr-only">{current.label}</span>}
      {error !== undefined && <p role="status" className="workspace-picker-status">{error}</p>}
    </div>
  );
}

export function WorkspaceLanguagePicker() {
  const { locale, setLocale, t } = usePublicI18n();
  const current = LOCALES.find((entry) => entry.code === locale) ?? LOCALES[0];

  return (
    <WorkspacePicker
      label={t.common.language}
      value={locale}
      choices={LOCALES.map(({ code, label, short }) => ({ value: code, label, suffix: short }))}
      className="btn-sky is-quiet pill h-10 gap-2 px-3.5"
      onChoose={(next) => { if (isLocale(next)) setLocale(next); }}
      compact
    >
      <Globe aria-hidden className="size-4 shrink-0" />
      <span className="tnum text-xs font-semibold">{current.short}</span>
    </WorkspacePicker>
  );
}
