"use client";

import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { fill, int, num, pct } from "@/lib/owner-analytics/format";
import type { ModelActivity } from "@/lib/owner-console/models";
import { Table, Tag } from "./OwnerFacts";

const PAGE_SIZE = 8;

export function OwnerModelTable({ rows }: { rows: ModelActivity["rows"] }) {
  const { t, locale, fmt } = useI18n();
  const d = t.ownerAnalytics;
  const c = t.ownerConsole;
  const m = c.modelAnalytics;
  const pager = c.paymentActivity;
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(0);
  const query = normalizeQuery(search);
  const kinds = [...new Set(rows.map((row) => row.kind))].sort();
  const label = (value: string) => value === "unknown" ? d.unknown : value;
  const matches = rows.filter((row) =>
    (!kind || row.kind === kind) && (!query || [row.model, row.kind].some((value) => normalizeQuery(label(value)).includes(query))),
  );
  const start = page * PAGE_SIZE;
  const visible = matches.slice(start, start + PAGE_SIZE);

  if (!rows.length) return <p className="oc-note" role="status">{d.noData}</p>;
  return (
    <>
      <div className="oc-table-controls">
        <label className="oc-table-search">
          <Search aria-hidden size={16} />
          <span className="sr-only">{m.search}</span>
          <input type="search" placeholder={m.search} value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} />
        </label>
        <label className="oc-status-filter">
          <span className="sr-only">{d.kind}</span>
          <select value={kind} onChange={(e) => { setKind(e.target.value); setPage(0); }}>
            <option value="">{m.allKinds}</option>
            {kinds.map((value) => <option key={value} value={value}>{label(value)}</option>)}
          </select>
        </label>
      </div>
      {visible.length === 0 ? (
        <p className="oc-note" role="status">{pager.noMatch}</p>
      ) : (
        <>
          <Table caption={d.jobsByModel} head={[d.model, d.kind, d.jobs, d.successRate, d.avgTime, d.credits]}>
            {visible.map((row) => (
              <tr key={JSON.stringify([row.model, row.kind])}>
                <td><bdi className="font-medium">{label(row.model)}</bdi></td>
                <td><bdi>{label(row.kind)}</bdi></td>
                <td>{int(row.jobs, locale)}</td>
                <td>{row.successRate === null ? d.notEnoughData : pct(row.successRate, locale)}</td>
                <td className="oc-nowrap">{row.avgSeconds === null ? <Tag state="unknown" f={c.facts} /> : fill(d.seconds, { n: int(Math.round(row.avgSeconds), locale) })}</td>
                <td>
                  {row.creditsCounted === 0 ? <Tag state="unknown" f={c.facts} /> : num(row.credits, locale, 2)}
                  {row.creditsCounted > 0 && row.creditsCounted < row.jobs && <span className="oc-payment-muted">{d.incomplete}</span>}
                </td>
              </tr>
            ))}
          </Table>
          <div className="oc-payment-footer">
            <p className="oc-note" role="status">
              {fmt(pager.rows, { first: int(start + 1, locale), last: int(start + visible.length, locale), total: int(matches.length, locale) })}
            </p>
            {matches.length > PAGE_SIZE && (
              <div className="oc-payment-page">
                <button type="button" className="oc-tool" aria-label={pager.previous} disabled={page === 0} onClick={() => setPage(page - 1)}>
                  <ChevronLeft size={16} aria-hidden />
                </button>
                <button type="button" className="oc-tool" aria-label={pager.next} disabled={start + visible.length >= matches.length} onClick={() => setPage(page + 1)}>
                  <ChevronRight size={16} aria-hidden />
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
