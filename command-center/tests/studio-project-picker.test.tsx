// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { StudioProjectPicker } from "../components/studio-hub/StudioProjectPicker";
import { studioTimelineEn as c } from "../lib/i18n/studio-timeline/en";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => "/alpha" + p }));
const first = { id: "0f000000-0000-4000-8000-00000000000f", title: "Toshkent", aspect: "16:9", language: "uz", status: "ready", targetSeconds: 30 };
const second = { ...first, id: "10000000-0000-4000-8000-00000000000f", title: "Atlas", status: "draft" };
const mount = (view: "live" | "timeline") => render(<I18nProvider locale="en"><StudioProjectPicker view={view} /></I18nProvider>);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("choosing a Studio project", () => {
  it.each(["live", "timeline"] as const)("keeps the chosen %s destination and offers a searchable project list", async (view) => {
    const fetcher = vi.fn(async () => Response.json({ films: [first, second] }));
    vi.stubGlobal("fetch", fetcher);
    mount(view);
    const list = await screen.findByRole("list");
    expect(within(list).getByRole("link", { name: /Toshkent/ }).getAttribute("href")).toBe(`/alpha/studio?view=${view}&film=${first.id}`);
    const search = screen.getByRole("textbox", { name: c.findProject });
    fireEvent.change(search, { target: { value: "  ATLAS" } });
    expect(within(list).getAllByRole("link")).toHaveLength(1);
    fireEvent.change(search, { target: { value: "absent" } });
    expect(screen.getByRole("status").textContent).toBe(c.pickNoResults);
    fireEvent.click(screen.getByRole("button", { name: c.clearProjectSearch }));
    expect(document.activeElement).toBe(search);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("distinguishes an unreadable list from a workspace with no projects and retries the read", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 502 })).mockResolvedValueOnce(Response.json({ films: [] }));
    vi.stubGlobal("fetch", fetcher);
    mount("live");
    fireEvent.click(await screen.findByRole("button", { name: c.retry }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(c.noSavedProjects));
    expect(screen.getByRole("link", { name: c.pickOpen }).getAttribute("href")).toBe("/alpha/create/projects");
  });
});
