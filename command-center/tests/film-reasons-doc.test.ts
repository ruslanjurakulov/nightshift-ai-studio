/**
 * lib/studio/filmReasons.ts is the one list of where each film pause word sends a person; docs/studio/NIGHTSHIFT_AI.md's
 * assembly table says the same in words. This reads the table and fails when the two disagree (Probe on #1284: the screen pointed
 * owners at a re-run for words the database never re-runs).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FILM_REASON_ROUTE, TIMELINE_REFUSALS, type ReasonRoute } from "@/lib/studio/filmReasons";

const doc = readFileSync(join(__dirname, "..", "..", "docs/studio/NIGHTSHIFT_AI.md"), "utf8");

function table(heading: string): string[][] {
  const at = doc.indexOf(heading);
  expect(at, heading).toBeGreaterThan(-1);
  const rows: string[][] = [];
  let seen = false;
  for (const line of doc.slice(at).split("\n").slice(1)) {
    if (line.startsWith("|")) {
      seen = true;
      const cells = line.split(" | ").map((c) => c.replace(/^\|\s*|\s*\|$/g, "").trim());
      if (!cells[0].startsWith(":--") && cells[0] !== "Word") rows.push(cells);
    } else if (seen) break;
  }
  return rows;
}

const words = (cell: string) => [...cell.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);

function route(remedy: string): ReasonRoute | null {
  if (/^(Not retryable: new project|New project)/.test(remedy)) return "new_project";
  if (/^(Not retryable: contact support|Contact support)/.test(remedy)) return "support";
  if (/^(Re-run|Recover)/.test(remedy)) return "rerun";
  return null;
}

describe("the pause-word routes and the doc's table are one list", () => {
  const assembly = table("**Assembly words**");

  it("every word of the assembly table has the route the screen uses, and the reverse", () => {
    const fromDoc = new Map<string, ReasonRoute>();
    for (const [first, , remedy] of assembly) {
      const r = route(remedy);
      if (r === null) continue; // not_running / lease_lost: not recorded, no remedy
      for (const w of words(first)) if (w !== "film_timeline") fromDoc.set(w, r);
      // The timeline row names its one exception in the remedy cell.
      if (/`asset_unprobed` alone is re-run/.test(remedy)) fromDoc.set("asset_unprobed", "rerun");
    }
    // assembly_unavailable and assembly_failed are settle words; the settle table names their remedy.
    const settle = new Map(table("**Settle words**").map((c) => [words(c[0])[0], c[3]]));
    expect(settle.get("assembly_unavailable")).toMatch(/^Contact support/);
    fromDoc.set("assembly_unavailable", "support");
    expect(settle.get("assembly_failed")).toMatch(/^Recover/);
    fromDoc.set("assembly_failed", "rerun");
    expect(Object.fromEntries([...fromDoc].sort())).toEqual(Object.fromEntries(Object.entries(FILM_REASON_ROUTE).sort()));
  });

  it("the timeline row lists exactly modules/film_timeline.REASONS (as the screen's list)", () => {
    const row = assembly.find((c) => c[0].startsWith("`film_timeline` refusals"));
    expect(row).toBeTruthy();
    // narration_missing and asset_unavailable are film_assembly's own words too, with their own rows.
    const listed = new Set([...words(row![0]).filter((w) => w !== "film_timeline"), "narration_missing", "asset_unavailable"]);
    expect([...listed].sort()).toEqual([...TIMELINE_REFUSALS].sort());
  });
});
