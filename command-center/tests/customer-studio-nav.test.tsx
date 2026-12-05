// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CustomerStudioNav } from "@/components/navigation/CustomerStudioNav";
import { ShellProvider } from "@/components/shell/ShellContext";
import { I18nProvider } from "@/lib/i18n/context";
import { NO_NAV_FEATURES } from "@/lib/navigation";

let url = new URL("https://example.com/chronos/studio");
vi.mock("next/navigation", () => ({
  usePathname: () => url.pathname,
  useSearchParams: () => url.searchParams,
  useRouter: () => ({ refresh: vi.fn() }),
}));

afterEach(cleanup);

function open(page: string, operator = false, aiChat = false, filmStudio = false) {
  url = new URL(page, "https://example.com");
  render(
    <I18nProvider locale="en">
      <ShellProvider operator={operator} features={{ ...NO_NAV_FEATURES, aiChat, filmStudio }}>
        <CustomerStudioNav />
      </ShellProvider>
    </I18nProvider>,
  );
}

describe("Studio section navigation", () => {
  it("keeps creation and the customer's work reachable in the selected channel", () => {
    open("/chronos/library?folder=saved");
    const workspaceNav = screen.getByRole("navigation", { name: "Studio navigation" });
    expect(workspaceNav.hasAttribute("data-workbench")).toBe(false);
    const nav = within(workspaceNav);
    expect(nav.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/chronos/studio", "/chronos/create", "/chronos/studio?shelf=projects", "/chronos/library", "/chronos/trends",
    ]);
    expect(nav.getByRole("link", { current: "page" }).getAttribute("href")).toBe("/chronos/library");
    expect(nav.getByRole("link", { name: "Templates" }).getAttribute("href")).toBe("/chronos/trends");
  });

  it("keeps a pinned scene visible in all three primary destinations, but never on a channel run", () => {
    const scene = "a0000000-0000-4000-8000-000000000024";
    open(`/nova/studio?view=live&film=${film}&scene=${scene}`, false, true, true);
    for (const name of ["Canvas", "Live view", "Timeline"]) {
      const href = screen.getByRole("link", { name }).getAttribute("href")!;
      expect(new URL(href, url).searchParams.get("scene")).toBe(scene);
    }
    cleanup();
    open(`/nova/studio?view=live&run=56&scene=${scene}`, false, true, true);
    expect(screen.getByRole("link", { name: "Timeline" }).getAttribute("href")).toBe("/nova/studio?view=timeline&run=56");
  });

  it.each([
    ["/nova/studio", "/nova/studio"],
    ["/nova/studio?shelf=projects", "/nova/studio?shelf=projects"],
    ["/nova/editor/123", "/nova/studio?shelf=projects"],
    ["/nova/create/projects/123", "/nova/studio?shelf=projects"],
    ["/nova/editor/image/123", "/nova/library"],
    ["/nova/create?tool=t2i", "/nova/create"],
  ])("highlights the destination for %s", (page, expected) => {
    open(page);
    expect(screen.getByRole("link", { current: "page" }).getAttribute("href")).toBe(expected);
  });

  it.each([
    ["/nova/library", true],
    ["/nova/trends", true],
    ["/nova/create?tool=t2i", true],
    ["/nova/studio", false],
    ["/nova/studio?shelf=projects", true],
    ["/nova/studio?shelf=videos", true],
    ["/nova/studio?view=timeline", false],
    ["/nova/videos/run-123", true],
    ["/nova/editor/image/123", false],
    ["/nova/create/projects/123", false],
  ] as const)("scopes narrow standalone navigation at %s", (page, compact) => {
    open(page);
    const bar = screen.getByRole("navigation").querySelector(".studio-workspace-bar");
    expect(bar?.hasAttribute("data-compact-destinations")).toBe(compact);
  });

  it.each(["projects", "videos"])("keeps the Canvas link and the selected group on the %s shelf", async (shelf) => {
    open(`/nova/studio?shelf=${shelf}`);
    const nav = within(screen.getByRole("navigation", { name: "Studio navigation" }));
    expect(nav.getByRole("link", { name: "Canvas" }).getAttribute("href")).toBe("/nova/studio");
    fireEvent.click(nav.getByRole("button", { name: /Projects.*Studio navigation/ }));

    const popup = await screen.findByRole("dialog", { name: "Studio navigation" });
    expect(popup.hasAttribute("data-shelf")).toBe(true);
    expect(within(popup).getByRole("link", { current: "page" }).getAttribute("href")).toBe("/nova/studio?shelf=projects");
    expect(within(popup).getByRole("link", { name: "Library" }).getAttribute("href")).toBe("/nova/library");
    expect(within(popup).getByRole("link", { name: "Templates" }).getAttribute("href")).toBe("/nova/trends");
  });

  const film = "17000000-0000-4000-8000-000000000009";
  it.each([
    [`/nova/studio?view=timeline&film=${film}`, "Timeline"],
    [`/nova/studio?view=live&film=${film}`, "Live view"],
    [`/nova/studio?film=${film}`, "Canvas"],
  ])("keeps the same project across workspaces at %s", (url, current) => {
    open(url, false, false, true);
    const workspaceNav = screen.getByRole("navigation");
    expect(workspaceNav.hasAttribute("data-workbench")).toBe(true);
    const nav = within(workspaceNav);
    expect(nav.getByRole("link", { current: "page" }).textContent).toBe(current);
    expect(nav.getByRole("link", { name: "Canvas" }).getAttribute("href")).toBe(`/nova/studio?film=${film}`);
    expect(nav.getByRole("link", { name: "Live view" }).getAttribute("href")).toBe(`/nova/studio?view=live&film=${film}`);
    expect(nav.getByRole("link", { name: "Timeline" }).getAttribute("href")).toBe(`/nova/studio?view=timeline&film=${film}`);
  });

  it("leaves the storyboard's save-aware project links in charge of opening another view", () => {
    open(`/nova/create/projects/${film}`, false, false, true);
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Projects");
    expect(screen.queryByRole("link", { name: "Timeline" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Live view" })).toBeNull();
  });

  it("allows a channel-run viewer to return to Live from Canvas with film projects switched off", () => {
    open("/nova/studio?run=31");
    expect(screen.getByRole("link", { name: "Live view" }).getAttribute("href")).toBe("/nova/studio?view=live&run=31");
    expect(screen.queryByRole("link", { name: "Timeline" })).toBeNull();
  });

  it.each([
    ["run=456", "run=456"],
    ["channel=qa&since=2026-11-28T01:00:00Z&hold=run-3", "channel=qa&since=2026-11-28T01%3A00%3A00Z&hold=run-3"],
    [`brain=${film}`, `brain=${film}`],
  ])("preserves the Live target %s without carrying a prompt into another view", (target, encoded) => {
    open(`/nova/studio?view=live&${target}&prompt=private`, false, true, true);
    expect(screen.getByRole("link", { name: "Timeline" }).getAttribute("href")).toBe(`/nova/studio?view=timeline&${encoded}`);
  });

  it("returns from a live brief to the canvas and keeps a way back to the same conversation's Live view", () => {
    open(`/nova/studio?view=live&brain=${film}`, false, true);
    const canvas = screen.getByRole("link", { name: "Canvas" }).getAttribute("href")!;
    expect(canvas).toBe(`/nova/studio?liveBrief=${film}`);
    cleanup();
    open(canvas, false, true);
    expect(screen.getByRole("link", { current: "page" }).textContent).toBe("Canvas");
    expect(screen.getByRole("link", { name: "Live view" }).getAttribute("href")).toBe(`/nova/studio?view=live&brain=${film}`);
  });

  it("does not offer a closed film studio and keeps a directly opened Live run identifiable", () => {
    open("/nova/studio?view=live&run=11");
    expect(screen.getByRole("link", { current: "page" }).getAttribute("href")).toBe("/nova/studio?view=live&run=11");
    expect(screen.queryByRole("link", { name: "Timeline" })).toBeNull();
  });

  it("makes all destinations reachable in the compact navigator and closes it with Escape", async () => {
    open("/nova/library", false, false, true);
    const trigger = screen.getByRole("button", { name: /Library.*Studio navigation/ });
    fireEvent.click(trigger);
    const popup = await screen.findByRole("dialog", { name: "Studio navigation" });
    expect(within(popup).getByRole("link", { name: "Library", current: "page" })).toBeTruthy();
    expect(within(popup).getByRole("link", { name: "Templates" }).getAttribute("href")).toBe("/nova/trends");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["/chronos/studio", true, false],
    ["/chronos/library", true, false],
    ["/chronos/brain", false, false],
    ["/chronos/studio?ai=new", false, true],
  ] as const)("keeps the Studio strip out of %s for operator=%s and aiChat=%s", (page, operator, aiChat) => {
    open(page, operator, aiChat);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
