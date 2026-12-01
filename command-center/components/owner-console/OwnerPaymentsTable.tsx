"use client";

import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { majorUnits } from "@/lib/owner-analytics/tax";
import { int, tashkentDateTime, usd } from "@/lib/owner-analytics/format";
import { PAYMENT_EVENTS, PAYMENT_PAGE_SIZE, type PaymentActivityData, type PaymentActivityRow } from "@/lib/owner-console/payments";
import { Table } from "./OwnerFacts";

export function OwnerPaymentsTable({ activity }: { activity: PaymentActivityData }) {
  const { t, locale, fmt } = useI18n();
  const p = t.ownerConsole.paymentActivity;
  const d = t.ownerAnalytics;
  const labels = { sale: d.eventSale, refund: d.eventRefund, dispute: d.eventDispute, uncredited: d.eventUncredited };
  const kinds = { plan: d.kindPlan, pack: d.kindPack, api_topup: d.kindApiTopup, unknown: d.kindUnknown };
  const formatCount = (value: number) => int(value, locale);
  const [search, setSearch] = useState("");
  const [event, setEvent] = useState("");
  const [page, setPage] = useState(0);
  const query = normalizeQuery(search);
  const matches = activity.rows.filter((row) =>
    (!event || event === row.event) &&
    (!query || [row.provider, row.reference, row.item, row.currency, kinds[row.kind]]
      .some((value) => value !== null && normalizeQuery(value).includes(query))),
  );
  const start = page * PAYMENT_PAGE_SIZE;
  const visible = matches.slice(start, start + PAYMENT_PAGE_SIZE);
  const amountLabel = (row: PaymentActivityRow) => {
    const amount = majorUnits(row.amountMinor, row.currency);
    if (amount === null || row.currency === null) return d.unknown;
    return row.currency === "USD"
      ? usd(amount, locale)
      : new Intl.NumberFormat(locale, { style: "currency", currency: row.currency, currencyDisplay: "code" }).format(amount);
  };

  if (!activity.rows.length) return <p className="oc-note" role="status">{p.empty}</p>;

  return (
    <>
      <div className="oc-table-controls">
        <label className="oc-table-search">
          <Search aria-hidden size={16} />
          <span className="sr-only">{p.search}</span>
          <input type="search" placeholder={p.search} value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
        </label>
        <label className="oc-status-filter">
          <span className="sr-only">{d.event}</span>
          <select value={event} onChange={(e) => { setEvent(e.target.value); setPage(0); }}>
            <option value="">{p.all}</option>
            {PAYMENT_EVENTS.map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}
          </select>
        </label>
      </div>
      {visible.length === 0 ? (
        <p className="oc-note" role="status">{p.noMatch}</p>
      ) : (
        <>
          <Table caption={p.title} head={[d.date, d.event, d.item, d.provider, d.amount, ...(activity.present ? [] : [d.payment])]}>
            {visible.map((row, index) => (
              <tr key={start + index}>
                <td className="oc-nowrap">{tashkentDateTime(row.at)}</td>
                <td><span className="oc-payment-event" data-event={row.event}>{labels[row.event]}</span></td>
                <td>
                  <bdi>{row.item ?? d.notRecorded}</bdi>
                  <span className="oc-payment-muted">{row.charge === "renewal" ? d.renewal : row.charge === "initial" ? d.initial : kinds[row.kind]}</span>
                </td>
                <td><bdi>{row.provider === "unknown" ? d.unknown : row.provider}</bdi></td>
                <td><span className="oc-payment-amount">{amountLabel(row)}</span></td>
                {!activity.present && <td><bdi className="oc-payment-ref" title={row.reference ?? undefined}>{row.reference ?? d.unknown}</bdi></td>}
              </tr>
            ))}
          </Table>
          <div className="oc-payment-footer">
            <p className="oc-note" role="status">
              {fmt(p.rows, { first: formatCount(start + 1), last: formatCount(start + visible.length), total: formatCount(matches.length) })}
            </p>
            {matches.length > PAYMENT_PAGE_SIZE && (
              <div className="oc-payment-page">
                <button type="button" className="oc-tool" aria-label={p.previous} disabled={page === 0} onClick={() => setPage(page - 1)}>
                  <ChevronLeft size={16} aria-hidden />
                </button>
                <button type="button" className="oc-tool" aria-label={p.next} disabled={start + visible.length >= matches.length} onClick={() => setPage(page + 1)}>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {activity.total > activity.rows.length && (
        <p className="oc-note">{fmt(p.limited, { shown: formatCount(activity.rows.length), total: formatCount(activity.total) })}</p>
      )}
    </>
  );
}
