"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { formatUsdAmount } from "@/lib/number-format";
import type { DodoHistoryRead, DodoPurchaseRow } from "@/lib/dodo-history";
import { ErrorState } from "@/components/ReadError";
import { LocalTime } from "@/components/ui/LocalTime";
import { Timecode } from "@/components/ui/Timecode";
import "./purchase-history.css";

/**
 * The purchase history (invoices) on the Credits page when Dodo sells, for an owner or admin: each Dodo payment that credited
 * the workspace (migration 0157), what it bought, when, the amount Dodo charged (tax included), its refund state, and Dodo's
 * own invoice PDF on demand. Rule 5: a value the database did not give is "—", never a 0 or a guess.
 *
 * The invoice is fetched by this script from our own route (app/api/billing/dodo/invoice), which checks that the payment is
 * this workspace's before it asks Dodo; a refusal is said in words, and the row can be tried again.
 */

type InvoiceError = "rate_limited" | "not_found" | "failed" | "unavailable" | "busy";
type InvoiceState = { busy: true } | { busy: false; error: InvoiceError | null };

function amountText(row: DodoPurchaseRow, locale: string, unknown: string): string {
  // The webhook credits USD payments only, so another currency cannot be a credited row; were one there, its minor units are not
  // known to be cents, and it is said as unknown rather than formatted as dollars.
  if (row.amountMinor === null || row.currency !== "USD") return unknown;
  return formatUsdAmount(row.amountMinor / 100, locale, 2, 2);
}

function PurchaseCell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <td role="cell" className={className}>
      <span className="purchase-cell-label" aria-hidden="true">{label}</span>
      {children}
    </td>
  );
}

