import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The violet owner palette belongs to the owner dashboard only. `.operator-workspace` is on every customer section
 * (SectionShell / template.tsx), so a selector that names it turns Credits, Usage, Brain and Home violet in dark mode.
 */
const css = (file: string) => readFileSync(path.resolve(process.cwd(), file), "utf8");

describe("workspace palette scope", () => {
  it("does not reach the customer sections through .operator-workspace", () => {
    const palette = css("components/shell/workspace-palette.css");
    const selectors = [...palette.matchAll(/([^{}]+)\{/g)].map((m) => m[1]);
    expect(selectors.some((s) => s.includes(".oc-root[data-dashboard]"))).toBe(true);
    for (const selector of selectors) expect(selector).not.toContain(".operator-workspace");
  });

  it("keeps the Agent Builder on main's palette, not the violet one", () => {
    const builder = css("components/agent-builder/agent-builder.module.css");
    for (const violet of ["#c6a8ff", "#d9c8ff", "#151125", "#36294f", "#f3efff", "#0c0a15", "#251940", "#110e1c"]) {
      expect(builder.toLowerCase()).not.toContain(violet);
    }
  });
});
