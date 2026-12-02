// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import OwnerError from "@/app/owner/error";
import { I18nProvider } from "@/lib/i18n/context";
import { uz } from "@/lib/i18n/uz";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("retries the open Owner report and offers a return to the Owner overview", () => {
  const error = Object.assign(new Error("Private report details"), { digest: "123456" });
  const reset = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<I18nProvider locale="uz"><OwnerError error={error} reset={reset} /></I18nProvider>);

  const alert = within(screen.getByRole("alert"));
  expect(alert.getByRole("heading", { name: uz.ux.errorTitle })).toBeTruthy();
  expect(alert.queryByText(error.message)).toBeNull();
  expect(alert.getByRole("link", { name: uz.ux.errorHome }).getAttribute("href")).toBe("/owner");
  fireEvent.click(alert.getByRole("button", { name: uz.ux.errorRetry }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(reset).toHaveBeenCalledOnce();
});
