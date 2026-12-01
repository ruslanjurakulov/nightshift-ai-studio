// @vitest-environment jsdom
/**
 * Where Studio → Projects is listed, and when (NIGHTSHIFT_FILM_STUDIO). What would break without these: a Studio section that links
 * to a 404; the unfinished section shown to customers while the switch says `admins`; the switch read in the browser (a NEXT_PUBLIC
 * value compiled in at build time); and the pages reading the workspace or the database while the switch is off.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CHANNEL_RESEARCH_STARTER, RESEARCH_STARTER_PARAM } from "@/lib/brain/research-starter";
import { ALL_CHANNELS } from "@/lib/channels";
import { en } from "@/lib/i18n/en";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/create/projects",
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/channels-path-server", () => ({
  getChannelPath: async () => (p: string) => `/chronos${p}`,
  getChannelSlug: async () => "chronos",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));
vi.mock("@/lib/config", () => ({ isSupabaseConfigured: true, SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "x" }));
vi.mock("@/lib/i18n/server", async () => {
  const { en } = await import("../lib/i18n/en");
  return { getDictionary: async () => ({ locale: "en", t: en }), getLocale: async () => "en" };
});
const h = vi.hoisted(() => ({ org: vi.fn(), client: vi.fn(), admin: vi.fn(), list: vi.fn(), ctx: vi.fn() }));
vi.mock("@/lib/orgs-server", () => ({ getOrgContext: h.org }));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.client, getUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/auth/org-roles", () => ({ isPlatformAdmin: h.admin, isOperator: h.admin }));
vi.mock("@/lib/channels-server", () => ({ getChannelContext: h.ctx }));

const { I18nProvider } = await import("../lib/i18n/context");
const { ShellProvider } = await import("../components/shell/ShellContext");
const { DeskBar } = await import("../components/studio/Desks");
const { default: StudioPage } = await import("../app/(app)/[channel]/studio/page");
const { STUDIO_PROJECTS } = await import("../lib/navigation");
const { UNKNOWN_TOOLS } = await import("../lib/tool-availability");

const shell = (ui: ReactNode, filmStudio?: boolean) => (
  <I18nProvider locale="en">
    <ShellProvider operator={false} tools={UNKNOWN_TOOLS} features={{ adsFactory: false, characterStudio: false, filmStudio }}>
      {ui}
    </ShellProvider>
  </I18nProvider>
);

function flatten(node: unknown, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) node.forEach((n) => flatten(n, out));
  else if (node && typeof node === "object" && "props" in (node as object)) {
    out.push(node as ReactElement);
    flatten((node as ReactElement<{ children?: unknown }>).props.children, out);
  }
  return out;
}

beforeEach(() => {
  h.org.mockReset().mockResolvedValue({ supported: true, orgs: [], current: { id: "0a000000-0000-4000-8000-00000000000a", role: "viewer" } });
  h.client.mockReset().mockResolvedValue({ from: () => ({ select: () => { throw new Error("read"); } }) });
  h.admin.mockReset().mockResolvedValue(false);
  h.ctx.mockReset().mockResolvedValue({ selection: "all", channels: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("the Studio section", () => {
  it("is listed beside the desks only while the layout says so, under the Studio's own address", () => {
    render(shell(<DeskBar current="video" />));
    expect(screen.queryByText("Projects")).toBeNull();
    cleanup();
    render(shell(<DeskBar current="projects" />, true));
    const link = screen.getByText("Projects").closest("a")!;
    expect(link.getAttribute("href")).toBe(`/chronos${STUDIO_PROJECTS}`);
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("Scene by scene")).toBeTruthy();
    expect(STUDIO_PROJECTS).toBe("/create/projects");
  });

  it("returns the new conversation before reading the board's plan catalog", async () => {
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", "on");
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "off");
    const upsell = await import("@/lib/server/upsell");
    const catalog = vi.spyOn(upsell, "loadUpsellCatalog").mockResolvedValue(null);
    try {
      const entry = await StudioPage({ searchParams: Promise.resolve({ ai: "new" }) });
      const props = (entry as ReactElement<{ chat: ReactElement<{ fresh: boolean }>; dockEntry: string; withCanvas: boolean; column: ReactElement<{ children?: ReactNode }> }>).props;
      expect(props.dockEntry).toBe("new");
      expect(props.chat.props.fresh).toBe(true);
      expect(props.withCanvas).toBe(false);
      expect(props.column.props.children).toBeUndefined();
      const studio = await StudioPage({ searchParams: Promise.resolve({}) });
      expect(studio.props).not.toHaveProperty("chat");
      expect(catalog).not.toHaveBeenCalled();
    } finally {
      catalog.mockRestore();
    }
  });

  it.each([
    ["editor", "chronos", ORG_A, true],
    ["viewer", "chronos", ORG_A, false],
    ["editor", "chronos", ORG_B, false],
    ["editor", ALL_CHANNELS, ORG_A, false],
  ])("prefills a scoped research draft for %s at %s in %s", async (role, selection, channelOrg, expected) => {
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", "on");
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "off");
    h.org.mockResolvedValue({ supported: true, current: { id: ORG_A, role } });
    h.ctx.mockResolvedValue({ selection, channels: [{ channel_id: "chronos", org_id: channelOrg }] });
    const entry = await StudioPage({ searchParams: Promise.resolve({ ai: "new", [RESEARCH_STARTER_PARAM]: CHANNEL_RESEARCH_STARTER }) });
    const { chat } = (entry as ReactElement<{ chat: ReactElement<{ initialPrompt: string | null; takeIdea: boolean; researchPreview: ReactNode }> }>).props;
    expect(chat.props.initialPrompt).toBe(expected ? en.brainDash.channel.researchPrompt : null);
    expect(chat.props.takeIdea).toBe(false);
    expect(Boolean(chat.props.researchPreview)).toBe(expected);
  });

  it.each(["channel-analytics", "competitor-research", "audience-themes"] as const)("uses the localized %s draft only for a new scoped chat", async (starter) => {
    vi.stubEnv("NIGHTSHIFT_AI_CHAT", "on");
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "off");
    h.org.mockResolvedValue({ supported: true, current: { id: ORG_A, role: "editor" } });
    h.ctx.mockResolvedValue({ selection: "chronos", channels: [{ channel_id: "chronos", org_id: ORG_A }] });
    const promptFor = async (sp: Record<string, string | string[]>) => {
      const entry = await StudioPage({ searchParams: Promise.resolve(sp) });
      return (entry as ReactElement<{ chat: ReactElement<{ initialPrompt: string | null }> }>).props.chat.props.initialPrompt;
    };
    expect(await promptFor({ ai: "new", starter })).toBe(en.research.aiPlan.prompts[starter]);
    expect(await promptFor({ ai: "new", starter: [starter, starter] })).toBeNull();
    expect(await promptFor({ ai: "new", starter: "arbitrary-prompt" })).toBeNull();
    expect(await promptFor({ ai: "new", starter, brain: "11111111-1111-4111-8111-111111111111" })).toBeNull();
  });

  it("the switch is read on the server only", () => {
    const root = join(__dirname, "..");
    for (const f of ["components/studio/Desks.tsx", "components/shell/CustomerSidebar.tsx", "components/studio/StudioHome.tsx", "components/films/FilmCanvas.tsx", "components/films/FilmList.tsx"]) {
      const src = readFileSync(join(root, f), "utf8");
      expect(src, f).not.toMatch(/process\.env|NEXT_PUBLIC_[A-Z_]*FILM/);
    }
    const layout = readFileSync(join(root, "app/(app)/layout.tsx"), "utf8");
    expect(layout).toContain("filmStudio: filmStudioListed(filmMode, frame, filmOrgOn)");
    // The roll-up asks about the open workspace, like a channel view: every page behind the entry checks that one.
    expect(layout).toContain("filmStudioViewerOn(filmMode)");
  });
});

const ORG_A = "0a000000-0000-4000-8000-00000000000a";
const ORG_B = "0b000000-0000-4000-8000-00000000000b";
/** A member client whose org_film_settings read answers `answer` (rows, a database error, or a throw), and records what was asked. */
function switchClient(answer: () => unknown, filmOrg: () => unknown = () => ({ data: { org_id: ORG_A }, error: null })) {
  const asked: string[][] = [];
  const client = {
    from: (table: string) => {
      if (table === "films") {
        return {
          select: (cols: string) => {
            expect(cols).toBe("org_id");
            return { eq: () => ({ maybeSingle: async () => filmOrg() }) };
          },
        };
      }
      if (table !== "org_film_settings") throw new Error(`unexpected table ${table}`);
      return {
        select: (cols: string) => {
          expect(cols).toBe("org_id, film_studio_enabled");
          return {
            in: async (col: string, ids: string[]) => {
              expect(col).toBe("org_id");
              asked.push(ids);
              const a = answer();
              if (a instanceof Error) throw a;
              return a;
            },
          };
        },
      };
    },
  };
  return { client, asked };
}
const rows = (...r: Array<[string, boolean]>) => ({ data: r.map(([org_id, film_studio_enabled]) => ({ org_id, film_studio_enabled })), error: null });

