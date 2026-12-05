import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelCredentialRow, ChannelRow } from "@/lib/types";

/**
 * The account panel's connected accounts when a read underneath fails. A failed read must never look like "no
 * YouTube channel, connect one" or "not connected": the person would reconnect a channel that is fine, or believe a
 * workspace with channels has none (rule 5).
 */

const channelContext = vi.fn();
const tokenStatuses = vi.fn();
const orgContext = vi.fn();
const supabaseClient = vi.fn();

vi.mock("@/lib/channels-server", () => ({ getChannelContext: () => channelContext() }));
vi.mock("@/lib/server/channel-tokens", () => ({ fetchTokenStatuses: () => tokenStatuses() }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: () => orgContext() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => supabaseClient() }));

const { readConnectedAccountDetails } = await import("@/lib/connectedAccounts");
const { fetchSocialAccounts, readConnectedSocialAccounts } = await import("@/lib/server/social-accounts");

const channel = (id: string): ChannelRow => ({ channel_id: id, name: id, credential_ref: null } as unknown as ChannelRow);
const health = (id: string, status: string): ChannelCredentialRow =>
  ({ channel_id: id, provider: "youtube", status } as unknown as ChannelCredentialRow);

function socialTable(result: { data: unknown; error: { code?: string; message?: string } | null }) {
  const query = {
    select: () => query,
    eq: () => query,
    neq: () => query,
    order: () => query,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  return { from: () => query };
}

const context = (over: Record<string, unknown>) => ({
  channels: [],
  credentials: [],
  credentialsReadFailed: false,
  channelListFailed: false,
  ...over,
});

beforeEach(() => {
  channelContext.mockReset();
  tokenStatuses.mockReset();
  orgContext.mockReset();
  supabaseClient.mockReset();
  orgContext.mockResolvedValue({ supported: true, current: { id: "org-1" }, orgs: [], switchable: [] });
  supabaseClient.mockResolvedValue(socialTable({ data: [], error: null }));
});

describe("readConnectedAccountDetails: YouTube", () => {
  it("marks YouTube unavailable when the channel list could not be read, instead of 'no channel yet'", async () => {
    channelContext.mockResolvedValue(context({ channelListFailed: true }));
    const details = await readConnectedAccountDetails();
    expect(details.youtubeUnavailable).toBe(true);
    expect(details.accounts.filter((a) => a.platform === "youtube")).toEqual([]);
    expect(tokenStatuses).not.toHaveBeenCalled();
  });

  it("does not mark an empty workspace as unavailable", async () => {
    channelContext.mockResolvedValue(context({}));
    const details = await readConnectedAccountDetails();
    expect(details.youtubeUnavailable).toBe(false);
  });

  it("reports every channel without a conclusive answer as unknown when channel_token_status failed", async () => {
    channelContext.mockResolvedValue(
      context({ channels: [channel("UC_vault"), channel("UC_legacy")], credentials: [health("UC_legacy", "connected")] }),
    );
    tokenStatuses.mockResolvedValue({ available: false, readFailed: true, rows: [] });
    const details = await readConnectedAccountDetails();
    // Neither is "not connected": the Vault-only channel has nothing else to go on, and a health row cannot stand in
    // for a Vault row that might say revoked.
    expect(details.unavailableYoutubeChannelIds).toEqual(["UC_vault", "UC_legacy"]);
  });

  it("keeps a missing 0022 (no readFailed) as the legacy credential answer", async () => {
    channelContext.mockResolvedValue(context({ channels: [channel("UC1")] }));
    tokenStatuses.mockResolvedValue({ available: false, readFailed: false, rows: [] });
    const details = await readConnectedAccountDetails();
    expect(details.unavailableYoutubeChannelIds).toEqual([]);
  });
});

describe("readConnectedSocialAccounts", () => {
  it("is unavailable (a read failure) when the organization lookup failed", async () => {
    orgContext.mockResolvedValue({ supported: false, current: null, orgs: [], switchable: [], unavailable: true });
    expect(await readConnectedSocialAccounts()).toEqual({ available: false, accounts: [] });
  });

  it("is an honest empty list before 0018 (no organizations at all)", async () => {
    orgContext.mockResolvedValue({ supported: false, current: null, orgs: [], switchable: [] });
    expect(await readConnectedSocialAccounts()).toEqual({ available: true, accounts: [] });
  });

  it("shows a missing 0028 table as not set up, not as a read failure with Retry", async () => {
    supabaseClient.mockResolvedValue(socialTable({ data: null, error: { code: "42P01", message: "relation does not exist" } }));
    expect(await readConnectedSocialAccounts()).toEqual({ available: true, accounts: [] });
  });

  it("reports a real read error as unavailable", async () => {
    supabaseClient.mockResolvedValue(socialTable({ data: null, error: { code: "500", message: "boom" } }));
    expect(await readConnectedSocialAccounts()).toEqual({ available: false, accounts: [] });
  });

  it("treats a missing Supabase client as a permanent 'not set up', not a read to retry (as downloads do)", async () => {
    supabaseClient.mockResolvedValue(null);
    expect(await fetchSocialAccounts("org-1")).toEqual({ available: false, readFailed: false, rows: [] });
    // The account menu then shows the platforms' not-set-up placeholder, not "couldn't load" with a Retry loop.
    expect(await readConnectedSocialAccounts()).toEqual({ available: true, accounts: [] });
  });
});
