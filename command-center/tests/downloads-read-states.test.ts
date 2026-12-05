import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Download menu's starting read. A deployment without the HD-download schema (or without a database client at all)
 * is "not available here", a permanent state; only a real read failure is offered a retry. Calling the permanent ones a
 * read failure puts a Retry on screen that can never succeed.
 */

const client = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createClient: () => client() }));
vi.mock("@/lib/server/credits", () => ({
  readCreditAccount: async () => ({ supported: true, failed: false, hasRow: false, account: null }),
  readCreditPrices: async () => ({ supported: true, failed: false, prices: {} }),
}));

const { loadDownloads } = await import("@/lib/server/downloads");

type Result = { data: unknown; error: { code?: string; message?: string } | null };

function stub(byTable: Record<string, Result>) {
  return {
    from(table: string) {
      const result = byTable[table] ?? { data: null, error: null };
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => Promise.resolve(result),
        maybeSingle: () => Promise.resolve(result),
      };
      return query;
    },
  };
}

beforeEach(() => client.mockReset());

describe("loadDownloads", () => {
  it("is not available, without a retry, when there is no database client", async () => {
    client.mockResolvedValue(null);
    const data = await loadDownloads("v1", "c1");
    expect(data.available).toBe(false);
    expect(data.readFailed).toBeUndefined();
  });

  it.each(["42703", "PGRST204", "42P01", "PGRST205"])("treats %s (schema not there) as not available, not a read failure", async (code) => {
    client.mockResolvedValue(stub({ download_masters: { data: null, error: { code, message: "missing" } } }));
    const data = await loadDownloads("v1", "c1");
    expect(data.available).toBe(false);
    expect(data.readFailed).toBeUndefined();
  });

  it("keeps a real error a read failure", async () => {
    client.mockResolvedValue(stub({ download_requests: { data: null, error: { code: "500", message: "boom" } } }));
    const data = await loadDownloads("v1", "c1");
    expect(data.readFailed).toBe(true);
  });
});
