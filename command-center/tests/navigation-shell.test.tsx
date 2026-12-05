// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";

const push = vi.fn();
let pathname = "/chronos/create";
let search = "";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ push, refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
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
vi.mock("@/lib/channels-client", () => ({
  useChannelPath: () => (p: string) => `/chronos${p}`,
  // The slug the URL names, as the real hook reads it: "all-channels" is the roll-up, anything else one channel.
  useChannelSlug: () => pathname.split("/")[1] || "all-channels",
}));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";
import { SideNav } from "@/components/SideNav";
import { Header } from "@/components/Header";
import { SectionShell } from "@/components/SectionShell";
import { SectionTabs } from "@/components/navigation/SectionTabs";
import { CreditBalanceChip } from "@/components/credits/CreditBalanceChip";
import { CreditMenu } from "@/components/shell/CreditMenu";
import { ShellProvider } from "@/components/shell/ShellContext";
import {
  CUSTOMER_RAIL,
  CUSTOMER_SIDEBAR,
  NAV_ITEMS,
  NO_NAV_FEATURES,
  RAIL_HIDDEN_KEYS,
  STUDIO_TOOLS,
  customerRail,
  customerTabbar,
  navGroupsFor,
  navShown,
  sectionAllowed,
  sidebarCurrent,
  studioTilesFor,
} from "@/lib/navigation";
import { COMPOSER_CAPABILITIES, prefillFromQuery } from "@/lib/creative/studio";
import { DESKS } from "@/lib/creative/desks";
import { creditPillAmount, creditUnit } from "@/lib/credits";
import { planName, type AccountPlan } from "@/lib/account";

const en = dictionaries.en;
const PIC = "3f2a8c1e-5b7d-4e9a-8c6f-1d2e3f4a5b6c";
const ACCOUNT = { balance: 1240, reserved: 60, available: 1240 };
const PLAN: AccountPlan = {
  kind: "plan",
  id: "creator",
  name: "Creator",
  isDefault: false,
  status: "active",
  periodEnd: null,
  cancelAtPeriodEnd: false,
};

function withI18n(ui: ReactNode, locale: Locale = "en") {
  return <I18nProvider locale={locale}>{ui}</I18nProvider>;
}

