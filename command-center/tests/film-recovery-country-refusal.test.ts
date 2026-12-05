import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { recoveryRefusal } from "@/lib/server/film-recovery";

describe("a resume refused for its country", () => {
  it("names the regional remedy, not the VPN/reload one, when 0266 answers country_unverified (a resume sends no claim)", async () => {
    const res = recoveryRefusal({ code: "NS400", message: "country_unverified" });
    expect(res.status).toBe(451);
    expect(await res.json()).toEqual({ error: "regional_recovery_unavailable" });
  });

  it("keeps country_blocked as it is", async () => {
    const res = recoveryRefusal({ code: "NS400", message: "country_blocked" });
    expect(res.status).toBe(451);
    expect(await res.json()).toEqual({ error: "country_blocked" });
  });
});
