// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReadRetryButton } from "@/components/ReadError";
import { Forecast } from "@/components/owner-analytics/Forecast";
import { I18nProvider } from "@/lib/i18n/context";
import type { Baseline, Measured } from "@/lib/owner-analytics/forecast";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/components/owner-analytics/Charts", () => ({ LineChart: () => null }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  refresh.mockReset();
  window.history.replaceState(null, "", "/");
});

it("offers a document reload without moving focus when a report refresh stalls", async () => {
  vi.useFakeTimers();
  const read = Promise.withResolvers<void>();
  refresh.mockReturnValue(read.promise);
  const reopen = vi.fn();
  render(
    <I18nProvider locale="en">
      <ReadRetryButton retryFocusId="report" reloadAfterStall={{ label: "Reopen report", message: "Refreshing is taking longer than expected.", onReload: reopen }} />
    </I18nProvider>,
  );
  const retry = screen.getByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  await act(async () => { await vi.advanceTimersByTimeAsync(7_999); });
  expect(screen.queryByRole("button", { name: "Reopen report" })).toBeNull();
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");

  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByRole("button", { name: "Reopen report" })).toBe(retry);
  expect(screen.getByRole("status").textContent).toContain("taking longer");
  expect(retry.hasAttribute("aria-disabled")).toBe(false);
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(reopen).toHaveBeenCalledExactlyOnceWith(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => { read.resolve(); });
});

it("consumes the current report's reload state and resets to newly measured inputs", () => {
  const measured = (value: number | null): Measured<number> => ({ value, basis: 3, unit: "months" });
  const initial: Baseline = {
    days: 90, newUsersPerMonth: measured(16), conversion: measured(0.1), churn: measured(0.2),
    arpu: measured(12), payers: measured(15), costPerPayer: measured(5), fixedMonthly: measured(230),
  };
  const report = "/owner/revenue/tools/owner-analytics/forecast?period=30d";
  window.history.replaceState({
    nightshiftOwnerReportReload: {
      href: new URL(report, window.location.href).href,
      focusId: "forecast",
      forecast: { costPerPayer: 7 },
      expiresAt: Date.now() + 60_000,
    },
    routerValue: true,
  }, "", report);
  render(<I18nProvider locale="en"><Forecast baseline={initial} history={[]} headingId="forecast" /></I18nProvider>);

  const cost = screen.getByRole<HTMLInputElement>("slider", { name: /Provider cost per payer per month/ });
  const fixed = screen.getByRole<HTMLInputElement>("slider", { name: /Other monthly costs/ });
  expect(cost.value).toBe("7");
  expect(fixed.value).toBe("230");
  expect(within(cost.closest("label")!).getByText("assumption")).toBeTruthy();
  expect(document.activeElement?.id).toBe("forecast");
  expect(window.history.state).toEqual({ routerValue: true });
  expect(window.location.search).toBe("?period=30d");
  fireEvent.click(screen.getByRole("button", { name: "Reset to measured" }));
  expect(cost.value).toBe("5");
  expect(fixed.value).toBe("230");
});
