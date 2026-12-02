// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { OwnerPaymentsTable } from "@/components/owner-console/OwnerPaymentsTable";
import { OwnerPlanChanges } from "@/components/owner-console/OwnerPlanChanges";
import { I18nProvider } from "@/lib/i18n/context";
import { uz } from "@/lib/i18n/uz";
import type { PaymentActivityData, PaymentActivityRow } from "@/lib/owner-console/payments";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const p = uz.ownerConsole.paymentActivity;
const d = uz.ownerAnalytics;
const f = uz.ownerConsole.facts;

const rows = Array.from({ length: 17 }, (_, index): PaymentActivityRow => ({
  at: "2026-11-30T10:00:00Z",
  event: index === 0 ? "refund" : "sale",
  provider: "FixturePay",
  kind: "plan",
  item: "Creator",
  charge: "renewal",
  currency: "USD",
  amountMinor: 2900,
  reference: `receipt-${index}`,
}));

function activity(visible: PaymentActivityRow[], present = false): PaymentActivityData {
  return {
    rows: visible,
    counts: { sale: visible.length - 1, refund: 1, dispute: 0, uncredited: 0 },
    exceptions: [],
    total: visible.length,
    present,
    initialPlanSales: 0,
    creditRate: 1,
  };
}

const payments = (data: PaymentActivityData) => (
  <I18nProvider locale="uz"><OwnerPaymentsTable activity={data} /></I18nProvider>
);
const currentRows = () => within(screen.getByRole("table")).getAllByRole("row").slice(1);
afterEach(cleanup);

describe("Owner payment table", () => {
  it("finds the localized event and charge labels while combining search with the event filter", () => {
    render(payments(activity(rows)));
    const search = screen.getByRole("searchbox");
    const event = screen.getByRole("combobox");
    fireEvent.change(search, { target: { value: d.eventRefund } });
    expect(currentRows()).toHaveLength(1);
    expect(currentRows()[0].textContent).toContain("receipt-0");
    fireEvent.change(event, { target: { value: "sale" } });
    expect(screen.getByRole("status").textContent).toBe(p.noMatch);
    fireEvent.change(search, { target: { value: d.renewal } });
    expect(currentRows()).toHaveLength(8);
  });

  it("does not search references hidden in presentation mode", () => {
    render(payments(activity(rows, true)));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "receipt-0" } });
    expect(screen.getByRole("status").textContent).toBe(p.noMatch);
  });

  it("starts the next page at the top and shows an available page when rows are removed", () => {
    const { rerender } = render(payments(activity(rows)));
    const scroller = screen.getByRole("region", { name: p.title });
    const next = screen.getByRole("button", { name: p.next });
    scroller.scrollTop = 48;
    fireEvent.click(next);
    expect(scroller.scrollTop).toBe(0);
    expect(currentRows()[0].textContent).toContain("receipt-8");
    fireEvent.click(next);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    expect(currentRows()[0].textContent).toContain("receipt-16");
    rerender(payments(activity(rows.slice(0, 9))));
    expect(currentRows()[0].textContent).toContain("receipt-8");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "FixturePay" } });
    expect(currentRows()[0].textContent).toContain("receipt-0");
  });
});

describe("Owner customer plan changes", () => {
  it("keeps the last-page button focusable and finds localized statuses", () => {
    const recent = Array.from({ length: 7 }, (_, i) => ({
      workspace: `Workspace ${i}`,
      workspaceId: `ws-${i}`,
      plan: "Creator",
      status: i === 6 ? "canceled" : "active",
      at: "2026-11-30T10:00:00Z",
    }));
    render(<OwnerPlanChanges rows={recent} f={f} pagination={p} locale="uz" />);
    const next = screen.getByRole("button", { name: p.next });
    next.focus();
    fireEvent.click(next);
    expect(document.activeElement).toBe(next);
    expect(next.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(next);
    expect(currentRows()).toHaveLength(2);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: f.users.status.canceled } });
    expect(currentRows()).toHaveLength(1);
    expect(currentRows()[0].textContent).toContain("Workspace 6");
  });
});
