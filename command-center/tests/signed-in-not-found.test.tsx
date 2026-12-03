// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NotFound from "@/app/not-found";
import { AppSkin } from "@/components/shell/AppSkin";
import { en } from "@/lib/i18n/en";
import { THEME_KEY } from "@/lib/theme";

vi.mock("@/lib/i18n/server", () => ({ getDictionary: async () => ({ t: en }) }));
vi.mock("@/components/legal/PublicShell", () => ({
  PublicShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

afterEach(() => {
  cleanup();
  document.cookie = "sb-test-auth-token.0=; Max-Age=0; path=/";
  delete document.documentElement.dataset.theme;
  localStorage.removeItem(THEME_KEY);
});

describe("the shared missing-page screen", () => {
  it("shows the existing public links to a guest", async () => {
    render(await NotFound());
    expect(screen.getByRole("heading", { name: en.site.notFound.title })).toBeTruthy();
    expect(screen.getByRole("link", { name: en.site.notFound.pricing }).getAttribute("href")).toBe("/pricing");
  });

  it("offers one recovery link when the browser has a session hint", async () => {
    document.cookie = "sb-test-auth-token.0=example; path=/";
    render(await NotFound());
    const content = within(screen.getByRole("main"));
    expect(content.getByRole("heading", { name: en.site.notFound.privateTitle })).toBeTruthy();
    const links = content.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toBe(en.ux.errorHome);
    expect(links[0].getAttribute("href")).toBe("/all-channels");
  });

  it("restores a saved theme when the error document has no root theme", () => {
    localStorage.setItem(THEME_KEY, "light");
    const view = render(<AppSkin restoreTheme />);
    expect(document.documentElement.dataset.theme).toBe("light");
    view.unmount();

    document.documentElement.dataset.theme = "dark";
    render(<AppSkin restoreTheme />);
    expect(document.documentElement.dataset.theme).toBe("dark");
  });
});
