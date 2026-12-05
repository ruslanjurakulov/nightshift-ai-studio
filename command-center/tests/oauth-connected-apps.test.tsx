// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a> }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc }) }));
vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("@/lib/i18n/en");
  return { useI18n: () => ({ t: en, locale: "en" }) };
});

import { ConnectedApps } from "@/components/developers/ConnectedApps";

afterEach(() => {
  cleanup();
  rpc.mockReset();
  vi.restoreAllMocks();
});

describe("Connected apps", () => {
  it("retries a temporary list failure and moves focus to the loaded section", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "test_unavailable" } });
    rpc.mockResolvedValueOnce({ data: [], error: null });
    render(<ConnectedApps />);

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Couldn't load your connected apps. Try again.");
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText(/No apps are connected/)).toBeTruthy();
    expect(rpc.mock.calls).toEqual([["oauth_my_grants"], ["oauth_my_grants"]]);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Connected apps" }));
  });

  it("keeps the edited limit and save focus after a refused update", async () => {
    rpc.mockResolvedValueOnce({
      data: [{
        id: "g1", client_name: "Sample app", redirect_uris: ["https://example.com/cb"], scopes: ["videos:read"],
        created_at: "2026-10-01T00:00:00Z", last_used_at: null, monthly_limit_credits: 100, spent_this_month_credits: 0, status: "active",
      }],
      error: null,
    });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "test_unavailable" } });
    render(<ConnectedApps />);

    const limit = await screen.findByRole("textbox", { name: /Monthly limit/ });
    const save = screen.getByRole("button", { name: "Save limit" });
    fireEvent.change(limit, { target: { value: "125" } });
    save.focus();
    fireEvent.click(save);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(save);
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "That did not work. Nothing was changed. Try again.");
    expect(rpc.mock.calls.filter(([name]) => name === "oauth_set_grant_limit")).toHaveLength(1);
    expect(limit).toHaveProperty("value", "125");
    expect(document.activeElement).toBe(save);
  });

  it("the Disconnect confirmation names the app as cleaned text, never its raw characters", async () => {
    rpc.mockImplementation(async (fn: string) =>
      fn === "oauth_my_grants"
        ? {
            data: [{ id: "g1", client_name: "Evil‮ gnp.exe​ App", redirect_uris: ["https://a.example.com/cb"], scopes: ["videos:read"], created_at: "2026-10-01T00:00:00Z", last_used_at: null, monthly_limit_credits: 100, spent_this_month_credits: 0, status: "active" }],
            error: null,
          }
        : { data: true, error: null },
    );
    // The confirmation is the shared sheet (never window.confirm, which embedded browsers swallow).
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ConnectedApps />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("alertdialog");
    const shown = dialog.textContent ?? "";
    expect(shown).toContain("Evil gnp.exe App");
    expect(shown).not.toMatch(/[‮​]/);
    expect(confirm).not.toHaveBeenCalled();
    // Cancel revokes nothing.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(rpc).not.toHaveBeenCalledWith("oauth_revoke_grant", expect.anything());
    // Confirming revokes once, however many times the key is tapped.
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    const again = await screen.findByRole("alertdialog");
    const key = within(again).getByRole("button", { name: "Disconnect" });
    fireEvent.click(key);
    fireEvent.click(key);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("oauth_revoke_grant", { p_grant: "g1" }));
    expect(rpc.mock.calls.filter((c) => c[0] === "oauth_revoke_grant")).toHaveLength(1);
  });
});
