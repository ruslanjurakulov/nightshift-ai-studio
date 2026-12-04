import { describe, expect, it } from "vitest";
import type { SecurityEvent } from "@/lib/owner-reads";
import { ownerSecurityAlerts, ownerSecurityTrail, securityDailyCounts, SECURITY_EVENT_LIMIT } from "@/lib/owner-console/security";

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

  it("shows warning and critical credit or price events only in the billing panel", () => {
    const trail = ownerSecurityTrail([
      event,
      { ...event, id: 2, kind: "member.role", severity: "warning" },
      { ...event, id: 3, kind: "price.change", severity: "notice" },
      { ...event, id: 4, kind: "price.remove", severity: "warning" },
      { ...event, id: 5, kind: "security.gate", severity: "critical" },
    ], true);
    const alerts = ownerSecurityAlerts(trail.rows);
    expect(alerts.suspicious.map(({ id }) => id)).toEqual([2, 5]);
    expect(alerts.billing.map(({ id }) => id)).toEqual([1, 4]);
    expect(alerts.billing[0].target).toBeNull();
  });

  it("bins only the supplied recent records by Tashkent calendar day", () => {
    const day = new Date("2026-11-21T05:00:00Z");
    const rows = ownerSecurityTrail([
      { ...event, at: "2026-11-20T21:00:00Z" },
      { ...event, id: 2, at: "2026-11-20T17:00:00Z" },
      { ...event, id: 3, at: "2026-11-06T18:00:00Z" },
      { ...event, id: 4, at: "2026-11-21T06:00:00Z" },
      { ...event, id: 5, at: "unknown" },
    ], true).rows;
    const trend = securityDailyCounts(rows, day);
    expect(trend).toHaveLength(14);
    expect(trend[0]).toEqual({ day: "2026-11-08", count: 0 });
    expect(trend.slice(-2)).toEqual([{ day: "2026-11-20", count: 1 }, { day: "2026-11-21", count: 1 }]);
    expect(trend.reduce((total, point) => total + point.count, 0)).toBe(2);
  });

});
