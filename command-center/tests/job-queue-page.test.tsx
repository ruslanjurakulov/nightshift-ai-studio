// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import JobsPage from "@/app/(app)/[channel]/jobs/page";
import { I18nProvider } from "@/lib/i18n/context";
import { PublicI18nProvider } from "@/lib/i18n/public-context";
import { publicDictionary } from "@/lib/i18n/public";
import { en } from "@/lib/i18n/en";
import { unscopedScope } from "@/lib/channels";

const { refresh, createClient, read } = vi.hoisted(() => ({ refresh: vi.fn(), createClient: vi.fn(), read: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/channels-server", () => ({ getChannelScope: async () => unscopedScope() }));
vi.mock("@/lib/i18n/server", () => ({ getDictionary: async () => ({ t: en, locale: "en" }) }));

async function open() {
  render(<PublicI18nProvider locale="en" t={publicDictionary(en)}><I18nProvider locale="en">{await JobsPage()}</I18nProvider></PublicI18nProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  createClient.mockResolvedValue({ from: () => ({ select: () => ({ order: () => ({ limit: read }) }) }) });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("job queue read states", () => {
  it.each(["read error", "missing client", "thrown request"])("has retry and withholds numeric summaries on %s", async (kind) => {
    if (kind === "read error") read.mockResolvedValue({ data: null, error: { message: "unavailable" } });
    if (kind === "missing client") createClient.mockResolvedValue(null);
    if (kind === "thrown request") read.mockRejectedValue(new Error("unavailable"));

    await open();
    expect(screen.getByRole("heading", { level: 1, name: en.jobs.title })).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText(en.jobs.dbErr)).toBeTruthy();
    fireEvent.click(within(alert).getByRole("button", { name: en.common.retry }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText(en.jobs.noneActive)).toBeNull();
    expect(screen.queryByText(en.jobs.empty)).toBeNull();
  });

  it("shows the empty state and zero counts only after a successful read", async () => {
    read.mockResolvedValue({ data: [], error: null });
    await open();
    expect(screen.getByText(en.jobs.empty)).toBeTruthy();
    expect(screen.getByText(en.jobs.noneActive)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports actual queued events and leaves unrecognized statuses and invalid dates unknown", async () => {
    read.mockResolvedValue({
      error: null,
      data: [
        { job_id: "finished-example", ts: "2026-12-01T12:02:00Z", status: "success", event: "finished" },
        { job_id: "waiting-example", ts: "2026-12-01T12:01:00Z", status: "queued", event: "waiting" },
        { job_id: "unknown-example", ts: "timestampless", status: null, event: "reported" },
        { job_id: "finished-example", ts: "invalid", status: "running", event: "first" },
      ],
    });
    await open();

    const table = screen.getByRole("table");
    const row = (name: string) => within(within(table).getByRole("row", { name: new RegExp(name) }));
    expect(row("waiting-example").getByText(en.status.queued)).toBeTruthy();
    expect(row("unknown-example").getByText(en.status.unknown)).toBeTruthy();
    expect(row("finished-example").getAllByRole("cell")[5].textContent).toBe(en.common.dash);
  });
  it("shows a dash for a job whose start may be cut off by the 500-event window", async () => {
    const filler = Array.from({ length: 496 }, (_, i) => ({
      job_id: `other-${i}`, ts: new Date(Date.parse("2026-12-01T11:00:00Z") + i * 1000).toISOString(), status: "running", event: "step",
    })).reverse();
    read.mockResolvedValue({
      error: null,
      data: [
        { job_id: "cut-example", ts: "2026-12-01T12:30:00Z", status: "success", event: "finished" },
        { job_id: "whole-example", ts: "2026-12-01T12:20:00Z", status: "success", event: "finished" },
        { job_id: "whole-example", ts: "2026-12-01T12:10:00Z", status: "running", event: "started" },
        ...filler,
        // The oldest event the window holds: earlier events of this job may be past the limit.
        { job_id: "cut-example", ts: "2026-12-01T10:00:00Z", status: "running", event: "step" },
      ],
    });
    await open();
    const table = screen.getByRole("table");
    const row = (name: string) => within(within(table).getByRole("row", { name: new RegExp(name) }));
    expect(row("cut-example").getAllByRole("cell")[5].textContent).toBe(en.common.dash);
    expect(row("whole-example").getAllByRole("cell")[5].textContent).toBe("10m 0s");
    // A full 500-row table in jsdom: under a parallel full run it can pass the default 5 s.
  }, 30_000);
});
