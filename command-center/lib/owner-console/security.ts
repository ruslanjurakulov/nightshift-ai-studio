import { tashkentDay } from "@/lib/owner-analytics/period";
import { storedMs } from "@/lib/format";
import type { SecurityEvent } from "@/lib/owner-reads";

export const SECURITY_EVENT_LIMIT = 30;
export const SECURITY_SEVERITIES = ["critical", "warning", "notice", "info"] as const;

export function ownerSecurityTrail(events: SecurityEvent[], present: boolean) {
  const counts = { critical: 0, warning: 0, notice: 0, info: 0 };
  const rows = events.slice(0, SECURITY_EVENT_LIMIT).map((event) => {
    counts[event.severity]++;
    const ms = storedMs(event.at);
    return {
      id: event.id, at: ms === null ? null : new Date(ms).toISOString(), kind: event.kind, severity: event.severity,
      actorEmail: present ? null : event.actorEmail,
      target: present ? null : event.target,
      reason: present ? null : event.reason,
    };
  });
  return { counts, rows };
}

export type OwnerSecurityTrailRow = ReturnType<typeof ownerSecurityTrail>["rows"][number];

const BILLING_SECURITY_KINDS = new Set([
  "credits.grant", "credits.reverse", "credits.price", "price.add", "price.change", "price.remove",
]);

/** Both summaries come from the same bounded security trail and keep its newest-first order. */
export function ownerSecurityAlerts(rows: OwnerSecurityTrailRow[]) {
  const alerts = rows.filter(({ severity }) => severity === "critical" || severity === "warning");
  return {
    suspicious: alerts.filter(({ kind }) => !BILLING_SECURITY_KINDS.has(kind)).slice(0, 3),
    billing: alerts.filter(({ kind }) => BILLING_SECURITY_KINDS.has(kind)).slice(0, 3),
  };
}

export function securityDailyCounts(rows: OwnerSecurityTrailRow[], now: Date) {
  const day = Date.parse(`${tashkentDay(now)}T00:00:00Z`);
  const dayMs = 86_400_000;
  const buckets = new Map<string, number>(Array.from({ length: 14 }, (_, index) => [
    new Date(day - (13 - index) * dayMs).toISOString().slice(0, 10),
    0,
  ]));
  for (const row of rows) {
    if (row.at === null || Date.parse(row.at) > now.getTime()) continue;
    const key = tashkentDay(new Date(row.at));
    const total = buckets.get(key);
    if (total !== undefined) buckets.set(key, total + 1);
  }
  return [...buckets].map(([day, count]) => ({ day, count }));
}
