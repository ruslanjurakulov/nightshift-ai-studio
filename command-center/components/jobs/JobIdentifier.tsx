"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/feedback/CopyButton";
import { useI18n } from "@/lib/i18n/context";

export function JobIdentifier({ value }: { value: string }) {
  const { t } = useI18n();
  const [manualCopy, setManualCopy] = useState<"hidden" | "blocked" | "available">("hidden");
  const showManualCopy = manualCopy !== "hidden";
  const manualField = useRef<HTMLTextAreaElement>(null);
  const focusFrom = useRef<HTMLButtonElement>(null);
  const fieldId = useId();
  const noticeId = useId();

  useLayoutEffect(() => {
    if (showManualCopy && document.activeElement === focusFrom.current) manualField.current?.focus();
    focusFrom.current = null;
  }, [showManualCopy]);

  function handleCopyResult(copied: boolean, trigger: HTMLButtonElement) {
    if (copied) {
      setManualCopy((current) => current === "blocked" ? "available" : current);
      return;
    }
    if (manualField.current) {
      if (document.activeElement === trigger) manualField.current?.focus();
    } else {
      focusFrom.current = trigger;
    }
    setManualCopy("blocked");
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
            aria-describedby={manualCopy === "blocked" ? noticeId : undefined}
            onFocus={(event) => event.currentTarget.select()}
            className="mono min-h-11 min-w-0 flex-1 resize-y rounded-md border border-[var(--ns-rule-strong)] bg-[var(--color-surface)] px-2 py-1 text-base text-[var(--color-fg)] sm:pointer-fine:text-sm"
          />
        ) : (
          <span className="mono min-w-0 truncate text-sm text-[var(--color-fg)]">{value}</span>
        )}
        <CopyButton value={value} label={value} onCopyResult={handleCopyResult} />
      </div>
      {showManualCopy && (
        <label htmlFor={fieldId} className="mt-1 block text-xs text-[var(--color-muted)]">
          {t.jobs.manualCopyLabel}
        </label>
      )}
      <p id={noticeId} role="status" className="m-0 text-xs text-[var(--color-muted)]">
        {manualCopy === "blocked" ? t.ux.copyFailed : null}
      </p>
    </div>
  );
}
