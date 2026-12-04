"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";

/**
 * "Try again" for a live figure that failed to load. A refresh re-runs the page's server reads; the chat below is client state and
 * survives it (router.refresh keeps client components mounted), so asking for the figures again never wipes the conversation.
 */
export function KpiRetry({ label, busy, compact = false }: { label: string; busy: string; compact?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button type="button" className={compact ? "oc-tool" : "btn-quiet ai-kpi-retry"} aria-label={compact ? (pending ? busy : label) : undefined}
      title={compact ? label : undefined} disabled={pending} onClick={() => start(() => router.refresh())}>
      <RefreshCw aria-hidden size={14} className={pending ? "ai-spin" : undefined} />
      {!compact && (pending ? busy : label)}
    </button>
  );
}
