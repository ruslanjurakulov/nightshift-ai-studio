// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { ExportButtons, PeriodPicker, PresentToggle } from "@/components/owner-analytics/Controls";

const route = vi.hoisted(() => ({
  path: "/owner/providers/tools/owner-analytics/costs",
  query: "",
  push: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.query),
  useRouter: () => ({ push: route.push, refresh: route.refresh }),
}));

const copy = en.ownerAnalytics;

beforeEach(() => {
  route.push.mockReset();
  route.refresh.mockReset();
  route.query = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Owner Analytics periods", () => {
  it("restores the custom controls from browser history and resets discarded date edits", () => {
    function picker(preset: "custom" | "7d", startDay: string, endDay: string) {
      return (
        <I18nProvider locale="en">
          <PeriodPicker preset={preset} startDay={startDay} endDay={endDay}
            compare={false} includeInternal={false} maxDay="2026-11-30" />
        </I18nProvider>
      );
    }

    route.query = "period=custom&start=2026-11-01&end=2026-11-12";
    const initial = picker("custom", "2026-11-01", "2026-11-12");
    const { rerender } = render(initial);
    fireEvent.change(screen.getByLabelText(copy.from), { target: { value: "2026-11-04" } });
    const sevenDays = screen.getByRole("button", { name: copy.preset7d });
    sevenDays.focus();
    fireEvent.click(sevenDays);
    expect(route.push).toHaveBeenCalledWith(`${route.path}?period=7d`, { scroll: false });
    route.query = "period=7d";
    const seven = picker("7d", "2026-11-24", "2026-11-30");
    rerender(seven);
    expect(screen.queryByLabelText(copy.from)).toBeNull();
    expect(document.activeElement).toBe(sevenDays);

    fireEvent.click(screen.getByRole("button", { name: copy.presetCustom }));
    expect((screen.getByLabelText(copy.from) as HTMLInputElement).value).toBe("2026-11-24");

    route.query = "period=custom&start=2026-11-01&end=2026-11-12";
    rerender(picker("custom", "2026-11-01", "2026-11-12"));
    expect(screen.getByRole("button", { name: copy.presetCustom }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText(copy.from) as HTMLInputElement).value).toBe("2026-11-01");
    expect((screen.getByLabelText(copy.to) as HTMLInputElement).value).toBe("2026-11-12");
    route.query = "period=7d";
    rerender(seven);
    expect(screen.queryByLabelText(copy.from)).toBeNull();
    expect(sevenDays.getAttribute("aria-pressed")).toBe("true");
  });
});

it("ignores repeat presentation requests, keeps focus, and allows retry after a failed save", async () => {
  let finish: (response: Response) => void = () => {};
  const firstRequest = new Promise<Response>(resolve => { finish = resolve; });
  const fetchMock = vi.fn().mockReturnValueOnce(firstRequest).mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  render(<I18nProvider locale="en"><PresentToggle on={false} /></I18nProvider>);
  const toggle = screen.getByRole("button", { name: copy.presentToggleOn });
  toggle.focus();
  fireEvent.click(toggle);
  fireEvent.click(toggle);

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByRole("status").textContent).toBe(copy.presentSaving);
  expect(document.activeElement).toBe(toggle);

  await act(async () => finish(new Response(null, { status: 503 })));
  expect(screen.getByRole("alert").textContent).toBe(copy.presentFailed);
  expect(toggle.getAttribute("aria-disabled")).toBeNull();
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(document.activeElement).toBe(toggle);

  fireEvent.click(toggle);
  await waitFor(() => expect(route.refresh).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.activeElement).toBe(toggle);
});

describe("Owner Analytics exports", () => {
  it.each([
    ["unauthenticated", "/login"],
    ["mfa_required", "/login/verify"],
  ])("keeps the report and filters after %s", async (error, pathname) => {
    route.query = "period=custom&start=2026-11-01&end=2026-11-12&compare=1&internal=1";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error }, { status: 401 })));
    render(
      <I18nProvider locale="en">
        <ExportButtons what="report.full" query={route.query} reauthMinutes={5} title={copy.reportFull} formats={["pdf"]} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    const link = await screen.findByRole("link", { name: copy.signInAgain });
    const url = new URL((link as HTMLAnchorElement).href);
    expect(url.pathname).toBe(pathname);
    expect(url.searchParams.get("next")).toBe(`${route.path}?${route.query}`);
  });
});
