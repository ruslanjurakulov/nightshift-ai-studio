import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import type { PeopleView } from "@/lib/owner-console/facts-view";
import { Table, Tag, when } from "./OwnerFacts";

export function OwnerPlanChangeRows({ rows, f }: { rows: PeopleView["recent"]; f: OwnerConsoleDictionary["facts"] }) {
  const u = f.users;
  return (
    <Table caption={u.recent} head={[u.colWorkspace, u.colPlan, u.colStatus, u.colWhen]}>
      {rows.map((row, index) => (
        <tr key={`${row.workspaceId ?? "workspace"}-${index}`}>
          <td>
            <bdi>{row.workspace ?? f.none}</bdi> <span className="oc-why">{row.workspaceId ? `#${row.workspaceId}` : ""}</span>
          </td>
          <td>{row.plan ? <span className="oc-plan-pill">{row.plan}</span> : f.none}</td>
          <td>{row.status === null ? f.none : Object.hasOwn(u.status, row.status) ? (
            <span className="oc-plan-pill" data-status={row.status}>{u.status[row.status as keyof typeof u.status]}</span>
          ) : <Tag state="unknown" f={f} />}</td>
          <td className="oc-nowrap">{when(row.at, f)}</td>
        </tr>
      ))}
    </Table>
  );
}
