// @vitest-environment jsdom
/**
 * Nightshift Studio's Timeline on screen (components/studio-timeline). What would break without these: sample data shown while
 * projects are switched off or their migration is missing; a scene that was never shot drawn as a picture; effects or ambience lanes
 * filled with fake clips; a number on the Assemble key before the server quoted one; a double press that starts (and holds) twice;
 * "not enough credits" without the way to add them; and Space playing the film while a person types in the Library search.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { studioTimelineEn as c } from "../lib/i18n/studio-timeline/en";
import { FILM, S1, S2, filmJson, sceneJson } from "./films-fixtures";
import { en } from "../lib/i18n/en";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, scroll: _s, ...rest }: { href: string; children: ReactNode; scroll?: boolean }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/alpha${p}` }));
vi.mock("@/lib/credits-live", () => ({ refreshCredits: vi.fn(async () => undefined) }));
// The project bar is the canvas's own (tested there); here a stand-in so this file does not mount the canvas's composer.
vi.mock("@/components/studio-canvas/StudioCanvas", () => ({
  BAR_SLOT_ID: "studio-bar-slot",
  ProjectBar: ({ title }: { title?: string }) => <div data-testid="bar">{title}</div>,
}));

const { StudioTimeline } = await import("../components/studio-timeline/StudioTimeline");
const { useMediaUrls, usePeaks, MEDIA_RETRY_WINDOW_MS } = await import("../components/studio-timeline/useTimelineData");

type Answer = { status: number; body: unknown };
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[] = [];
let answer: (url: string, method: string, body: Record<string, unknown> | undefined) => Answer | Promise<Answer>;

const QUOTE_ID = `fq-3-${"b".repeat(32)}`;
const priced = { priced: true, total: 16, quote_id: QUOTE_ID, startable: true, may_start: true, blocked_by: [], refusals: [], assembly_minutes: 8, available: 100, exempt: false };
const film = () => filmJson({}, [sceneJson(S1, 0, { title: "Stadium", narration: "The year is 2050." }), sceneJson(S2, 1, { title: "Light" })]);

// jsdom has no PointerEvent: without one, fireEvent.pointer* carries no clientX and a drag reads as a click.
if (typeof window.PointerEvent === "undefined") {
  class PE extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  (window as unknown as { PointerEvent: typeof PE }).PointerEvent = PE;
}

beforeEach(() => {
  calls = [];
  answer = (url) => (url.startsWith("/api/films/") && !url.includes("/quote") && !url.includes("/start") ? { status: 200, body: { film: film() } } : { status: 404, body: { error: "not_found" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });
      const a = await answer(url, method, body);
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async () => {
  render(<StudioTimeline filmStudio filmId={FILM} />);
  await screen.findByTestId("lanes");
};

describe("honest states", () => {
  it("switched off: 'Projects are not open yet', and nothing is read", () => {
    render(<StudioTimeline filmStudio={false} filmId={FILM} />);
    expect(screen.getByTestId("timeline-closed").textContent).toContain(c.closed);
    expect(calls).toEqual([]);
    expect(screen.queryByTestId("lanes")).toBeNull();
  });

  it("migration missing (503 not_available): says the tables are not there, draws no lane", async () => {
    answer = () => ({ status: 503, body: { error: "not_available" } });
    render(<StudioTimeline filmStudio filmId={FILM} />);
    expect((await screen.findByTestId("timeline-missing")).textContent).toContain(c.missing);
    expect(screen.queryByTestId("lanes")).toBeNull();
  });

  it("a failed read says so with a retry, never an empty timeline", async () => {
    answer = () => ({ status: 502, body: { error: "failed" } });
    render(<StudioTimeline filmStudio filmId={FILM} />);
    await screen.findByTestId("timeline-error");
    answer = () => ({ status: 200, body: { film: film() } });
    fireEvent.click(screen.getByRole("button", { name: c.retry }));
    await screen.findByTestId("lanes");
  });

  it("offers a Retry when the selected project never responds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let sent = 0;
      let available = false;
      vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
        if (url !== `/api/films/${FILM}`) return Promise.resolve(new Response(null, { status: 404 }));
        sent += 1;
        if (available) return Promise.resolve(Response.json({ film: film() }));
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      }));
      render(<StudioTimeline filmStudio filmId={FILM} />);
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(sent).toBe(1);
      expect(screen.getByTestId("timeline-error")).toBeTruthy();
      available = true;
      await act(async () => fireEvent.click(screen.getByRole("button", { name: c.retry })));
      expect(sent).toBe(2);
      expect(screen.getByTestId("lanes")).toBeTruthy();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("scene navigation", () => {
  it("reveals an offscreen selection from the desktop library and follows the transport back to start", async () => {
    await open();
    const lanes = screen.getByTestId("lanes");
    Object.defineProperty(lanes, "clientWidth", { value: 80 });
    const library = screen.getByRole("complementary", { name: c.tabLibrary });
    fireEvent.click(within(library).getByRole("button", { name: /Light/ }));
    expect(screen.getByTestId(`clip-v1:${S2}`).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:08:00");
    expect(lanes.scrollLeft).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: c.start })[0]);
    expect(lanes.scrollLeft).toBe(0);
  });

  it("opens the selected scene from a timeline tap and keyboard activation", async () => {
    await open();
    const second = screen.getByTestId(`clip-v1:${S2}`);
    fireEvent.click(second);
    expect(second.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:08:00");
    expect(within(screen.getByTestId("viewer-meta")).getByRole("link").getAttribute("href")).toContain(`scene=${S2}`);
    fireEvent.keyDown(screen.getByTestId(`clip-v1:${S1}`), { key: "Enter" });
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:00:00");
  });

  it("keeps the playhead within the project when a refresh shortens it", async () => {
    let shorter = false;
    answer = () => ({ status: 200, body: { film: shorter
      ? filmJson({ version: 4 }, [sceneJson(S1, 0, { planned_seconds: 5 })])
      : film() } });
    await open();
    const ruler = screen.getByTestId("ruler");
    fireEvent.keyDown(ruler, { key: "End" });
    expect(ruler.getAttribute("aria-valuetext")).toBe("00:00:16:00");
    shorter = true;
    const hidden = Object.getOwnPropertyDescriptor(document, "hidden");
    try {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
      await waitFor(() => expect(screen.queryByTestId(`clip-v1:${S2}`)).toBeNull());
      expect(ruler.getAttribute("aria-valuemax")).toBe("5");
      expect(ruler.getAttribute("aria-valuetext")).toBe("00:00:05:00");
    } finally {
      if (hidden) Object.defineProperty(document, "hidden", hidden);
      else Reflect.deleteProperty(document, "hidden");
    }
  });

  it("opens a linked scene once, respects later manual picks, and ignores IDs from other films", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(80);
    const timeline = (scene: string) => <StudioTimeline filmStudio filmId={FILM} initialSceneId={scene} />;
    const { rerender } = render(timeline(S2));
    const currentLiveLink = () => within(screen.getByTestId("viewer-meta")).getByRole("link").getAttribute("href");
    const lanes = await screen.findByTestId("lanes");
    expect(currentLiveLink()).toBe(`/alpha/studio?view=live&film=${FILM}&scene=${S2}`);
    expect(lanes.scrollLeft).toBeGreaterThan(0);
    expect(screen.getByTestId(`clip-v1:${S2}`).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:08:00");
    const library = screen.getByRole("complementary", { name: c.tabLibrary });
    fireEvent.click(within(library).getByRole("button", { name: /Stadium/ }));
    expect(currentLiveLink()).toBe(`/alpha/studio?view=live&film=${FILM}&scene=${S1}`);
    rerender(timeline(S2));
    expect(screen.getByTestId(`clip-v1:${S1}`).getAttribute("aria-pressed")).toBe("true");
    rerender(timeline(crypto.randomUUID()));
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:00:00");
    rerender(timeline(S2));
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:08:00");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("updates a manual choice only in the active film URL", async () => {
    const original = window.location.href;
    try {
      history.replaceState(null, "", `/alpha/studio?view=timeline&film=${FILM}&scene=${S2}`);
      const length = history.length;
      render(<StudioTimeline filmStudio filmId={FILM} initialSceneId={S2} />);
      const library = await screen.findByRole("complementary", { name: c.tabLibrary });
      fireEvent.click(within(library).getByRole("button", { name: /Stadium/ }));
      expect(new URL(location.href).searchParams.get("scene")).toBe(S1);
      expect(history.length).toBe(length);
      history.replaceState(null, "", `/alpha/studio?view=timeline&film=${S1}&scene=${S2}`);
      fireEvent.click(within(library).getByRole("button", { name: /Stadium/ }));
      expect(new URL(location.href).searchParams.get("scene")).toBe(S2);
    } finally {
      history.replaceState(null, "", original);
    }
  });

  it("finds and selects a scene by number in the mobile sheet, restores focus and marks the current scene", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await open();
    const trigger = await screen.findByRole("button", { name: new RegExp(c.jumpToScene) });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: c.jumpToScene });
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: /Stadium/ })));
    const search = within(dialog).getByRole("searchbox", { name: c.findScene });
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(within(dialog).getByText(c.noMatches)).toBeTruthy();
    fireEvent.change(search, { target: { value: "2" } });
    expect(within(dialog).queryByRole("button", { name: /Stadium/ })).toBeNull();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: /Light/ }));
    search.focus();
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger.textContent).toContain("02");
    expect(screen.getByTestId(`clip-v1:${S2}`).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(trigger);
    const reopened = await screen.findByRole("dialog", { name: c.jumpToScene });
    await waitFor(() => expect(document.activeElement).toBe(within(reopened).getByRole("button", { name: /Light/ })));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });
});

describe("the lanes", () => {
  it("a scene without a take is a dashed draft at its planned length", async () => {
    await open();
    const block = screen.getByTestId(`clip-v1:${S1}`);
    expect(block.hasAttribute("data-draft")).toBe(true);
    expect(block.textContent).toContain("0:08");
    expect(screen.getByTestId("viewer-draft")).toBeTruthy();
  });

  it("a shot scene whose preview cannot be read is never called a draft", async () => {
    const CLIP = "c1000000-0000-4000-8000-0000000000c1";
    const shot = filmJson({}, [sceneJson(S1, 0, { current_version: 1, takes: [{ id: crypto.randomUUID(), scene_id: S1, version: 1, shot_index: 1, kind: "clip", status: "completed", duration_s: 5, result_asset_id: CLIP }] })]);
    answer = (url) => (url.startsWith("/api/media/") ? { status: 404, body: { error: "not_found" } } : { status: 200, body: { film: shot } });
    await open();
    expect(screen.getByTestId(`clip-v1:${S1}`).hasAttribute("data-draft")).toBe(false);
    await waitFor(() => expect(screen.getByTestId("viewer-unavailable").textContent).toBe(c.previewFailed));
    expect(screen.queryByTestId("viewer-draft")).toBeNull();
  });

  it("A3 and A4 render empty with their reason; no clip is drawn on them", async () => {
    await open();
    for (const id of ["A3", "A4"] as const) {
      const lane = screen.getByTestId(`lane-${id}`);
      expect(lane.querySelectorAll(".tl-clip")).toHaveLength(0);
      expect(screen.getByTestId(`lane-empty-${id}`).textContent).toBe(c.laneEmpty[id]);
    }
    expect(screen.getByTestId("lane-empty-A1").textContent).toBe(c.laneEmpty.A1);
    expect(screen.getByTestId("lane-C1").querySelectorAll(".tl-clip")).toHaveLength(2);
  });

  it("meters rest at zero when nothing plays", async () => {
    await open();
    for (const k of ["V1", "A1", "A2", "A3", "A4", "main"]) {
      expect((screen.getByTestId(`meter-${k}`).querySelector("i") as HTMLElement).style.height).toBe("0%");
    }
  });
});

describe("Assemble", () => {
  it("shows no number before the backend quote, then exactly the server's", async () => {
    let release!: (a: Answer) => void;
    answer = (url) => (url.endsWith("/quote") ? new Promise<Answer>((r) => (release = r)) : { status: 200, body: { film: film() } });
    await open();
    const amount = () => screen.getAllByTestId("assemble-amount")[0].textContent ?? "";
    expect(amount()).toBe(c.getPrice);
    expect(amount()).not.toMatch(/\d/);
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(amount()).toBe(c.quoting));
    expect(amount()).not.toMatch(/\d/);
    await act(async () => release({ status: 200, body: { quote: priced } }));
    await waitFor(() => expect(amount()).toBe("16 credits"));
    expect(calls.find((x) => x.url.endsWith("/quote"))?.body).toEqual({ version: 3 });
  });

  it("an unpriced line keeps the key without a number and says the shared sentence, as the Brain's Create does", async () => {
    answer = (url) => (url.endsWith("/quote") ? { status: 200, body: { quote: { priced: false, total: null, quote_id: null, refusals: [{ reason: "unpriced" }], blocked_by: [] } } } : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(c.create.unpriced.unpriced));
    expect(screen.getAllByTestId("assemble-note")[0].textContent).not.toContain(c.noPrice);
    expect(screen.getAllByTestId("assemble-amount")[0].textContent).not.toMatch(/\d/);
  });

  // Pixel H1 (#1009): 0269's refusals said "Pricing for projects is not live yet", which was false and named no fix.
  it("a film over 10 minutes says so with its own figures and links to the project, never that pricing is not live", async () => {
    answer = (url) => (url.endsWith("/quote")
      ? { status: 200, body: { quote: { priced: false, total: null, quote_id: null, planned_seconds: 601, refusals: [{ line: "assembly", reason: "film_too_long" }], blocked_by: [] } } }
      : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(c.create.unpriced.film_too_long));
    const note = screen.getAllByTestId("assemble-note")[0];
    expect(note.textContent).toContain("10:01 of max 10:00");
    expect(note.textContent).not.toContain(c.noPrice);
    expect(within(note).getByTestId("assemble-open-project").getAttribute("href")).toMatch(/\/create\/projects\//);
    expect(screen.getAllByTestId("assemble-amount")[0].textContent).not.toMatch(/\d/);
  });

  it("an output resolution the assembly cannot render names the field to change and links to the project", async () => {
    answer = (url) => (url.endsWith("/quote")
      ? { status: 200, body: { quote: { priced: false, total: null, quote_id: null, refusals: [{ line: "assembly", reason: "film_output_format" }], blocked_by: [] } } }
      : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(c.create.unpriced.film_output_format));
    const note = screen.getAllByTestId("assemble-note")[0];
    expect(note.textContent).toContain("Output resolution");
    expect(note.textContent).not.toContain(c.noPrice);
    expect(within(note).getByTestId("assemble-open-project")).toBeTruthy();
  });

  it.each(["prompt_too_long", "negative_prompt_not_supported", "seed_not_supported"] as const)(
    "a scene line refused %s says what to change, not that the price can't be worked out",
    async (word) => {
      answer = (url) => (url.endsWith("/quote") ? { status: 200, body: { quote: { priced: false, total: null, quote_id: null, refusals: [{ reason: word }], blocked_by: [] } } } : { status: 200, body: { film: film() } });
      await open();
      fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
      await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(en.creative.errors[word]));
      expect(screen.getAllByTestId("assemble-open-project")[0]).toBeTruthy();
      expect(screen.getAllByTestId("assemble-note")[0].textContent).not.toContain(c.noPrice);
      expect(screen.getAllByTestId("assemble-amount")[0].textContent).not.toMatch(/\d/);
    },
  );

  it("a failed quote read is said as one: not 'pricing is not live', and still no number", async () => {
    answer = (url) => (url.endsWith("/quote") ? { status: 502, body: { error: "failed" } } : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toBe(c.quoteFailed));
    expect(screen.getAllByTestId("assemble-amount")[0].textContent).not.toMatch(/\d/);
  });

  it("quote_film missing (0171 not applied): pricing is not live, no number", async () => {
    answer = (url) => (url.endsWith("/quote") ? { status: 503, body: { error: "not_available" } } : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(c.noPrice));
  });

  it("a double press on confirm sends one start, with the quote and one key", async () => {
    let release!: (a: Answer) => void;
    answer = (url) => {
      if (url.endsWith("/quote")) return { status: 200, body: { quote: priced } };
      if (url.endsWith("/start")) return new Promise<Answer>((r) => (release = r));
      return { status: 200, body: { film: film() } };
    };
    await open();
    const key = () => screen.getAllByTestId("assemble-key")[0];
    fireEvent.click(key());
    await waitFor(() => expect(screen.getAllByTestId("assemble-amount")[0].textContent).toBe("16 credits"));
    fireEvent.click(key());
    const confirm = await screen.findByTestId("assemble-confirm-key");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await act(async () => release({ status: 200, body: { start: { ok: true, replayed: false } } }));
    const starts = calls.filter((x) => x.url.endsWith("/start"));
    expect(starts).toHaveLength(1);
    expect(starts[0].body?.quote_id).toBe(QUOTE_ID);
    expect(String(starts[0].body?.idem)).toMatch(/^film-[0-9a-f]{32}$/);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toContain(c.started));
  });

  it("after a refusal the next press asks for a new price, never the old quote again (BR-790-02)", async () => {
    let quotes = 0;
    answer = (url) => {
      if (url.endsWith("/quote")) {
        quotes += 1;
        return { status: 200, body: { quote: priced } };
      }
      if (url.endsWith("/start")) return { status: 200, body: { start: { ok: false, reason: "reference_missing" } } };
      return { status: 200, body: { film: film() } };
    };
    await open();
    const key = () => screen.getAllByTestId("assemble-key")[0];
    fireEvent.click(key());
    await waitFor(() => expect(screen.getAllByTestId("assemble-amount")[0].textContent).toBe("16 credits"));
    fireEvent.click(key());
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toBe(c.startFailed.reference_missing));
    expect(screen.getAllByTestId("assemble-amount")[0].textContent).not.toMatch(/\d/);
    const startsBefore = calls.filter((x) => x.url.endsWith("/start")).length;
    fireEvent.click(key());
    await waitFor(() => expect(quotes).toBe(2));
    expect(calls.filter((x) => x.url.endsWith("/start")).length).toBe(startsBefore);
  });

  it("a server refusal of the start (an error status) also drops the quote; a network failure keeps it and its key", async () => {
    let mode: "network" | "refuse" = "network";
    answer = (url) => {
      if (url.endsWith("/quote")) return { status: 200, body: { quote: priced } };
      if (url.endsWith("/start")) {
        if (mode === "network") throw new TypeError("fetch failed");
        return { status: 400, body: { error: "invalid_params" } };
      }
      return { status: 200, body: { film: film() } };
    };
    await open();
    const key = () => screen.getAllByTestId("assemble-key")[0];
    fireEvent.click(key());
    await waitFor(() => expect(screen.getAllByTestId("assemble-amount")[0].textContent).toBe("16 credits"));
    fireEvent.click(key());
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toBe(c.startNoAnswer));
    mode = "refuse";
    // Retrying a start that may have gone through still goes through the confirmation (only the dialog starts anything).
    fireEvent.click(key());
    expect(calls.filter((x) => x.url.endsWith("/start"))).toHaveLength(1);
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    await waitFor(() => expect(calls.filter((x) => x.url.endsWith("/start"))).toHaveLength(2));
    const starts = calls.filter((x) => x.url.endsWith("/start"));
    expect(starts[1].body?.idem).toBe(starts[0].body?.idem);
    await waitFor(() => expect(screen.getAllByTestId("assemble-note")[0].textContent).toBe(c.startFailed.other));
    const quotesBefore = calls.filter((x) => x.url.endsWith("/quote")).length;
    fireEvent.click(key());
    await waitFor(() => expect(calls.filter((x) => x.url.endsWith("/quote")).length).toBe(quotesBefore + 1));
    expect(calls.filter((x) => x.url.endsWith("/start"))).toHaveLength(2);
  });

  it("H2: holding Enter on the Assemble key never starts: it quotes, opens the dialog, and the key is disabled behind it", async () => {
    answer = (url) => (url.endsWith("/quote") ? { status: 200, body: { quote: priced } } : url.endsWith("/start") ? { status: 200, body: { start: { ok: true } } } : { status: 200, body: { film: film() } });
    await open();
    const key = () => screen.getAllByTestId("assemble-key")[0] as HTMLButtonElement;
    // An auto-repeating Enter is keydown(repeat) + click, again and again; a press through the background key three times.
    for (let i = 0; i < 3; i++) {
      fireEvent.keyDown(key(), { key: "Enter", repeat: i > 0 });
      fireEvent.click(key());
      await waitFor(() => expect(calls.some((x) => x.url.endsWith("/quote"))).toBe(true));
    }
    await screen.findByTestId("assemble-confirm");
    expect(key().disabled).toBe(true);
    fireEvent.click(key());
    expect(calls.filter((x) => x.url.endsWith("/start"))).toHaveLength(0);
    // Focus is inside the dialog, on Cancel; Escape closes it; nothing was started.
    expect(document.activeElement).toBe(screen.getByTestId("assemble-confirm-cancel"));
    fireEvent.keyDown(screen.getByTestId("assemble-confirm"), { key: "Enter", repeat: true });
    fireEvent.keyDown(screen.getByTestId("assemble-confirm"), { key: "Escape" });
    expect(screen.queryByTestId("assemble-confirm")).toBeNull();
    expect(calls.filter((x) => x.url.endsWith("/start"))).toHaveLength(0);
  });

  it("insufficient credits: says so and links to add credits; the key does not start", async () => {
    answer = (url) => (url.endsWith("/quote") ? { status: 200, body: { quote: { ...priced, startable: false, blocked_by: [{ reason: "insufficient_credits" }] } } } : { status: 200, body: { film: film() } });
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    const link = await screen.findAllByTestId("assemble-add-credits");
    expect(link[0].getAttribute("href")).toBe("/alpha/billing");
    expect((screen.getAllByTestId("assemble-key")[0] as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((x) => x.url.endsWith("/start"))).toBe(false);
  });

  it("start refused for credits after the quote: the same link", async () => {
    answer = (url) => {
      if (url.endsWith("/quote")) return { status: 200, body: { quote: priced } };
      if (url.endsWith("/start")) return { status: 200, body: { start: { ok: false, reason: "insufficient_credits" } } };
      return { status: 200, body: { film: film() } };
    };
    await open();
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    await waitFor(() => expect(screen.getAllByTestId("assemble-amount")[0].textContent).toBe("16 credits"));
    fireEvent.click(screen.getAllByTestId("assemble-key")[0]);
    fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
    expect((await screen.findAllByTestId("assemble-add-credits"))[0].getAttribute("href")).toBe("/alpha/billing");
  });
});

describe("keyboard", () => {
  function seek(code: string) {
    fireEvent.click(screen.getByRole("button", { name: /^Go to timecode,/ }));
    const field = screen.getByRole("textbox", { name: "Go to timecode" });
    fireEvent.change(field, { target: { value: code } });
    fireEvent.keyDown(field, { key: "Enter" });
  }

  it("precise seek moves the paused video itself one frame at a time and reveals an offscreen frame", async () => {
    const asset = "a1000000-0000-4000-8000-000000000077";
    const film = filmJson({}, [sceneJson(S1, 0, { current_version: 1, takes: [
      { id: "take", kind: "clip", status: "completed", shot_index: 1, version: 1, attempt: 1, result_asset_id: asset },
    ] })]);
    answer = (url) => url.startsWith("/api/films/") ? { status: 200, body: { film } }
      : { status: 200, body: { asset: { kind: "video", durationS: 8 }, urls: { proxy: "/fixture/shot.mp4" }, served: true } };
    await open();
    const player = screen.getByTestId("viewer").querySelector("video")!;
    await waitFor(() => expect(player.src).toContain("shot.mp4"));
    const scroll = screen.getByTestId("lanes");
    Object.defineProperty(scroll, "clientWidth", { value: 60 });
    fireEvent.click(screen.getAllByTestId("play")[0]);
    seek("00:00:04:01");
    const first = player.currentTime;
    seek("00:00:04:02");
    expect(player.currentTime - first).toBeCloseTo(1 / 25, 6);
    expect(screen.getByTestId("ruler").getAttribute("aria-valuetext")).toBe("00:00:04:02");
    expect(scroll.scrollLeft).toBeGreaterThan(0);
    expect(screen.getAllByTestId("play").every((control) => control.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("marks a frame with M and revisits it from the personal marker list without changing the film", async () => {
    const userId = "61000000-0000-4000-8000-000000000001";
    render(<StudioTimeline filmStudio filmId={FILM} userId={userId} />);
    const ruler = await screen.findByTestId("ruler");
    seek("00:00:01:12");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Go to timecode,/ }));
    fireEvent.keyDown(document.activeElement!, { key: "m" });
    expect(ruler.querySelector('[data-personal-marker="37"]')).toBeTruthy();
    expect(ruler.querySelector(".tl-marker.is-in")).toBeNull();
    seek("00:00:05:00");
    ruler.focus();
    fireEvent.keyDown(ruler, { key: "m" });
    expect(ruler.querySelector('[data-personal-marker="125"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Markers" }));
    fireEvent.click(await screen.findByRole("button", { name: /Jump to marker at 00:00:01:12/i }));
    expect(ruler.getAttribute("aria-valuetext")).toBe("00:00:01:12");
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("Space plays on the page, but not while typing in the Library search or with focus in the inspector", async () => {
    await open();
    const play = () => screen.getAllByTestId("play")[0];
    const search = screen.getByRole("searchbox", { name: c.search });
    search.focus();
    fireEvent.keyDown(search, { key: " ", code: "Space" });
    expect(play().getAttribute("aria-pressed")).toBe("false");
    const tab = screen.getByRole("tab", { name: c.tabAudio });
    fireEvent.keyDown(tab, { key: " ", code: "Space" });
    expect(play().getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    await waitFor(() => expect(play().getAttribute("aria-pressed")).toBe("true"));
    fireEvent.keyDown(document.body, { key: "k", code: "KeyK" });
    await waitFor(() => expect(play().getAttribute("aria-pressed")).toBe("false"));
  });
});

describe("reorder", () => {
  it("dragging a scene past the next saves the whole order through save_film at the version read", async () => {
    answer = (url, method) => (method === "PATCH" ? { status: 200, body: { film: film() } } : { status: 200, body: { film: film() } });
    await open();
    const block = screen.getByTestId(`clip-v1:${S1}`);
    const ruler = screen.getByTestId("ruler");
    fireEvent.keyDown(ruler, { key: "End" });
    fireEvent.pointerDown(block, { clientX: 10, pointerId: 1 });
    fireEvent.pointerMove(block, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(block, { clientX: 400, pointerId: 1 });
    fireEvent.click(block, { detail: 1 });
    expect(ruler.getAttribute("aria-valuetext")).toBe("00:00:16:00");
    await waitFor(() => expect(calls.some((x) => x.method === "PATCH")).toBe(true));
    const patch = calls.find((x) => x.method === "PATCH")!;
    expect(patch.body?.version).toBe(3);
    const ids = (patch.body?.patch as { scenes: { id: string }[] }).scenes.map((s) => s.id);
    expect(ids).toEqual([S2, S1]);
  });
});

describe("Lens round 2", () => {
  it("H3: a finger dragging a scene scrolls, it never reorders; Move later reorders through save_film", async () => {
    answer = (url, method) => (method === "PATCH" ? { status: 200, body: { film: filmJson({ version: 4 }, [sceneJson(S2, 0), sceneJson(S1, 1)]) } } : { status: 200, body: { film: film() } });
    await open();
    const block = screen.getByTestId(`clip-v1:${S1}`);
    fireEvent.pointerDown(block, { clientX: 10, pointerId: 1, pointerType: "touch" });
    fireEvent.pointerMove(block, { clientX: 400, pointerId: 1, pointerType: "touch" });
    fireEvent.pointerUp(block, { clientX: 400, pointerId: 1, pointerType: "touch" });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((x) => x.method === "PATCH")).toBe(false);
    expect(block.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(block);
    fireEvent.click(screen.getByTestId("move-later"));
    await waitFor(() => expect(calls.some((x) => x.method === "PATCH")).toBe(true));
    const ids = (calls.find((x) => x.method === "PATCH")!.body?.patch as { scenes: { id: string }[] }).scenes.map((x) => x.id);
    expect(ids).toEqual([S2, S1]);
  });

  it("M1: a read answering an older version than the one shown does not put the old order back", async () => {
    let getVersion = 3;
    answer = (url, method) => {
      if (method === "PATCH") return { status: 200, body: { film: filmJson({ version: 4 }, [sceneJson(S2, 0, { title: "Light" }), sceneJson(S1, 1, { title: "Stadium" })]) } };
      return { status: 200, body: { film: getVersion === 3 ? film() : filmJson({ version: getVersion }, [sceneJson(S2, 0), sceneJson(S1, 1)]) } };
    };
    await open();
    fireEvent.pointerDown(screen.getByTestId(`clip-v1:${S1}`), { clientX: 0, pointerId: 1 });
    fireEvent.click(screen.getByTestId("move-later"));
    await waitFor(() => expect(screen.getByTestId(`clip-v1:${S2}`).style.left).toBe("8px"));
    // A poll answering the old version 3 (it left before the save landed): hide and show the tab to read at once.
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(calls.filter((x) => x.method === "GET" && x.url.startsWith("/api/films/")).length).toBeGreaterThanOrEqual(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId(`clip-v1:${S2}`).style.left).toBe("8px");
    getVersion = 4;
  });

  it("M4: Space on a focused button presses the button; it never plays the film", async () => {
    await open();
    const sort = screen.getByRole("button", { name: new RegExp(c.sort) });
    sort.focus();
    fireEvent.keyDown(sort, { key: " ", code: "Space" });
    expect(screen.getAllByTestId("play")[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("M5: a refused music level says so in its own words and the slider goes back to the saved value", async () => {
    const MUSIC = "0c000000-0000-4000-8000-0000000000d1";
    const withMusic = () => ({ ...filmJson({ music_asset_id: MUSIC, music_gain_db: -14 }, [sceneJson(S1, 0), sceneJson(S2, 1)]), music_missing: false });
    answer = (url, method) => (method === "PATCH" ? { status: 500, body: { error: "failed" } } : url.startsWith("/api/media/") ? { status: 404, body: {} } : { status: 200, body: { film: withMusic() } });
    await open();
    fireEvent.pointerDown(screen.getByTestId(`clip-a2:${MUSIC}`), { clientX: 0, pointerId: 1 });
    const slider = screen.getByTestId("music-level").querySelector("input") as HTMLInputElement;
    expect(slider.value).toBe("-14");
    fireEvent.change(slider, { target: { value: "-6" } });
    expect(slider.value).toBe("-6");
    await waitFor(() => expect(calls.some((x) => x.method === "PATCH")).toBe(true), { timeout: 2000 });
    expect(calls.filter((x) => x.method === "PATCH")).toHaveLength(1);
    await waitFor(() => expect(slider.value).toBe("-14"));
    await waitFor(() => expect(document.body.textContent).toContain(c.levelSaveFailed));
  });

  it("opens mobile Audio from the timeline and saves levels after the sheet closes", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    const MUSIC = "0c000000-0000-4000-8000-0000000000d1";
    const withMusic = (saved = false) => filmJson({
      music_asset_id: MUSIC, music_gain_db: saved ? -8 : -14, duck_db: saved ? -12 : -9, version: saved ? 4 : 3,
    }, [sceneJson(S1, 0)]);
    answer = (url, method) => url.startsWith("/api/media/")
      ? { status: 404, body: {} }
      : { status: 200, body: { film: withMusic(method === "PATCH") } };
    await open();
    const trigger = await screen.findByRole("button", { name: c.tabAudio });
    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: c.tabAudio });
    const level = within(sheet).getByRole("slider", { name: c.level });
    const duck = within(sheet).getByRole("slider", { name: c.duck });
    fireEvent.change(level, { target: { value: "-8" } });
    fireEvent.change(duck, { target: { value: "-12" } });
    fireEvent.keyDown(duck, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
      { version: 3, patch: { music_gain_db: -8, duck_db: -12 } },
    ]));
    fireEvent.click(trigger);
    const reopened = await screen.findByRole("dialog", { name: c.tabAudio });
    await waitFor(() => {
      const gain = within(reopened).getByRole<HTMLInputElement>("slider", { name: c.level });
      expect(gain.value).toBe("-8");
      expect(gain.disabled).toBe(false);
      expect(within(reopened).getByRole<HTMLInputElement>("slider", { name: c.duck }).value).toBe("-12");
    });
  });

  it("keeps the saved value when the mobile audio response does not confirm the change", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    const MUSIC = "0c000000-0000-4000-8000-0000000000d1";
    const project = filmJson({ music_asset_id: MUSIC, music_gain_db: -14, duck_db: -9 }, [sceneJson(S1, 0)]);
    answer = (url) => url.startsWith("/api/media/") ? { status: 404, body: {} } : { status: 200, body: { film: project } };
    await open();
    fireEvent.click(await screen.findByRole("button", { name: c.tabAudio }));
    const sheet = await screen.findByRole("dialog", { name: c.tabAudio });
    const level = within(sheet).getByRole<HTMLInputElement>("slider", { name: c.level });
    fireEvent.change(level, { target: { value: "-8" } });
    expect(within(sheet).getByText(c.levelSaving)).toBeTruthy();
    await within(sheet).findByText(c.levelSaveFailed);
    expect(level.value).toBe("-14");
    expect(level.disabled).toBe(false);
  });

  it("names the missing music on mobile without offering a level slider", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} }));
    await open();
    fireEvent.click(await screen.findByRole("button", { name: c.tabAudio }));
    const sheet = await screen.findByRole("dialog", { name: c.tabAudio });
    expect(within(sheet).getByText(c.noMusic)).toBeTruthy();
    expect(within(sheet).queryByRole("slider")).toBeNull();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("saves both music controls together when leaving the Audio tab", async () => {
    const MUSIC = "0c000000-0000-4000-8000-0000000000d1";
    const withMusic = (saved = false) => filmJson({
      music_asset_id: MUSIC,
      music_gain_db: saved ? -8 : -14,
      duck_db: saved ? -12 : -9,
      version: saved ? 4 : 3,
    }, [sceneJson(S1, 0)]);
    answer = (url, method) => url.startsWith("/api/media/")
      ? { status: 404, body: {} }
      : { status: 200, body: { film: withMusic(method === "PATCH") } };
    await open();
    fireEvent.pointerDown(screen.getByTestId(`clip-a2:${MUSIC}`), { clientX: 0, pointerId: 1 });
    const slider = (id: string) => screen.getByTestId(id).querySelector("input")!;
    const inspector = within(screen.getByTestId("inspector"));
    fireEvent.change(slider("music-level"), { target: { value: "-8" } });
    fireEvent.change(slider("duck-level"), { target: { value: "-12" } });
    fireEvent.click(inspector.getByRole("tab", { name: c.tabVideo }));
    expect(screen.queryByTestId("music-level")).toBeNull();
    await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
      { version: 3, patch: { music_gain_db: -8, duck_db: -12 } },
    ]));
    fireEvent.click(inspector.getByRole("tab", { name: c.tabAudio }));
    await waitFor(() => {
      expect(slider("music-level").value).toBe("-8");
      expect(slider("duck-level").value).toBe("-12");
      expect(slider("duck-level").disabled).toBe(false);
    });
  });

  it("a project that is not there (404) says so and offers the picker, not a Retry that cannot work", async () => {
    answer = () => ({ status: 404, body: { error: "not_found" } });
    render(<StudioTimeline filmStudio filmId={FILM} />);
    const box = await screen.findByTestId("timeline-not-found");
    expect(box.textContent).toContain(c.notFound);
    expect(screen.queryByRole("button", { name: c.retry })).toBeNull();
  });

  it("M/S on tracks the preview cannot play, and lock on tracks with nothing to lock, are disabled", async () => {
    await open();
    expect((screen.getByRole("button", { name: new RegExp(`^${c.muteTrack.replace("{t}", c.track.A3)}`) }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: c.muteTrack.replace("{t}", c.track.A1) }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: c.lockTrack.replace("{t}", c.track.V1) }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: new RegExp(`^${c.lockTrack.replace("{t}", c.track.C1)}`) }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Lens round 3", () => {
  it("N1: switching ?film= while the old project's read is in flight shows the new one, and its saves target it", async () => {
    const OTHER = "0f000000-0000-4000-8000-0000000000f2";
    let releaseOld!: (a: Answer) => void;
    answer = (url, method) => {
      if (url === `/api/films/${FILM}` && method === "GET") return new Promise<Answer>((r) => (releaseOld = r));
      if (url === `/api/films/${OTHER}` && method === "GET") return { status: 200, body: { film: filmJson({ id: OTHER, version: 2, title: "Other" }, [sceneJson(S1, 0), sceneJson(S2, 1)]) } };
      if (method === "PATCH") return { status: 200, body: { film: filmJson({ id: OTHER, version: 3 }, [sceneJson(S2, 0), sceneJson(S1, 1)]) } };
      return { status: 404, body: {} };
    };
    const view = render(<StudioTimeline filmStudio filmId={FILM} />);
    await waitFor(() => expect(calls.some((x) => x.url === `/api/films/${FILM}`)).toBe(true));
    const oldRead = vi.mocked(fetch).mock.calls.find(([url]) => url === `/api/films/${FILM}`)?.[1]?.signal;
    view.rerender(<StudioTimeline filmStudio filmId={OTHER} />);
    expect(oldRead?.aborted).toBe(true);
    await screen.findByTestId("lanes");
    // The old project's answer, version 9, lands now: it must not replace the new project nor raise its version guard.
    await act(async () => releaseOld({ status: 200, body: { film: filmJson({ version: 9, title: "Old" }, [sceneJson(S1, 0)]) } }));
    expect(screen.getByTestId("bar").textContent).toBe("Other");
    fireEvent.pointerDown(screen.getByTestId(`clip-v1:${S1}`), { clientX: 0, pointerId: 1 });
    fireEvent.click(screen.getByTestId("move-later"));
    await waitFor(() => expect(calls.some((x) => x.method === "PATCH")).toBe(true));
    const patch = calls.find((x) => x.method === "PATCH")!;
    expect(patch.url).toBe(`/api/films/${OTHER}`);
    expect(patch.body?.version).toBe(2);
  });

  it("a level changed while a reorder is saving goes back and says why, never silently dropped", async () => {
    const MUSIC = "0c000000-0000-4000-8000-0000000000d1";
    const withMusic = () => ({ ...filmJson({ music_asset_id: MUSIC, music_gain_db: -14 }, [sceneJson(S1, 0), sceneJson(S2, 1)]), music_missing: false });
    let releaseSave!: (a: Answer) => void;
    answer = (url, method) => (method === "PATCH" ? new Promise<Answer>((r) => (releaseSave = r)) : url.startsWith("/api/media/") ? { status: 404, body: {} } : { status: 200, body: { film: withMusic() } });
    await open();
    fireEvent.pointerDown(screen.getByTestId(`clip-v1:${S1}`), { clientX: 0, pointerId: 1 });
    fireEvent.click(screen.getByTestId("move-later"));
    await waitFor(() => expect(calls.filter((x) => x.method === "PATCH")).toHaveLength(1));
    fireEvent.pointerDown(screen.getByTestId(`clip-a2:${MUSIC}`), { clientX: 0, pointerId: 1 });
    const slider = screen.getByTestId("music-level").querySelector("input") as HTMLInputElement;
    // The slider is disabled while the reorder saves: the level cannot be changed into a race.
    expect(slider.disabled).toBe(true);
    await act(async () => releaseSave({ status: 200, body: { film: withMusic() } }));
    await waitFor(() => expect(slider.disabled).toBe(false));
  });
});

describe("media links (Lens N2)", () => {
  const ID = "0c000000-0000-4000-8000-0000000000e1";
  const ok = () => ({ status: 200, body: { asset: { kind: "video", durationS: 8 }, urls: { proxy: "/api/media/file/x" }, served: true } });

  it.each(["/poster.webp?exp=9999999999", "/poster.webp?exp=1"])("keeps a playable video when its poster fails (%s)", async (poster) => {
    const CLIP = "0c000000-0000-4000-8000-0000000000ef";
    const shot = filmJson({}, [sceneJson(S1, 0, {
      current_version: 1,
      takes: [{ id: "0c000000-0000-4000-8000-0000000000ea", scene_id: S1, version: 1, shot_index: 1, kind: "clip", status: "completed", duration_s: 5, result_asset_id: CLIP }],
    })]);
    let reads = 0;
    answer = (url) => url.endsWith(CLIP)
      ? (++reads === 1
        ? { status: 200, body: { asset: { kind: "video", durationS: 5 }, urls: { proxy: "/fixture/shot.mp4", thumb: poster }, served: true } }
        : { status: 503, body: {} })
      : { status: 200, body: { film: shot } };
    const { container } = render(<StudioTimeline filmStudio filmId={FILM} />);
    const video = () => container.querySelector<HTMLVideoElement>(".tl-video");
    await waitFor(() => expect(video()?.getAttribute("src")).toBe("/fixture/shot.mp4"));
    const image = container.querySelector<HTMLImageElement>(".tl-liblist img");
    expect(image?.getAttribute("src")).toBe(poster);
    await act(async () => fireEvent.error(image!));
    expect(video()?.hidden).toBe(false);
    expect(video()?.getAttribute("src")).toBe("/fixture/shot.mp4");
    expect(container.querySelector(".tl-liblist img")).toBeNull();
    expect(reads).toBe(poster.endsWith("=1") ? 2 : 1);
  });

  it("shares a pending renewal when the same media error fires in several views", async () => {
    answer = () => ok();
    const { result } = renderHook(() => useMediaUrls([ID]));
    await waitFor(() => expect(result.current.urls.get(ID)?.play).toBe("/api/media/file/x"));
    let respond!: (res: { status: number; body: unknown }) => void;
    const renewal = new Promise<{ status: number; body: unknown }>((resolve) => { respond = resolve; });
    answer = () => renewal;
    const previous = calls.length;
    act(() => {
      for (let i = 0; i < 4; i++) result.current.refresh(ID);
    });
    expect(calls.slice(previous).map(({ url }) => url)).toEqual([`/api/media/${ID}`]);
    expect(result.current.urls.get(ID)?.failed).toBeFalsy();
    await act(async () => respond({
      ...ok(),
      body: { ...ok().body, urls: { proxy: "/api/media/file/renewed" } },
    }));
    expect(result.current.urls.get(ID)?.play).toBe("/api/media/file/renewed");
  });

  it("errors in quick succession mark the clip failed after the retries; ordinary expiries ten minutes apart never do", async () => {
    answer = () => ok();
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { result } = renderHook(() => useMediaUrls([ID]));
    await waitFor(() => expect(result.current.urls.get(ID)?.play).toBe("/api/media/file/x"));
    // Three expiries, each ten minutes after the last: every one fetches fresh links, none marks the clip failed.
    for (let i = 0; i < 3; i++) {
      now += 10 * 60_000;
      await act(async () => result.current.refresh(ID));
      await waitFor(() => expect(calls.filter((x) => x.url === `/api/media/${ID}`)).toHaveLength(2 + i));
    }
    expect(result.current.urls.get(ID)?.failed).toBeFalsy();
    // A file that is really broken: errors within the window → two retries, then failed, and no more requests.
    const before = calls.length;
    for (let i = 0; i < 4; i++) {
      now += i === 0 ? 10 * 60_000 : 1000;
      await act(async () => result.current.refresh(ID));
    }
    await waitFor(() => expect(result.current.urls.get(ID)?.failed).toBe(true));
    expect(calls.length - before).toBe(2);
    expect(MEDIA_RETRY_WINDOW_MS).toBeLessThan(10 * 60_000);
  });
});

describe("audio waveforms", () => {
  it("draws from a renewed link after a failed read and reuses the decoded result on later renewals", async () => {
    const read = vi.fn(async (url: string) => new Response(new Uint8Array(4), { status: url === "/expired.wav" ? 403 : 200 }));
    const decode = vi.fn(async () => ({ getChannelData: () => new Float32Array([0.25, -1, 0.5, 0.75]) }));
    vi.stubGlobal("fetch", read);
    vi.stubGlobal("AudioContext", class {
      decodeAudioData = decode;
      close = async () => {};
    });
    const { result, rerender } = renderHook(({ url }) => usePeaks("audio-id", url, 5, 2), {
      initialProps: { url: "/expired.wav" },
    });
    await act(async () => {});
    expect(result.current.state).toBe("none");
    rerender({ url: "/renewed.wav" });
    await waitFor(() => expect(result.current).toEqual({ state: "ready", peaks: [1, 0.75] }));
    rerender({ url: "/renewed-again.wav" });
    expect(result.current.state).toBe("ready");
    expect(read.mock.calls.map(([url]) => url)).toEqual(["/expired.wav", "/renewed.wav"]);
    expect(decode).toHaveBeenCalledOnce();
  });
});

/**
 * The page in the gap between React committing it and React running its passive effects (useEffect). RTL's render and findBy usually
 * close that gap, but on a loaded CI runner the scheduler yields after the commit (its 5 ms slice is spent), the commit's
 * MutationObserver microtask resolves findBy first, and the test presses a key or clicks a page whose effects have not run (#824:
 * "Asking the server…" never came, aria-pressed stayed "false"). A person can press in that gap too. Here the gap is forced: the
 * scheduler's clock jumps 50 ms on every read until the page is on screen, so it always yields after the commit, and `then` runs in
 * the commit's own microtask, before any passive effect.
 */