describe("the workspace switch under `on` (org_film_settings, 0198)", () => {
  beforeEach(() => {
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "on");
    h.org.mockResolvedValue({
      supported: true,
      orgs: [],
      switchable: [{ id: ORG_A }, { id: ORG_B }],
      current: { id: ORG_A, role: "viewer" },
    });
  });

  it("a workspace that is off: no nav entry, and the pages are a 404", async () => {
    const { filmStudioListed, filmStudioViewerOn } = await import("../lib/server/films");
    const { client } = switchClient(() => rows([ORG_A, false]));
    h.client.mockResolvedValue(client);
    expect(filmStudioListed("on", true, await filmStudioViewerOn("on"))).toBe(false);
    const { default: List } = await import("../app/(app)/[channel]/create/projects/page");
    const { default: Canvas } = await import("../app/(app)/[channel]/create/projects/[id]/page");
    await expect(List({})).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(Canvas({ params: Promise.resolve({ id: "x" }) })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("a workspace that is on: listed, and the page opens", async () => {
    const { filmStudioListed, filmStudioViewerOn, filmStudioOpen } = await import("../lib/server/films");
    const { client, asked } = switchClient(() => rows([ORG_A, true]));
    h.client.mockResolvedValue(client);
    expect(filmStudioListed("on", false, await filmStudioViewerOn("on"))).toBe(true);
    expect(await filmStudioOpen()).toBe(true);
    // The open workspace only, through the member's own client.
    expect(asked).toEqual([[ORG_A], [ORG_A]]);
    const { default: List } = await import("../app/(app)/[channel]/create/projects/page");
    await expect(List({})).rejects.toThrow("NEXT_REDIRECT /chronos/studio?shelf=projects&moved=projects");
  });

  it("a workspace never switched (no row) is hidden", async () => {
    const { filmStudioViewerOn, filmStudioOpen } = await import("../lib/server/films");
    h.client.mockResolvedValue(switchClient(() => rows()).client);
    expect(await filmStudioViewerOn("on")).toBe(false);
    expect(await filmStudioOpen()).toBe(false);
  });

  it("a read that fails is hidden and closed, with one log line naming the workspace and the code; never open", async () => {
    const { filmStudioViewerOn, filmStudioOpen } = await import("../lib/server/films");
    const { FilmProjectsShelf } = await import("../components/studio-hub/FilmProjectsShelf");
    const { default: List } = await import("../app/(app)/[channel]/create/projects/page");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [answer, code] of [
        [() => ({ data: null, error: { code: "PGRST301", message: "JWT expired" } }), "PGRST301"],
        [() => new Error("socket hang up"), "threw"],
        [() => ({ data: null, error: null }), "unexpected_shape"],
      ] as Array<[() => unknown, string]>) {
        h.client.mockResolvedValue(switchClient(answer).client);
        for (const check of [() => filmStudioViewerOn("on"), () => filmStudioOpen()]) {
          log.mockClear();
          expect(await check()).toBe(false);
          expect(log).toHaveBeenCalledOnce();
          const line = log.mock.calls[0].map(String).join(" ");
          expect(line).toContain(ORG_A);
          expect(line).toContain(code);
          expect(line).not.toMatch(/JWT expired|socket hang up/);
        }
        await expect(List({})).rejects.toThrow("NEXT_NOT_FOUND");
        expect(await FilmProjectsShelf()).toBeNull();
      }
      // No client at all (not configured) is not a yes either.
      h.client.mockResolvedValue(null);
      log.mockClear();
      expect(await filmStudioOpen()).toBe(false);
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("the every-channel roll-up asks the open workspace only: off there and on elsewhere is not listed (no link to a 404)", async () => {
    const { filmStudioListed, filmStudioViewerOn } = await import("../lib/server/films");
    let s = switchClient(() => rows([ORG_A, false], [ORG_B, true]));
    h.client.mockResolvedValue(s.client);
    expect(filmStudioListed("on", false, await filmStudioViewerOn("on"))).toBe(false);
    expect(s.asked).toEqual([[ORG_A]]);
    s = switchClient(() => rows([ORG_A, true]));
    h.client.mockResolvedValue(s.client);
    expect(filmStudioListed("on", false, await filmStudioViewerOn("on"))).toBe(true);
  });

  it("a membership lookup that failed is hidden, with one org_context_unavailable line", async () => {
    const { filmStudioViewerOn, filmStudioOpen } = await import("../lib/server/films");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      h.org.mockResolvedValue({ supported: false, orgs: [], switchable: [], current: null, unavailable: true });
      const s = switchClient(() => rows([ORG_A, true]));
      h.client.mockResolvedValue(s.client);
      expect(await filmStudioViewerOn("on")).toBe(false);
      expect(log).toHaveBeenCalledOnce();
      expect(log.mock.calls[0].map(String).join(" ")).toContain("org_context_unavailable");
      expect(await filmStudioOpen()).toBe(false);
      expect(s.asked).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it("the open workspace on, the project's own off: the project's page is a 404", async () => {
    const { default: Canvas } = await import("../app/(app)/[channel]/create/projects/[id]/page");
    const FILM_ID = "0f000000-0000-4000-8000-00000000000f";
    const s = switchClient(
      () => rows([ORG_A, true], [ORG_B, false]),
      () => ({ data: { org_id: ORG_B }, error: null }),
    );
    h.client.mockResolvedValue(s.client);
    await expect(Canvas({ params: Promise.resolve({ id: FILM_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(s.asked).toEqual([[ORG_A], [ORG_B]]);
    // A project RLS does not show (missing, or a workspace the caller is not in) is the same 404.
    h.client.mockResolvedValue(switchClient(() => rows([ORG_A, true]), () => ({ data: null, error: null })).client);
    await expect(Canvas({ params: Promise.resolve({ id: FILM_ID }) })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("the Studio's live and timeline views follow the open workspace; a project's own workspace is left to its routes", async () => {
    const FILM_ID = "0f000000-0000-4000-8000-00000000000f";
    const open = async (sp: Record<string, string>) =>
      ((await StudioPage({ searchParams: Promise.resolve(sp) })) as ReactElement<{ filmStudio: boolean; userId?: string | null }>).props;
    for (const view of ["live", "timeline"]) {
      // The open workspace off: closed, whatever the project.
      h.client.mockResolvedValue(switchClient(() => rows([ORG_A, false])).client);
      const closed = await open({ view, film: FILM_ID });
      expect(closed.filmStudio, view).toBe(false);
      if (view === "timeline") expect(closed.userId).toBeNull();
      // The open workspace on, a stale project id from another workspace that is off: the section is open (no false "switched off for
      // this workspace"); /api/films/[id] answers 404 for the project, which the view shows as "not found" with a way on.
      const s = switchClient(() => rows([ORG_A, true], [ORG_B, false]), () => ({ data: { org_id: ORG_B }, error: null }));
      h.client.mockResolvedValue(s.client);
      const permitted = await open({ view, film: FILM_ID });
      expect(permitted.filmStudio, view).toBe(true);
      if (view === "timeline") expect(permitted.userId).toBe("u1");
    }
  });

  it("`admins` and `off` read no workspace switch: an admin sees it, anyone else does not", async () => {
    const { filmStudioListed, filmStudioViewerOn, filmStudioOpen } = await import("../lib/server/films");
    const s = switchClient(() => rows([ORG_A, false]));
    h.client.mockResolvedValue(s.client);
    expect(await filmStudioViewerOn("admins")).toBe(false);
    expect(await filmStudioViewerOn("off")).toBe(false);
    expect(filmStudioListed("admins", true, false)).toBe(true);
    expect(filmStudioListed("admins", false, true)).toBe(false);
    expect(filmStudioListed("off", true, true)).toBe(false);
    expect(await filmStudioOpen("admins")).toBe(false);
    h.admin.mockResolvedValue(true);
    expect(await filmStudioOpen("admins")).toBe(true);
    expect(await filmStudioOpen("off")).toBe(false);
    expect(s.asked).toEqual([]);
    expect(h.org).not.toHaveBeenCalled();
  });
});

describe("the pages", () => {
  it("are a 404 while the switch is off, and read nothing", async () => {
    const { default: List } = await import("../app/(app)/[channel]/create/projects/page");
    const { default: Canvas } = await import("../app/(app)/[channel]/create/projects/[id]/page");
    for (const v of ["", "off", "enabled"]) {
      vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", v);
      await expect(List({})).rejects.toThrow("NEXT_NOT_FOUND");
      await expect(Canvas({ params: Promise.resolve({ id: "x" }) })).rejects.toThrow("NEXT_NOT_FOUND");
    }
    expect(h.org).not.toHaveBeenCalled();
    expect(h.client).not.toHaveBeenCalled();
  });

  it("`admins`: a 404 for anyone but a platform admin; for an admin the list is the Studio home's Projects shelf", async () => {
    vi.stubEnv("NIGHTSHIFT_FILM_STUDIO", "admins");
    const { default: List } = await import("../app/(app)/[channel]/create/projects/page");
    const { FilmProjectsShelf } = await import("../components/studio-hub/FilmProjectsShelf");
    await expect(List({})).rejects.toThrow("NEXT_NOT_FOUND");
    // Off for this viewer, the shelf draws nothing and reads nothing either.
    expect(await FilmProjectsShelf()).toBeNull();
    expect(h.org).not.toHaveBeenCalled();
    h.admin.mockResolvedValue(true);
    // The old list URL now redirects (once, on the same channel) to the shelf that lists the projects.
    await expect(List({})).rejects.toThrow("NEXT_REDIRECT /chronos/studio?shelf=projects&moved=projects");
    expect(h.org).not.toHaveBeenCalled();
    h.client.mockResolvedValue({
      from: () => {
        const q = { eq: () => q, neq: () => q, order: () => q, limit: async () => ({ data: [], error: null }) };
        return { select: () => q };
      },
    });
    const tree = flatten(await FilmProjectsShelf());
    const list = tree.find((n) => (n.props as { initial?: unknown }).initial);
    // A viewer gets the list without the button: presentation only, the database checks the role again.
    expect(list?.props).toMatchObject({ initial: { state: "ok", films: [] }, canEdit: false, channel: null });
  });
});
