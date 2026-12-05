import { describe, expect, it } from "vitest";
import { ownerToolAt, ownerToolHref } from "@/lib/owner-console/tool-routes";
import { safeNextPath, safeLoginReturn } from "@/lib/safe-redirect";

// Breach, PR #1266: the Owner tools catch-all imports a page module chosen by the URL. Only the fixed table may ever resolve.
describe("owner tools catch-all cannot be steered to another module", () => {
  const hostile = [
    "/owner/settings/tools/constructor",
    "/owner/settings/tools/__proto__",
    "/owner/settings/tools/toString",
    "/owner/settings/tools/../../api/account",
    "/owner/settings/tools/%2e%2e/billing",
    "/owner/revenue/tools/audit",            // a real tool under the wrong section
    "/owner/settings/tools/audit/extra",
    "/owner/settings/tools//audit",
    "/x/settings/tools/audit",
    "/owner/settings/tool/audit",
  ];
  for (const path of hostile) {
    it(`rejects ${path}`, () => expect(ownerToolAt(path)).toBeNull());
  }
  it("still resolves the canonical address", () => {
    expect(ownerToolAt(ownerToolHref("/audit"))).toBe("/audit");
  });
});

// The owner layout and the middleware now put the requested owner URL into /login?next=. It must never leave the origin.
describe("owner return path after sign-in stays on this origin", () => {
  const hostile = [
    "//evil.example/owner",
    "/\\evil.example",
    "/owner/..//evil.example",
    "/owner/%2F%2Fevil.example",
    "/owner\t//evil.example",
    "https://evil.example/owner",
  ];
  for (const raw of hostile) {
    it(`neutralises ${JSON.stringify(raw)}`, () => {
      const returnTo = safeNextPath(raw, "/owner");
      const after = safeLoginReturn(returnTo, "/command-center");
      expect(new URL(after, "https://app.invalid").origin).toBe("https://app.invalid");
      expect(after.startsWith("//")).toBe(false);
    });
  }
});
