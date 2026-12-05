// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { ExportButtons, PeriodPicker, PresentToggle } from "@/components/owner-analytics/Controls";

const route = vi.hoisted(() => ({
  path: "/owner/providers/tools/owner-analytics/costs",
  query: "",
  push: vi.fn(),
  refresh: vi.fn(),
  getUser: vi.fn(),
  signInWithPassword: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => route.path,
  useSearchParams: () => new URLSearchParams(route.query),
  useRouter: () => ({ push: route.push, refresh: route.refresh }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getUser: route.getUser, signInWithPassword: route.signInWithPassword } }),
}));

const copy = en.ownerAnalytics;

beforeEach(() => {
  route.push.mockReset();
  route.refresh.mockReset();
  route.getUser.mockReset();
  route.signInWithPassword.mockReset();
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

  async function openConfirmation() {
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    const dialog = await screen.findByRole("dialog", { name: copy.confirm });
    const field = within(dialog).getByLabelText(copy.password);
    const confirm = within(dialog).getByRole("button", { name: copy.confirm });
    fireEvent.change(field, { target: { value: "fixture-input" } });
    return { dialog, field, confirm };
  }

  function modelExport(query: string, present = false) {
    return (
      <I18nProvider locale="en">
        <ExportButtons what="usage.models" query={query} present={present} reauthMinutes={5} title="Jobs by model" formats={["csv"]} />
      </I18nProvider>
    );
  }

  function expiredExport() {
    const fetchMock = vi.fn(async () => Response.json({ error: "reauth_required" }, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    route.getUser.mockResolvedValue({ data: { user: { email: "qa@example.com", identities: [{ provider: "email" }] } }, error: null });
    return { fetchMock, ...render(modelExport("period=30d")) };
  }

  it("checks the password once and ignores a successful response after Escape", async () => {
    const { fetchMock } = expiredExport();
    let finish: (result: { error: null }) => void = () => {};
    route.signInWithPassword.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { dialog, field, confirm } = await openConfirmation();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(route.signInWithPassword).toHaveBeenCalledTimes(1));
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog).getByRole("status").textContent).toBe(copy.reauthChecking);

    fireEvent.keyDown(field, { key: "Escape" });
    await act(async () => finish({ error: null }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /CSV/ })));
  });

  it("clears password errors when the confirmation closes and reopens", async () => {
    expiredExport();
    route.signInWithPassword.mockResolvedValue({ error: { code: "invalid_credentials" } });
    const { dialog, field, confirm } = await openConfirmation();
    fireEvent.click(confirm);
    const error = await within(dialog).findByRole("alert");
    expect(error.textContent).toBe(copy.reauthFailed);
    expect(field.getAttribute("aria-describedby")).toBe(error.id);
    expect((field as HTMLInputElement).value).toBe("");

    fireEvent.click(within(dialog).getByRole("button", { name: copy.cancel }));
    const reopened = await openConfirmation();
    expect(within(reopened.dialog).queryByRole("alert")).toBeNull();
    expect(reopened.field.getAttribute("aria-invalid")).toBeNull();
  });

  const selectionChanges = [
    ["report period", "period=7d", false],
    ["presentation mode", "period=30d", true],
  ] as const;

  it.each(selectionChanges)("does not retry an old export when %s changes during confirmation", async (_setting, query, present) => {
    const { fetchMock, rerender } = expiredExport();
    let finish: (result: { error: null }) => void = () => {};
    route.signInWithPassword.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { confirm } = await openConfirmation();
    fireEvent.click(confirm);
    await waitFor(() => expect(route.signInWithPassword).toHaveBeenCalledTimes(1));

    rerender(modelExport(query, present));
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => finish({ error: null }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(selectionChanges)("aborts an old file request when %s changes and permits a new export", async (_setting, query, present) => {
    let finish: (response: Response) => void = () => {};
    const previous = new Promise<Response>(resolve => { finish = resolve; });
    const fetchMock = vi.fn<typeof fetch>()
      .mockReturnValueOnce(previous)
      .mockResolvedValueOnce(Response.json({ error: "reauth_required" }, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(modelExport("period=30d"));
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    const previousRequest = fetchMock.mock.calls[0][1];
    expect(previousRequest?.signal?.aborted).toBe(false);

    rerender(modelExport(query, present));
    expect(previousRequest?.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /CSV/ }));
    await screen.findByRole("dialog", { name: copy.confirm });
    await act(async () => finish(new Response("fixture")));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({ query });
    expect(screen.getByRole("dialog", { name: copy.confirm })).toBeTruthy();
  });
});
