// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";

const push = vi.fn();
const refresh = vi.fn();
const signOut = vi.fn(async () => ({ error: null }));
let pathname = "/chronos/home";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push, refresh, back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signOut } }) }));
vi.mock("@/components/navigation/NavigationProvider", () => ({
  useNavigation: () => ({ canGoBack: () => false, goBack: vi.fn(), channelName: () => null, showChannel: false }),
}));
// The operator bar's event feed reads Supabase; this test is about the account button beside it.
vi.mock("@/components/NotificationsCenter", () => ({ NotificationsCenter: () => null }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}`, useChannelSlug: () => "chronos" }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { SideNav } from "@/components/SideNav";
import { Header } from "@/components/Header";
import { AccountMenu } from "@/components/account/AccountMenu";
import { AccountSection } from "@/components/account/AccountSection";
import { ShellProvider } from "@/components/shell/ShellContext";

const en = dictionaries.en;
const EMAIL = "ana.k@example.com";

const SUMMARY = {
  email: EMAIL,
  plan: { kind: "plan", id: "creator", name: "Creator", isDefault: false, status: "active", periodEnd: null, cancelAtPeriodEnd: false },
  credits: { available: 1240, reserved: 0, spent: 10, fromPlan: 1240, fromTopups: 0 },
  accounts: [{ platform: "youtube", id: "UC1", name: "Night Owl", avatarUrl: null, connected: true }],
  connectable: { instagram: false, tiktok: false },
};

const wrap = (ui: ReactNode) => <I18nProvider locale="en">{ui}</I18nProvider>;

beforeEach(() => {
  pathname = "/chronos/home";
  push.mockClear();
  refresh.mockClear();
  signOut.mockClear();
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => SUMMARY })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the account is the customer's top-bar avatar below lg", () => {
  it("has one account button, named by what it does, wrapped so it hides from lg where the sidebar card is the account", () => {
    render(wrap(<Header operator={false} credits={null} email={EMAIL} />));
    const button = screen.getByRole("button", { name: en.account.open });
    expect(button.closest(".lg\\:hidden")).not.toBeNull();
    // The e-mail is a tooltip at most, never the button's name.
    expect(button.getAttribute("aria-label")).toBe(en.account.open);
  });

  it("is still the operator's last control on the console bar", () => {
    render(wrap(<Header operator credits={null} email={EMAIL} />));
    expect(screen.getByRole("button", { name: en.account.open })).toBeTruthy();
  });

  it.each([false, true])("shows the Brain and Channels account shortcuts only in the operator frame (%s)", async (operator) => {
    render(wrap(
      <ShellProvider operator={operator}>
        <Header operator={operator} credits={null} email={EMAIL} />
      </ShellProvider>,
    ));
    fireEvent.click(screen.getByRole("button", { name: en.account.open }));
    const account = within(await screen.findByRole("dialog"));
    expect(account.queryByRole("link", { name: en.nav.brain })?.getAttribute("href") ?? null).toBe(operator ? "/chronos/brain" : null);
    expect(account.queryByRole("link", { name: en.nav.channels })?.getAttribute("href") ?? null).toBe(operator ? "/chronos/channels" : null);
  });

  it("puts + New project on the bar as a link to the projects shelf: nothing is made or spent by it", () => {
    render(wrap(<Header operator={false} credits={null} email={EMAIL} />));
    const link = screen.getByTestId("topbar-new-project");
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/chronos/studio?shelf=projects");
    expect(link.textContent).toContain(en.customerApp.shell.newProject);
  });
});

describe("the bottom bar adds Home to the customer's rail destinations", () => {
  it.each([false, true])("draws the expected links with the AI flag set to %s, and keeps the avatar in the header", (aiChat) => {
    render(wrap(
      <ShellProvider operator={false} features={{ adsFactory: false, characterStudio: false, aiChat }}>
        <SideNav email={EMAIL} plan={null} />
      </ShellProvider>,
    ));
    const bar = screen.getByRole("navigation", { name: en.nav.menu });
    const links = within(bar).getAllByRole("link");
    const names = [en.nav.home, en.nav.studio, ...(aiChat ? [en.nav.nightshiftAi] : []), en.nav.brain];
    expect(links).toEqual(names.map((name) => within(bar).getByRole("link", { name })));
    const rail = en.studioCanvas.rail;
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      [en.nav.home, "/chronos/home"],
      [rail.studio, "/chronos/studio"],
      ...(aiChat ? [[rail.nightshiftAi, "/chronos/studio?ai=new"]] : []),
      [rail.brain, "/chronos/brain"],
    ]);
    expect(within(bar).queryByRole("button", { name: en.account.open })).toBeNull();
    expect(bar.innerHTML).not.toContain(EMAIL);
  });
});

describe("Settings → Account", () => {
  it("shows the e-mail, the plan, the connected accounts, language, theme and sign out", async () => {
    render(wrap(<AccountSection email={EMAIL} />));
    const section = screen.getByRole("region", { name: en.account.title });
    expect(within(section).getByTestId("account-email").textContent).toBe(EMAIL);
    await waitFor(() => expect(within(section).getByTestId("account-plan").textContent).toContain("Creator"));
    expect(within(section).getByText("Night Owl")).toBeTruthy();
    expect(within(section).getByRole("combobox", { name: en.common.language })).toBeTruthy();
    expect(within(section).getByRole("button", { name: new RegExp(`^${en.common.theme}`) })).toBeTruthy();
    expect(within(section).getByRole("button", { name: en.common.signOut })).toBeTruthy();
    expect(within(section).queryByTestId("account-switcher")).toBeNull();
    expect(fetch).toHaveBeenCalledWith("/api/account", { cache: "no-store", signal: expect.any(AbortSignal) });
  });

  it("lets the platform owner return to Owner Command from Settings below lg", async () => {
    render(wrap(
      <ShellProvider operator={false} ownerSwitch>
        <AccountSection email={EMAIL} />
      </ShellProvider>,
    ));
    const accounts = screen.getByRole("list", { name: en.ownerConsole.switcher.title });
    expect(accounts.closest(".lg\\:hidden")).toBeTruthy();
    expect(within(accounts).getByRole("button", { current: true }).getAttribute("data-account")).toBe("user");
    expect(within(accounts).getAllByRole("button").some(button => button.getAttribute("data-account") === "owner")).toBe(true);
    await waitFor(() => expect(screen.getByTestId("account-plan").textContent).toContain("Creator"));
  });

  it("leaves account details unknown on failure and keeps focus through a retry", async () => {
    let finish: (response: Response) => void = () => {};
    const reply = new Promise<Response>((resolve) => { finish = resolve; });
    const read = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockReturnValueOnce(reply);
    vi.stubGlobal("fetch", read);
    render(wrap(<AccountSection email={null} />));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(en.account.loadFailed));
    expect(screen.getByTestId("account-email").textContent).toBe(en.common.dash);
    expect(screen.getByTestId("account-plan").textContent).toBe(en.common.dash);
    expect(screen.queryByText(en.account.comingSoon)).toBeNull();

    const retry = screen.getByRole("button", { name: en.common.retry });
    retry.focus();
    fireEvent.click(retry);
    expect(retry.textContent).toBe(en.account.loading);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(read).toHaveBeenCalledTimes(2);

    await act(async () => { finish(Response.json(SUMMARY)); });
    expect(screen.getByText("Night Owl")).toBeTruthy();
    expect(screen.getByRole("button", { name: en.account.refreshDetails })).toBe(retry);
    expect(document.activeElement).toBe(retry);
  });

  it("hides an earlier balance during a failed account menu refresh", async () => {
    const read = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(SUMMARY))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", read);
    render(wrap(<AccountMenu email={EMAIL} />));
    fireEvent.click(screen.getByRole("button", { name: en.account.open }));
    const panel = within(screen.getByRole("dialog"));
    await panel.findByText("1,240", { exact: true });
    const refreshDetails = panel.getByRole("button", { name: en.account.refreshDetails });
    fireEvent.click(refreshDetails);
    expect(panel.queryByText("1,240", { exact: true })).toBeNull();
    await panel.findByRole("status");
    expect(panel.queryByText("1,240", { exact: true })).toBeNull();
    expect(panel.queryByText(en.account.comingSoon)).toBeNull();
    expect(panel.getByRole("button", { name: en.common.retry })).toBe(refreshDetails);
  });

  it("keeps successful account details visible when Instagram and TikTok need a retry", async () => {
    const read = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        ...SUMMARY,
        connectable: { instagram: true, tiktok: true },
        socialAccountsUnavailable: true,
      }))
      .mockResolvedValueOnce(Response.json({
        ...SUMMARY,
        accounts: [...SUMMARY.accounts, { platform: "tiktok", id: "t1", name: "TikTok Account", avatarUrl: null, connected: true }],
      }));
    vi.stubGlobal("fetch", read);
    render(wrap(<AccountSection email={EMAIL} />));

    const section = within(screen.getByRole("region", { name: en.account.title }));
    await section.findByText(en.account.socialAccountsLoadFailed);
    expect(section.getByTestId("account-plan").textContent).toContain("Creator");
    expect(section.getByText("Night Owl")).toBeTruthy();
    expect(section.queryByText(en.account.comingSoon)).toBeNull();
    expect(section.queryByRole("link", { name: en.account.connect })).toBeNull();
    expect(section.queryByRole("button", { name: en.account.connect })).toBeNull();

    const retry = section.getByRole("button", { name: en.common.retry });
    retry.focus();
    fireEvent.click(retry);
    await section.findByText("TikTok Account");
    expect(section.queryByText(en.account.socialAccountsLoadFailed)).toBeNull();
    expect(section.getByRole("button", { name: en.account.refreshDetails })).toBe(retry);
    expect(document.activeElement).toBe(retry);
  });

  it("never says 'no YouTube channel' or offers Connect when the channel list could not be read", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...SUMMARY, accounts: [], youtubeUnavailable: true })));
    render(wrap(<AccountMenu email={EMAIL} />));
    fireEvent.click(screen.getByRole("button", { name: en.account.open }));
    const panel = within(screen.getByRole("dialog"));
    await panel.findByText(en.account.youtubeConnectionsLoadFailed);
    expect(panel.queryByText(en.account.noYoutube)).toBeNull();
    const youtube = within(panel.getByText("YouTube").closest("li")!);
    expect(youtube.queryByRole("link", { name: en.account.connect })).toBeNull();
    expect(panel.getByRole("button", { name: en.common.retry })).toBeTruthy();
  });

  it("keeps a YouTube channel visible with an unknown connection until retry succeeds", async () => {
    const tiktok = { platform: "tiktok", id: "t1", name: "TikTok Account", avatarUrl: null, connected: true };
    const known = { ...SUMMARY.accounts[0], id: "UC2", name: "Second YouTube Channel" };
    const read = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({
        ...SUMMARY,
        accounts: [{ ...SUMMARY.accounts[0], connected: false }, known, tiktok],
        unavailableYoutubeChannelIds: ["UC1"],
      }))
      .mockResolvedValueOnce(Response.json({ ...SUMMARY, accounts: [...SUMMARY.accounts, known, tiktok] }));
    vi.stubGlobal("fetch", read);
    render(wrap(<AccountMenu email={EMAIL} />));
    fireEvent.click(screen.getByRole("button", { name: en.account.open }));
    const panel = within(screen.getByRole("dialog"));
    await panel.findByText(en.account.youtubeConnectionsLoadFailed);
    expect(panel.getByText("1,240", { exact: true })).toBeTruthy();
    const youtube = within(panel.getByText("Night Owl").closest("li")!);
    expect(youtube.getByText(en.status.unknown)).toBeTruthy();
    expect(youtube.queryByText(en.account.notConnected)).toBeNull();
    expect(within(panel.getByText(known.name).closest("li")!).getByText(en.account.connected)).toBeTruthy();
    expect(panel.getByText("TikTok Account")).toBeTruthy();
    const retry = panel.getByRole("button", { name: en.common.retry });
    retry.focus();
    fireEvent.click(retry);
    await panel.findByRole("button", { name: en.account.refreshDetails });
    const recovered = within(panel.getByText("Night Owl").closest("li")!);
    expect(recovered.getByText(en.account.connected)).toBeTruthy();
    expect(panel.queryByText(en.account.youtubeConnectionsLoadFailed)).toBeNull();
    expect(document.activeElement).toBe(retry);
  });

  it("signs out and goes to /login", async () => {
    render(wrap(<AccountSection email={EMAIL} />));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: en.common.signOut }));
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/login");
    expect(refresh).toHaveBeenCalled();
  });

  it("is on the Settings page above Account and security, which is above Developers", () => {
    const src = readFileSync(path.join(process.cwd(), "app/(app)/[channel]/organization/page.tsx"), "utf8");
    const a = src.indexOf("<AccountSection");
    const b = src.indexOf("<AccountSecurity");
    const c = src.indexOf("developersTitle");
    expect(a).toBeGreaterThan(-1);
    expect(a).toBeLessThan(b);
    expect(b).toBeLessThan(c);
  });
});
