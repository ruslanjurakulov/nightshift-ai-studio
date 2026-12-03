"use client";

import { useEffect } from "react";
import { ReadRetryButton } from "@/components/ReadError";
import { useI18n } from "@/lib/i18n/context";
import type { ScenarioInputs } from "@/lib/owner-analytics/forecast";

export type ForecastOverrides = Partial<Omit<ScenarioInputs, "startingPayers">>;

const REPORT_RELOAD = "nightshiftOwnerReportReload";
const RELOAD_EXPIRY_MS = 5 * 60_000;

interface ReportReload {
  href: string;
  expiresAt: number;
  focusId?: string;
  forecast?: ForecastOverrides;
}

/** Only the history entry being reloaded can restore the scenario and keyboard focus. */
export function restoreReportReload(): ForecastOverrides | undefined {
  const state = window.history.state;
  const saved: ReportReload | undefined = state?.[REPORT_RELOAD];
  if (!saved) return;
  const historyState = { ...state };
  delete historyState[REPORT_RELOAD];
  window.history.replaceState(historyState, "");
  if (saved.href !== window.location.href || saved.expiresAt < Date.now()) return;
  if (saved.focusId && document.activeElement === document.body) {
    document.getElementById(saved.focusId)?.focus({ preventScroll: true });
  }
  return saved.forecast;
}

export function RestoreReportFocus() {
  useEffect(() => { restoreReportReload(); }, []);
  return null;
}

export function ReportReadWarning({ message, retryFocusId, forecast, unsavedForms, role = "status" }: {
  message: string;
  retryFocusId?: string;
  forecast?: ForecastOverrides;
  unsavedForms?: boolean;
  role?: "status" | "alert";
}) {
  const { t: { ownerAnalytics: d } } = useI18n();
  const retryMessage = forecast ? d.reportRetryDelayedWithAssumptions : unsavedForms ? d.reportRetryDelayedWithForms : d.reportRetryDelayed;
  return (
    <div>
      <p className="oa-note" data-tone="warn" role={role}>{message}</p>
      {retryFocusId && (
        <div className="oa-export">
          <ReadRetryButton
            retryFocusId={retryFocusId}
            reloadAfterStall={{
              label: d.reopenReport,
              message: retryMessage,
              onReload: (focused) => {
                const saved: ReportReload = {
                  href: window.location.href,
                  expiresAt: Date.now() + RELOAD_EXPIRY_MS,
                  focusId: focused ? retryFocusId : undefined,
                  forecast,
                };
                window.history.replaceState({ ...window.history.state, [REPORT_RELOAD]: saved }, "");
                window.location.reload();
              },
            }}
          />
        </div>
      )}
    </div>
  );
}