beforeEach(() => {
  pathname = "/chronos/create";
  search = "";
  push.mockClear();
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(cleanup);

describe("customer sidebar model", () => {
  it("lists exactly the Studio's tools, voice tools included, in the composer's order", () => {
    expect([...STUDIO_TOOLS]).toEqual([...COMPOSER_CAPABILITIES]);
    expect(CUSTOMER_SIDEBAR.tools.map((t) => t.href)).toEqual(STUDIO_TOOLS.map((t) => `/create?tool=${t}`));
  });

  it("every tool link opens its tool in the form, with no picture and nothing priced", () => {
    for (const { tool, href } of CUSTOMER_SIDEBAR.tools) {
      const q = new URL(href, "https://x").searchParams;
      const p = prefillFromQuery(q.get("tool") ?? undefined, q.get("source") ?? undefined);
      expect(p, tool).toMatchObject({ capability: tool, prompt: "", model: "" });
      expect(p?.sourceId ?? null, tool).toBeNull();
    }
  });

  it("reaches every rail destination, and only screens a customer may open", () => {
    const hrefs = [CUSTOMER_SIDEBAR.home, ...CUSTOMER_SIDEBAR.work, ...CUSTOMER_SIDEBAR.footer].map((i) => i.href);
    for (const r of CUSTOMER_RAIL) expect(hrefs, r.key).toContain(r.href);
    for (const h of [...hrefs, ...CUSTOMER_SIDEBAR.tools.map((t) => t.href)]) {
      const section = h.slice(1).split("?")[0];
      expect(sectionAllowed(section, false), h).toBe(true);
    }
  });

  it("marks Studio for making screens and Library, and Brain for Channels and Research", () => {
    expect(sidebarCurrent("/home")).toBe("home");
    // Every tool and making screen lives under the one Nightshift Studio entry: no per-tool, per-desk or per-screen rows.
    expect(sidebarCurrent("/studio")).toBe("studio");
    expect(sidebarCurrent("/create")).toBe("studio");
    expect(sidebarCurrent("/create/projects")).toBe("studio");
    expect(sidebarCurrent("/studio/look")).toBe("studio");
    expect(sidebarCurrent("/series")).toBe("studio");
    expect(sidebarCurrent("/styles")).toBe("studio");
    expect(sidebarCurrent("/presets")).toBe("studio");
    expect(sidebarCurrent("/editor/3f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e")).toBe("studio");
    expect(sidebarCurrent("/videos/abc")).toBe("studio");
    expect(sidebarCurrent("/trends")).toBe("studio");
    expect(sidebarCurrent("/library")).toBe("studio");
    expect(sidebarCurrent("/brain")).toBe("brain");
    expect(sidebarCurrent("/channels")).toBe("brain");
    expect(sidebarCurrent("/research")).toBe("brain");
    // The Inbox is in the avatar menu: no row lights for it.
    expect(sidebarCurrent("/inbox")).toBeNull();
    expect(sidebarCurrent("/credits")).toBe("credits");
    // Usage (plan allowance, the extra-credits switch) is part of the credits story: Credits is its row.
    expect(sidebarCurrent("/usage")).toBe("credits");
    expect(sectionAllowed("usage", false)).toBe(true);
    // Developers is reached from Settings, and lights it.
    expect(sidebarCurrent("/developers")).toBe("settings");
    expect(sidebarCurrent("/organization")).toBe("settings");
    expect(sidebarCurrent("/billing")).toBeNull();
  });

  it("leaves the operator's console exactly as it was", () => {
    const keys = navGroupsFor(true).flatMap((g) => g.items.map((i) => i.key));
    // Minus the sections behind a server-side switch that is off by default (Ads): tests/ads-factory-nav.test.tsx holds both states.
    expect(keys).toEqual(NAV_ITEMS.map((i) => i.key).filter((k) => !RAIL_HIDDEN_KEYS.includes(k) && navShown(k)));
    expect(navGroupsFor(false).flatMap((g) => g.items.map((i) => i.key))).toEqual(CUSTOMER_RAIL.map((i) => i.key));
  });
});

describe("no navigation list links to a 404 or a redirect-only page (audit 2026-11-21)", () => {
  // /create/projects and /character-studio answer 404 while their switch is off (the default); /videos, /editor and
  // /workflows are only redirects into Studio now (lib/studioRoutes ZOMBIE_SECTIONS).
  const DEAD = ["/create/projects", "/character-studio", "/videos", "/editor", "/workflows"];
  it("the rails, the phone bar, the Studio tiles and the console never list them with the switches off", () => {
    const lists = [
      ...customerRail(NO_NAV_FEATURES),
      ...customerTabbar(),
      ...CUSTOMER_SIDEBAR.footer,
      ...studioTilesFor(false),
      ...studioTilesFor(true),
      ...navGroupsFor(true).flatMap((g) => g.items),
    ].map((i) => i.href.split("?")[0]);
    for (const d of DEAD) expect(lists, d).not.toContain(d);
  });

  it("the command palette sends Videos to the Studio shelf, not to the redirect", () => {
    const src = readFileSync(path.join(__dirname, "..", "components", "CommandPalette.tsx"), "utf8");
    for (const d of DEAD) expect(src, d).not.toContain(`href: "${d}"`);
    expect(src).toContain(`href: "/studio?shelf=videos", key: "videos"`);
  });
});

describe("prefillFromQuery from a sidebar link", () => {
  it("accepts a text tool without a picture, and refuses one that carries a picture", () => {
    expect(prefillFromQuery("t2v", undefined)).toMatchObject({ capability: "t2v" });
    expect(prefillFromQuery("tts", undefined)).toMatchObject({ capability: "tts" });
    expect(prefillFromQuery("t2i", PIC)).toBeNull();
  });

  it("opens a picture tool with no picture chosen, but never with a malformed one", () => {
    expect(prefillFromQuery("edit", undefined)).toMatchObject({ capability: "edit", sourceId: null });
    expect(prefillFromQuery("i2v", "../etc")).toBeNull();
    expect(prefillFromQuery("i2v", [PIC])).toBeNull();
    expect(prefillFromQuery("captions", undefined)).toBeNull();
    expect(prefillFromQuery("<script>", undefined)).toBeNull();
  });
});

describe("customer sidebar (rendered)", () => {
  it("shows Studio and Brain, with Home in the wordmark and Credits and Settings below", () => {
    render(withI18n(<SideNav email="me@example.com" plan={PLAN} />));
    const nav = screen.getByRole("navigation", { name: en.shell.primary });
    const links = within(nav).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([en.nav.studio, en.nav.brain]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/chronos/studio", "/chronos/brain"]);
    // No owner-only entry reaches a customer's sidebar, whatever the rail lists.
    const owner = ["margin", "ownerAnalytics", "customers", "billing", "providers", "portfolio", "modelKeys"] as const;
    for (const k of owner) expect(within(nav).queryByRole("link", { name: en.nav[k] }), k).toBeNull();
    // The desks and the per-screen rows are nodes on the Studio canvas now (components/studio-canvas).
    expect(within(nav).queryByRole("heading", { name: en.shell.gCreate })).toBeNull();
    for (const d of DESKS) expect(within(nav).queryByRole("link", { name: en.desk.names[d] })).toBeNull();

    const aside = nav.closest("aside") as HTMLElement;
    expect(within(aside).getByRole("link", { name: en.brand.name }).getAttribute("href")).toBe("/chronos/home");
    expect(within(aside).getByRole("link", { name: en.shell.plansCredits }).getAttribute("href")).toBe("/chronos/credits");
    expect(within(aside).getByRole("link", { name: en.nav.settings }).getAttribute("href")).toBe("/chronos/organization");
    const card = screen.getByRole("button", { name: en.account.open });
    expect(card.textContent).toContain("me@example.com");
    expect(card.textContent).toContain("Creator");
  });

  it("keeps the same primary destinations on the every-channel roll-up", () => {
    pathname = "/all-channels/home";
    render(withI18n(<SideNav email={null} plan={null} />));
    const nav = screen.getByRole("navigation", { name: en.shell.primary });
    expect(within(nav).getAllByRole("link").map((a) => a.textContent)).toEqual([en.nav.studio, en.nav.brain]);
  });

  it.each([
    ["/chronos/create", "tool=upscale", "studio"],
    ["/chronos/library", "", "studio"],
    ["/chronos/trends", "", "studio"],
    ["/chronos/channels/new", "", "brain"],
    ["/chronos/research", "", "brain"],
  ] as const)("lights the same destination in both bars on %s", (url, query, key) => {
    pathname = url;
    search = query;
    render(withI18n(<SideNav email={null} plan={null} />));
    for (const name of [en.shell.primary, en.nav.menu]) {
      const nav = screen.getByRole("navigation", { name });
      const current = within(nav).getAllByRole("link").filter((link) => link.hasAttribute("aria-current"));
      const destination = within(nav).getByRole("link", { name: en.nav[key] });
      expect(current).toEqual([destination]);
      expect(destination.getAttribute("aria-current")).toBe("location");
    }
  });

  it.each([
    ["ai=new", true, "nightshiftAi"],
    ["brain=22222222-2222-4222-8222-222222222222", true, "nightshiftAi"],
    ["brain=invalid-session", true, "studio"],
    ["ai=new", false, "studio"],
    ["brain=22222222-2222-4222-8222-222222222222", false, "studio"],
    ["shelf=projects", true, "studio"],
    ["shelf=projects&brain=22222222-2222-4222-8222-222222222222", true, "studio"],
    ["view=timeline&ai=new", true, "studio"],
  ] as const)("marks the right Studio entry for %s with the AI flag set to %s", (query, aiChat, key) => {
    pathname = "/chronos/studio";
    search = query;
    render(withI18n(
      <ShellProvider operator={false} features={{ ...NO_NAV_FEATURES, aiChat }}>
        <SideNav email={null} plan={null} />
      </ShellProvider>,
    ));
    const destination = key === "nightshiftAi" ? "/chronos/studio?ai=new" : "/chronos/studio";
    const rail = screen.getByRole("navigation", { name: en.shell.primary });
    expect(within(rail).getAllByRole("link").map((link) => link.textContent)).toEqual([
      en.nav.studio,
      ...(aiChat ? [en.nav.nightshiftAi] : []),
      en.nav.brain,
    ]);
    const sidebar = rail.closest("aside") as HTMLElement;
    expect(within(sidebar).getByRole("link", { name: en.brand.name }).getAttribute("href")).toBe("/chronos/home");
    expect(within(sidebar).getByRole("link", { name: en.shell.plansCredits }).getAttribute("href")).toBe("/chronos/credits");
    expect(within(sidebar).getByRole("link", { name: en.nav.settings }).getAttribute("href")).toBe("/chronos/organization");
    for (const name of [en.shell.primary, en.nav.menu]) {
      const nav = screen.getByRole("navigation", { name });
      const current = within(nav).getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page");
      expect(current.map((link) => link.getAttribute("href"))).toEqual([destination]);
    }
  });

  it("puts the Owner Console in the avatar menu for the platform owner only (the server's isPlatformOwner, ownerSwitch)", () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      for (const ownerSwitch of [true, false]) {
        render(
          withI18n(
            <ShellProvider operator={false} ownerSwitch={ownerSwitch}>
              <SideNav email="me@example.com" plan={PLAN} />
            </ShellProvider>,
          ),
        );
        fireEvent.click(screen.getByRole("button", { name: en.account.open }));
        const link = screen.queryByTestId("account-owner-console");
        if (ownerSwitch) {
          expect(link?.getAttribute("href")).toBe("/owner");
          expect(link?.textContent).toBe(en.ownerConsole.title);
        } else {
          expect(link).toBeNull();
          expect(screen.queryByRole("link", { name: en.ownerConsole.title })).toBeNull();
        }
        cleanup();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves an unknown plan off the user card rather than calling it Free", () => {
    render(withI18n(<SideNav email="me@example.com" plan={{ kind: "unknown" }} />));
    const card = screen.getByRole("button", { name: en.account.open });
    expect(card.textContent).toBe("Mme@example.com");
  });

  it("is not what an operator gets: no tool rows, no user card, the console rail instead", () => {
    render(withI18n(<SideNav operator />));
    expect(screen.queryByRole("navigation", { name: en.shell.primary })).toBeNull();
    expect(screen.queryByRole("link", { name: en.gen.kinds.t2i })).toBeNull();
    expect(screen.queryByRole("button", { name: en.account.open })).toBeNull();
    // The console rail: Nightshift Studio is one entry; Pipeline is reached from Studio home, not the rail.
    expect(screen.getByRole("link", { name: en.nav.studio })).toBeTruthy();
    expect(screen.queryByRole("link", { name: en.nav.pipeline })).toBeNull();
  });
});

describe("Getting Started is the operator's", () => {
  it("is not in a customer's sidebar or bottom bar, and Settings has no tabs", () => {
    pathname = "/chronos/organization";
    render(
      withI18n(
        <ShellProvider operator={false}>
          <SideNav email="me@example.com" plan={PLAN} />
          <SectionTabs />
        </ShellProvider>,
      ),
    );
    expect(screen.queryByText(en.nav.onboarding)).toBeNull();
    expect(document.querySelector('a[href$="/getting-started"]')).toBeNull();
    // Settings is one page, not a tab bar: there is no team to lay out behind it.
    expect(screen.queryByRole("navigation", { name: en.nav.sections })).toBeNull();
  });

  it("is still in the operator's console rail", () => {
    pathname = "/chronos/command-center";
    render(withI18n(<SideNav operator />));
    const link = screen.getAllByRole("link", { name: en.nav.onboarding })[0];
    expect(link.getAttribute("href")).toBe("/chronos/getting-started");
  });

  it("has no per-language customer text pointing at it", () => {
    for (const loc of ["en", "ru", "uz"] as const) {
      const d = dictionaries[loc];
      expect(d.signup.nextHint, loc).not.toContain(d.nav.onboarding);
      expect(d.signup.nextHint, loc).not.toMatch(/getting.?started/i);
    }
  });
});

describe("credit pill and menu", () => {
  it("shows nothing — not a 0 — when the balance is unknown", () => {
    const { container, rerender } = render(withI18n(<CreditMenu account={null} />));
    expect(container.textContent).toBe("");
    rerender(withI18n(<CreditMenu account={{ balance: NaN, reserved: 0, available: NaN }} />));
    expect(container.textContent).toBe("");
    expect(creditPillAmount(null)).toBeNull();
    expect(creditPillAmount({ balance: 0, reserved: 0, available: 0 })).toBe(0);
  });

  it.each([
    ["en", "500 after holds · 0 on hold"],
    ["ru", "500 за вычетом резерва · 0 в резерве"],
    ["uz", "Band kreditlar ayirilganda 500 qoladi · 0 band"],
  ] as const)("describes the payable workspace ledger in both operator chip labels in %s", (locale, title) => {
    // All 500 credits can be unreserved packs with spending turned off.
    render(withI18n(<CreditBalanceChip account={{ balance: 500, reserved: 0, available: 500 }} />, locale));
    const label = `${dictionaries[locale].credits.headerLabel}: ${title}`;
    const chip = screen.getByRole("link", { name: label });
    expect(chip.title).toBe(title);
    expect(chip.textContent).toBe("500");
    expect(chip.getAttribute("href")).toBe("/chronos/credits");
  });

  it("is hidden in the customer top bar when the layout has no balance", () => {
    render(withI18n(<Header operator={false} credits={null} email="me@example.com" />));
    expect(screen.queryByRole("button", { name: /credits menu/i })).toBeNull();
  });

  it("names Usage in the top bar while it belongs to the Credits section", () => {
    pathname = "/chronos/usage";
    const { container } = render(withI18n(<Header operator={false} />));
    const current = [...container.querySelectorAll("[data-customer-topbar] [aria-current=page]")];
    expect(current.length).toBeGreaterThan(0);
    expect(current.every(label => label.textContent === en.nav.usage)).toBe(true);
    expect(sidebarCurrent("/usage")).toBe("credits");
  });

  it("shows the formatted balance and opens a labelled popover with the balance and plan", () => {
    render(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} />));
    const pill = screen.getByRole("button", { name: /Balance after holds is 1,240 credits/ });
    expect(pill.textContent).toContain("1,240");
    expect(pill.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(pill);
    const dialog = screen.getByRole("dialog", { name: en.shell.creditsMenu });
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    expect(pill.getAttribute("aria-controls")).toBe(dialog.id);
    expect(dialog.textContent).toContain("1,240");
    expect(dialog.textContent).toContain("Creator");
    expect(dialog.textContent).toContain("60");
  });

  it.each(["en", "ru", "uz"] as const)("labels unreserved pack credits and links to the usable amount in %s", (locale) => {
    // With 500 in top-up packs, holdings zero and packs switched off, the account has 500 and a new run can use zero.
    const t = dictionaries[locale].shell;
    render(withI18n(<CreditMenu account={{ balance: 500, reserved: 0, available: 500 }} />, locale));
    const unit = creditUnit(500, locale, t.creditUnit);
    const open = t.creditsOpen.replace("{n}", "500").replace("{unit}", unit);
    fireEvent.click(screen.getByRole("button", { name: open }));
    const menu = within(screen.getByRole("dialog"));
    expect(menu.getByText(`${unit} ${t.afterHolds}`)).toBeTruthy();
    expect(menu.getByRole("meter").getAttribute("aria-valuetext")).toBe(`500 ${unit} ${t.afterHolds}`);
    expect(menu.getByRole("link", { name: t.viewSpendableCredits }).getAttribute("href")?.split("#")[0]).toBe("/chronos/credits");
  });

  it("offers only links to the Credits page — no payment form, no card, no checkout", () => {
    render(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} />));
    fireEvent.click(screen.getByRole("button", { name: /credits menu/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelectorAll("button, form, input, iframe, select, textarea")).toHaveLength(0);
    const hrefs = Array.from(dialog.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/chronos/credits#credits-page-title", "/chronos/usage#usage-page-title"]);
    expect(within(dialog).getByRole("link", { name: en.shell.viewSpendableCredits })).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: en.shell.usage })).toBeTruthy();
    // Nothing that could open a checkout is even imported.
    const src = readFileSync(path.join(process.cwd(), "components/shell/CreditMenu.tsx"), "utf8");
    const imports = src.split("\n").filter((l) => l.startsWith("import "));
    expect(imports.join("\n")).not.toMatch(/paddle|billing|checkout/i);
    expect(src).not.toMatch(/\bfetch\(|window\.open|Paddle\./);
  });

  it("closes on Escape and returns focus to the pill", () => {
    render(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} />));
    const pill = screen.getByRole("button", { name: /credits menu/i });
    pill.focus();
    fireEvent.click(pill);
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill);
  });

  it("releases keyboard handling when a refresh removes the balance", () => {
    const { rerender } = render(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} />));
    const pill = screen.getByRole("button", { name: /credits menu/i });
    pill.focus();
    fireEvent.click(pill);
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);

    rerender(withI18n(<CreditMenu account={null} plan={PLAN} />));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(true);
    expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(true);

    rerender(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} />));
    expect(screen.getByRole("button", { name: /credits menu/i }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the stale balance explanation inside the open menu", () => {
    render(withI18n(<CreditMenu account={ACCOUNT} plan={PLAN} stale />));
    fireEvent.click(screen.getByRole("button", { name: /credits menu/i }));
    const dialog = screen.getByRole("dialog", { name: en.shell.creditsMenu });
    const notice = within(dialog).getByText(en.shell.creditsStale);
    expect(dialog.getAttribute("aria-describedby")).toBe(notice.id);
    expect(within(dialog).getByRole("meter").getAttribute("aria-valuetext")).toContain("1,240");
  });

  it("names the unit in the reader's language, plural forms included", () => {
    expect(creditUnit(1, "en", en.shell.creditUnit)).toBe("credit");
    expect(creditUnit(1240, "en", en.shell.creditUnit)).toBe("credits");
    const ru = dictionaries.ru.shell.creditUnit;
    expect(creditUnit(1, "ru", ru)).toBe("кредит");
    expect(creditUnit(3, "ru", ru)).toBe("кредита");
    expect(creditUnit(1240, "ru", ru)).toBe("кредитов");
    expect(creditUnit(1.5, "ru", ru)).toBe("кредита");
    expect(creditUnit(7, "uz", dictionaries.uz.shell.creditUnit)).toBe("kredit");
  });

  it("names a plan only when it is known", () => {
    expect(planName(PLAN, "Exempt")).toBe("Creator");
    expect(planName({ kind: "exempt" }, "Exempt")).toBe("Exempt");
    expect(planName({ kind: "unknown" }, "Exempt")).toBeNull();
    expect(planName(null, "Exempt")).toBeNull();
  });
});

