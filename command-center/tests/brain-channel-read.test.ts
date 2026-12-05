import { describe, expect, it, vi } from "vitest";
import { unscopedScope } from "@/lib/channels";
import { readBrainChannel } from "@/lib/server/brain-channel";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

describe("Brain channel read failures", () => {
  it.each([
    { status: 503, code: "upstream_unavailable", expected: { state: "failed", channelId: "science" } },
    { status: 429, code: "rate_limited", expected: { state: "failed", channelId: "science" } },
    { status: 403, code: "42501", expected: { state: "failed" } },
    { status: 503, code: "42501", expected: { state: "failed" } },
    { status: 503, code: "P0002", expected: { state: "failed" } },
    { status: 404, code: "PGRST202", expected: { state: "not_enabled" } },
  ])("returns the channel for temporary errors only ($status, $code)", async ({ status, code, expected }) => {
    rpc.mockImplementation(async (name: string) => name === "research_own_channel"
      ? { status, error: { code, message: "fixture error" } }
      : { status: 200, data: null, error: null });
    await expect(readBrainChannel(unscopedScope("science"))).resolves.toEqual(expected);
  });
});
