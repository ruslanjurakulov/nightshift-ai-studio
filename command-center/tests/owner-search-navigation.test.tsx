// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerShell } from "@/components/owner-console/OwnerShell";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";

const security = "/owner/settings/tools/security";
const state = vi.hoisted(() => ({ pathname: "/owner/revenue", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("next/link", () => ({
  default: ({ onNavigate, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { onNavigate?: () => void }) => (
    <a {...props} onClick={(event) => { event.preventDefault(); onClick?.(event); onNavigate?.(); }} />
  ),
  useLinkStatus: () => ({ pending: false }),
}));

const renderConsole = () => <I18nProvider locale="en"><OwnerShell email={null}><h1>Owner page</h1></OwnerShell></I18nProvider>;

beforeEach(() => {
  state.pathname = "/owner/revenue";
  state.search = "";
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); } },
  });
});

afterEach(cleanup);

function selectSecurity(container: HTMLElement) {
  const controls = container.querySelector(".oc-header-controls") as HTMLElement;
  fireEvent.click(within(controls).getByRole("button", { name: en.ownerConsole.shell.search }));
  const dialog = screen.getByRole("dialog") as HTMLDialogElement;
  fireEvent.change(within(dialog).getByRole("searchbox"), { target: { value: "Security" } });
  const result = Array.from(dialog.querySelectorAll("a")).find((link) => link.getAttribute("href") === security);
  expect(result).toBeTruthy();
  fireEvent.click(result!);
  return dialog;
}

describe("Owner search result navigation", () => {
  it("keeps the chosen result available while loading and focuses main after navigation", () => {
    const { container, rerender } = render(renderConsole());
    const dialog = selectSecurity(container);
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector(`a[href="${security}"]`)).toBeTruthy();

    state.pathname = security;
    rerender(renderConsole());
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("waits for a query change and closes immediately when the selected page is already open", () => {
    state.pathname = security;
    state.search = "view=details";
    const { container, rerender } = render(renderConsole());
    const dialog = selectSecurity(container);
    expect(dialog.open).toBe(true);

    state.search = "";
    rerender(renderConsole());
    expect(dialog.open).toBe(false);
    expect(selectSecurity(container).open).toBe(false);
  });
});