describe("customer page frame", () => {
  it("is a page, not a panel: no ✕, no scrim, and Escape does not eject to the Command Center", () => {
    pathname = "/chronos/videos";
    render(
      withI18n(
        <ShellProvider operator={false}>
          <SectionShell>
            <p>page</p>
          </SectionShell>
        </ShellProvider>,
      ),
    );
    expect(screen.queryByRole("button", { name: en.ops.shortcutsClose })).toBeNull();
    expect(document.querySelector('button[aria-hidden="true"]')).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps the existing Studio tool panel and its close control", () => {
    pathname = "/chronos/videos";
    render(
      withI18n(
        <ShellProvider operator>
          <SectionShell>
            <p>page</p>
          </SectionShell>
        </ShellProvider>,
      ),
    );
    expect(screen.getByRole("button", { name: en.ops.shortcutsClose })).toBeTruthy();
    expect(document.querySelector(".operator-workspace")).toBeNull();
  });

  it("keeps Escape scoped to existing Studio behavior", () => {
    for (const where of ["/chronos/studio"]) {
      pathname = where;
      push.mockClear();
      render(
        withI18n(
          <ShellProvider operator>
            <SectionShell>
              <p>page</p>
            </SectionShell>
          </ShellProvider>,
        ),
      );
      fireEvent.keyDown(document, { key: "Escape" });
      expect(push, where).not.toHaveBeenCalled();
      cleanup();
    }
    // The Studio's list views and its other pages are pages: Escape there behaves as on any section (Lens L1).
    for (const [where, search] of [["/chronos/studio", "?shelf=videos"], ["/chronos/studio/look", ""], ["/chronos/videos", ""]] as const) {
      pathname = where;
      window.history.replaceState(null, "", `${where}${search}`);
      push.mockClear();
      render(
        withI18n(
          <ShellProvider operator>
            <SectionShell>
              <p>page</p>
            </SectionShell>
          </ShellProvider>,
        ),
      );
      fireEvent.keyDown(document, { key: "Escape" });
      expect(push, `${where}${search}`).toHaveBeenCalled();
      cleanup();
    }
    window.history.replaceState(null, "", "/");
  });
});

describe("shell copy", () => {
  it("is translated in ru and uz, and names no provider", () => {
    const flat = (o: object): string[] => Object.values(o).flatMap((v) => (typeof v === "string" ? [v] : flat(v)));
    for (const loc of ["en", "ru", "uz"] as const) {
      const strings = flat(dictionaries[loc].shell);
      for (const s of strings) expect(s.trim().length, loc).toBeGreaterThan(0);
      expect(strings.join(" ")).not.toMatch(/paddle|stripe|openai|google|eleven|runway|kling|fal\b|replicate/i);
    }
    expect(dictionaries.ru.shell.viewSpendableCredits).not.toBe(en.shell.viewSpendableCredits);
    expect(dictionaries.uz.shell.gWork).not.toBe(en.shell.gWork);
  });
});
