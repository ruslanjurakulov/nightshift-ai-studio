// @vitest-environment jsdom
/**
 * Probe, PR #1008: the recovery panel's states the PR's own suite does not reach. What would break without these: a quote
 * button that can be pressed twice while it is already asking, a 5xx at confirmation read as a settled refusal (dropping the
 * key, so the next press could place a second hold), a rate-limit on a retry throwing the key away, a stale tab confirming, an
 * exempt or zero quote shown as a hold, one person's pending confirmation surfacing for another, the lane's remedy pointing
 * at a panel that is not mounted, and the "new film" links pointing at routes that do not exist.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { studioLiveEn as c } from "../lib/i18n/studio-live/en";
import { studioLiveRu } from "../lib/i18n/studio-live/ru";
import { studioLiveUz } from "../lib/i18n/studio-live/uz";
import { shelfFromQuery } from "../lib/studioRoutes";
import type { Film } from "../lib/films";
import { FILM, ORG, S1, filmJson, sceneJson } from "./films-fixtures";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/alpha${p}` }));
vi.mock("next/navigation", () => ({ usePathname: () => "/alpha/studio", useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ refresh() {} }) }));

const { FilmRecovery, filmRecoveryKey } = await import("../components/studio-live/FilmRecovery");
const { LiveView } = await import("../components/studio-live/LiveView");

const VIEWER = "00b8c819-6efb-4642-8c4d-a0c8513bb8ba";
const OTHER_VIEWER = "11b8c819-6efb-4642-8c4d-a0c8513bb8bb";
const STOPPED = "787e1d2d-2b3f-4891-9a3a-9bf53ea39109";
const NEXT = "0fa59335-77a9-44a3-949d-211dbe15d423";
const QUOTE_ID = `fq-3-${"b".repeat(32)}`;
const FILM_OBJ = { id: FILM, orgId: ORG, version: 3 } as unknown as Film;

type Answer = { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
let answer: (url: string) => Answer;

beforeEach(() => {
  calls = [];
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
    const a = await answer(url);
    return new Response(JSON.stringify(a.body), { status: a.status });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const quote = (over: Record<string, unknown> = {}) => ({
  status: 200, body: { quote: { mode: "resume", from: STOPPED, total: 22.5, quoteId: QUOTE_ID, carried: 0, startable: true, exempt: false, blockedBy: [], ...over } },
});
const starts = () => calls.filter((x) => x.url.endsWith("/resume/start")).map((x) => x.body);
const stored = () => Object.keys(window.sessionStorage).filter((k) => k.startsWith("nightshift:film-recovery:"));
const panel = (props: Partial<{ viewer: string; stale: boolean; onQueued: () => void }> = {}) => (
  <FilmRecovery film={FILM_OBJ} viewer={props.viewer ?? VIEWER} segment={STOPPED} stale={props.stale ?? false} onQueued={props.onQueued ?? (() => {})} />
);

describe("recovery panel states (#1008)", () => {
  it("loading: while the quote is asked, the button reads 'Checking', is aria-disabled and keeps focus, so a second press sends nothing", async () => {
    let release: (a: { status: number; body: unknown }) => void = () => {};
    answer = (url) => (url.endsWith("/resume/quote") ? new Promise((r) => { release = r; }) : { status: 200, body: {} });
    render(panel());
    const key = screen.getByRole("button", { name: c.recovery.getQuote });
    key.focus();
    fireEvent.click(key);
    const busy = await screen.findByRole("button", { name: c.recovery.quoting });
    // aria-disabled, not disabled: a disabled key drops focus to <body> (Pixel M1). The panel's own guard refuses the second press.
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    expect(calls.filter((x) => x.url.endsWith("/resume/quote"))).toHaveLength(1);
    await act(async () => release(quote()));
    expect(await screen.findByRole("button", { name: c.recovery.confirmResume })).toBeTruthy();
  });

  it("a quote that the server cannot give (502) says it failed and offers Check again, never a confirmation", async () => {
    answer = () => ({ status: 502, body: { error: "failed" } });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    expect((await screen.findByRole("alert")).textContent).toContain(c.recovery.reasons.failed);
    expect(screen.getByRole("button", { name: c.recovery.checkAgain })).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.recovery.confirmResume })).toBeNull();
  });

  it("a 500 at confirmation is not a settled refusal: the key is kept and the retry sends the identical body, then queues", async () => {
    let n = 0;
    const queued = vi.fn();
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return quote();
      if (url.endsWith("/resume/start")) return ++n === 1 ? { status: 500, body: { error: "failed" } } : { status: 200, body: { start: { ok: true, id: NEXT, replayed: true } } };
      return { status: 200, body: {} };
    };
    render(panel({ onQueued: queued }));
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    await screen.findByText(c.recovery.unknown);
    expect(stored()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: c.recovery.retryConfirmation }));
    await screen.findByText(c.recovery.queued);
    expect(queued).toHaveBeenCalledTimes(1);
    expect(starts()).toHaveLength(2);
    expect(starts()[0]).toEqual(starts()[1]);
    expect(stored()).toHaveLength(0);
  });

  it("a rate limit on a retry keeps the confirmation (it cannot prove the first request made nothing)", async () => {
    let n = 0;
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return quote();
      if (url.endsWith("/resume/start")) return ++n === 1 ? Promise.reject(new Error("lost")) : { status: 429, body: { error: "rate_limited" } };
      return { status: 200, body: {} };
    };
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.retryConfirmation }));
    await waitFor(() => expect(starts()).toHaveLength(2));
    expect(await screen.findByRole("button", { name: c.recovery.retryConfirmation })).toBeTruthy();
    expect(stored()).toHaveLength(1);
    expect(starts()[0]).toEqual(starts()[1]);
  });

  it("a stale tab can neither quote nor confirm nor retry a stored confirmation", async () => {
    answer = () => quote();
    const { unmount } = render(panel({ stale: true }));
    const q = screen.getByRole("button", { name: c.recovery.getQuote }) as HTMLButtonElement;
    expect(q.disabled).toBe(true);
    fireEvent.click(q);
    unmount();
    window.sessionStorage.setItem(filmRecoveryKey(FILM_OBJ, VIEWER, STOPPED), JSON.stringify({ quote_id: QUOTE_ID, idem: "a".repeat(32), mode: "resume" }));
    render(panel({ stale: true }));
    const retry = screen.getByRole("button", { name: c.recovery.retryConfirmation }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(calls.filter((x) => x.method === "POST")).toHaveLength(0);
  });

  it("an exempt workspace and a zero total both read 'No credits will be held', never a hold of 0", async () => {
    for (const over of [{ exempt: true }, { total: 0 }]) {
      cleanup();
      answer = () => quote(over);
      render(panel());
      fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
      await screen.findByText(c.recovery.noHold);
      expect(screen.queryByText(/Credits to hold/)).toBeNull();
    }
  });

  it("Back leaves the quote without sending anything, and the quote can be asked again", async () => {
    answer = () => quote();
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.back }));
    expect(screen.getByRole("button", { name: c.recovery.getQuote })).toBeTruthy();
    expect(starts()).toHaveLength(0);
  });

  it("one person's pending confirmation never surfaces for another person on the same tab", () => {
    window.sessionStorage.setItem(filmRecoveryKey(FILM_OBJ, VIEWER, STOPPED), JSON.stringify({ quote_id: QUOTE_ID, idem: "a".repeat(32), mode: "resume" }));
    render(panel({ viewer: OTHER_VIEWER }));
    expect(screen.queryByRole("button", { name: c.recovery.retryConfirmation })).toBeNull();
    expect(screen.getByRole("button", { name: c.recovery.getQuote })).toBeTruthy();
  });

  it("a tampered stored confirmation is ignored rather than sent", () => {
    window.sessionStorage.setItem(filmRecoveryKey(FILM_OBJ, VIEWER, STOPPED), JSON.stringify({ quote_id: "fq-3-zz", idem: "x", mode: "publish" }));
    render(panel());
    expect(screen.queryByRole("button", { name: c.recovery.retryConfirmation })).toBeNull();
  });
});

describe("the lane's remedy per film state (#1008)", () => {
  const seg = (over: Record<string, unknown>) => ({
    id: STOPPED, status: "settled", assembly_status: "failed", assembly_asset_id: null, confirmed_credits: 40, captured_credits: 30,
    assembly_confirmed_credits: 8, assembly_charged_credits: null, created_at: "2026-11-21T00:00:00Z", ...over,
  });
  const liveAnswer = (status: string, segOver: Record<string, unknown>, viewerId: string | null) => () => ({
    status: 200, body: { film: filmJson({ status }, [sceneJson(S1, 0, {})]), viewer_id: viewerId, takes: [], segments: [seg(segOver)] },
  });

  it("paused but the newest segment still holds credits (running): no panel, and the remedy does not point at one", async () => {
    answer = liveAnswer("paused", { status: "running" }, VIEWER);
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-lane");
    expect(screen.queryByTestId("live-film-recovery")).toBeNull();
    const remedy = screen.getByTestId("live-lane-remedy");
    expect([c.lane.assembly.remedyPanel, c.lane.assembly.remedyAskAdmin]).not.toContain(remedy.textContent);
  });

  it("a released segment is recoverable like a settled one (panel and remedy for an owner or admin)", async () => {
    answer = liveAnswer("paused", { status: "released" }, VIEWER);
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    expect((await screen.findByTestId("live-lane-remedy")).textContent).toBe(c.lane.assembly.remedyPanel);
    expect(screen.getByTestId("live-film-recovery")).toBeTruthy();
  });

  it("a failed film that is not paused keeps the plain remedy, never the panel or ask-an-admin", async () => {
    answer = liveAnswer("failed", {}, null);
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const remedy = await screen.findByTestId("live-lane-remedy");
    expect([c.lane.assembly.remedyPaused, c.lane.assembly.remedyOurs]).toContain(remedy.textContent);
    expect(screen.queryByTestId("live-film-recovery")).toBeNull();
  });
});

describe("new-film links resolve to real routes (#1008)", () => {
  it("the storyboard and the Projects shelf both exist as App Router pages, and ?shelf=projects lands on Projects", () => {
    const app = join(__dirname, "..", "app", "(app)", "[channel]");
    expect(existsSync(join(app, "create", "projects", "[id]", "page.tsx"))).toBe(true);
    expect(existsSync(join(app, "studio", "page.tsx"))).toBe(true);
    expect(shelfFromQuery("projects")).toBe("projects");
  });
});

describe("recovery copy in en/ru/uz (#1008)", () => {
  const dicts = { en: c, ru: studioLiveRu, uz: studioLiveUz } as const;
  const flat = (o: unknown, p = ""): Record<string, string> =>
    Object.entries(o as Record<string, unknown>).reduce<Record<string, string>>((acc, [k, v]) => {
      if (typeof v === "string") acc[p + k] = v;
      else if (v && typeof v === "object") Object.assign(acc, flat(v, `${p}${k}.`));
      return acc;
    }, {});
  const placeholders = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort();

  it("the same keys (including the free-form reasons map), none empty, and the same {placeholders}", () => {
    const en = { ...flat(c.recovery, "recovery."), ...flat(c.lane.assembly, "assembly.") };
    for (const [loc, d] of Object.entries(dicts)) {
      const x = { ...flat(d.recovery, "recovery."), ...flat(d.lane.assembly, "assembly.") };
      expect(Object.keys(x).sort(), loc).toEqual(Object.keys(en).sort());
      for (const [k, v] of Object.entries(x)) {
        expect(v.trim().length, `${loc} ${k}`).toBeGreaterThan(0);
        expect(placeholders(v), `${loc} ${k}`).toEqual(placeholders(en[k]));
      }
    }
    expect(studioLiveRu.signIn.trim()).not.toBe("");
    expect(studioLiveUz.signIn.trim()).not.toBe("");
  });

  it("ru and uz are translated, not English copied over", () => {
    for (const d of [studioLiveRu, studioLiveUz]) {
      for (const k of ["heading", "getQuote", "confirmResume", "confirmAssembly", "retryConfirmation", "unknown"] as const) {
        expect(d.recovery[k], k).not.toBe(c.recovery[k]);
      }
      for (const k of ["remedyPanel", "remedyAskAdmin"] as const) expect(d.lane.assembly[k], k).not.toBe(c.lane.assembly[k]);
    }
  });
});

describe("recovery panel focus and live regions (Pixel on #1008)", () => {
  it("the status region exists before any words arrive, so its announcements are heard", () => {
    answer = () => quote();
    render(panel());
    const region = screen.getByTestId("recovery-status");
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe("");
  });

  it("a blocked quote moves focus to its reasons, inside the persistent region, with each li in a ul", async () => {
    answer = () => quote({ startable: false, total: null, quoteId: null, blockedBy: ["country_blocked"] });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    const region = screen.getByTestId("recovery-status");
    await waitFor(() => expect(document.activeElement).toBe(region));
    for (const li of region.querySelectorAll("li")) expect(li.parentElement?.tagName).toBe("UL");
    expect(screen.queryByText(c.recovery.remaining)).toBeNull();
    // country_blocked gets the new-film remedy, not a dead end.
    expect(screen.getByTestId("recovery-open-storyboard")).toBeTruthy();
    expect(screen.getByTestId("recovery-new-project")).toBeTruthy();
  });

  it("a refused quote moves focus to the one alert that says why", async () => {
    answer = () => ({ status: 403, body: { error: "forbidden" } });
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert.textContent).toContain(c.recovery.reasons.forbidden);
  });

  it("Confirm (removed while starting) hands focus to the status; Back hands it to Check", async () => {
    let release: (a: { status: number; body: unknown }) => void = () => {};
    answer = (url) => (url.endsWith("/resume/start") ? new Promise((r) => { release = r; }) : quote());
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.back }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: c.recovery.getQuote })));
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    await screen.findByText(c.recovery.starting);
    expect(document.activeElement).toBe(screen.getByTestId("recovery-status"));
    await act(async () => release({ status: 200, body: { start: { ok: true, id: NEXT, replayed: false } } }));
  });

  it("a lost answer with a refusal shows one alert (not two stacked) and focuses the retry key", async () => {
    let n = 0;
    answer = (url) => {
      if (!url.endsWith("/resume/start")) return quote();
      n += 1;
      return n === 1 ? { status: 503, body: {} } : { status: 401, body: { error: "session_expired" } };
    };
    render(panel());
    fireEvent.click(screen.getByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.retryConfirmation }));
    await screen.findByRole("link", { name: "Sign in" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain(c.recovery.unknown);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: c.recovery.retryConfirmation })));
  });
});
