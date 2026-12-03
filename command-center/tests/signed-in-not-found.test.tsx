// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotFound from "@/app/not-found";
import { AppSkin } from "@/components/shell/AppSkin";
import { en } from "@/lib/i18n/en";
import { THEME_KEY } from "@/lib/theme";

const { cookies, getUser } = vi.hoisted(() => ({
  cookies: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies }));
vi.mock("@/lib/supabase/server", () => ({ getUser }));
vi.mock("@/lib/i18n/server", () => ({ getDictionary: async () => ({ t: en }) }));
vi.mock("@/components/legal/PublicShell", () => ({
  PublicShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

beforeEach(() => {
  vi.resetAllMocks();
  cookies.mockResolvedValue({ toString: () => "" });
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  localStorage.removeItem(THEME_KEY);
});

describe("the shared missing-page screen", () => {
  it("keeps the public page and skips the auth lookup for a guest", async () => {
    const page = renderToStaticMarkup(await NotFound());
    expect(page).toContain(en.site.notFound.title);
    expect(page).toContain('href="/pricing"');
    expect(getUser).not.toHaveBeenCalled();
  });

  it("requires a verified account for the dashboard recovery action", async () => {
    cookies.mockResolvedValue({ toString: () => "sb-test-auth-token.0=example" });
    getUser.mockResolvedValue(null);
    expect(renderToStaticMarkup(await NotFound())).toContain(en.site.notFound.title);

    getUser.mockResolvedValue({ id: "signed-in-test-user" });
    const page = renderToStaticMarkup(await NotFound());
    expect(page).toContain(en.site.notFound.privateTitle);
    expect(page).toContain(en.ux.errorHome);
    expect(page).toContain('href="/all-channels"');
    expect(page).not.toContain('href="/pricing"');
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
