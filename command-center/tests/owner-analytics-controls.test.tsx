// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { ExportButtons, PeriodPicker } from "@/components/owner-analytics/Controls";

const route = vi.hoisted(() => ({
  path: "/owner/providers/tools/owner-analytics/costs",
  query: "",
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.query),
  useRouter: () => ({ push: route.push }),
}));

const copy = en.ownerAnalytics;

beforeEach(() => {
  route.push.mockReset();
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
