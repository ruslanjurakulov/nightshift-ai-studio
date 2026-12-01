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
