import { describe, expect, it } from "vitest";
import type { SecurityEvent } from "@/lib/owner-reads";
import { ownerSecurityTrail, SECURITY_EVENT_LIMIT } from "@/lib/owner-console/security";

const event: SecurityEvent = {
  id: 1, kind: "credits.grant", severity: "critical", at: "2026-11-21T07:00:00Z",
  actorEmail: "qa-owner@example.invalid", actorRole: "authenticated", target: "qa-organization", reason: "sample-private-reason",
};

describe("Owner Console security trail", () => {
  it("redacts actors, targets and reasons before presentation rows can be passed to a client", () => {
    const trail = ownerSecurityTrail([event], true);
    expect(trail.rows[0]).toEqual({
      id: 1, kind: "credits.grant", severity: "critical", at: "2026-11-21T07:00:00.000Z",
      actorEmail: null, target: null, reason: null,
    });
    expect(trail.counts.critical).toBe(1);
    expect(ownerSecurityTrail([event], false).rows[0]).toMatchObject({
      actorEmail: event.actorEmail, target: event.target, reason: event.reason,
    });
  });

  it("counts only the recent records on screen and withholds an invalid timestamp", () => {
    const records = Array.from({ length: SECURITY_EVENT_LIMIT + 1 }, (_, index) => ({
      ...event, id: index, at: index === 0 ? "unreadable" : event.at,
      severity: index === SECURITY_EVENT_LIMIT ? "warning" as const : "critical" as const,
    }));
    const trail = ownerSecurityTrail(records, true);
    expect(trail.rows).toHaveLength(SECURITY_EVENT_LIMIT);
    expect(trail.rows[0].at).toBeNull();
    expect(trail.counts).toEqual({ critical: SECURITY_EVENT_LIMIT, warning: 0, notice: 0, info: 0 });
  });
});
