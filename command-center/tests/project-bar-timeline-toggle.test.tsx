// @vitest-environment jsdom
// The Canvas|Timeline toggle opens a page that answers "not open yet" unless projects (the Film Studio) are on. A toggle that leads
// there on every workspace is a link to a dead end, so it shows only when the Timeline has something to open.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { ProjectBar } from "../components/studio-canvas/StudioCanvas";

let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, scroll: _s, ...rest }: { href: string; children: ReactNode; scroll?: boolean }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/alpha${p}` }));
vi.mock("@/components/shell/ShellContext", () => ({ useShell: () => ({ operator: false, features: {}, tools: undefined }) }));

afterEach(() => {
  cleanup();
  search = new URLSearchParams();
  localStorage.clear();
});

describe("ProjectBar's workspace navigation", () => {
  it("is hidden on the canvas while projects are off, so it never leads to a closed page", () => {
    render(<ProjectBar filmStudio={false} inline view="canvas" />);
    expect(screen.queryByTestId("view-timeline")).toBeNull();
    expect(screen.queryByTestId("view-canvas")).toBeNull();
  });

  it("shows on the canvas when projects are on", () => {
    render(<ProjectBar filmStudio inline view="canvas" />);
    expect(screen.getByTestId("view-timeline")).toBeTruthy();
    expect(screen.getByTestId("view-canvas")).toBeTruthy();
  });

  it("stays on the Timeline page itself, so there is a way back to the canvas", () => {
    render(<ProjectBar filmStudio={false} inline view="timeline" />);
    expect(screen.getByTestId("view-canvas").getAttribute("href")).toBe("/alpha/studio");
  });

  it("opens the project chooser from a bare canvas even when this browser remembers someone else's film", () => {
    localStorage.setItem("ns.studio.timeline.film", "00000000-0000-4000-8000-000000000001");
    render(<ProjectBar filmStudio inline view="canvas" />);
    fireEvent.click(screen.getByTestId("project-switcher"));
    for (const name of ["menu-live", "view-live"])
      expect(screen.getByTestId(name).getAttribute("href")).toBe("/alpha/studio?view=live");
    for (const name of ["menu-timeline", "view-timeline"])
      expect(screen.getByTestId(name).getAttribute("href")).toBe("/alpha/studio?view=timeline");
  });

  it.each([
    ["film=00000000-0000-4000-8000-000000000001", "film=00000000-0000-4000-8000-000000000001"],
    ["run=56", "run=56"],
    ["channel=alpha&since=2026-11-29T03:00:00Z&hold=run_1", "channel=alpha&since=2026-11-29T03%3A00%3A00Z&hold=run_1"],
    ["liveBrief=00000000-0000-4000-8000-000000000002", "brain=00000000-0000-4000-8000-000000000002"],
  ])("uses the open context %s in both the project menu and segmented links", (input, target) => {
    search = new URLSearchParams(input + "&prompt=unsubmitted");
    render(<ProjectBar filmStudio inline view="canvas" />);
    fireEvent.click(screen.getByTestId("project-switcher"));
    for (const name of ["menu-live", "view-live"])
      expect(screen.getByTestId(name).getAttribute("href")).toBe("/alpha/studio?view=live&" + target);
    for (const name of ["menu-timeline", "view-timeline"])
      expect(screen.getByTestId(name).getAttribute("href")).toBe("/alpha/studio?view=timeline&" + target);
  });

  it("keeps the same film's scene in its menu and drops the scene when a different film is opened", () => {
    const film = "00000000-0000-4000-8000-000000000001";
    const scene = "00000000-0000-4000-8000-000000000002";
    const otherFilm = "00000000-0000-4000-8000-000000000003";
    search = new URLSearchParams({ film, scene });
    const { rerender } = render(<ProjectBar filmStudio inline view="timeline" filmId={film} />);
    fireEvent.click(screen.getByTestId("project-switcher"));
    expect(screen.getByTestId("menu-live").getAttribute("href")).toBe(`/alpha/studio?view=live&film=${film}&scene=${scene}`);
    rerender(<ProjectBar filmStudio inline view="timeline" filmId={otherFilm} />);
    expect(screen.getByTestId("view-live").getAttribute("href")).toBe(`/alpha/studio?view=live&film=${otherFilm}`);
  });

  it("keeps Live, Timeline and Canvas together when Film Studio is open", () => {
    const film = "00000000-0000-4000-8000-000000000001";
    render(<ProjectBar filmStudio inline view="timeline" filmId={film} />);
    expect(screen.getByTestId("view-live").getAttribute("href")).toBe(`/alpha/studio?view=live&film=${film}`);
    expect(screen.getByTestId("view-timeline").getAttribute("href")).toBe(`/alpha/studio?view=timeline&film=${film}`);
    expect(screen.getByTestId("view-canvas")).toBeTruthy();
    expect(screen.getByTestId("view-live").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("view-timeline").getAttribute("aria-current")).toBe("page");
  });
});
