// @vitest-environment jsdom
/**
 * The monitor and timeline of a live film (components/studio-live/LiveLane) on screen. What would break without these: a piece showing as newly landed on the
 * first reading or after a reload (a refresh replaying every landing), a length nobody knows printed as a number, a master offering a
 * download before a file exists, a press on a piece that writes anything, the transport inventing a total, a project with no scenes
 * drawn as a blank strip, and the lane showing for a channel run (it is a film's).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { studioLiveEn as c } from "../lib/i18n/studio-live/en";
import { fmt } from "../lib/i18n";
import { documentNav } from "../lib/editor-nav";
import { coerceFilmLive, filmGraph } from "../lib/studio/liveGraph";
import type { LiveLoad } from "../components/studio-live/useLiveGraph";
import { FILM, ORG, S1, S2, filmJson, sceneJson } from "./films-fixtures";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/alpha${p}` }));
vi.mock("next/navigation", () => ({ usePathname: () => "/alpha/studio", useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ refresh() {} }) }));

const { LiveLane, nodeOfPiece } = await import("../components/studio-live/LiveLane");
const { LiveView } = await import("../components/studio-live/LiveView");

const C1 = "c1000000-0000-4000-8000-0000000000c1";
const C2 = "c2000000-0000-4000-8000-0000000000c2";
const STILL = "d1000000-0000-4000-8000-0000000000d1";
const STILL2 = "d2000000-0000-4000-8000-0000000000d2";
const MP4 = "f1000000-0000-4000-8000-0000000000f1";
const KEY = `film:${FILM}`;
let calls: { method: string; url: string }[] = [];
let phone = false;
let served = false;
let reducedMotion = true;
let streamSuffix = "";
let editorReply: (init?: RequestInit) => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  phone = false;
  served = false;
  reducedMotion = true;
  streamSuffix = "";
  editorReply = () => Response.json({ available: true });
  window.localStorage.clear();
  window.sessionStorage.clear();
  // The default reduced-motion case must never start a preview on its own.
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: (reducedMotion && q.includes("reduce")) || (phone && q.includes("767")) || q.includes("1279"), media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url });
      if (url.startsWith(`/api/films/${FILM}/editor`)) return editorReply(init);
      // The fixture can provide (or withhold) the library’s signed URLs.
      const id = decodeURIComponent(url.split("/").pop() ?? "");
      const d = id === C1 ? 8 : id === C2 ? 6 : id === MP4 ? 14 : null;
      const kind = id === STILL || id === STILL2 ? "image" : "video";
      const urls = !served ? {} : kind === "image" ? { thumb: `/fixture/${id}.webp` } : { proxy: `/fixture/${id}.mp4${streamSuffix}` };
      return new Response(JSON.stringify({ asset: { id, kind, durationS: d }, urls, served }), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const take = (id: string, kind: string, status: string, over: Record<string, unknown> = {}) => ({
  id, kind, status, version: 1, shot_index: kind === "keyframe" || kind === "narration" ? 0 : 1, attempt: 1, duration_s: null, result_asset_id: null, ...over,
});
const seg = (over: Record<string, unknown> = {}) => ({
  id: "seg1", status: "running", assembly_status: "planned", assembly_asset_id: null, confirmed_credits: 40, captured_credits: null,
  assembly_confirmed_credits: 8, assembly_charged_credits: null, created_at: "2026-11-21T00:00:00Z", ...over,
});
type Step = { status: string; s1?: unknown[]; s2?: unknown[]; narration?: unknown[]; segment?: Record<string, unknown>; scenes?: boolean; pauseReason?: string };
function body(s: Step) {
  const scenes = s.scenes === false ? [] : [sceneJson(S1, 0, { current_version: 1, planned_seconds: 8, takes: s.s1 ?? [] }), sceneJson(S2, 1, { current_version: 1, planned_seconds: 6, takes: s.s2 ?? [] })];
  return { film: { ...filmJson({ status: s.status, ...(s.pauseReason ? { pause_reason: s.pauseReason } : {}) }, scenes), takes: s.narration ?? [] }, segments: [seg(s.segment)], takes: [] };
}
function loadOf(s: Step): LiveLoad {
  const film = coerceFilmLive(body(s));
  if (!film) throw new Error("fixture did not coerce");
  return { state: "ready", graph: filmGraph(film), film, key: KEY };
}
const QUEUED: Step = { status: "queued" };
const TWO_CLIPS: Step = { status: "running", s1: [take("t1", "clip", "completed", { result_asset_id: C1 })], s2: [take("t2", "clip", "running")], narration: [take("n1", "narration", "running", { duration_s: 14 })] };
const MORE: Step = { ...TWO_CLIPS, s2: [take("t2", "clip", "completed", { result_asset_id: C2 })] };
const READY: Step = { ...MORE, status: "ready", narration: [take("n1", "narration", "completed", { duration_s: 14 })], segment: { status: "settled", assembly_status: "completed", assembly_asset_id: MP4, assembly_charged_credits: 8 } };

const lane = (load: LiveLoad, over: Partial<Parameters<typeof LiveLane>[0]> = {}) => (
  <LiveLane load={load} planKey={KEY} stale={false} selected={null} onOpen={() => {}} retry={() => {}} {...over} />
);
const fresh = () => document.querySelectorAll("[data-testid=live-lane] [data-landing]").length;
const seg1 = () => screen.getByTestId(`lane-seg-v:${S1}:1`);
const seg2 = () => screen.getByTestId(`lane-seg-v:${S2}:1`);
const announced = () => screen.getByTestId("live-lane-announce").textContent;

describe("states", () => {
  it("loading draws a busy skeleton and an error a line with 'Try now', neither a second status region (LiveView owns those)", () => {
    const retry = vi.fn();
    const { rerender } = render(lane({ state: "loading" }, { retry }));
    expect(screen.getByTestId("live-lane-loading")).toBeTruthy();
    expect(screen.getByTestId("live-lane").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector("[data-testid=live-lane] [role=status], [data-testid=live-lane] [role=alert]")).toBeNull();
    rerender(lane({ state: "error" }, { retry }));
    expect(screen.getByTestId("live-lane-error").textContent).toBe(c.lane.error);
    expect(document.querySelector("[data-testid=live-lane] [role=status], [data-testid=live-lane] [role=alert]")).toBeNull();
    fireEvent.click(screen.getByTestId("live-lane-retry"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("an empty project hides the clock and the count, and says so with a way to its editor", () => {
    render(lane(loadOf({ status: "draft", scenes: false })));
    expect(screen.getByTestId("live-lane-empty").textContent).toContain(c.lane.empty);
    expect(screen.getByTestId("live-lane-editor").getAttribute("href")).toBe(`/alpha/studio?view=timeline&film=${FILM}`);
    expect(screen.queryByTestId("live-lane-clock")).toBeNull();
    expect(screen.queryByTestId("live-lane-made")).toBeNull();
    expect(screen.queryByTestId("live-lane-strip")).toBeNull();
  });

  it("a reading of another plan (one render after a switch) is not drawn: it is loading, not that plan's lane", () => {
    render(lane({ ...loadOf(TWO_CLIPS), key: "film:someone-else" } as LiveLoad));
    expect(screen.getByTestId("live-lane-loading")).toBeTruthy();
  });

  it("shows reported progress in the shared lane and withdraws it when its reading goes stale", () => {
    const raw = body(TWO_CLIPS);
    const film = coerceFilmLive({ ...raw, takes: [{ id: "t2", status: "running", progress: 42 }] })!;
    const load: LiveLoad = { state: "ready", key: KEY, film, graph: filmGraph(film) };
    const { rerender } = render(lane(load));
    expect(screen.getByRole("progressbar", { name: "Generating scene 2, shot 1" }).getAttribute("value")).toBe("42");
    rerender(lane(load, { stale: true }));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByTestId("live-lane-stale")).toBeTruthy();
  });

  it("stale says when the last reading was; the phone width still shows the preview and time ruler", () => {
    phone = true;
    render(lane(loadOf(QUEUED), { stale: true }));
    expect(screen.getByTestId("live-lane-stale").textContent).toMatch(/^Last reading \d/);
    expect(screen.getByTestId("live-cut-monitor")).toBeTruthy();
    expect(screen.getByTestId("live-timeline-ruler")).toBeTruthy();
  });

  it("on a phone the time ruler and master are both present", () => {
    phone = true;
    render(lane(loadOf(READY)));
    expect(screen.getByTestId("live-timeline-video")).toBeTruthy();
    expect(screen.getByTestId("lane-master")).toBeTruthy();
    expect(screen.getByTestId("live-lane-download")).toBeTruthy();
  });
});

describe("the progress row", () => {
  it("one total only, marked 'plan' while it is the plan; the clock is labelled 'Made' and has no playhead flag", () => {
    render(lane(loadOf(QUEUED)));
    const total = screen.getByTestId("live-lane-total");
    expect(total.textContent).toContain("00:00:14:00");
    expect(total.textContent).toContain(c.lane.planTag);
    expect(total.dataset.basis).toBe("planned");
    // The strip's own total is off: the page says one length, not two.
    expect(screen.queryByTestId("lane-total")).toBeNull();
    expect(screen.getByTestId("live-lane-transport").textContent).toContain(c.lane.madeTag);
    expect(document.querySelector("[data-testid=live-lane] .cv-lane-head")).toBeNull();
    expect(screen.getByTestId("live-lane-status").textContent).toBe(c.lane.film.queued);
    // Two clips, the narration (queued films have it pending) and the master.
    expect(screen.getByTestId("live-lane-made").textContent).toBe("0 of 4 pieces made");
  });

  it("once the master is ready and measured, the total is its file's length, no longer the plan", async () => {
    render(lane(loadOf(READY)));
    await vi.waitFor(() => expect(screen.getByTestId("live-lane-total").dataset.basis).toBe("measured"));
    expect(screen.getByTestId("live-lane-total").textContent).toContain("00:00:14:00");
    expect(screen.getByTestId("live-lane-total").textContent).not.toContain(c.lane.planTag);
  });

  it("a total nobody planned is '?', never a number", () => {
    const r = loadOf(QUEUED) as Extract<LiveLoad, { state: "ready" }>;
    const film = coerceFilmLive({ ...body(QUEUED), film: { ...filmJson({ status: "queued" }, [sceneJson(S1, 0, { planned_seconds: 0 })]), takes: [] } })!;
    render(lane({ ...r, film, graph: filmGraph(film) }));
    expect(screen.getByTestId("live-lane-total").textContent).toContain("?");
    expect(screen.getByTestId("live-lane-total").textContent).not.toMatch(/\d/);
  });

  it("without a served file the monitor offers no play control", () => {
    render(lane(loadOf(TWO_CLIPS)));
    expect(within(screen.getByTestId("live-cut-monitor")).queryByRole("button", { name: c.monitor.play })).toBeNull();
  });
});

describe("pills", () => {
  it("name the scene in the timed block and its accessible name", () => {
    render(lane(loadOf(TWO_CLIPS)));
    expect(seg1().querySelector(".lt-piece-copy strong")?.textContent).toBeTruthy();
    expect(seg1().getAttribute("aria-label")).toContain(fmt(c.kinds.clip, { n: 1 }));
    expect(screen.getByTestId("live-lane-strip").getAttribute("aria-label")).toBe(c.timeline.label);
  });
});

describe("pieces landing", () => {
  it("the first reading flies nothing; the next marks only the piece that landed and says it once", async () => {
    const { rerender } = render(lane(loadOf(QUEUED)));
    expect(fresh()).toBe(0);
    expect(announced()).toBe("");
    rerender(lane(loadOf(TWO_CLIPS)));
    await vi.waitFor(() => expect(seg1().hasAttribute("data-landing")).toBe(true));
    expect(seg2().hasAttribute("data-landing")).toBe(false);
    expect(announced()).toBe(fmt(c.lane.landedSr, { names: fmt(c.kinds.clip, { n: 1 }) }));
    // A poll with nothing new (a new reading object, the same rows): nothing more lands, and the line clears.
    rerender(lane(loadOf(TWO_CLIPS)));
    expect(announced()).toBe("");
  });

  it("a reload in the middle restores the lane with nothing flying, though the reading has moved on since the last one seen", () => {
    const first = render(lane(loadOf(QUEUED)));
    first.rerender(lane(loadOf(TWO_CLIPS)));
    first.unmount();
    // In the same session MORE would fly scene 2; after a reload it is simply there.
    render(lane(loadOf(MORE)));
    expect(fresh()).toBe(0);
    expect(seg2().dataset.basis).not.toBe("unknown");
    expect(seg2().dataset.state).toBe("landed");
    expect(announced()).toBe("");
  });

  it("a film switch flies nothing, even when the other film's clips are landed", () => {
    const OTHER = "0f000000-0000-4000-8000-0000000000ee";
    const { rerender } = render(lane(loadOf(QUEUED)));
    const film = coerceFilmLive({ ...body(MORE), film: { ...body(MORE).film, film: { ...body(MORE).film.film, id: OTHER } } })!;
    rerender(lane({ state: "ready", graph: filmGraph(film), film, key: `film:${OTHER}` }, { planKey: `film:${OTHER}` }));
    expect(fresh()).toBe(0);
    expect(announced()).toBe("");
  });

  it("a stale read (the same reading kept on screen) flies nothing again", () => {
    const queued = loadOf(QUEUED);
    const two = loadOf(TWO_CLIPS);
    const { rerender } = render(lane(queued));
    rerender(lane(two));
    expect(announced()).not.toBe("");
    rerender(lane(two, { stale: true }));
    rerender(lane(two, { stale: true }));
    expect(announced()).not.toBe("");
    expect(screen.getByTestId("live-lane-stale")).toBeTruthy();
  });

  it("a pending piece's planned share is drawn as 'plan', a landed clip as its measured length once the library answers", async () => {
    render(lane(loadOf(TWO_CLIPS)));
    expect(seg2().dataset.basis).toBe("planned");
    // Scene 1's only shot is landed and measured (8 s): it is where the worker cuts it.
    await vi.waitFor(() => expect(seg1().dataset.basis).toBe("measured"));
  });

  it("a press on a piece opens its step and writes nothing; closing the step gives focus back to that pill", () => {
    const onOpen = vi.fn();
    const { rerender } = render(lane(loadOf(TWO_CLIPS), { onOpen }));
    fireEvent.click(seg2());
    expect(onOpen).toHaveBeenCalledWith(`scene#2:clip`);
    rerender(lane(loadOf(TWO_CLIPS), { onOpen, selected: `scene#2:clip` }));
    rerender(lane(loadOf(TWO_CLIPS), { onOpen, selected: null }));
    expect(document.activeElement).toBe(seg2());
    fireEvent.click(screen.getByTestId("lane-seg-a:narration"));
    expect(onOpen).toHaveBeenLastCalledWith("voice");
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });
});

describe("the master", () => {
  it("not assembled yet: its words, and no download without a file", () => {
    render(lane(loadOf(TWO_CLIPS)));
    const cell = screen.getByTestId("lane-master");
    expect(cell.textContent).toContain(c.lane.master.pending);
    expect(screen.queryByTestId("live-lane-download")).toBeNull();
    expect(screen.getByTestId("live-lane-nofile").textContent).toBe(c.lane.master.noFile);
  });

  it("ready with its file: 'Final video', the existing download, and an accessible name with no position number", () => {
    render(lane(loadOf(READY)));
    const cell = screen.getByTestId("lane-master");
    expect(cell.textContent).toContain(c.lane.master.name);
    expect(cell.textContent).toContain(c.lane.master.ready);
    expect(screen.getByTestId("live-lane-download")).toBeTruthy();
    expect(screen.getByTestId("lane-seg-m:master").getAttribute("aria-label")).not.toMatch(/^\d/);
  });

  it("offers the film's subtitles (S4 G3) only when the reading's master is this file and names its own captions file", () => {
    const withMaster = (master: unknown): LiveLoad => {
      const film = coerceFilmLive({ ...body(READY), master })!;
      return { state: "ready", graph: filmGraph(film), film, key: KEY };
    };
    const subtitles = () => screen.getByTestId("live-lane-download").querySelector("[data-download=captions]");
    render(lane(withMaster({ asset_id: MP4, mix_format: 2, sound: null, has_captions: true })));
    expect(subtitles()?.textContent).toContain("Subtitles (SRT)");
    cleanup();
    // No captions file named: no key that could only ever answer "none".
    render(lane(withMaster({ asset_id: MP4, mix_format: 2, sound: null })));
    expect(subtitles()).toBeNull();
    cleanup();
    // An older master's flag never lands on this file.
    render(lane(withMaster({ asset_id: "a0000000-0000-4000-8000-000000000000", mix_format: 2, sound: null, has_captions: true })));
    expect(subtitles()).toBeNull();
    cleanup();
    // The master could not be read: unknown, so no key is claimed.
    render(lane(withMaster(null)));
    expect(subtitles()).toBeNull();
  });

  it("opens the finished editable cut on the current channel and reuses the same request after a lost response and reload", async () => {
    const scope = { orgId: ORG, userId: "me", channel: "alpha", channelId: "channel-alpha" };
    const PROJECT = "31000000-0000-4000-8000-0000000000a1";
    const bodies: Array<Record<string, unknown>> = [];
    editorReply = async (init) => {
      if (init?.method !== "POST") return Response.json({ available: true });
      bodies.push(JSON.parse(String(init.body)));
      if (bodies.length === 1) throw new TypeError("No response reached the browser");
      return Response.json({ project_id: PROJECT, created: false });
    };
    const push = vi.spyOn(documentNav, "assign").mockImplementation(() => {});
    const first = render(lane(loadOf(READY), { editorScope: scope }));
    fireEvent.click(await screen.findByTestId("film-open-editor"));
    await screen.findByText(c.editorHandoff.errors.failed);
    expect(push).not.toHaveBeenCalled();
    first.unmount();
    render(lane(loadOf(READY), { editorScope: scope }));
    fireEvent.click(await screen.findByTestId("film-open-editor"));
    await vi.waitFor(() => expect(push).toHaveBeenCalledExactlyOnceWith(`/alpha/editor/${PROJECT}#film-edit-workspace`));
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ org_id: ORG, channel: "alpha", master_id: MP4, request_id: expect.any(String) });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(screen.getByTestId("live-lane-download")).toBeTruthy();
  });

  it("keeps the finished download when there is no editable cut, and stays quiet on a stale or foreign read", async () => {
    const editorScope = { orgId: ORG, userId: "me", channel: "alpha", channelId: "channel-alpha" };
    editorReply = () => Response.json({ error: "editor_snapshot_missing" }, { status: 409 });
    const { rerender } = render(lane(loadOf(READY), { editorScope }));
    await screen.findByText(c.editorHandoff.errors.editor_snapshot_missing);
    expect(screen.queryByTestId("film-open-editor")).toBeNull();
    expect(screen.getByTestId("live-lane-download")).toBeTruthy();
    const reads = () => calls.filter((call) => call.url.includes("/editor?")).length;
    expect(reads()).toBe(1);
    rerender(lane(loadOf(READY), { editorScope, stale: true }));
    expect(screen.queryByText(c.editorHandoff.errors.editor_snapshot_missing)).toBeNull();
    rerender(lane(loadOf(READY), { editorScope: { ...editorScope, orgId: "another-workspace" } }));
    expect(screen.queryByTestId("film-open-editor")).toBeNull();
    expect(reads()).toBe(1);
  });

  it("a completed assembly without a file offers no download and says it cannot be read, not 'until it is assembled'", () => {
    render(lane(loadOf({ ...MORE, status: "ready", segment: { status: "settled", assembly_status: "completed", assembly_asset_id: null, assembly_charged_credits: 8 } })));
    expect(screen.queryByTestId("live-lane-download")).toBeNull();
    expect(screen.getByTestId("live-lane-unknown").textContent).toBe(c.lane.master.unknownNote);
    expect(screen.queryByTestId("live-lane-nofile")).toBeNull();
  });

  it("assembling says so; failed says 'Failed' and its reason in words, with the remedy as text; pressing it opens the assembly", () => {
    const onOpen = vi.fn();
    const { rerender } = render(lane(loadOf({ ...MORE, segment: { assembly_status: "running" } }), { onOpen }));
    expect(screen.getByTestId("lane-master").textContent).toContain(c.lane.master.assembling);
    rerender(lane(loadOf({ ...MORE, status: "failed", segment: { status: "settled", assembly_status: "failed", assembly_charged_credits: 0 } }), { onOpen }));
    const text = screen.getByTestId("lane-master").textContent!;
    expect(text).toContain(fmt(c.lane.failedWith, { state: c.lane.state.failed, reason: c.lane.assembly.reasons.assembly_failed }));
    expect(text).not.toContain("assembly_failed");
    expect(screen.getByTestId("live-lane-remedy").textContent).toBe(c.lane.assembly.remedyPaused);
    // A failed assembly already says why on the master: the run-level stop note does not repeat it.
    expect(screen.queryByTestId("live-lane-stop")).toBeNull();
    expect(screen.getByTestId("live-lane-remedy").closest("button")).toBeNull();
    expect(screen.queryByTestId("live-lane-download")).toBeNull();
    fireEvent.click(screen.getByTestId("lane-seg-m:master"));
    expect(onOpen).toHaveBeenCalledWith("assembly");
  });

  it("a failed assembly's remedy points at the recovery panel only for the reader it is offered to, else at an owner or admin", () => {
    const failed = loadOf({ ...MORE, status: "paused", segment: { status: "settled", assembly_status: "failed", assembly_charged_credits: 0 } });
    const { rerender } = render(lane(failed, { recovery: "offered" }));
    expect(screen.getByTestId("live-lane-remedy").textContent).toBe(c.lane.assembly.remedyPanel);
    rerender(lane(failed, { recovery: "admin_only" }));
    expect(screen.getByTestId("live-lane-remedy").textContent).toBe(c.lane.assembly.remedyAskAdmin);
    rerender(lane(failed, { recovery: null }));
    expect(screen.getByTestId("live-lane-remedy").textContent).not.toMatch(/recover/i);
    // Still settling: says so, and that an owner or admin can recover it then (Pixel on #1284).
    rerender(lane(failed, { recovery: "settling" }));
    expect(screen.getByTestId("live-lane-remedy").textContent).toBe(c.lane.assembly.remedySettling);
  });

  it("a cause no re-run cures links the storyboard and a new project, as the recovery panel does", () => {
    const noSpeech = loadOf({ ...MORE, status: "paused", pauseReason: "captions_no_speech", segment: { status: "settled", assembly_status: "failed", assembly_charged_credits: 0 } });
    render(lane(noSpeech, { recovery: "offered" }));
    expect(screen.getByTestId("live-lane-remedy").textContent).toBe(c.lane.assembly.remedyNewProject);
    expect(screen.getByTestId("live-lane-open-storyboard").getAttribute("href")).toContain(`/create/projects/${FILM}`);
    expect(screen.getByTestId("live-lane-new-project").getAttribute("href")).toContain("/studio?shelf=projects");
  });
});

describe("a project paused before its assembly (Probe, S4)", () => {
  const PAUSED = (pauseReason?: string): Step => ({
    status: "paused", s1: [take("t1", "clip", "completed", { result_asset_id: C1 })], s2: [take("t2", "clip", "failed")],
    segment: { status: "settled", assembly_status: "skipped" }, ...(pauseReason ? { pauseReason } : {}),
  });

  it("says why it stopped and what works, in words, not only 'Not reached'", () => {
    for (const reason of ["film_studio_off", "deadline", "takes_failed"]) {
      const { unmount } = render(lane(loadOf(PAUSED(reason))));
      const stop = screen.getByTestId("live-lane-stop");
      expect(screen.getByTestId("live-lane-stop-reason").textContent, reason).toBe(c.lane.assembly.reasons[reason]);
      expect(stop.textContent).not.toContain(reason);
      expect(stop.querySelector("button, a")).toBeNull();
      expect(screen.queryByTestId("live-lane-remedy")).toBeNull();
      unmount();
    }
  });

  it("film_studio_off says contact support; takes_failed on a paused project never says start again", () => {
    const { unmount } = render(lane(loadOf(PAUSED("film_studio_off"))));
    expect(screen.getByTestId("live-lane-stop-remedy").textContent).toBe(c.lane.assembly.remedyOurs);
    unmount();
    render(lane(loadOf(PAUSED("takes_failed"))));
    expect(screen.getByTestId("live-lane-stop-remedy").textContent).toBe(c.lane.assembly.remedyPaused);
  });

  it("with no reason recorded, says so rather than naming a cause", () => {
    render(lane(loadOf(PAUSED())));
    expect(screen.getByTestId("live-lane-stop-reason").textContent).toBe(c.lane.assembly.stoppedGeneric);
  });

  it("a running project shows no stop", () => {
    render(lane(loadOf(TWO_CLIPS)));
    expect(screen.queryByTestId("live-lane-stop")).toBeNull();
  });
});

describe("in the live view", () => {
  it("opens the matching scene's first shot on the standalone film view before its media arrives", async () => {
    const reading = body(TWO_CLIPS);
    reading.film.scenes[1].shot_count = 3;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/live") ? reading : { urls: {}, served: false })));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} initialSceneId={S2} />);
    const picker = await screen.findByRole("combobox", { name: c.monitor.browseShots }) as HTMLSelectElement;
    expect(picker.options.length).toBe(4);
    expect(picker.value).toBe(`v:${S2}:1`);
    expect(screen.queryByTestId("live-details")).toBeNull();
  });

  it("replaces only the current film's scene in history and preserves the chosen shot within it", async () => {
    const reading = body(TWO_CLIPS);
    reading.film.scenes[1].shot_count = 3;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/live") ? reading : { urls: {}, served: false })));
    const original = window.location.href;
    history.replaceState(null, "", `/alpha/studio?view=live&film=${FILM}&scene=${S1}#monitor`);
    try {
      const length = history.length;
      const view = <LiveView filmStudio target={{ kind: "film", id: FILM }} initialSceneId={S1} />;
      const { rerender } = render(view);
      const picker = await screen.findByRole("combobox", { name: c.monitor.browseShots }) as HTMLSelectElement;
      fireEvent.change(picker, { target: { value: `v:${S2}:2` } });
      expect(new URL(location.href).searchParams.get("scene")).toBe(S2);
      rerender(<LiveView filmStudio target={{ kind: "film", id: FILM }} initialSceneId={S1} />);
      expect(picker.value).toBe(`v:${S2}:2`);
      fireEvent.click(screen.getByRole("button", { name: c.monitor.follow }));
      expect(new URL(location.href).searchParams.has("scene")).toBe(false);
      expect(history.length).toBe(length);
      expect(location.hash).toBe("#monitor");
      history.replaceState(null, "", `/another/studio?view=live&film=${FILM}&scene=${S1}`);
      fireEvent.change(picker, { target: { value: `v:${S2}:1` } });
      expect(new URL(location.href).searchParams.get("scene")).toBe(S1);
    } finally {
      history.replaceState(null, "", original);
    }
  });

  it("a film’s view shows the monitor before the steps; channel runs have no film monitor", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url.includes("/live") ? new Response(JSON.stringify(body(TWO_CLIPS)), { status: 200 }) : new Response(JSON.stringify({ urls: {}, served: false }), { status: 200 }))),
    );
    const { unmount } = render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-lane-strip");
    const steps = document.querySelector(".lv-main");
    expect(steps).toBeTruthy();
    expect(screen.getByTestId("live-lane").compareDocumentPosition(steps!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    unmount();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ job: null }), { status: 200 })));
    render(<LiveView filmStudio target={{ kind: "run", id: "42" }} />);
    expect(screen.queryByTestId("live-lane")).toBeNull();
  });
});

describe("a piece and its board card (position-keyed ids)", () => {
  it("every clip piece names a card the board has, by the scene's position, never by the film's scene id", async () => {
    const load = loadOf(TWO_CLIPS);
    if (load.state !== "ready" || !load.film) throw new Error("fixture");
    const { liveLane } = await import("../lib/studio/liveLane");
    const l = liveLane(load.film, new Map());
    const sceneNo = new Map(l.video.map((p) => [p.sceneId, p.scene] as const));
    const ids = new Set(load.graph.nodes.map((n) => n.id));
    expect(l.video.map((p) => nodeOfPiece(p.id, null, sceneNo))).toEqual(["scene#1:clip", "scene#2:clip"]);
    for (const p of l.video) expect(ids.has(nodeOfPiece(p.id, null, sceneNo)!)).toBe(true);
    // A scene the lane does not place has no card to name (not a guessed one).
    expect(nodeOfPiece(`v:${S2}:1`)).toBeNull();
  });

  it("a press on scene 2's pill opens the board card the lane's flights start from (data-node-id)", () => {
    const onOpen = vi.fn();
    render(
      <>
        <div className="lv-board">
          <button type="button" data-node-id="scene#2:clip">card</button>
        </div>
        {lane(loadOf(TWO_CLIPS), { onOpen })}
      </>,
    );
    fireEvent.click(seg2());
    const id = onOpen.mock.calls[0][0] as string;
    expect(document.querySelector(`.lv-board [data-node-id="${id}"]`)).not.toBeNull();
  });
});


describe("the live monitor", () => {
  const withStill: Step = { status: "running", s1: [
    take("still", "keyframe", "completed", { result_asset_id: STILL }),
    take("t1", "clip", "running"),
  ] };

  it("shows a signed made still before the clip, then plays the real asset only on request with reduced motion", async () => {
    served = true;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { rerender } = render(lane(loadOf(withStill)));
    const still = await screen.findByTestId("live-cut-still");
    expect(still.getAttribute("src")).toBe(`/fixture/${STILL}.webp`);
    expect(screen.queryByTestId("live-cut-video")).toBeNull();
    rerender(lane(loadOf({ ...TWO_CLIPS, s1: [withStill.s1![0], TWO_CLIPS.s1![0]] })));
    const video = await screen.findByTestId("live-cut-video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe(`/fixture/${C1}.mp4`);
    expect(video.muted).toBe(true);
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: c.monitor.play }));
    expect(play).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: c.monitor.soundOff }));
    expect(video.muted).toBe(false);
  });

  it("waits for decoded frames on the current paused video, including a renewed URL, without flickering on seek", async () => {
    served = true;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    render(lane(loadOf(MORE), { initialSceneId: S2 }));
    const video = await screen.findByTestId("live-cut-video") as HTMLVideoElement;
    const preview = within(screen.getByTestId("live-cut-screen"));
    expect(video.preload).toBe("auto");
    expect(preview.getByRole("status").textContent).toBe(c.monitor.loading);
    expect(document.querySelectorAll("video")).toHaveLength(1);
    fireEvent.loadedMetadata(video);
    expect(preview.getByRole("status").textContent).toBe(c.monitor.loading);
    fireEvent.loadedData(video);
    fireEvent.waiting(video);
    fireEvent.seeking(video);
    expect(preview.queryByRole("status")).toBeNull();
    streamSuffix = "?new=1";
    fireEvent.error(video);
    expect(preview.getByRole("status").textContent).toBe(c.monitor.unavailable);
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toContain(streamSuffix));
    const renewed = screen.getByTestId("live-cut-video");
    expect(preview.getByRole("status").textContent).toBe(c.monitor.loading);
    fireEvent.canPlay(renewed);
    expect(preview.queryByRole("status")).toBeNull();
    expect(play).not.toHaveBeenCalled();
  });

  it("shows the saved poster instead of a loading message and decodes the video if the poster cannot be displayed", async () => {
    served = true;
    render(lane(loadOf({ ...TWO_CLIPS, s1: [withStill.s1![0], TWO_CLIPS.s1![0]] }), { initialSceneId: S1 }));
    const video = await screen.findByTestId("live-cut-video") as HTMLVideoElement;
    const preview = screen.getByTestId("live-cut-screen");
    const poster = await within(preview).findByRole("presentation");
    expect(poster.getAttribute("src")).toBe(`/fixture/${STILL}.webp`);
    expect(video.preload).toBe("metadata");
    expect(within(preview).queryByRole("status")).toBeNull();
    fireEvent.error(poster);
    expect(video.preload).toBe("auto");
    expect(within(preview).getByRole("status").textContent).toBe(c.monitor.loading);
    fireEvent.loadedData(video);
    expect(within(preview).queryByRole("status")).toBeNull();
  });

  it("honours Save-Data and explains the Play action until the viewer requests the current frame", async () => {
    served = true;
    reducedMotion = false;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const client = window.navigator as Navigator & { connection?: { saveData?: boolean } };
    Object.defineProperty(client, "connection", { value: { saveData: true }, configurable: true });
    try {
      render(lane(loadOf(TWO_CLIPS)));
      const video = await screen.findByTestId("live-cut-video") as HTMLVideoElement;
      const preview = within(screen.getByTestId("live-cut-screen"));
      expect(video.preload).toBe("metadata");
      expect(preview.getByRole("status").textContent).toBe(c.monitor.loadOnPlay);
      expect(play).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: c.monitor.play }));
      expect(play).toHaveBeenCalledTimes(1);
      expect(preview.getByRole("status").textContent).toBe(c.monitor.loading);
      fireEvent.loadedData(video);
      expect(preview.queryByRole("status")).toBeNull();
    } finally {
      delete client.connection;
    }
  });

  it("browses a named pending shot at the monitor, holds it across a poll, and returns to Follow without opening details", async () => {
    served = true;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const onOpen = vi.fn();
    const { rerender } = render(lane(loadOf(TWO_CLIPS), { onOpen }));
    await screen.findByTestId("live-cut-video");
    const picker = screen.getByRole("combobox", { name: c.monitor.browseShots }) as HTMLSelectElement;
    expect(picker.options[1].text).toContain(fmt(c.kinds.clip, { n: 2 }));
    expect(picker.options[1].text).toContain(c.lane.state.working);
    picker.focus();
    fireEvent.change(picker, { target: { value: `v:${S2}:1` } });
    expect(picker.value).toBe(`v:${S2}:1`);
    expect(screen.getByTestId("live-cut-screen").textContent).toContain(c.monitor.waiting);
    expect(document.activeElement).toBe(picker);
    rerender(lane(loadOf(MORE), { onOpen }));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C2}.mp4`));
    expect(document.activeElement).toBe(picker);
    const previous = screen.getByRole("button", { name: c.monitor.previous });
    previous.focus();
    fireEvent.click(previous);
    expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C1}.mp4`);
    expect(previous.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(previous);
    fireEvent.click(screen.getByRole("button", { name: c.monitor.skip }));
    expect(picker.value).toBe(`v:${S2}:1`);
    rerender(lane(loadOf(READY), { onOpen }));
    fireEvent.click(screen.getByRole("button", { name: c.monitor.follow }));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${MP4}.mp4`));
    expect(picker.selectedOptions[0].textContent).toContain(c.lane.master.name);
    expect(onOpen).not.toHaveBeenCalled();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("keeps scrubbing in the monitor and returns focus to the exact control used to inspect", async () => {
    served = true;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const onOpen = vi.fn();
    const load = loadOf(MORE);
    const { rerender } = render(lane(load, { onOpen }));
    await screen.findByTestId("live-cut-video");
    const ruler = screen.getByRole("slider", { name: c.timeline.seek });
    ruler.focus();
    fireEvent.change(ruler, { target: { value: "3" } });
    expect(onOpen).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(ruler);
    const details = screen.getByRole("button", { name: c.monitor.details });
    fireEvent.click(details);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("scene#1:clip");
    rerender(lane(load, { onOpen, selected: "scene#1:clip" }));
    rerender(lane(load, { onOpen, selected: null }));
    expect(document.activeElement).toBe(details);
  });

  it("honours the explicit film scene on arrival, preserves a manual shot on refresh, and follows for foreign or cleared handoffs", async () => {
    served = true;
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const onOpen = vi.fn();
    const { rerender } = render(lane({ state: "loading" }, { onOpen, initialSceneId: S2 }));
    rerender(lane(loadOf(TWO_CLIPS), { onOpen, initialSceneId: S2 }));
    const picker = screen.getByRole("combobox", { name: c.monitor.browseShots }) as HTMLSelectElement;
    const follow = screen.getByRole("button", { name: c.monitor.follow });
    expect(picker.value).toBe(`v:${S2}:1`);
    expect(follow.getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(document.body);
    picker.focus();
    fireEvent.change(picker, { target: { value: `v:${S1}:1` } });
    rerender(lane(loadOf(READY), { onOpen, initialSceneId: S2 }));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C1}.mp4`));
    const load = loadOf(READY);
    rerender(lane(load, { onOpen, initialSceneId: FILM }));
    expect(follow.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${MP4}.mp4`));
    rerender(lane(load, { onOpen, initialSceneId: S2 }));
    expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C2}.mp4`);
    rerender(lane(load, { onOpen, initialSceneId: null }));
    expect(follow.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(picker);
    expect(onOpen).not.toHaveBeenCalled();
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    rerender(lane(load, { onOpen, initialSceneId: S2 }));
    const changed = body(TWO_CLIPS);
    changed.film.scenes.pop();
    const film = coerceFilmLive(changed)!;
    rerender(lane({ state: "ready", key: KEY, film, graph: filmGraph(film) }, { onOpen, initialSceneId: S2 }));
    expect(follow.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("live-cut-monitor").dataset.pieceId).toBe(`v:${S1}:1`);
  });

  it("keeps a selected shot and its playback clock through polls, and follows the available private master on request", async () => {
    served = true;
    const { rerender } = render(lane(loadOf(TWO_CLIPS)));
    const first = await screen.findByTestId("live-cut-video") as HTMLVideoElement;
    fireEvent.click(seg1());
    expect(screen.getByRole("button", { name: c.monitor.follow }).getAttribute("aria-pressed")).toBe("false");
    first.currentTime = 2;
    fireEvent.timeUpdate(first);
    const position = screen.getByTestId("live-timeline-playhead").style.left;
    expect(Number.parseFloat(position)).toBeGreaterThan(0);
    rerender(lane(loadOf(MORE)));
    expect(screen.getByTestId("live-cut-video")).toBe(first);
    expect(screen.getByTestId("live-timeline-playhead").style.left).toBe(position);
    rerender(lane(loadOf(READY)));
    expect(screen.getByTestId("live-cut-video")).toBe(first);
    fireEvent.click(screen.getByRole("button", { name: c.monitor.follow }));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${MP4}.mp4`));
  });

  it("follows a newly landed early clip through existing later stills", async () => {
    served = true;
    const queued = { ...withStill, s2: [take("still2", "keyframe", "completed", { result_asset_id: STILL2 })] };
    const { rerender } = render(lane(loadOf(queued)));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-still").getAttribute("src")).toBe(`/fixture/${STILL2}.webp`));
    rerender(lane(loadOf({ ...queued, s1: [queued.s1![0], TWO_CLIPS.s1![0]] })));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C1}.mp4`));
  });

  it("can follow a genuinely out-of-order clip, keeping the same clip across identical reads", async () => {
    served = true;
    const lateFirst = { ...MORE, s1: [take("t1", "clip", "running")] };
    const { rerender } = render(lane(loadOf(lateFirst)));
    expect((await screen.findByTestId("live-cut-video")).getAttribute("src")).toBe(`/fixture/${C2}.mp4`);
    rerender(lane(loadOf(MORE)));
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C1}.mp4`));
    const video = screen.getByTestId("live-cut-video");
    rerender(lane(loadOf(MORE)));
    expect(screen.getByTestId("live-cut-video")).toBe(video);
  });

  it("continues explicit play into the adjacent playable shot and ends at the last shot", async () => {
    served = true;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    render(lane(loadOf(MORE)));
    fireEvent.click(seg1());
    const first = await screen.findByTestId("live-cut-video");
    fireEvent.click(screen.getByRole("button", { name: c.monitor.play }));
    await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    fireEvent.ended(first);
    await vi.waitFor(() => expect(screen.getByTestId("live-cut-video").getAttribute("src")).toBe(`/fixture/${C2}.mp4`));
    const second = screen.getByTestId("live-cut-video");
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.ended(second);
    expect(screen.getByTestId("live-cut-video")).toBe(second);
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("stops explicit playback at the unavailable adjacent shot and holds the selected clip on later reads", async () => {
    served = true;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const { rerender } = render(lane(loadOf(TWO_CLIPS)));
    const first = await screen.findByTestId("live-cut-video");
    fireEvent.click(screen.getByRole("button", { name: c.monitor.play }));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: c.monitor.follow }).getAttribute("aria-pressed")).toBe("false"));
    fireEvent.ended(first);
    expect(screen.getByTestId("live-cut-video")).toBe(first);
    rerender(lane(loadOf(MORE)));
    await vi.waitFor(() => expect(calls.some((entry) => entry.url.endsWith(C2))).toBe(true));
    expect(screen.getByTestId("live-cut-video")).toBe(first);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("a new clip may auto-play when following, always muted", async () => {
    served = true;
    reducedMotion = false;
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      expect(this.muted).toBe(true);
      return Promise.resolve();
    });
    render(lane(loadOf(TWO_CLIPS)));
    await screen.findByTestId("live-cut-video");
    await vi.waitFor(() => expect(play).toHaveBeenCalled());
  });
});
