"use client";

import { Search } from "lucide-react";
import { useState } from "react";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import type { PeopleView } from "@/lib/owner-console/facts-view";
import { fill, int } from "@/lib/owner-analytics/format";
import { normalizeQuery } from "@/components/media/libraryView";
import { OwnerPlanChangeRows } from "./OwnerPlanChangeRows";
import { OwnerTablePagination } from "./OwnerTablePagination";

const PAGE_SIZE = 5;

export function OwnerPlanChanges({
  rows, f, pagination, locale,
}: {
  rows: PeopleView["recent"];
  f: OwnerConsoleDictionary["facts"];
  pagination: OwnerConsoleDictionary["paymentActivity"];
  locale: string;
}) {
  const u = f.users;
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const query = normalizeQuery(search);
  const matches = rows.filter((row) => {
    if (status && row.status !== status) return false;
    if (!query) return true;
    const label = row.status && Object.hasOwn(u.status, row.status)
      ? u.status[row.status as keyof typeof u.status]
      : null;
    return [row.workspace, row.workspaceId, row.plan, row.status, label]
      .some((value) => value !== null && normalizeQuery(value).includes(query));
  });

  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const first = currentPage * PAGE_SIZE;
  const visible = matches.slice(first, first + PAGE_SIZE);
  const n = (value: number) => int(value, locale);

  return (
    <section className="oc-card oc-customer-activity">
      <div className="oc-chart-head">
        <h2 className="oc-h2">{u.recent}</h2>
        {rows.length > 0 && (
          <div className="oc-table-controls">
            <label className="oc-table-search">
              <Search aria-hidden size={16} />
              <span className="sr-only">{u.searchRecent}</span>
              <input type="search" placeholder={u.searchRecent} value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
            </label>
            <label className="oc-status-filter">
              <span className="sr-only">{u.colStatus}</span>
              <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); }}>
                <option value="">{u.allStatuses}</option>
                {Object.entries(u.status).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
        )}
      </div>
      {matches.length > 0 ? (
        <>
          <OwnerPlanChangeRows rows={visible} f={f} />
          <div className="oc-payment-footer">
            <p className="oc-note" role="status">
              {fill(pagination.rows, { first: n(first + 1), last: n(first + visible.length), total: n(matches.length) })}
            </p>
            <OwnerTablePagination page={currentPage} lastPage={lastPage} previous={pagination.previous} next={pagination.next} onPageChange={setPage} />
          </div>
        </>
      ) : (
        <p className="oc-note" role="status">{rows.length ? u.noMatch : u.noRecent}</p>
      )}
      <p className="oc-note">{u.untrusted}</p>
    </section>
  );
}
