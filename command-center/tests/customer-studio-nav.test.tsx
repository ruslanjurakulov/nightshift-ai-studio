// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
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

function open(page: string, operator = false, aiChat = false) {
  url = new URL(page, "https://example.com");
  render(
    <I18nProvider locale="en">
      <ShellProvider operator={operator} features={{ ...NO_NAV_FEATURES, aiChat }}>
        <CustomerStudioNav />
      </ShellProvider>
    </I18nProvider>,
  );
}

describe("Studio section navigation", () => {
  it("keeps creation and the customer's work reachable in the selected channel", () => {
    open("/chronos/library?folder=saved");
    const nav = within(screen.getByRole("navigation", { name: "Studio navigation" }));
    expect(nav.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/chronos/studio", "/chronos/create", "/chronos/studio?shelf=projects", "/chronos/library", "/chronos/trends",
    ]);
    expect(nav.getByRole("link", { current: "page" }).getAttribute("href")).toBe("/chronos/library");
    expect(nav.getByRole("link", { name: "Templates" }).getAttribute("href")).toBe("/chronos/trends");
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
    ["/chronos/studio", true, false],
    ["/chronos/library", true, false],
    ["/chronos/brain", false, false],
    ["/chronos/studio?ai=new", false, true],
  ] as const)("keeps the Studio strip out of %s for operator=%s and aiChat=%s", (page, operator, aiChat) => {
    open(page, operator, aiChat);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
