"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/feedback/CopyButton";
import { useI18n } from "@/lib/i18n/context";

export function JobIdentifier({ value }: { value: string }) {
  const { t } = useI18n();
  const [showManualCopy, setShowManualCopy] = useState(false);
  const manualField = useRef<HTMLTextAreaElement>(null);
  const focusFrom = useRef<HTMLButtonElement>(null);
  const fieldId = useId();

  useLayoutEffect(() => {
    if (showManualCopy && document.activeElement === focusFrom.current) manualField.current?.focus();
    focusFrom.current = null;
  }, [showManualCopy]);

  function showFallback(trigger: HTMLButtonElement) {
    if (showManualCopy) {
      if (document.activeElement === trigger) manualField.current?.focus();
      return;
    }
    focusFrom.current = trigger;
    setShowManualCopy(true);
  }

  return (
    <div className="min-w-0">
      <div className={`flex min-w-0 ${showManualCopy ? "items-start gap-2" : "items-center gap-1"}`}>
        {showManualCopy ? (
          <textarea
            id={fieldId}
            ref={manualField}
            readOnly
            value={value}
            rows={3}
            onFocus={(event) => event.currentTarget.select()}
            className="mono min-h-11 min-w-0 flex-1 resize-y rounded-md border border-[var(--ns-rule-strong)] bg-[var(--color-surface)] px-2 py-1 text-base text-[var(--color-fg)] sm:pointer-fine:text-sm"
          />
        ) : (
          <span className="mono min-w-0 truncate text-sm text-[var(--color-fg)]">{value}</span>
        )}
        <CopyButton value={value} label={value} onCopyBlocked={showFallback} />
      </div>
      {showManualCopy && (
        <label htmlFor={fieldId} className="mt-1 block text-xs text-[var(--color-muted)]">
          {t.jobs.manualCopyLabel}
        </label>
      )}
    </div>
  );
}
