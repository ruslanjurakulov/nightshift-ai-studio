// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { StudioProjectPicker } from "../components/studio-hub/StudioProjectPicker";
import { FILM_LIST_LIMIT } from "../lib/films";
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

  it.each(["live", "timeline"] as const)("finds a project outside the newest 100 in %s, then reuses that search list", async (view) => {
    const recent = Array.from({ length: FILM_LIST_LIMIT }, (_, i) => ({
      ...first, id: "30000000-0000-4000-8000-" + String(i).padStart(12, "0"), title: "Toshkent " + i,
    }));
    let release!: (value: Response) => void;
    const complete = new Promise<Response>((resolve) => { release = resolve; });
    const fetcher = vi.fn(async (url: string) => url === "/api/films?scope=all" ? complete : Response.json({ films: recent }));
    vi.stubGlobal("fetch", fetcher);
    mount(view);
    const search = await screen.findByRole("textbox", { name: c.findProject });
    search.focus();
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.change(search, { target: { value: "atlas" } });
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(c.pickNoResults)).toBeNull();
    expect(document.activeElement).toBe(search);
    release(Response.json({ films: [...recent, second] }));
    const old = await screen.findByRole("link", { name: /Atlas/ });
    expect(old.getAttribute("href")).toBe(`/alpha/studio?view=${view}&film=${second.id}`);
    fireEvent.change(search, { target: { value: "no match" } });
    expect(screen.getByRole("status").textContent).toBe(c.pickNoResults);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("includes older projects when a status filter is used without typing", async () => {
    const recent = Array.from({ length: FILM_LIST_LIMIT }, (_, i) => ({
      ...first, id: "30000000-0000-4000-8000-" + String(i).padStart(12, "0"),
    }));
    const fetcher = vi.fn(async (url: string) => Response.json({
      films: url.endsWith("?scope=all") ? [...recent, second] : recent,
    }));
    vi.stubGlobal("fetch", fetcher);
    mount("live");
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "draft" } });
    expect((await screen.findByRole("link", { name: /Atlas/ })).getAttribute("href")).toContain(second.id);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("combines status with Uzbek title search and opens a unique result from the keyboard", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ films: [
      { ...first, title: "Togʻ filmi", updatedAt: "2026-11-01T10:00:00Z" }, { ...second, title: "Togʻ filmi" },
    ] })));
    mount("timeline");
    const search = await screen.findByRole("textbox");
    fireEvent.change(search, { target: { value: "tog' filmi" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    fireEvent.change(screen.getByRole("combobox", { name: c.filterStatus }), { target: { value: "ready" } });
    const row = within(screen.getByRole("list")).getByRole("link");
    expect(row.getAttribute("href")).toContain(first.id);
    expect(row.querySelector("time")?.dateTime).toBe("2026-11-01T10:00:00Z");
    const click = vi.spyOn(row, "click").mockImplementation(() => {});
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    expect(click).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(click).toHaveBeenCalledOnce();
    fireEvent.change(search, { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: c.resetFilters }));
    expect(document.activeElement).toBe(search);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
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
