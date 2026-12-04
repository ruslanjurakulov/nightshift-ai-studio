import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The signed-in app is monochrome (#1277). A violet workspace palette once overrode the --ds-* roles for the owner
 * dashboard (and, through `.operator-workspace`, every customer section); it is gone, and nothing may bring it back.
 */
const root = process.cwd();
const css = (file: string) => readFileSync(path.resolve(root, file), "utf8");

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(full);
  }
  return out;
}

const VIOLET = ["#c6a8ff", "#d9c8ff", "#151125", "#36294f", "#f3efff", "#0c0a15", "#251940", "#110e1c", "#6c3bd6", "#bfa0ff"];

describe("no workspace palette behind the login", () => {
  it("has no workspace-palette stylesheet and nothing imports one", () => {
    expect(existsSync(path.resolve(root, "components/shell/workspace-palette.css"))).toBe(false);
    for (const file of [...sources(path.resolve(root, "components")), ...sources(path.resolve(root, "app"))]) {
      expect(readFileSync(file, "utf8"), file).not.toContain("workspace-palette");
    }
  });

  it("keeps the owner dashboard and the Agent Builder off the violet palette", () => {
    for (const file of ["components/owner-console/owner-dashboard.css", "components/agent-builder/agent-builder.module.css"]) {
      const text = css(file).toLowerCase();
      for (const violet of VIOLET) expect(text, `${file} ${violet}`).not.toContain(violet);
    }
  });

  it("keeps the Agent Builder on the mono roles, not the old gold", () => {
    const builder = css("components/agent-builder/agent-builder.module.css").toLowerCase();
    for (const gold of ["#d8aa70", "#d6a86e", "#d9ad73", "--agent-accent"]) expect(builder).not.toContain(gold);
  });
});
