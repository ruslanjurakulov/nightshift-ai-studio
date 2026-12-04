import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The owner's phone header is one row (docs/design/owner-mobile; tools/visual-qa/owner-shell.mjs --mode checks measures it
 * in a browser). This pins the CSS that keeps it so: the actions sit in their own column on the first row and never wrap,
 * and the workspace switcher truncates instead of wrapping.
 */
const css = readFileSync(path.resolve(process.cwd(), "components/shell/operator-topbar.css"), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 639.98px)"));

describe("operator top bar below sm", () => {
  it("keeps the actions on the first row", () => {
    expect(phone).toMatch(/\.operator-topbar-row\s*\{[^}]*grid-template-columns:\s*44px minmax\(0, 1fr\) auto;/);
    expect(phone).toMatch(/\.operator-topbar-actions\s*\{[^}]*grid-column:\s*3;[^}]*flex-wrap:\s*nowrap;/);
    expect(phone).not.toMatch(/\.operator-topbar-actions\s*\{\s*grid-column:\s*1\s*\/\s*-1/);
    expect(phone).not.toContain(".operator-topbar-context + .operator-topbar-actions { grid-column: 1 / -1; }");
  });

  it("truncates the workspace switcher's text instead of wrapping it", () => {
    expect(phone).toMatch(/\[data-context-switcher\] > span > span \{[^}]*white-space:\s*nowrap;/);
  });
});
