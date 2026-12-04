"use client";

import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { normalizeQuery } from "@/components/media/libraryView";
import { useI18n } from "@/lib/i18n/context";
import { int, tashkentDateTime } from "@/lib/owner-analytics/format";
import { SECURITY_SEVERITIES, type OwnerSecurityTrailRow } from "@/lib/owner-console/security";
import { Table, Tag } from "./OwnerFacts";

const PAGE_SIZE = 6;

export function OwnerSecurityEvents({ rows, present }: { rows: OwnerSecurityTrailRow[]; present: boolean }) {
  const { t, locale, fmt } = useI18n();
  const c = t.ownerConsole;
  const d = c.securityDashboard;
  const s = t.ownerRpc.security;
  const text = c.paymentActivity;
  const [search, setSearch] = useState("");
  const [severity, setSeverity] = useState("");
  const [page, setPage] = useState(0);
  const query = normalizeQuery(search);
  const label = (kind: string) => Object.hasOwn(s.kinds, kind) ? s.kinds[kind as keyof typeof s.kinds] : kind;
  const matches = rows.filter((row) =>
    (!severity || severity === row.severity) &&
    (!query || [label(row.kind), row.kind, row.actorEmail, row.target, row.reason].some((value) => value !== null && normalizeQuery(value).includes(query))),
  );
  const start = page * PAGE_SIZE;
  const visible = matches.slice(start, start + PAGE_SIZE);
  const count = (n: number) => int(n, locale);

  if (rows.length === 0) return <p className="oc-note" role="status">{s.eventsEmpty}</p>;
  return (
    <>
      <div className="oc-table-controls">
        <label className="oc-table-search">
          <Search size={16} aria-hidden />
          <span className="sr-only">{d.search}</span>
          <input type="search" placeholder={d.search} value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
        </label>
        <label className="oc-status-filter">
          <span className="sr-only">{d.severity}</span>
          <select value={severity} onChange={(event) => { setSeverity(event.target.value); setPage(0); }}>
            <option value="">{d.all}</option>
            {SECURITY_SEVERITIES.map((value) => <option key={value} value={value}>{s.severity[value]}</option>)}
          </select>
        </label>
      </div>
      {visible.length === 0 ? <p className="oc-note" role="status">{text.noMatch}</p> : (
        <>
          <Table caption={s.eventsTitle} head={[t.ownerAnalytics.date, t.audit.colAction, d.severity, ...(present ? [] : [t.audit.colActor, t.audit.colTarget])]}>
            {visible.map((row) => (
              <tr key={row.id}>
                <td className="oc-nowrap">{row.at === null ? <Tag state="unknown" f={c.facts} /> : tashkentDateTime(row.at)}</td>
                <td>
                  <bdi className="font-medium">{label(row.kind)}</bdi>
                  {row.reason && <bdi className="oc-payment-muted" title={row.reason}>{row.reason}</bdi>}
                </td>
                <td><span className="oc-audit-severity" data-severity={row.severity}>{s.severity[row.severity]}</span></td>
                {!present && <td><bdi title={row.actorEmail ?? undefined}>{row.actorEmail ?? c.facts.none}</bdi></td>}
                {!present && <td><bdi title={row.target ?? undefined}>{row.target ?? c.facts.none}</bdi></td>}
              </tr>
            ))}
          </Table>
          <div className="oc-payment-footer">
            <p className="oc-note" role="status">{fmt(text.rows, { first: count(start + 1), last: count(start + visible.length), total: count(matches.length) })}</p>
            {matches.length > PAGE_SIZE && (
              <div className="oc-payment-page">
                <button type="button" className="oc-tool" aria-label={text.previous} disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={16} aria-hidden /></button>
                <button type="button" className="oc-tool" aria-label={text.next} disabled={start + visible.length >= matches.length} onClick={() => setPage(page + 1)}><ChevronRight size={16} aria-hidden /></button>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}
