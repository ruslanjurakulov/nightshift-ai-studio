"use client";

import { Search } from "lucide-react";
import { useRef, useState } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { int, tashkentDateTime } from "@/lib/owner-analytics/format";
import { PAYMENT_EVENTS, PAYMENT_PAGE_SIZE, paymentAmountLabel, type PaymentActivityData, type PaymentActivityRow } from "@/lib/owner-console/payments";
import { Table } from "./OwnerFacts";
import { OwnerTablePagination } from "./OwnerTablePagination";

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
  const table = useRef<HTMLDivElement>(null);
  const query = normalizeQuery(search);
  const chargeLabel = ({ charge, kind }: PaymentActivityRow) =>
    charge === "renewal" ? d.renewal : charge === "initial" ? d.initial : kinds[kind];
  const providerLabel = (provider: string) => provider === "unknown" ? d.unknown : provider;
  const matches = activity.rows.filter((row) =>
    (!event || event === row.event) &&
    (!query || [
      row.provider,
      row.provider === "unknown" ? d.unknown : null,
      activity.present ? null : row.reference,
      row.item,
      row.currency,
      labels[row.event],
      chargeLabel(row),
      kinds[row.kind],
      paymentAmountLabel(row, locale),
    ].some((value) => value !== null && normalizeQuery(value).includes(query))),
  );
  const lastPage = Math.max(0, Math.ceil(matches.length / PAYMENT_PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * PAYMENT_PAGE_SIZE;
  const visible = matches.slice(start, start + PAYMENT_PAGE_SIZE);

  function showPage(next: number) {
    setPage(next);
    // The dashboard scrolls the table body inside the card.
    if (table.current) table.current.scrollTop = 0;
  }

  if (!activity.rows.length) return <p className="oc-note" role="status">{p.empty}</p>;

  return (
    <>
      <div className="oc-table-controls">
        <label className="oc-table-search">
          <Search aria-hidden size={16} />
          <span className="sr-only">{p.search}</span>
          <input type="search" placeholder={p.search} value={search} onChange={(e) => { setSearch(e.target.value); showPage(0); }} />
        </label>
        <label className="oc-status-filter">
          <span className="sr-only">{d.event}</span>
          <select value={event} onChange={(e) => { setEvent(e.target.value); showPage(0); }}>
            <option value="">{p.all}</option>
            {PAYMENT_EVENTS.map((kind) => <option key={kind} value={kind}>{labels[kind]}</option>)}
          </select>
        </label>
      </div>
      {visible.length === 0 ? (
        <p className="oc-note" role="status">{p.noMatch}</p>
      ) : (
        <>
          <Table caption={p.title} head={[d.date, d.event, d.item, d.provider, d.amount, ...(activity.present ? [] : [d.payment])]} scrollRef={table}>
            {visible.map((row, index) => (
              <tr key={start + index}>
                <td className="oc-nowrap">{tashkentDateTime(row.at)}</td>
                <td><span className="oc-payment-event" data-event={row.event}>{labels[row.event]}</span></td>
                <td>
                  <bdi>{row.item ?? d.notRecorded}</bdi>
                  <span className="oc-payment-muted">{chargeLabel(row)}</span>
                </td>
                <td><bdi>{providerLabel(row.provider)}</bdi></td>
                <td><span className="oc-payment-amount">{paymentAmountLabel(row, locale) ?? d.unknown}</span></td>
                {!activity.present && <td><bdi className="oc-payment-ref" title={row.reference ?? undefined}>{row.reference ?? d.unknown}</bdi></td>}
              </tr>
            ))}
          </Table>
          <div className="oc-payment-footer">
            <p className="oc-note" role="status">
              {fmt(p.rows, { first: formatCount(start + 1), last: formatCount(start + visible.length), total: formatCount(matches.length) })}
            </p>
            <OwnerTablePagination page={currentPage} lastPage={lastPage} previous={p.previous} next={p.next} onPageChange={showPage} />
          </div>
        </>
      )}
      {activity.total > activity.rows.length && (
        <p className="oc-note">{fmt(p.limited, { shown: formatCount(activity.rows.length), total: formatCount(activity.total) })}</p>
      )}
    </>
  );
}
