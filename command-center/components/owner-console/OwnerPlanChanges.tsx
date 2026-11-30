"use client";

import { Search } from "lucide-react";
import { useState } from "react";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import type { PeopleView } from "@/lib/owner-console/facts-view";
import { normalizeQuery } from "@/components/media/libraryView";
import { Table, Tag, when } from "./OwnerFacts";

export function OwnerPlanChanges({
  rows, f,
}: {
  rows: PeopleView["recent"];
  f: OwnerConsoleDictionary["facts"];
}) {
  const u = f.users;
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const query = normalizeQuery(search);
  const matches = rows.filter((row) =>
    (!status || row.status === status) &&
    (!query || [row.workspace, row.workspaceId, row.plan].some((label) => label !== null && normalizeQuery(label).includes(query))),
  );

  return (
    <section className="oc-card">
      <div className="oc-chart-head">
        <h2 className="oc-h2">{u.recent}</h2>
        {rows.length > 0 && (
          <div className="oc-table-controls">
            <label className="oc-table-search">
              <Search aria-hidden size={16} />
              <span className="sr-only">{u.searchRecent}</span>
              <input type="search" placeholder={u.searchRecent} value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            <label className="oc-status-filter">
              <span className="sr-only">{u.colStatus}</span>
              <select value={status} onChange={(event) => setStatus(event.target.value)}>
                <option value="">{u.allStatuses}</option>
                {Object.entries(u.status).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
        )}
      </div>
      {matches.length > 0 ? (
        <Table caption={u.recent} head={[u.colWorkspace, u.colPlan, u.colStatus, u.colWhen]}>
          {matches.map((row, index) => (
            <tr key={`${row.workspaceId ?? "workspace"}-${index}`}>
              <td>
                <bdi>{row.workspace ?? f.none}</bdi> <span className="oc-why">{row.workspaceId ? `#${row.workspaceId}` : ""}</span>
              </td>
              <td>{row.plan ?? f.none}</td>
              <td>{row.status === null ? f.none : Object.hasOwn(u.status, row.status) ? u.status[row.status as keyof typeof u.status] : <Tag state="unknown" f={f} />}</td>
              <td className="oc-nowrap">{when(row.at, f)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p className="oc-note" role="status">{rows.length ? u.noMatch : u.noRecent}</p>
      )}
      <p className="oc-note">{u.untrusted}</p>
    </section>
  );
}
