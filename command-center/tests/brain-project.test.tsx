import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrainProjectCard } from "@/components/brain/BrainDashboard";
import { ALL_CHANNELS, type ChannelScope } from "@/lib/channels";
import { coerceFilmList } from "@/lib/films";
import { I18nProvider } from "@/lib/i18n/context";
import { readBrainProject } from "@/lib/server/brain-project";

const { gate, mode, operator } = vi.hoisted(() => ({ gate: vi.fn(), mode: vi.fn(), operator: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/lib/server/films", () => ({ filmGate: gate, filmStudioMode: mode }));
vi.mock("@/lib/server/owner-view", () => ({ viewingAsOperator: operator }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (page: string) => `/science${page}` }));

const ORG = "a0000000-0000-4000-8000-000000000001";
const OTHER_ORG = "a0000000-0000-4000-8000-000000000002";
const FILM = "b0000000-0000-4000-8000-000000000001";
const row = { org_id: ORG, id: FILM, title: "Sky Atlas", channel_id: "science", status: "draft", language: "en", aspect: "16:9", target_seconds: 60 };
const scope: ChannelScope = { selection: "science", includeGlobal: false, orgChannelIds: ["science", "nature"] };

function table(data: unknown, error: unknown = null) {
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue({ data, error }),
  };
  const from = vi.fn(() => query);
  gate.mockResolvedValue({ ok: true, supabase: { from } });
  return { from, query };
}

beforeEach(() => {
  vi.resetAllMocks();
  mode.mockReturnValue("on");
});

describe("active Brain project read", () => {
  it("filters by workspace, channel and actionable status before taking the most recent row", async () => {
    const { from, query } = table([row]);
    await expect(readBrainProject(ORG, scope)).resolves.toMatchObject({ state: "ok", project: { id: FILM } });
    expect(from).toHaveBeenCalledWith("films");
    expect(query.eq.mock.calls).toEqual([["org_id", ORG], ["channel_id", "science"]]);
    expect(query.is).toHaveBeenCalledWith("archived_at", null);
    expect(query.in).toHaveBeenCalledWith("status", expect.arrayContaining(["draft", "running", "paused", "failed"]));
    expect(query.in.mock.calls[0][1]).not.toContain("archived");
    expect(query.order).toHaveBeenNthCalledWith(1, "updated_at", { ascending: false });
    expect(query.limit).toHaveBeenCalledWith(1);
    expect(query.abortSignal).toHaveBeenCalledOnce();
  });

  it("checks the selected workspace in the aggregate view and includes a workspace draft", async () => {
    const { query } = table([{ ...row, org_id: OTHER_ORG, channel_id: null }]);
    await expect(readBrainProject(OTHER_ORG, { ...scope, selection: ALL_CHANNELS })).resolves.toMatchObject({ state: "ok", project: { channelId: null } });
    expect(query.eq.mock.calls).toEqual([["org_id", OTHER_ORG]]);
  });

  it("does not fetch when the channel or beta mode is out of scope", async () => {
    const { from } = table([row]);
    await expect(readBrainProject(ORG, { ...scope, selection: "other-channel" })).resolves.toEqual({ state: "hidden" });
    mode.mockReturnValue("admins");
    operator.mockResolvedValue(false);
    await expect(readBrainProject(ORG, scope)).resolves.toEqual({ state: "hidden" });
    expect(gate).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("distinguishes an empty selection, a read failure, and a mismatched returned row", async () => {
    table([]);
    await expect(readBrainProject(ORG, scope)).resolves.toEqual({ state: "empty" });
    table(null, { code: "08006" });
    await expect(readBrainProject(ORG, scope)).resolves.toEqual({ state: "failed" });
    table([{ ...row, org_id: OTHER_ORG }]);
    await expect(readBrainProject(ORG, scope)).resolves.toEqual({ state: "failed" });
    table([{ ...row, channel_id: "nature" }]);
    await expect(readBrainProject(ORG, scope)).resolves.toEqual({ state: "failed" });
  });
});

describe("active Brain project card", () => {
  it("links an empty selection to the current channel’s Projects shelf", () => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en"><BrainProjectCard read={{ state: "empty" }} /></I18nProvider>,
    );
    expect(html).toContain('href="/science/studio?shelf=projects"');
    expect(html).toContain("Browse Studio projects");
    expect(html).toContain("No active Studio project in this selection.");
  });

  it.each(["hidden", "failed", "not_available"] as const)("does not offer the Projects shelf for %s reads", (state) => {
    const html = renderToStaticMarkup(
      <I18nProvider locale="en"><BrainProjectCard read={{ state }} /></I18nProvider>,
    );
    expect(html).not.toContain("/studio?shelf=projects");
    if (state === "hidden") expect(html).toBe("");
  });

  it.each([
    ["draft", `/science/create/projects/${FILM}`, "Open storyboard"],
    ["running", `/science/studio?view=live&amp;film=${FILM}`, "Open Live"],
    ["paused", `/science/studio?view=live&amp;film=${FILM}`, "Open Live"],
  ])("links a %s project to its appropriate Studio surface", (status, href, label) => {
    const [project] = coerceFilmList([{ ...row, status }]);
    const html = renderToStaticMarkup(
      <I18nProvider locale="en"><BrainProjectCard read={{ state: "ok", project }} /></I18nProvider>,
    );
    expect(html).toContain('data-state="ok"');
    expect(html).toContain(`href="${href}"`);
    expect(html).toContain("Sky Atlas");
    expect(html).toContain(label);
  });
});