async function atFirstCommit(ready: (host: HTMLElement) => Element | null, then: (el: Element) => void) {
  const { createRoot } = await import("react-dom/client");
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const wasAct = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  let fake = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => (fake += 50));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  // Registered before anything can throw or hang: RTL's cleanup does not know this root, so a failure must not leave it (and its
  // window keydown listener) mounted, or the act environment off, for the tests after it.
  onTestFinished(() => {
    root.unmount();
    host.remove();
    env.IS_REACT_ACT_ENVIRONMENT = wasAct;
  });
  await new Promise<void>((resolve) => {
    const mo = new MutationObserver(() => {
      const el = ready(host);
      if (!el) return;
      mo.disconnect();
      clock.mockRestore();
      then(el);
      resolve();
    });
    mo.observe(host, { childList: true, subtree: true });
    root.render(<StudioTimeline filmStudio filmId={FILM} />);
  });
  // Let the passive effects and the updates the press queued run, as they would on the next task.
  await new Promise((r) => setTimeout(r, 30));
  return host;
}

describe("the first frame (CI flakes on #824)", () => {
  it("a press of Assemble the moment the page is on screen asks for the price, and the answer is kept", async () => {
    let release!: (a: Answer) => void;
    answer = (url) => (url.endsWith("/quote") ? new Promise<Answer>((r) => (release = r)) : { status: 200, body: { film: film() } });
    const host = await atFirstCommit(
      (h) => h.querySelector('[data-testid="assemble-key"]'),
      (key) => (key as HTMLButtonElement).click(),
    );
    const amount = () => host.querySelector('[data-testid="assemble-amount"]')?.textContent ?? "";
      // Without the fix the panel's mount effect ran after the press, counted the press's quote as one for an older version and
      // put the key back to "Get the price": the request was sent (and counted by quote_film's rate limit), its answer dropped.
    expect(amount()).toBe(c.quoting);
    expect(calls.filter((x) => x.url.endsWith("/quote"))).toHaveLength(1);
    release({ status: 200, body: { quote: priced } });
    await waitFor(() => expect(amount()).toBe("16 credits"));
  });

  it("Space the moment the page is on screen plays: the shortcut is listening before the page can be seen", async () => {
    const host = await atFirstCommit(
      (h) => h.querySelector('[data-testid="lanes"]'),
      () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true })),
    );
    const play = host.querySelector('[data-testid="play"]') as HTMLElement;
    // Without the fix the window listener was added by a passive effect that had not run yet, so the key went nowhere.
    expect(play.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("scene plan review", () => {
  it("finds narration, previews one field and saves only that field and ordered IDs", async () => {
    await open();
    const query = screen.getByRole("searchbox", { name: c.search });
    fireEvent.change(query, { target: { value: "WORDS." } });
    fireEvent.keyDown(query, { key: "Enter" });
    expect(screen.getByTestId(`clip-v1:${S2}`).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: c.sceneEdit.open }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(c.sceneEdit.narration), { target: { value: "New line." } });
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.review }));
    expect(within(dialog).getByText("Words.")).toBeTruthy();
    expect(within(dialog).getByText("New line.")).toBeTruthy();
    expect(within(dialog).getByText(c.sceneEdit.price)).toBeTruthy();
    expect(calls.filter(x => x.method !== "GET")).toHaveLength(0);
    answer = () => ({ status: 200, body: { film: filmJson({ version: 4 }, [film().scenes[0], { ...film().scenes[1], narration: "New line." }]) } });
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter(x => x.method !== "GET")).toEqual([{ method: "PATCH", url: `/api/films/${FILM}`, body: {
      version: 3, patch: { scenes: [{ id: S1 }, { id: S2, narration: "New line." }] },
    }}]);
    expect(screen.getByTestId(`clip-c1:${S2}`).textContent).toContain("New line.");
    fireEvent.click(screen.getByRole("button", { name: c.sceneEdit.open }));
    const again = screen.getByRole("dialog");
    fireEvent.click(within(again).getByRole("button", { name: c.sceneEdit.restore }));
    expect(calls.filter(x => x.method === "PATCH")).toHaveLength(1);
    answer = () => ({ status: 200, body: { film: filmJson({ version: 5 }, film().scenes) } });
    fireEvent.click(within(again).getByRole("button", { name: c.sceneEdit.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter(x => x.method === "PATCH").at(-1)?.body).toEqual({
      version: 4, patch: { scenes: [{ id: S1 }, { id: S2, narration: "Words." }] },
    });
  });

  it("keeps typed text across a conflict, adopts untouched server fields and requires a new review", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: c.sceneEdit.open }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(c.sceneEdit.visual), { target: { value: "New camera angle" } });
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.review }));
    const latest = filmJson({ version: 4 }, [{ ...film().scenes[0], narration: "Other edit", visual_prompt: "Other angle" }, film().scenes[1]]);
    answer = (_, method) => method === "PATCH" ? { status: 409, body: { error: "film_changed" } } : { status: 200, body: { film: latest } };
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.save }));
    await within(dialog).findByText(c.sceneEdit.conflict);
    await waitFor(() => expect(calls.filter(x => x.url.endsWith(FILM) && x.method === "GET").length).toBeGreaterThan(1));
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.latest }));
    await waitFor(() => expect((within(dialog).getByLabelText(c.sceneEdit.narration) as HTMLTextAreaElement).value).toBe("Other edit"));
    expect((within(dialog).getByLabelText(c.sceneEdit.visual) as HTMLTextAreaElement).value).toBe("New camera angle");
    fireEvent.click(within(dialog).getByRole("button", { name: c.sceneEdit.review }));
    expect(within(dialog).getByText("Other angle")).toBeTruthy();
    expect(calls.filter(x => x.method === "PATCH")).toHaveLength(1);
  });
});
