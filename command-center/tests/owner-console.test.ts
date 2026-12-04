import { describe, expect, it } from "vitest";
import { OWNER_PRIMARY_SECTIONS, OWNER_SECTIONS, OWNER_SECTION_KEYS, currentOwnerSection, legacyOwnerSection, ownerLegacyTools } from "@/lib/owner-console/nav";
import { OWNER_TOOL_SECTIONS, ownerChannelHref, ownerToolAt, ownerToolFromChannelUrl, ownerToolHref } from "@/lib/owner-console/tool-routes";
import { navGroupsFor } from "@/lib/navigation";
import { RESERVED_ROOT_SEGMENTS } from "@/lib/public-paths";
import { isValidChannelId, isSection } from "@/lib/channels";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";

describe("the Owner Console's map", () => {
  it("keeps legacy Owner reports in their section, with their queries", () => {
    for (const [tool, section] of Object.entries(OWNER_TOOL_SECTIONS)) {
      const href = ownerToolHref(tool);
      expect(ownerToolAt(href)).toBe(tool);
      expect(currentOwnerSection(href)).toBe(section);
      expect(ownerToolFromChannelUrl(`/all-channels${tool}`, "?q=test")).toBe(`${href}?q=test`);
    }
    expect(ownerToolAt("/owner/users/tools/security")).toBeNull();
    expect(ownerToolAt("/owner/users/tools/customers/extra")).toBeNull();
    expect(ownerToolFromChannelUrl("/chronos/billing", "?period=7d")).toBeNull();
    expect(ownerToolFromChannelUrl("/chronos/providers", "?yt=connected")).toBeNull();
    expect(ownerToolFromChannelUrl("/chronos/models", "?view=manage")).toBeNull();
    expect(ownerToolFromChannelUrl("/chronos/command-center", "")).toBeNull();
    expect(ownerToolFromChannelUrl("/chronos/studio", "?ai=new")).toBeNull();
  });
  it("retains a report's filters and anchor while leaving channel-specific links scoped", () => {
    expect(ownerChannelHref("/all-channels/owner-analytics/runway?period=7d#balances"))
      .toBe("/owner/providers/tools/owner-analytics/runway?period=7d#balances");
    expect(ownerChannelHref("/chronos/billing?period=7d")).toBe("/chronos/billing?period=7d");
    expect(ownerChannelHref("/chronos/studio?ai=new")).toBe("/chronos/studio?ai=new");
  });
  it("has the eight sections, in order, under /owner", () => {
    expect(OWNER_SECTIONS.map((s) => s.key)).toEqual([...OWNER_SECTION_KEYS]);
    for (const s of OWNER_SECTIONS) expect(s.href === "/owner" || s.href.startsWith("/owner/"), s.href).toBe(true);
  });

  it("lights the deepest section for a path, and nothing outside the console", () => {
    expect(currentOwnerSection("/owner")).toBe("overview");
    expect(currentOwnerSection("/owner/")).toBe("overview");
    expect(currentOwnerSection("/owner/revenue")).toBe("revenue");
    expect(currentOwnerSection("/owner/subscriptions")).toBe("subscriptions");
    expect(currentOwnerSection("/owner/revenue/2026?x=1")).toBe("revenue");
    expect(currentOwnerSection("/owners")).toBeNull();
    expect(currentOwnerSection("/chronos/margin")).toBeNull();
  });

  it("links only to sections that exist, so the middleware puts the channel in front of each", () => {
    for (const s of OWNER_SECTIONS) {
      for (const tool of s.tools) {
        const first = tool.href.split(/[/?]/)[1];
        expect(isSection(first), tool.href).toBe(true);
      }
    }
  });

  it("groups every operator rail tool under one of the seven owner destinations and keeps the Studio frame", () => {
    expect(OWNER_PRIMARY_SECTIONS).toHaveLength(7);
    const tools = OWNER_PRIMARY_SECTIONS.flatMap(({ key }) => ownerLegacyTools(key).map(({ href }) => href));
    expect(tools.sort()).toEqual(navGroupsFor(true).flatMap(({ items }) => items.map(({ href }) => href)).sort());
    expect(legacyOwnerSection("/all-channels/security")).toBe("settings");
    expect(legacyOwnerSection("/chronos/owner-analytics/users?period=7d")).toBe("users");
    expect(legacyOwnerSection("/chronos/studio?ai=new")).toBeNull();
    expect(legacyOwnerSection("/chronos/create/projects/draft")).toBeNull();
  });
});

describe("/owner can never be a channel", () => {
  it("is a reserved root segment, refused as a channel id", () => {
    expect(RESERVED_ROOT_SEGMENTS).toContain("owner");
    expect(isValidChannelId("owner")).toBe(false);
  });
});

describe("the console's words", () => {
  it("exist in all three languages, key for key", () => {
    const keys = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v).map((x) => `${k}.${x}`) : [k])).sort();
    expect(keys(ru.ownerConsole)).toEqual(keys(en.ownerConsole));
    expect(keys(uz.ownerConsole)).toEqual(keys(en.ownerConsole));
  });
});
