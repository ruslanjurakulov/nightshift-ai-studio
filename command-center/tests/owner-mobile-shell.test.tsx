// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";

const push = vi.fn();
let pathname = "/chronos/command-center";
let search = "";
let operatorNow = true;
let platformOwner = false;
let ownerFrame = false;

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push, refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: false }),
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => null }));
vi.mock("@/components/navigation/NavigationProvider", () => ({
  useNavigation: () => ({ canGoBack: () => false, goBack: vi.fn(), channelName: () => null, showChannel: false }),
}));
vi.mock("@/lib/auth/org-roles", () => ({ isOperator: async () => operatorNow }));
vi.mock("@/lib/server/owner-view", () => ({
  isPlatformOwner: async () => platformOwner,
  viewingAsOperator: async () => ownerFrame,
}));
vi.mock("@/lib/i18n/server", async () => {
  const { dictionaries } = await import("@/lib/i18n");
  return { getDictionary: async () => ({ locale: "en", t: dictionaries.en }) };
});
vi.mock("@/lib/channels-path-server", () => ({ getChannelPath: async () => (p: string) => `/chronos${p}` }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}`, useChannelSlug: () => "chronos" }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";

const LOCALES: Locale[] = ["en", "ru", "uz"];
import { SideNav } from "@/components/SideNav";
import { ShellProvider } from "@/components/shell/ShellContext";
import { Header } from "@/components/Header";
import { OwnerGlance } from "@/components/dashboard/OwnerGlance";
import { OwnerShell } from "@/components/owner-console/OwnerShell";
import {
  ALL_SECTIONS,
  NO_NAV_FEATURES,
  OPERATOR_TABS,
  isOperatorOnlySection,
  navGroupsFor,
  operatorTabCurrent,
  sectionAllowed,
} from "@/lib/navigation";
import type { ChannelRow } from "@/lib/types";
import type { OrgSummary } from "@/lib/orgs";

const en = dictionaries.en;

function withI18n(ui: ReactNode, locale: Locale = "en") {
  return <I18nProvider locale={locale}>{ui}</I18nProvider>;
}

const ORGS: OrgSummary[] = [
  { id: "o1", name: "Nightshift Studio Holdings", slug: "nightshift", role: "owner", is_default: true } as OrgSummary,
  { id: "o2", name: "Customer Org With A Long Name", slug: "cust", role: "owner", is_default: false } as OrgSummary,
];
const CHANNELS = [
  { channel_id: "chronos", name: "Chronos Documentary Channel", niche: "history", status: "ACTIVE" },
  { channel_id: "extinct", name: "Extinct World", niche: "nature", status: "ACTIVE" },
] as unknown as ChannelRow[];

beforeEach(() => {
  operatorNow = true;
  platformOwner = false;
  ownerFrame = false;
  pathname = "/chronos/command-center";
  search = "";
  window.history.replaceState(null, "", "/");
  push.mockClear();
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  Element.prototype.scrollIntoView ??= vi.fn();
});
afterEach(cleanup);

describe("the owner's phone navigation is visible, not a drawer", () => {
  it("shows five tabs with no menu to open: Home, Studio, Billing, Alerts, More", () => {
    render(withI18n(<SideNav operator />));
    const nav = screen.getByRole("navigation", { name: en.ownerShell.tabsLabel });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([
      en.ownerShell.tabHome,
      en.ownerShell.tabStudio,
      en.ownerShell.tabBilling,
      en.ownerShell.tabAlerts,
      en.ownerShell.tabMore,
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/chronos/command-center",
      "/chronos/studio",
      "/chronos/billing",
      "/chronos/alerts",
      "/chronos/sections",
    ]);
    // Nothing to press first: no hamburger/menu button and no dialog hiding the navigation.
    expect(screen.queryByRole("button", { name: new RegExp(`^(${en.nav.menu})$`, "i") })).toBeNull();
    expect(document.querySelector("[aria-haspopup]")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lights the tab for the page, and More for every other screen", () => {
    pathname = "/chronos/billing";
    const { unmount } = render(withI18n(<SideNav operator />));
    const nav = screen.getByRole("navigation", { name: en.ownerShell.tabsLabel });
    expect(within(nav).getByRole("link", { name: en.ownerShell.tabBilling }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: en.ownerShell.tabHome }).getAttribute("aria-current")).toBeNull();
    unmount();
    pathname = "/chronos/jobs";
    render(withI18n(<SideNav operator />));
    const more = screen.getByRole("link", { name: en.ownerShell.tabMore });
    expect(more.getAttribute("aria-current")).toBe("page");
  });

  it("offers separate Studio and AI destinations on the operator's phone", () => {
    pathname = "/chronos/studio";
    search = "ai=new";
    render(withI18n(
      <ShellProvider operator features={{ ...NO_NAV_FEATURES, aiChat: true }}>
        <Header operator />
        <SideNav operator />
      </ShellProvider>
    ));
    const nav = within(screen.getByRole("navigation", { name: en.ownerShell.tabsLabel }));
    const ai = nav.getByRole("link", { name: en.studioCanvas.rail.nightshiftAi });
    expect(ai.getAttribute("href")).toBe("/chronos/studio?ai=new");
    expect(ai.getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("link", { name: en.ownerShell.tabStudio }).getAttribute("aria-current")).toBeNull();
    expect(document.getElementById("studio-bar-slot")?.dataset.label).toBe(en.nav.nightshiftAi);
  });

  it("operatorTabCurrent maps sections to tabs", () => {
    expect(operatorTabCurrent("/command-center")).toBe("home");
    // The customer Home, opened by the owner, is Home in the bar, not More.
    expect(operatorTabCurrent("/home")).toBe("home");
    // Every creative screen (a video's page too) lights Studio, where the videos now are.
    expect(operatorTabCurrent("/videos/abc123")).toBe("studio");
    expect(operatorTabCurrent("/studio")).toBe("studio");
    expect(operatorTabCurrent("/create")).toBe("studio");
    expect(operatorTabCurrent("/billing")).toBe("billing");
    expect(operatorTabCurrent("/alerts")).toBe("alerts");
    expect(operatorTabCurrent("/sections")).toBe("more");
    expect(operatorTabCurrent("/pipeline")).toBe("studio");
    expect(operatorTabCurrent("/agents")).toBe("more");
  });

  it("a customer never gets the owner's bar", () => {
    render(withI18n(<SideNav email="me@example.com" plan={null} />));
    expect(screen.queryByRole("navigation", { name: en.ownerShell.tabsLabel })).toBeNull();
    expect(document.querySelector("[data-operator-tabbar]")).toBeNull();
    expect(document.querySelector('a[href$="/billing"], a[href$="/alerts"], a[href$="/sections"]')).toBeNull();
  });

  it("Billing, Alerts and More are operator screens a customer is bounced from (Home and Studio are shared)", () => {
    for (const tab of OPERATOR_TABS) {
      const section = tab.href.slice(1);
      if (tab.key === "home" || tab.key === "studio") {
        expect(sectionAllowed(section, false), tab.href).toBe(true);
        continue;
      }
      expect(isOperatorOnlySection(section), tab.href).toBe(true);
      expect(sectionAllowed(section, false), tab.href).toBe(false);
      expect(sectionAllowed(section, true), tab.href).toBe(true);
    }
    expect(ALL_SECTIONS).toBe("/sections");
  });

  it("the sections page 404s for a non-operator and, for the operator, lists everything the desktop rail does", async () => {
    const { default: AllSectionsPage } = await import("../app/(app)/[channel]/sections/page");
    operatorNow = false;
    await expect(AllSectionsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    operatorNow = true;
    render(await AllSectionsPage());
    const railHrefs = navGroupsFor(true).flatMap((g) => g.items.map((i) => `/chronos${i.href}`));
    expect(railHrefs.length).toBeGreaterThan(30);
    const listed = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    for (const h of railHrefs) expect(listed, h).toContain(h);
    expect(screen.getByRole("heading", { level: 1, name: en.nav.allSections })).toBeTruthy();
  });

  it("the sections page links platform reports directly from Owner Command and keeps channel-specific tools scoped", async () => {
    const { default: AllSectionsPage } = await import("../app/(app)/[channel]/sections/page");
    platformOwner = true;
    ownerFrame = true;
    render(await AllSectionsPage());
    expect(screen.getByRole("link", { name: en.nav.customers }).getAttribute("href")).toBe("/owner/users/tools/customers");
    expect(screen.getByRole("link", { name: en.nav.research }).getAttribute("href")).toBe("/chronos/research");
    expect(screen.getByRole("link", { name: en.nav.billing }).getAttribute("href")).toBe("/chronos/billing");

    cleanup();
    ownerFrame = false;
    render(await AllSectionsPage());
    expect(screen.getByRole("link", { name: en.nav.customers }).getAttribute("href")).toBe("/chronos/customers");
  });

  it("SideNav has no hamburger icon, drawer or Menu button left for the owner", () => {
    const src = readFileSync(path.join(__dirname, "..", "components", "SideNav.tsx"), "utf8");
    expect(src).not.toMatch(/from "lucide-react"[^;]*\bMenu\b|\{[^}]*\bMenu\b[^}]*\} from "lucide-react"/);
    expect(src).not.toContain("drawer-enter");
    expect(src).not.toContain("aria-haspopup");
  });
});

describe("the owner's phone header", () => {
  it("dismisses the account switcher when keyboard focus leaves it", () => {
    pathname = "/owner/providers";
    render(withI18n(<OwnerShell email={null}><button type="button">Report action</button></OwnerShell>));
    const account = screen.getByTestId("owner-account-button");
    account.focus();
    fireEvent.click(account);

    const dialog = screen.getByRole("dialog", { name: en.ownerConsole.switcher.title });
    const buttons = within(dialog).getAllByRole("button");
    expect(document.activeElement).toBe(buttons[1]);
    act(() => buttons[0].focus());
    expect(screen.getByRole("dialog", { name: en.ownerConsole.switcher.title })).toBe(dialog);

    const next = screen.getByRole("button", { name: "Report action" });
    act(() => next.focus());
    expect(screen.queryByRole("dialog", { name: en.ownerConsole.switcher.title })).toBeNull();
    expect(account.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(next);
  });

  it("opens the same Owner Command search from both headers", () => {
    pathname = "/owner/subscriptions";
    const { container } = render(withI18n(<OwnerShell email={null}><h1>Subscriptions</h1></OwnerShell>));
    const name = en.ownerConsole.shell.search;
    const mobile = within(container.querySelector(".oc-top") as HTMLElement).getByRole("button", { name });
    const desktop = within(container.querySelector(".oc-desktop-top") as HTMLElement).getByRole("button", { name });
    const dialog = container.querySelector("dialog") as HTMLDialogElement;
    expect(container.querySelectorAll("dialog")).toHaveLength(1);
    expect(mobile.getAttribute("aria-controls")).toBe(dialog.id);
    expect(desktop.getAttribute("aria-controls")).toBe(dialog.id);
    const showModal = vi.fn(() => dialog.setAttribute("open", ""));
    Object.defineProperty(dialog, "showModal", { value: showModal });

    fireEvent.click(mobile);
    expect(showModal).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(mobile);
    const search = within(dialog);
    fireEvent.change(search.getByRole("searchbox"), { target: { value: "customers" } });
    expect(search.getByRole("link", { name: en.ownerConsole.nav.users }).getAttribute("href")).toBe("/owner/users");
    expect(search.getByRole("link", { name: `${en.ownerConsole.tools.customers} ${en.ownerConsole.dashboard.details}` }).getAttribute("href"))
      .toBe("/owner/users/tools/customers");
  });

  function header() {
    return render(
      withI18n(<Header operator orgs={ORGS} currentOrgId="o1" channels={CHANNELS} selection="chronos" email="owner@example.com" />),
    );
  }

  it("has one workspace button that reads the organization over the channel, and no 'Menu' button", () => {
    header();
    const btn = document.querySelector("[data-context-switcher]") as HTMLElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toContain("Nightshift Studio Holdings");
    expect(btn.textContent).toContain("Chronos Documentary Channel");
    expect(btn.getAttribute("aria-label")).toContain(en.ownerShell.ctxLabel);
    expect(screen.queryByRole("button", { name: en.nav.menu })).toBeNull();
  });

  it("opens the command palette from the operator's search button and keeps its opener focused", () => {
    header();
    const opened = vi.fn();
    window.addEventListener("chronos:palette-open", opened, { once: true });
    // A closed button has nothing to close: its name carries no "(Esc to close)".
    const search = screen.getByRole("button", { name: en.ops.paletteOpen });
    expect(search.getAttribute("aria-label")).not.toMatch(/Esc/);
    expect(search.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(search);
    expect(opened).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(search);
  });

  it("opens a sheet with the FULL names, and picking a channel keeps the screen", () => {
    pathname = "/chronos/billing";
    header();
    fireEvent.click(document.querySelector("[data-context-switcher]") as HTMLElement);
    const sheet = screen.getByRole("dialog", { name: en.ownerShell.ctxLabel });
    expect(within(sheet).getByText("Customer Org With A Long Name")).toBeTruthy();
    expect(within(sheet).getByText("Extinct World")).toBeTruthy();
    fireEvent.click(within(sheet).getByText("Extinct World"));
    expect(push).toHaveBeenCalledWith("/extinct-world/billing");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the Research topic and drops the old conversation after a phone channel switch", () => {
    pathname = "/chronos/research";
    window.history.replaceState(null, "", `${pathname}?topic=audience&conversation=old-thread`);
    header();

    fireEvent.click(document.querySelector("[data-context-switcher]") as HTMLElement);
    const sheet = screen.getByRole("dialog", { name: en.ownerShell.ctxLabel });
    fireEvent.click(within(sheet).getByRole("button", { name: /Extinct World/ }));

    expect(push).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/extinct-world/research?topic=audience");
  });

  it("keeps the mobile workspace status outside the long options list and can retry after an error", async () => {
    const orgs = [...ORGS, ...Array.from({ length: 24 }, (_, index) => ({
      ...ORGS[1], id: `workspace-${index + 1}`, name: `Workspace ${index + 1}`, slug: `workspace-${index + 1}`,
    }))];
    let resolveSwitch!: (response: Response) => void;
    const fetchSwitch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveSwitch = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSwitch);

    try {
      render(withI18n(<Header operator orgs={orgs} currentOrgId="o1" channels={CHANNELS} selection="chronos" />));
      fireEvent.click(document.querySelector("[data-context-switcher]") as HTMLElement);
      const sheet = screen.getByRole("dialog", { name: en.ownerShell.ctxLabel });
      const workspace = within(sheet).getByRole("button", { name: /Workspace 24/ });
      const channel = within(sheet).getByRole("button", { name: /Extinct World/ });
      const options = workspace.closest("section")?.parentElement;
      expect(options).toBeTruthy();
      vi.spyOn(options!, "getBoundingClientRect").mockReturnValue({ top: 50, bottom: 200 } as DOMRect);
      const workspaceBounds = vi.spyOn(workspace, "getBoundingClientRect").mockReturnValue({ top: 170, bottom: 230 } as DOMRect);
      workspace.focus();

      fireEvent.click(workspace);
      const status = within(sheet).getByRole("status");
      expect(status.textContent?.trim()).toBe(en.ux.loading);
      expect(options?.classList.contains("overflow-y-auto")).toBe(true);
      expect(options?.contains(status)).toBe(false);
      expect(options?.scrollTop).toBe(30);
      expect(document.activeElement).toBe(workspace);
      expect(workspace.getAttribute("aria-disabled")).toBe("true");
      expect(channel.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(workspace);
      fireEvent.click(channel);
      expect(fetchSwitch).toHaveBeenCalledOnce();
      expect(push).not.toHaveBeenCalled();

      workspaceBounds.mockReturnValue({ top: 180, bottom: 240 } as DOMRect);
      await act(async () => { resolveSwitch(new Response(null, { status: 503 })); });
      const alert = within(sheet).getByRole("alert");
      expect(alert.textContent?.trim()).toBe(en.ownerShell.ctxFailed);
      expect(options?.contains(alert)).toBe(false);
      expect(options?.scrollTop).toBe(70);
      expect(within(sheet).getByRole("button", { name: /Nightshift Studio Holdings/ }).getAttribute("aria-current")).toBe("true");
      expect(workspace.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(workspace);

      await act(async () => { fireEvent.click(workspace); });
      expect(fetchSwitch).toHaveBeenCalledTimes(2);
      expect(push).toHaveBeenCalledOnce();
      expect(push).toHaveBeenCalledWith("/all-channels");
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("renders no picker with a single organization and a single channel", () => {
    render(withI18n(<Header operator orgs={[ORGS[0]]} currentOrgId="o1" channels={[CHANNELS[0]]} selection="chronos" email="owner@example.com" />));
    expect(document.querySelector("[data-context-switcher]")).toBeNull();
  });
});

describe("channel context in the shared header", () => {
  it.each([false, true])("updates both pickers when a link changes the channel and the layout is reused (operator %s)", (operator) => {
    const header = () => withI18n(<Header operator={operator} channels={CHANNELS} selection="chronos" />);
    const { container, rerender } = render(header());
    const mobile = container.querySelector("[data-context-switcher]");
    const desktop = screen.getByRole("combobox", { name: en.channels.switcherLabel });

    expect(mobile?.getAttribute("aria-label")).toContain("Chronos Documentary Channel");
    expect(desktop.textContent).toContain("Chronos Documentary Channel");

    pathname = "/extinct-world/videos/v1";
    rerender(header());
    expect(mobile?.getAttribute("aria-label")).toContain("Extinct World");
    expect(desktop.textContent).toContain("Extinct World");

    pathname = "/chronos/command-center";
    rerender(header());
    expect(mobile?.getAttribute("aria-label")).toContain("Chronos Documentary Channel");
    expect(desktop.textContent).toContain("Chronos Documentary Channel");
  });

  it("shows the aggregate context when the operator returns to the every-channel URL", () => {
    pathname = "/all-channels/command-center";
    const { container } = render(withI18n(<Header operator channels={CHANNELS} selection="chronos" />));
    expect(container.querySelector("[data-context-switcher]")?.getAttribute("aria-label")).toContain(en.channels.allChannels);
    expect(screen.getByRole("combobox", { name: en.channels.switcherLabel }).textContent).toContain(en.channels.allChannels);
  });

  it("names a channel saved without a name by its id, never as a blank pill", () => {
    const unnamed = [CHANNELS[0], { ...CHANNELS[1], name: "" }] as ChannelRow[];
    pathname = "/extinct/command-center";
    const { container, unmount } = render(withI18n(<Header operator={false} channels={unnamed} selection="extinct" />));
    expect(screen.getByRole("combobox", { name: en.channels.switcherLabel }).textContent).toContain("extinct");
    expect(container.querySelector("[data-context-switcher]")?.getAttribute("aria-label")).toMatch(/: extinct$/);
    unmount();

    // The Studio bar's own list, which renders every choice when opened.
    pathname = "/chronos/studio";
    render(withI18n(<Header operator={false} channels={unnamed} selection="chronos" />));
    fireEvent.click(screen.getByRole("button", { name: en.channels.switcherLabel }));
    const option = screen.getAllByRole("option")[1];
    expect(option.querySelector("span.font-light")?.textContent).toBe("extinct");
  });

  it("keeps the server selection in the Studio editor bar", () => {
    pathname = "/chronos/studio";
    const { container } = render(withI18n(<Header operator={false} channels={CHANNELS} selection="extinct" />));
    const studio = container.querySelector("[data-studio-bar]");
    expect(studio?.querySelector("[data-context-switcher]")?.getAttribute("aria-label")).toContain("Extinct World");
    expect(screen.getByRole("button", { name: en.channels.switcherLabel }).textContent).toContain("Extinct World");
  });

  it("switches from the Studio header to the same project shelf in the other channel", () => {
    pathname = "/chronos/studio";
    window.history.replaceState(null, "", `${pathname}?shelf=projects&kind=edit&project=old-project`);
    render(withI18n(<Header operator={false} channels={CHANNELS} selection="chronos" />));

    fireEvent.click(screen.getByRole("button", { name: en.channels.switcherLabel }));
    fireEvent.click(screen.getByRole("option", { name: /Extinct World/ }));

    expect(push).toHaveBeenCalledOnce();
    expect(push).toHaveBeenCalledWith("/extinct-world/studio?shelf=projects&kind=edit");
  });
});

describe("owner shell copy", () => {
  it("is complete and the same shape in en, ru and uz", () => {
    const keys = (o: object) => Object.keys(o).sort();
    for (const loc of LOCALES) {
      const d = dictionaries[loc].ownerShell;
      expect(keys(d), loc).toEqual(keys(en.ownerShell));
      expect(keys(d.agentNames), loc).toEqual(keys(en.ownerShell.agentNames));
      for (const [k, v] of Object.entries(d)) {
        if (typeof v === "string") expect(v.trim(), `${loc}.${k}`).not.toBe("");
      }
      expect(dictionaries[loc].nav.allSections.trim()).not.toBe("");
    }
  });

  it("keeps the {n} placeholder, and speaks Russian and Uzbek rather than English", () => {
    for (const loc of ["ru", "uz"] as const) {
      const d = dictionaries[loc].ownerShell;
      expect(d.gWorkersSilent, loc).toContain("{n}");
      for (const k of ["tabHome", "tabVideos", "tabBilling", "tabAlerts", "tabMore", "gFailed", "gWaiting", "gAlerts", "gWorkers", "glanceLabel"] as const) {
        expect(d[k], `${loc}.${k}`).not.toBe(en.ownerShell[k]);
      }
    }
  });

  it("fits a tab: the longest short label is at most 9 characters in every language", () => {
    for (const loc of LOCALES) {
      const d = dictionaries[loc].ownerShell;
      for (const k of ["tabHome", "tabVideos", "tabBilling", "tabAlerts", "tabMore"] as const) {
        expect(d[k].length, `${loc}.${k}`).toBeLessThanOrEqual(9);
      }
    }
  });
});

describe("the Command Center strip", () => {
  it("shows an unreadable figure as unknown, never as 0, and every tile is a link", () => {
    render(
      <OwnerGlance
        label="At a glance"
        health={{ tone: "ok", text: "Healthy", detail: null, live: false }}
        unknown="unknown"
        tiles={[
          { key: "failed", href: "/chronos/errors", label: "Failed", value: null, tone: "idle" },
          { key: "waiting", href: "/chronos/videos", label: "Waiting", value: "0", sub: "none", tone: "ok" },
          { key: "alerts", href: "/chronos/alerts", label: "Alerts", value: "2", tone: "warn" },
        ]}
      />,
    );
    const strip = screen.getByRole("region", { name: "At a glance" });
    const links = within(strip).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/chronos/errors", "/chronos/videos", "/chronos/alerts"]);
    expect(links[0].textContent).toContain("unknown");
    expect(links[0].textContent).not.toMatch(/\b0\b/);
    expect(links[1].textContent).toContain("0");
    // Phone only: the desktop page carries these facts in its own figures and panels.
    expect(strip.className).toContain("lg:hidden");
  });
});