export function DodoPurchaseHistory({ read }: { read: DodoHistoryRead }) {
  const { t, locale } = useI18n();
  const h = t.addCredits.history;
  const [invoices, setInvoices] = useState<Record<string, InvoiceState>>({});
  const pendingInvoices = useRef(new Set<string>());
  const rowIdPrefix = useId();

  function itemText(row: DodoPurchaseRow): string {
    if (!row.item) return h.unknown;
    if (row.item.kind === "pack") return fmt(h.itemPack, { name: t.credits.buy.pack[row.item.id] });
    if (row.item.kind === "amount") return h.itemAmount;
    return h.itemPlan;
  }

  async function download(paymentId: string) {
    if (pendingInvoices.current.has(paymentId)) return;
    pendingInvoices.current.add(paymentId);
    setInvoices((s) => ({ ...s, [paymentId]: { busy: true } }));
    let error: InvoiceError | null = "failed";
    try {
      const res = await fetch(`/api/billing/dodo/invoice?payment=${encodeURIComponent(paymentId)}`, { cache: "no-store" });
      if (res.ok && (res.headers.get("content-type") ?? "").startsWith("application/pdf")) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `invoice-${paymentId}.pdf`;
        try {
          document.body.appendChild(a);
          a.click();
        } finally {
          a.remove();
          // Give the browser time to start reading the download.
          window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        }
        error = null;
      } else {
        // The route says whose refusal it is: Dodo's own (no invoice yet, its limit) or ours (not this workspace's payment,
        // Dodo not selling here, our per-person limit). Each has a different remedy.
        const code = ((await res.json().catch(() => ({}))) as { error?: unknown }).error;
        if (res.status === 429) error = code === "invoice_rate_limited" ? "rate_limited" : "busy";
        else if (res.status === 404 && code === "invoice_not_found") error = "not_found";
        else if (res.status === 404 || res.status === 403) error = "unavailable";
      }
    } catch {
      error = "failed";
    } finally {
      pendingInvoices.current.delete(paymentId);
      setInvoices((s) => ({ ...s, [paymentId]: { busy: false, error } }));
    }
  }

  return (
    <section id="invoices" className="panel flex scroll-mt-7 flex-col gap-3 p-5 sm:p-6" aria-labelledby="invoices-title" data-purchase-history={read.state}>
      <div className="flex flex-col gap-1">
        <h2 id="invoices-title" tabIndex={-1} className="t-section">
          {h.title}
        </h2>
        <p className="text-sm font-light text-[var(--color-muted)]">{h.lead}</p>
      </div>

      {read.state === "unsupported" && <p className="text-sm text-[var(--color-muted)]">{h.notMigrated}</p>}
      {read.state === "failed" && <ErrorState compact message={h.readFailed} retryFocusId="invoices-title" />}
      {read.state === "ok" && read.rows.length === 0 && <p className="text-sm text-[var(--color-muted)]">{h.empty}</p>}

      {read.state === "ok" && read.rows.length > 0 && (
        <>
          <div className="purchase-history-layout">
            <table className="purchase-history-table" role="table" aria-labelledby="invoices-title">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">{h.colItem}</th>
                  <th scope="col" role="columnheader">{h.colDate}</th>
                  <th scope="col" role="columnheader" className="purchase-number">{h.colCredits}</th>
                  <th scope="col" role="columnheader" className="purchase-number">{h.colAmount}</th>
                  <th scope="col" role="columnheader">{h.colStatus}</th>
                  <th scope="col" role="columnheader">{h.colPayment}</th>
                  <th scope="col" role="columnheader">{h.colInvoice}</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {read.rows.map((row) => {
                  const inv = invoices[row.paymentId];
                  const result = inv && !inv.busy ? inv : null;
                  const referenceId = `${rowIdPrefix}-${row.paymentId}`;
                  const feedbackId = `${referenceId}-feedback`;
                  return (
                    <tr key={row.paymentId} role="row" data-payment={row.paymentId}>
                      <PurchaseCell label={h.colItem} className="purchase-item">
                        <span className="font-semibold">{itemText(row)}</span>
                      </PurchaseCell>
                      <PurchaseCell label={h.colDate}>{row.paidAt ? <LocalTime iso={row.paidAt} locale={locale} /> : h.unknown}</PurchaseCell>
                      <PurchaseCell label={h.colCredits} className="purchase-number">
                        {row.credits === null ? h.unknown : <Timecode value={row.credits} locale={locale} />}
                      </PurchaseCell>
                      <PurchaseCell label={h.colAmount} className="purchase-number">
                        <span className="font-semibold">{amountText(row, locale, h.unknown)}</span>
                      </PurchaseCell>
                      <PurchaseCell label={h.colStatus}>
                        <span className="purchase-state" data-status={row.status}>{h.status[row.status]}</span>
                      </PurchaseCell>
                      <PurchaseCell label={h.colPayment} className="purchase-reference">
                        <span id={referenceId} className="block font-mono text-xs text-[var(--color-muted)]" data-payment-reference>
                          {row.paymentId}
                        </span>
                      </PurchaseCell>
                      <PurchaseCell label={h.colInvoice} className="purchase-invoice">
                        <div className="purchase-invoice-actions">
                          <button
                            type="button"
                            onClick={() => download(row.paymentId)}
                            aria-disabled={inv?.busy || undefined}
                            aria-busy={inv?.busy || undefined}
                            aria-describedby={result ? `${referenceId} ${feedbackId}` : referenceId}
                            className="btn-quiet purchase-invoice-button"
                          >
                            {inv?.busy ? h.preparing : h.download}
                          </button>
                          {result && (
                            <p
                              id={feedbackId}
                              className="m-0 text-xs"
                              style={{ color: result.error ? "var(--color-fail)" : "var(--color-ok)" }}
                              role={result.error ? "alert" : "status"}
                              data-invoice-feedback={result.error ?? "started"}
                            >
                              {result.error ? h.invoiceError[result.error] : h.downloadStarted}
                            </p>
                          )}
                        </div>
                      </PurchaseCell>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[var(--color-muted)]">
            {h.amountNote}
            {read.rows.length >= 100 ? ` ${h.limit}` : ""}
          </p>
        </>
      )}
    </section>
  );
}
