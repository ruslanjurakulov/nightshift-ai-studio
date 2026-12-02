// @vitest-environment jsdom
/**
 * The Studio canvas in a browser (components/studio-canvas).
 *
 * What would break without these: a first visit with nothing to start from; a wire that is only a drawing
 * (the Image → Video form not getting the wired picture); a node that hides a missing input until a quote
 * fails; a failed job shown without its reason or a way to retry; a job that could not be read shown as
 * done; a tool with nothing on sale drawn as ready, or given a form that can only end in "no model"; the
 * layout lost on reload, or the canvas breaking when storage is blocked; ⌘K opening the app's palette over
 * the canvas; and the phone getting a board it cannot use.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/studio",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, scroll: _s, ...rest }: { href: string; children: ReactNode; scroll?: boolean }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));
vi.mock("@/lib/credits-live", () => ({ refreshCredits: vi.fn() }));
// The composer is today's GeneratePanel; here a stub records what the canvas hands it (it has its own tests).
const panel = vi.hoisted(() => ({ props: [] as Record<string, unknown>[], generateClicks: 0 }));
vi.mock("@/components/studio/GeneratePanel", () => ({
  GeneratePanel: (p: Record<string, unknown>) => {
    panel.props.push(p);
    const initial = p.initial as { capability?: string; sourceId?: string | null } | null;
    return (
      <div data-testid="generate-panel" data-cap={initial?.capability ?? ""} data-source={initial?.sourceId ?? ""} data-desk={String(p.desk ?? "")}>
        <button type="button" onClick={() => (p.onCreated as (j: { id: string }) => void)({ id: JOB_NEW })}>
          press
        </button>
        {/* Where the real form's Generate sits: a test can see that it was focused, and that nothing pressed it. */}
        <button type="button" className="ns-price-button" onClick={() => (panel.generateClicks += 1)}>
          generate
        </button>
      </div>
    );
  },
}));

const ORG = "0a000000-0000-4000-8000-00000000000a";
const PIC = "3f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const OUT = "4f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_DONE = "1a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_FAIL = "2a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_GONE = "5a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_NEW = "6a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_SEQ = "7a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_LOST = "8a2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const LOST = "9f2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const JOB_FAR = "ba2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
const FAR = "bf2b8c1e-5d6a-4b7c-8d9e-0f1a2b3c4d5e";
let seqReads = 0;
let libraryFails = false;

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { ShellProvider } from "@/components/shell/ShellContext";
import { StudioCanvas } from "@/components/studio-canvas/StudioCanvas";
import { JUST_FINISHED_MS } from "@/components/studio-canvas/parts";
import { UNKNOWN_TOOLS, type ToolAvailability } from "@/lib/tool-availability";
import { COMPOSER_W, layoutKey } from "@/lib/studio/canvas";
import { refreshCredits } from "@/lib/credits-live";

const en = dictionaries.en;
const c = en.studioCanvas;
const KEY = layoutKey(ORG, "chronos", "u1");

const job = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  capability: "t2i",
  status,
  requested_model: "m1",
  params: {},
  quoted_credits: 4,
  charged_credits: null,
  error_code: null,
  result: null,
  result_asset_ids: [],
  created_at: "2026-11-14T00:00:00Z",
  ...extra,
});

// jsdom has no PointerEvent: without one, fireEvent's pointer events carry no coordinates and a drag cannot be told from a click.
if (typeof window.PointerEvent === "undefined") {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = class extends MouseEvent {} as typeof MouseEvent;
}

// React Flow measures with ResizeObserver, DOMMatrix and offset sizes, none of which jsdom has (reactflow.dev/learn/advanced-use/testing).
class FakeResizeObserver {
  constructor(private cb: (entries: { target: Element }[], o: unknown) => void) {}
  observe(target: Element) {
    this.cb([{ target }], this);
  }
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
(globalThis as unknown as { DOMMatrixReadOnly: unknown }).DOMMatrixReadOnly = class {
  m22: number;
  constructor(transform?: string) {
    const scale = transform?.match(/scale\(([0-9.]+)\)/)?.[1];
    this.m22 = scale !== undefined ? +scale : 1;
  }
};
Object.defineProperties(HTMLElement.prototype, {
  offsetHeight: { configurable: true, get() { return parseFloat((this as HTMLElement).style.height) || 1; } },
  offsetWidth: { configurable: true, get() { return parseFloat((this as HTMLElement).style.width) || 1; } },
});
(SVGElement.prototype as unknown as { getBBox: () => DOMRect }).getBBox = () => ({ x: 0, y: 0, width: 0, height: 0 }) as DOMRect;

/** A click that does not move: on a node's title bar, it opens the inspector. */
function openNode(id: string) {
  const head = document.querySelector(`[data-node-id="${id}"] .cv-nh`) as HTMLElement;
  fireEvent.click(head);
}

let narrow = false;
/** Job reads held open until the test releases them (two refreshes ending in the same tick). */
let gates: Map<string, Promise<void>> | null = null;
function mockFetch() {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [id, gate] of gates ?? []) if (url.includes(id)) await gate;
    if (url === `/api/media/${FAR}`) {
      return new Response(JSON.stringify({ asset: { id: FAR, kind: "image" }, urls: { thumb: "https://x.test/far.jpg", display: "https://x.test/far-d.jpg" } }), { status: 200 });
    }
    if (url.startsWith("/api/media") && libraryFails) return new Response(JSON.stringify({ error: "failed" }), { status: 500 });
    if (url.startsWith("/api/media")) {
      return new Response(
        JSON.stringify({
          assets: [
            { id: PIC, kind: "image", name: "Fox", thumbUrl: "https://x.test/fox.jpg", viewUrl: null },
            { id: OUT, kind: "image", name: "Made", thumbUrl: "https://x.test/made.jpg", viewUrl: null },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes(JOB_DONE)) return new Response(JSON.stringify({ job: job(JOB_DONE, "completed", { result_asset_ids: [OUT] }) }), { status: 200 });
    if (url.includes(JOB_FAIL)) return new Response(JSON.stringify({ job: job(JOB_FAIL, "failed", { error_code: "provider_timeout" }) }), { status: 200 });
    if (url.includes(JOB_FAR)) return new Response(JSON.stringify({ job: job(JOB_FAR, "completed", { result_asset_ids: [FAR] }) }), { status: 200 });
    if (url.includes(JOB_LOST)) return new Response(JSON.stringify({ job: job(JOB_LOST, "completed", { result_asset_ids: [LOST] }) }), { status: 200 });
    if (url.includes(JOB_NEW)) return new Response(JSON.stringify({ job: job(JOB_NEW, "running") }), { status: 200 });
    if (url.includes(JOB_SEQ)) {
      seqReads += 1;
      if (seqReads === 1) return new Response(JSON.stringify({ job: job(JOB_SEQ, "running") }), { status: 200 });
      if (seqReads === 2) return new Response("bad gateway", { status: 502 });
      return new Response(JSON.stringify({ job: job(JOB_SEQ, "completed", { result_asset_ids: [OUT] }) }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof fetch;
}

function canvasTree({ tools = UNKNOWN_TOOLS, filmStudio = false, draftChannel, operator = false, active, channel = "chronos" }: { tools?: ToolAvailability; filmStudio?: boolean; draftChannel?: { id: string; name: string } | null; operator?: boolean; active?: boolean; channel?: string } = {}) {
  return (
    <I18nProvider locale="en">
      <ShellProvider operator={operator} tools={tools}>
        <StudioCanvas
          data={{ orgId: ORG, models: [], unavailable: [], plans: null, dna: null, defaultStyleKitId: null, effects: [] }}
          userId="u1"
          channel={channel}
          filmStudio={filmStudio}
          draftChannel={draftChannel}
          active={active}
        />
      </ShellProvider>
    </I18nProvider>
  );
}
function mount(o?: Parameters<typeof canvasTree>[0]) {
  return render(canvasTree(o));
}

const store = (layout: unknown) => window.localStorage.setItem(KEY, JSON.stringify(layout));
const node = (id: string, kind: string, x = 0, extra: Record<string, unknown> = {}) => ({ id, kind, x, y: 0, ...extra });

beforeEach(() => {
  narrow = false;
  seqReads = 0;
  libraryFails = false;
  panel.generateClicks = 0;
  gates = null;
  window.localStorage.clear();
  window.sessionStorage.clear();
  panel.props = [];
  window.matchMedia = ((q: string) => ({ matches: narrow && q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} })) as never;
  mockFetch();
});
afterEach(cleanup);

describe("first run", () => {
  it("asks what we make: four tiles and one idea box; Finished video leads to projects only while its switch is on", async () => {
    mount();
    const first = await screen.findByTestId("canvas-first-run");
    expect(within(first).getByRole("heading").textContent).toBe(c.firstRun.ask);
    for (const k of ["image", "video", "voice", "project"]) expect(within(first).getByTestId(`tile-${k}`)).toBeTruthy();
    expect(within(first).getByTestId("tile-project").getAttribute("aria-disabled")).toBe("true");
    expect(within(first).getByTestId("tile-project").textContent).toContain(c.node.notAvailable);
    expect(screen.getByTestId("canvas-status").textContent).toContain(c.statusEmpty);
    cleanup();
    mount({ filmStudio: true });
    expect((await screen.findByTestId("tile-project")).getAttribute("href")).toBe("/chronos/create/projects");
  });

  it("opens a free editable film draft with the canvas idea, preserving it on cancel without creating a project", async () => {
    mount({ filmStudio: true, draftChannel: { id: "chronos", name: "Chronos" } });
    const idea = "Bir soat mexanizmining qanday ishlashi";
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: idea } });
    fireEvent.click(screen.getByTestId("tile-project"));
    const form = await screen.findByTestId("fs-composer");
    const topic = within(form).getByRole("textbox", { name: "What is the video about?" });
    expect((topic as HTMLTextAreaElement).value).toBe(idea);
    expect(form.textContent).toContain("Chronos");
    fireEvent.change(topic, { target: { value: idea + "?" } });
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect((screen.getByTestId("first-run-words") as HTMLTextAreaElement).value).toBe(idea + "?");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/films"))).toBe(false);
  });

  it("restores the unfinished idea in this tab and transfers it to an editable prompt on the canvas", async () => {
    const words = "Samarqand tongda";
    const page = mount();
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: words } });
    page.unmount();
    mount();
    expect((await screen.findByTestId("first-run-words") as HTMLTextAreaElement).value).toBe(words);
    fireEvent.click(screen.getByRole("button", { name: c.firstRun.keepIdea }));
    await waitFor(() => {
      const layout = JSON.parse(localStorage.getItem(KEY) ?? "null");
      expect(layout?.nodes).toHaveLength(1);
      expect(layout.nodes[0]).toMatchObject({ kind: "prompt", draft: words });
    });
    expect(sessionStorage.getItem(KEY + ":brief")).toBeNull();
    expect(panel.generateClicks).toBe(0);
  });

  it("flushes the last edit on pagehide before the debounced save runs", async () => {
    const words = "Samarqand tongda";
    const page = mount();
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: words } });
    fireEvent.click(screen.getByRole("button", { name: c.firstRun.keepIdea }));
    expect(sessionStorage.getItem(KEY + ":brief")).toBe(words);
    expect(localStorage.getItem(KEY)).toBeNull();

    act(() => { window.dispatchEvent(new Event("pagehide")); });

    expect(JSON.parse(localStorage.getItem(KEY)!).nodes[0]).toMatchObject({ kind: "prompt", draft: words });
    expect(sessionStorage.getItem(KEY + ":brief")).toBeNull();
    page.unmount();
    mount();
    expect(await screen.findByTestId("canvas-board")).toBeTruthy();
    expect(screen.queryByTestId("canvas-first-run")).toBeNull();
  });

  it("flushes the old channel during navigation without replacing the new channel's layout", async () => {
    const other = layoutKey(ORG, "other", "u1");
    const saved = JSON.stringify({ nodes: [node("other", "prompt", 16, { draft: "Other channel" })], wires: [], view: { x: 3, y: 4, k: 1 } });
    localStorage.setItem(other, saved);
    const { rerender } = mount();
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: "Chronos draft" } });
    fireEvent.click(screen.getByRole("button", { name: c.firstRun.keepIdea }));

    rerender(canvasTree({ channel: "other" }));

    expect(JSON.parse(localStorage.getItem(KEY)!).nodes[0].draft).toBe("Chronos draft");
    expect(sessionStorage.getItem(KEY + ":brief")).toBeNull();
    expect(localStorage.getItem(other)).toBe(saved);
    expect(document.querySelector('[data-node-id="other"]')).not.toBeNull();
  });

  it("warns about another tab's save and retains the local edit without overwriting it", async () => {
    const page = mount();
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: "My unsaved edit" } });
    fireEvent.click(screen.getByRole("button", { name: c.firstRun.keepIdea }));
    const newer = JSON.stringify({ nodes: [node("newer", "prompt", 60, { draft: "Newer saved draft" })], wires: [] });
    localStorage.setItem(KEY, newer);

    act(() => { window.dispatchEvent(new Event("pagehide")); });

    expect(screen.getByText(c.saveChanged)).toBeTruthy();
    expect(document.querySelectorAll('[data-node-id]')).toHaveLength(1);
    page.unmount();
    expect(localStorage.getItem(KEY)).toBe(newer);
    expect(sessionStorage.getItem(KEY + ":brief")).toBe("My unsaved edit");
  });

  it("does not recover another member's tab draft", async () => {
    sessionStorage.setItem(layoutKey(ORG, "chronos", "someone-else") + ":brief", "Another member's idea");
    mount();
    expect((await screen.findByTestId("first-run-words") as HTMLTextAreaElement).value).toBe("");
  });

  it("accepts a longer idea directly in the launcher, opens it as a script and retains it on Cancel", async () => {
    const words = "A".repeat(4100);
    mount({ filmStudio: true, draftChannel: null });
    const brief = await screen.findByTestId("first-run-words") as HTMLTextAreaElement;
    expect(brief.hasAttribute("maxlength")).toBe(false);
    fireEvent.change(brief, { target: { value: words } });
    expect(screen.getByText(c.firstRun.briefLimitProject)).toBeTruthy();
    expect((screen.getByTestId("recipe-blank") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("tile-image") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("tile-project"));
    expect((screen.getByRole("textbox", { name: "Script" }) as HTMLTextAreaElement).value).toBe(words);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByTestId("first-run-words") as HTMLTextAreaElement).value).toBe(words);
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/films"))).toBe(false);
  });

  it("lets a member select overflowing text and continue using the canvas when projects are closed", async () => {
    mount({ filmStudio: false });
    const allowed = "A".repeat(3999);
    const brief = await screen.findByTestId("first-run-words") as HTMLTextAreaElement;
    fireEvent.change(brief, { target: { value: allowed + "🌃B" } });
    expect(brief.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(c.firstRun.briefLimit)).toBeTruthy();
    expect(screen.queryByText(c.firstRun.briefLimitProject)).toBeNull();
    expect((screen.getByTestId("tile-image") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("recipe-blank") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: c.firstRun.selectExcess }));
    expect(document.activeElement).toBe(brief);
    expect(brief.value.substring(brief.selectionStart, brief.selectionEnd)).toBe("🌃B");
    fireEvent.change(brief, { target: { value: allowed + "A" } });
    expect(brief.hasAttribute("aria-invalid")).toBe(false);
    expect((screen.getByTestId("tile-image") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("recipe-blank") as HTMLButtonElement).disabled).toBe(false);
  });

  it("the Video tile lays out Prompt → Image → Image → Video, and starts nothing", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("tile-video"));
    const nodes = document.querySelectorAll("[data-node-id]");
    expect([...nodes].map((n) => n.getAttribute("data-kind"))).toEqual(["prompt", "image", "animate"]);
    expect(document.querySelectorAll("[data-wire]")).toHaveLength(2);
    // Nothing was asked of the jobs API: a recipe is a layout.
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.some(([u]) => String(u).startsWith("/api/creative"))).toBe(false);
  });

  it("the Image tile builds words → picture and opens the picture's own composer with the idea already in it", async () => {
    mount();
    fireEvent.change(await screen.findByTestId("first-run-words"), { target: { value: "a fox on a ridge" } });
    fireEvent.click(screen.getByTestId("tile-image"));
    const kinds = [...document.querySelectorAll("[data-node-id]")].map((n) => n.getAttribute("data-kind"));
    expect(kinds).toEqual(["prompt", "image"]);
    expect(document.querySelectorAll("[data-wire]")).toHaveLength(1);
    await waitFor(() => expect(document.querySelector('[data-testid^="inline-composer-"]')).toBeTruthy());
    const props = panel.props[panel.props.length - 1];
    expect((props.initial as { prompt?: string } | null)?.prompt).toBe("a fox on a ridge");
    expect(props.layout).toBe("composer");
  });

  it("a tile whose tools are not on sale is shown \"Not available yet\" and builds nothing", async () => {
    mount({ tools: { state: "known", sold: ["t2i"] } });
    const video = await screen.findByTestId("tile-video");
    expect(video.getAttribute("aria-disabled")).toBe("true");
    expect(video.textContent).toContain(c.node.notAvailable);
    expect(video.textContent).not.toContain(c.palette.closedWhy);
    fireEvent.click(video);
    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(0);
  });
});

describe("wires are real inputs", () => {
  it("a finished Image's picture becomes the Image → Video form's source; without a wire the form has none", async () => {
    store({ nodes: [node("img", "image", 0, { jobId: JOB_DONE }), node("clip", "animate", 400)], wires: [{ id: "w1", from: "img", to: "clip" }] });
    mount();
    await waitFor(() => expect(document.querySelector('[data-node-id="img"]')!.getAttribute("data-status")).toBe("done"));
    openNode("clip");
    const form = await screen.findByTestId("generate-panel");
    expect(form.getAttribute("data-cap")).toBe("i2v");
    expect(form.getAttribute("data-source")).toBe(OUT);
    expect(form.getAttribute("data-desk")).toBe("video");
    // Disconnect: the inspector says the input is missing, before any quote.
    fireEvent.click(screen.getByRole("button", { name: new RegExp(c.inspector.disconnect) }));
    expect((await screen.findByTestId("inspector-needs")).textContent).toContain("Needs Picture");
  });

  it("the phone's inspector wires from the canvas (it has no wires to drag), refusing nothing it lists", async () => {
    narrow = true;
    store({ nodes: [node("pic", "asset", -400, { assetId: PIC, assetKind: "image" }), node("clip", "animate", 0), node("voice", "voice", 0)], wires: [] });
    mount();
    fireEvent.click(await screen.findByTestId("flow-node-animate"));
    const pick = await screen.findByTestId("inspector-wire");
    // A voice-over cannot feed a clip: only the picture is offered.
    expect([...pick.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["—", "Fox"]);
    fireEvent.change(pick, { target: { value: "pic" } });
    await waitFor(() => expect(screen.getByTestId("flow-node-animate").getAttribute("data-status")).toBe("idle"));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).wires).toHaveLength(1));
  });

  it("on a desktop the inspector does not repeat the wire as a select: the wire on the board is the input", async () => {
    store({ nodes: [node("pic", "asset", -400, { assetId: PIC, assetKind: "image" }), node("clip", "animate", 0)], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("clip");
    expect(await screen.findByTestId("canvas-inspector")).toBeTruthy();
    expect(screen.queryByTestId("inspector-wire")).toBeNull();
  });
});

describe("results land on the node, from the job the database reports", () => {
  it("a failed job names its reason and offers a retry that is priced again; an unreadable job is 'unknown', never done", async () => {
    store({ nodes: [node("a", "image", 0, { jobId: JOB_FAIL }), node("b", "image", 400, { jobId: JOB_GONE })], wires: [] });
    mount();
    await waitFor(() => expect(document.querySelector('[data-node-id="a"]')!.getAttribute("data-status")).toBe("failed"));
    expect(document.querySelector('[data-node-id="b"]')!.getAttribute("data-status")).toBe("unknown");
    expect(document.querySelector('[data-node-id="b"]')!.textContent).toContain(c.node.unknown);
    expect(screen.getByTestId("canvas-status").textContent).toContain("1 failed");
    expect(screen.getByTestId("canvas-status").textContent).toContain("1 status unknown");
    // The node says why on its own face, and its Retry chip opens the form.
    expect(document.querySelector('[data-node-id="a"] .cv-nfail-why')!.textContent!.length).toBeGreaterThan(3);
    fireEvent.click(screen.getByTestId("retry-a"));
    expect((await screen.findByTestId("inspector-failure")).textContent!.length).toBeGreaterThan(3);
    const before = panel.props.length;
    fireEvent.click(screen.getByTestId("inspector-retry"));
    // A fresh form from that job: the composer prices it again before anything starts.
    await waitFor(() => expect(panel.props.length).toBeGreaterThan(before));
  });

  it("a press in the composer attaches the job it created to the node, and its state is read back", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("a");
    fireEvent.click(await screen.findByRole("button", { name: "press" }));
    await waitFor(() => expect(document.querySelector('[data-node-id="a"]')!.getAttribute("data-status")).toBe("working"));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes[0].jobId).toBe(JOB_NEW));
  });
});

describe("honest states", () => {
  it("a tool with nothing on sale is 'Not available yet' on its node, and its inspector has no form", async () => {
    store({ nodes: [node("v", "video")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i"] } });
    const v = await waitFor(() => {
      const el = document.querySelector('[data-node-id="v"]');
      if (!el) throw new Error("not yet");
      return el as HTMLElement;
    });
    expect(v.getAttribute("data-status")).toBe("closed");
    expect(v.textContent).toContain(c.node.notAvailable);
    openNode("v");
    expect(await screen.findByTestId("inspector-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("generate-panel")).toBeNull();
  });

  it("works with storage blocked: the canvas opens and says it cannot remember the layout", async () => {
    const real = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    try {
      mount();
      fireEvent.click(await screen.findByTestId("tile-voice"));
      expect(document.querySelectorAll("[data-node-id]")).toHaveLength(2);
      expect(await screen.findByText(c.notSaved)).toBeTruthy();
    } finally {
      Object.defineProperty(window, "localStorage", real);
    }
  });

  it("the dock's key opens the selected node's form (or the add menu with nothing selected), and does nothing to price on its own", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    const quote = await screen.findByTestId("dock-quote");
    expect(quote.getAttribute("data-state")).toBe("choose");
    fireEvent.click(quote);
    expect(await screen.findByTestId("canvas-palette")).toBeTruthy();
    fireEvent.keyDown(screen.getByTestId("canvas-palette"), { key: "Escape" });
    openNode("a");
    fireEvent.click(screen.getByRole("button", { name: c.inspector.close }));
    expect(screen.queryByTestId("generate-panel")).toBeNull();
    fireEvent.click(screen.getByTestId("dock-quote"));
    expect(await screen.findByTestId("generate-panel")).toBeTruthy();
  });
});

describe("the board's hand", () => {
  it("a click opens the inspector; arrow keys move the selected node, and ⌘Z puts it back", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("a");
    expect(await screen.findByTestId("canvas-inspector")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: c.inspector.close }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes[0].x).toBe(16));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes[0].x).toBe(0));
  });

  it("Escape returns focus to the opened card", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    const card = document.querySelector('[data-node-id="a"]') as HTMLElement;
    card.focus();
    fireEvent.keyDown(card, { key: "Enter" });
    await screen.findByTestId("canvas-inspector");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await waitFor(() => expect(screen.queryByTestId("canvas-inspector")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-node-id="a"]')));
  });

  it("Enter on a focused card opens it, as a click does (the keyboard's way in)", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    const card = document.querySelector('[data-node-id="a"]') as HTMLElement;
    card.focus();
    fireEvent.keyDown(card, { key: "Enter" });
    expect(await screen.findByTestId("canvas-inspector")).toBeTruthy();
  });

  it("a wire can be selected and deleted with Delete, and ⌘Z puts it back", async () => {
    store({ nodes: [node("img", "image"), node("clip", "animate", 400)], wires: [{ id: "w1", from: "img", to: "clip" }] });
    mount();
    await screen.findByTestId("canvas-board");
    const hit = await waitFor(() => {
      const el = document.querySelector('[data-wire-hit="w1"]');
      if (!el) throw new Error("no wire yet");
      return el;
    });
    fireEvent.click(hit);
    await waitFor(() => expect(document.querySelector('[data-wire="img->clip"]')!.getAttribute("class")).toContain("is-sel"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(document.querySelectorAll("[data-wire]")).toHaveLength(0);
    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(2);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    });
    expect(document.querySelectorAll("[data-wire]")).toHaveLength(1);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, shiftKey: true, bubbles: true }));
    });
    expect(document.querySelectorAll("[data-wire]")).toHaveLength(0);
  });

  it("a selected node's wires are lit; the rest are not", async () => {
    store({
      nodes: [node("p", "prompt", -400, { draft: "a fox" }), node("img", "image"), node("v", "voice", 400)],
      wires: [{ id: "w1", from: "p", to: "img" }],
    });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    await waitFor(() => expect(document.querySelector('[data-wire="p->img"]')!.getAttribute("class")).toContain("is-hl"));
  });
});

describe("the timeline lane under the dock", () => {
  it("a wired clip is on the lane; pressing its segment selects that card on the board and opens no form", async () => {
    store({
      nodes: [node("p", "prompt", -400, { draft: "a fox" }), node("clip", "video", 0), node("alone", "video", 900)],
      wires: [{ id: "w1", from: "p", to: "clip" }],
    });
    mount();
    await screen.findByTestId("canvas-board");
    const seg = await screen.findByTestId("lane-seg-clip");
    // A clip card with no wire is not on the lane.
    expect(screen.queryByTestId("lane-seg-alone")).toBeNull();
    fireEvent.click(seg);
    await waitFor(() => expect(document.querySelector('[data-node-id="clip"]')!.className).toContain("is-sel"));
    expect(screen.queryByTestId("canvas-inspector")).toBeNull();
    expect(panel.generateClicks).toBe(0);
  });

  it("the dock floats inside the board, and the board's keys stay off it: Backspace on a dock key deletes nothing", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    const key = screen.getByTestId("dock-add");
    expect(key.closest(".cv-stage")).not.toBeNull();
    fireEvent.keyDown(key, { key: "Backspace" });
    expect(document.querySelector('[data-node-id="img"]')).not.toBeNull();
  });
});

describe("quick add: \"+\" by a card's output", () => {
  it("lists only the next steps that take this output, and a step with nothing on sale is there but disabled", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i"] } });
    await screen.findByTestId("canvas-board");
    fireEvent.click(screen.getByTestId("plus-img"));
    const menu = await screen.findByTestId("quick-menu");
    // An Image puts out a picture: words-in tools (Image, Video, Voice) are not offered at all.
    for (const k of ["image", "video", "voice", "prompt"]) expect(within(menu).queryByTestId(`quick-${k}`)).toBeNull();
    // Image → Video takes a picture but nothing sells it here: listed with its reason, and refused.
    const clip = within(menu).getByTestId("quick-animate");
    expect(clip.getAttribute("aria-disabled")).toBe("true");
    expect(clip.textContent).toContain(c.node.notAvailable);
    expect(clip.textContent).not.toContain(c.palette.closedWhy);
    expect(clip.getAttribute("title")).toBe(c.palette.closedWhy);
    fireEvent.click(clip);
    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(1);
  });

  it("picking a step makes a new card wired from this one, carrying the Studio's own composer (no price of its own)", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i", "i2v"] } });
    await screen.findByTestId("canvas-board");
    fireEvent.click(screen.getByTestId("plus-img"));
    fireEvent.click(within(await screen.findByTestId("quick-menu")).getByTestId("quick-animate"));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes).toHaveLength(2));
    const saved = JSON.parse(window.localStorage.getItem(KEY)!);
    const added = saved.nodes.find((n: { id: string }) => n.id !== "img");
    expect(added.kind).toBe("animate");
    expect(saved.wires).toEqual([expect.objectContaining({ from: "img", to: added.id })]);
    // The card's composer is the Studio's composer (its quote, hold and create), locked to this card's tool.
    const composer = await screen.findByTestId(`inline-composer-${added.id}`);
    const props = panel.props[panel.props.length - 1];
    expect(props.layout).toBe("composer");
    expect(props.only).toEqual(["i2v"]);
    // The card itself prints no price: only the server's quote, inside the composer, ever does.
    const card = document.querySelector(`[data-node-id="${added.id}"]`)!;
    expect(card.textContent!.replace(composer.textContent ?? "", "")).not.toMatch(/\d+\s*(credits|cr)\b/i);
    expect(screen.queryByTestId("canvas-inspector")).toBeNull();
    // A press in it attaches the job it started to this card, read back like any other.
    fireEvent.click(within(composer).getByRole("button", { name: "press" }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes.find((n: { id: string }) => n.id === added.id).jobId).toBe(JOB_NEW));
  });

  it("\"More options\" opens the inspector for that card, in place of the small composer", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i", "i2v"] } });
    await screen.findByTestId("canvas-board");
    fireEvent.click(screen.getByTestId("plus-img"));
    fireEvent.click(within(await screen.findByTestId("quick-menu")).getByTestId("quick-animate"));
    const id = await waitFor(() => {
      const el = document.querySelector('[data-testid^="inline-more-"]');
      if (!el) throw new Error("no composer yet");
      return el as HTMLElement;
    });
    fireEvent.click(id);
    expect(await screen.findByTestId("canvas-inspector")).toBeTruthy();
    expect(document.querySelector('[data-testid^="inline-composer-"]')).toBeNull();
  });

  it("the menu is the keyboard's: arrows move, Escape closes it and focus goes back to the \"+\"", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i", "i2v"] } });
    await screen.findByTestId("canvas-board");
    const plus = screen.getByTestId("plus-img");
    plus.focus();
    fireEvent.click(plus);
    const menu = await screen.findByTestId("quick-menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(document.activeElement).toBe(within(menu).getByTestId("quick-animate"));
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).not.toBe(within(menu).getByTestId("quick-animate"));
    expect(items).toContain(document.activeElement);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByTestId("quick-menu")).toBeNull();
    expect(document.activeElement).toBe(plus);
  });
});

describe("review fixes", () => {
  it("the board's keys stay on the board: Backspace and arrows on an inspector button do nothing to the node", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("a");
    const close = await screen.findByRole("button", { name: c.inspector.close });
    close.focus();
    fireEvent.keyDown(close, { key: "ArrowRight" });
    fireEvent.keyDown(close, { key: "Backspace" });
    expect(document.querySelector('[data-node-id="a"]')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes[0].x).toBe(0);
    expect(screen.getByTestId("canvas-inspector")).toBeTruthy();
  });

  it("Delete and ⌘Z in the prompt's words box edit the words, not the canvas", async () => {
    store({ nodes: [node("p", "prompt", 0, { draft: "a fox" })], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("p");
    const words = await screen.findByTestId("prompt-words");
    words.focus();
    fireEvent.keyDown(words, { key: "Delete" });
    fireEvent.keyDown(words, { key: "z", ctrlKey: true });
    expect(document.querySelector('[data-node-id="p"]')).toBeTruthy();
  });

  it("one failed read does not end the watch: running, then a 502, then completed lands on the node and refreshes credits and the library", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      store({ nodes: [node("v", "image", 0, { jobId: JOB_SEQ })], wires: [] });
      mount();
      await waitFor(() => expect(document.querySelector('[data-node-id="v"]')!.getAttribute("data-status")).toBe("working"));
      const mediaReads = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([u]) => String(u).startsWith("/api/media")).length;
      const before = mediaReads();
      // The 502: the node keeps its last good reading (still working), not "unknown".
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      await waitFor(() => expect(seqReads).toBe(2));
      expect(document.querySelector('[data-node-id="v"]')!.getAttribute("data-status")).toBe("working");
      // Polling goes on (after a backoff) and the finished job lands.
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      await waitFor(() => expect(document.querySelector('[data-node-id="v"]')!.getAttribute("data-status")).toBe("done"));
      expect(refreshCredits).toHaveBeenCalled();
      await waitFor(() => expect(mediaReads()).toBeGreaterThan(before));
    } finally {
      vi.useRealTimers();
    }
  });

  it("the studio effects follow the job: a beam and shimmer only while it runs, a finish ring only for a finish seen here", async () => {
    // What would break: a beam left running round a finished card, a ring on every result the board merely opened on, or an
    // effect drawn from a timer instead of the job's status (SYSTEM.md §5: motion must be true).
    // Only the poll's clock is faked; the ring's own timeout runs on real time.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      store({ nodes: [node("v", "image", 0, { jobId: JOB_SEQ }), node("d", "image", 400, { jobId: JOB_DONE })], wires: [] });
      mount();
      const card = () => document.querySelector('[data-node-id="v"]')!;
      await waitFor(() => expect(card().getAttribute("data-status")).toBe("working"));
      expect(card().querySelector("[data-fx=beam]")).toBeTruthy();
      expect(card().querySelector("[data-fx=shimmer]")?.textContent).toBeTruthy();
      // The board opened on a finished job: it is done, with no beam and no celebration.
      await waitFor(() => expect(document.querySelector('[data-node-id="d"]')!.getAttribute("data-status")).toBe("done"));
      expect(document.querySelector('[data-node-id="d"]')!.classList.contains("is-just-done")).toBe(false);
      expect(document.querySelector('[data-node-id="d"] [data-fx]')).toBeNull();
      // The job finishes in front of the person: the beam and shimmer stop, the ring appears for a moment, then goes.
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });
      await waitFor(() => expect(card().getAttribute("data-status")).toBe("done"));
      expect(card().querySelector("[data-fx=beam]")).toBeNull();
      expect(card().querySelector("[data-fx=shimmer]")).toBeNull();
      expect(card().classList.contains("is-just-done")).toBe(true);
      await waitFor(() => expect(card().classList.contains("is-just-done")).toBe(false), { timeout: JUST_FINISHED_MS + 1500 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the empty studio's wash is decoration: hidden from a screen reader, with the question still the page's heading", async () => {
    mount();
    const first = await screen.findByTestId("canvas-first-run");
    const glow = first.querySelector("[data-fx=gradient]")!;
    expect(glow.getAttribute("aria-hidden")).toBe("true");
    expect(within(first).getByRole("heading", { level: 2 })).toBeTruthy();
  });

  it("two job reads ending in the same tick both land: a new job never stays \"loading\"", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    gates = new Map([
      [JOB_DONE, gate],
      [JOB_NEW, gate],
    ]);
    store({ nodes: [node("a", "image", 0, { jobId: JOB_DONE }), node("b", "image", 400)], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("b");
    fireEvent.click(await screen.findByRole("button", { name: "press" }));
    // Both reads are in flight (a's first read, b's new job); they resolve together.
    await act(async () => {
      release();
    });
    await waitFor(() => expect(document.querySelector('[data-node-id="a"]')!.getAttribute("data-status")).toBe("done"));
    await waitFor(() => expect(document.querySelector('[data-node-id="b"]')!.getAttribute("data-status")).toBe("working"));
  });

  it("a voice tile with no voice on sale is refused (the reason is its tooltip)", async () => {
    mount({ tools: { state: "known", sold: ["t2i"] } });
    const voice = await screen.findByTestId("tile-voice");
    expect(voice.getAttribute("aria-disabled")).toBe("true");
    expect(voice.getAttribute("title")).toBe(c.palette.closedWhy);
    fireEvent.click(voice);
    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(0);
  });

  it("Retry on a failed card refills the form from that job even when the inspector was closed", async () => {
    store({ nodes: [node("a", "image", 0, { jobId: JOB_FAIL })], wires: [] });
    mount();
    await waitFor(() => expect(document.querySelector('[data-node-id="a"]')!.getAttribute("data-status")).toBe("failed"));
    const before = panel.props.length;
    fireEvent.click(screen.getByTestId("retry-a"));
    await screen.findByTestId("canvas-inspector");
    // A second form mount: the retry's seed (the first is the inspector's own).
    await waitFor(() => expect(panel.props.length).toBeGreaterThan(before + 1));
  });
});

describe("made, and the dock's key", () => {
  it("\"Made\" shows the real result picture from the job's output", async () => {
    store({ nodes: [node("img", "image", 0, { jobId: JOB_DONE })], wires: [] });
    mount();
    await waitFor(() => expect(document.querySelector('[data-node-id="img"]')!.getAttribute("data-status")).toBe("done"));
    const card = document.querySelector('[data-node-id="img"]')!;
    await waitFor(() => expect(card.querySelector("img")?.getAttribute("src")).toBe("https://x.test/made.jpg"));
    expect(card.textContent).toContain(c.node.made);
  });

  it("a finished job whose picture cannot be shown says so (never an empty frame next to \"Made\"), and can load it again", async () => {
    store({ nodes: [node("img", "image", 0, { jobId: JOB_LOST })], wires: [] });
    mount();
    await waitFor(() => expect(document.querySelector('[data-node-id="img"]')!.getAttribute("data-status")).toBe("done"));
    const missing = await screen.findByTestId("result-missing-img");
    expect(missing.textContent).toBe(c.node.resultMissing);
    const card = document.querySelector('[data-node-id="img"]')!;
    expect(card.querySelector("img")).toBeNull();
    expect(card.textContent).not.toContain(c.node.made);
    const reads = () => (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([u]) => String(u).startsWith("/api/media")).length;
    const before = reads();
    fireEvent.click(screen.getByTestId("result-reload-img"));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("the dock's key reads by context (choose, get price, make for the server's quote) and never creates a job", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    const key = () => screen.getByTestId("dock-quote");
    expect(key().textContent).toBe(c.dock.choose);
    openNode("img");
    await screen.findByTestId("canvas-inspector");
    expect(key().textContent).toBe(c.dock.getPrice);
    // The composer reports the server's quote; only then does the key show a number.
    const props = panel.props[panel.props.length - 1];
    act(() => (props.onQuote as (q: unknown) => void)({ state: "ready", credits: 24 }));
    await waitFor(() => expect(key().textContent).toBe("Make · 24 credits"));
    fireEvent.click(key());
    // It focuses the form's Generate, and never presses it.
    await waitFor(() => expect((document.activeElement as HTMLElement | null)?.className).toContain("ns-price-button"));
    await new Promise((r) => setTimeout(r, 50));
    expect(panel.generateClicks).toBe(0);
    const posts = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([u, init]) => String(u).startsWith("/api/creative/jobs") && (init as RequestInit | undefined)?.method === "POST");
    expect(posts).toHaveLength(0);
  });
});

describe("keys and the palette", () => {
  it("a tool with nothing on sale is listed disabled with its reason, and cannot be added", async () => {
    mount({ tools: { state: "known", sold: ["t2i"] } });
    await screen.findByTestId("canvas-first-run");
    fireEvent.click(screen.getByTestId("recipe-blank"));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    });
    const pal = await screen.findByTestId("canvas-palette");
    const video = within(pal).getByTestId("add:video");
    expect(video.getAttribute("aria-disabled")).toBe("true");
    expect(video.textContent).toContain(c.node.notAvailable);
    expect(video.textContent).not.toContain(c.palette.closedWhy);
    expect(video.getAttribute("title")).toBe(c.palette.closedWhy);
    fireEvent.click(video);
    expect(document.querySelector('[data-kind="video"]')).toBeNull();
    fireEvent.click(within(pal).getByTestId("add:image"));
    expect(document.querySelector('[data-kind="image"]')).toBeTruthy();
  });

  it("Escape closes the palette and focus goes back to what opened it", async () => {
    store({ nodes: [node("a", "image")], wires: [] });
    mount();
    const add = await screen.findByTestId("dock-add");
    add.focus();
    fireEvent.click(add);
    const pal = await screen.findByTestId("canvas-palette");
    expect(document.activeElement?.tagName).toBe("INPUT");
    fireEvent.keyDown(pal, { key: "Escape" });
    expect(screen.queryByTestId("canvas-palette")).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it("⌘K opens the canvas palette (not the app's), N adds; adding a node is free", async () => {
    const appPalette = vi.fn();
    window.addEventListener("keydown", appPalette);
    mount();
    await screen.findByTestId("canvas-first-run");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
    });
    const pal = await screen.findByTestId("canvas-palette");
    expect(appPalette).not.toHaveBeenCalled();
    expect(within(pal).getByText(c.palette.hint)).toBeTruthy();
    fireEvent.click(within(pal).getByTestId("add:voice"));
    expect(document.querySelector('[data-kind="voice"]')).toBeTruthy();
    window.removeEventListener("keydown", appPalette);
  });
});

describe("the phone", () => {
  it("keeps the canvas tools clear of first-run tiles and restores them on the blank canvas", async () => {
    narrow = true;
    mount();
    const first = await screen.findByTestId("canvas-first-run");
    expect(screen.queryByRole("toolbar", { name: c.dock.label })).toBeNull();
    fireEvent.click(within(first).getByTestId("recipe-blank"));
    expect(screen.getByRole("toolbar", { name: c.dock.label })).toBeTruthy();
  });

  it("draws the graph as a vertical flow with inputs as chips, and no board", async () => {
    narrow = true;
    store({ nodes: [node("img", "image"), node("clip", "animate", 400)], wires: [{ id: "w1", from: "img", to: "clip" }] });
    mount();
    expect(await screen.findByTestId("flow-node-animate")).toBeTruthy();
    expect(screen.queryByTestId("canvas-board")).toBeNull();
    expect(screen.getByTestId("flow-node-animate").textContent).toContain("from Image");
    fireEvent.click(screen.getByTestId("flow-node-animate"));
    expect((await screen.findByTestId("canvas-inspector")).className).toContain("is-sheet");
  });
});

describe("one paid job per node (Lens H1)", () => {
  /** A card made with "+": its own composer, whose form is the last GeneratePanel mounted. */
  async function composerCard() {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i", "i2v"] } });
    await screen.findByTestId("canvas-board");
    fireEvent.click(screen.getByTestId("plus-img"));
    fireEvent.click(within(await screen.findByTestId("quick-menu")).getByTestId("quick-animate"));
    const box = await waitFor(() => {
      const el = document.querySelector('[data-testid^="inline-composer-"]');
      if (!el) throw new Error("no composer yet");
      return el as HTMLElement;
    });
    return { box, id: box.getAttribute("data-testid")!.replace("inline-composer-", ""), props: panel.props[panel.props.length - 1] };
  }

  it("while the card's composer is creating, \"More options\" and the card's title open no second form", async () => {
    const { id, props } = await composerCard();
    act(() => (props.onPressing as (on: boolean) => void)(true));
    const more = screen.getByTestId(`inline-more-${id}`) as HTMLButtonElement;
    expect(more.disabled).toBe(true);
    fireEvent.click(more);
    openNode(id);
    expect(screen.queryByTestId("canvas-inspector")).toBeNull();
    // Still exactly one form for the card: the one whose press is in flight.
    expect(screen.getAllByTestId("generate-panel")).toHaveLength(1);
    // The POST came back: its job lands on the card and the card is busy, so no form offers Generate again.
    act(() => {
      (props.onCreated as (j: { id: string }) => void)({ id: JOB_NEW });
      (props.onPressing as (on: boolean) => void)(false);
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes.find((n: { id: string }) => n.id === id).jobId).toBe(JOB_NEW));
    openNode(id);
    expect(await screen.findByTestId("inspector-busy")).toBeTruthy();
    expect(screen.queryByTestId("generate-panel")).toBeNull();
  });

  it("closing and reopening the inspector during its own create shows it busy, never a fresh Generate", async () => {
    store({ nodes: [node("img", "image", 0, { draft: "a fox" })], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    await screen.findByTestId("generate-panel");
    const pressing = panel.props[panel.props.length - 1];
    act(() => (pressing.onPressing as (on: boolean) => void)(true));
    fireEvent.click(screen.getByRole("button", { name: c.inspector.close }));
    expect(screen.queryByTestId("canvas-inspector")).toBeNull();
    const mounted = panel.props.length;
    openNode("img");
    expect(await screen.findByTestId("inspector-busy")).toBeTruthy();
    expect(screen.queryByTestId("generate-panel")).toBeNull();
    // No second form was ever mounted, so no second job could be created or attached.
    expect(panel.props.length).toBe(mounted);
    // The first press ends: its job is the node's, and the node stays busy while it is made.
    act(() => {
      (pressing.onCreated as (j: { id: string }) => void)({ id: JOB_NEW });
      (pressing.onPressing as (on: boolean) => void)(false);
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes[0].jobId).toBe(JOB_NEW));
    expect(screen.queryByTestId("generate-panel")).toBeNull();
  });

  it("a card's job landing closes only that card's composer, not the one now open on another card", async () => {
    const first = await composerCard();
    // A second card is added (and composing) while the first card's POST is still out.
    fireEvent.click(screen.getByTestId("plus-img"));
    fireEvent.click(within(await screen.findByTestId("quick-menu")).getByTestId("quick-animate"));
    const second = await waitFor(() => {
      const el = [...document.querySelectorAll('[data-testid^="inline-composer-"]')].find((e) => !e.getAttribute("data-testid")!.endsWith(first.id));
      if (!el) throw new Error("no second composer yet");
      return el.getAttribute("data-testid")!;
    });
    act(() => (first.props.onCreated as (j: { id: string }) => void)({ id: JOB_NEW }));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes.find((n: { id: string }) => n.id === first.id).jobId).toBe(JOB_NEW));
    expect(screen.getByTestId(second)).toBeTruthy();
  });

  it("a press that ends without a job frees the node: the form offers Generate again", async () => {
    store({ nodes: [node("img", "image", 0, { draft: "a fox" })], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    await screen.findByTestId("generate-panel");
    const pressing = panel.props[panel.props.length - 1];
    act(() => (pressing.onPressing as (on: boolean) => void)(true));
    fireEvent.click(screen.getByRole("button", { name: c.inspector.close }));
    act(() => (pressing.onPressing as (on: boolean) => void)(false));
    openNode("img");
    expect(await screen.findByTestId("generate-panel")).toBeTruthy();
  });
});

describe("Lens mediums", () => {
  it("a library that cannot be read shows the result as missing with \"Load again\", never \"Loading\" for ever", async () => {
    libraryFails = true;
    store({ nodes: [node("img", "image", 0, { jobId: JOB_DONE })], wires: [] });
    mount();
    expect(await screen.findByTestId("result-missing-img")).toBeTruthy();
    expect(document.querySelector('[data-node-id="img"]')!.textContent).not.toContain(c.node.resultLoading);
    expect(screen.getByTestId("result-reload-img")).toBeTruthy();
  });

  it("a result beyond the library's first page is read on its own and shown", async () => {
    store({ nodes: [node("img", "image", 0, { jobId: JOB_FAR })], wires: [] });
    mount();
    const card = await waitFor(() => document.querySelector('[data-node-id="img"]')!);
    await waitFor(() => expect(card.querySelector("img")?.getAttribute("src")).toBe("https://x.test/far.jpg"));
    expect(card.textContent).toContain(c.node.made);
  });

  it("the phone's flow never says \"Made\" over a result it cannot show", async () => {
    narrow = true;
    store({ nodes: [node("img", "image", 0, { jobId: JOB_LOST })], wires: [] });
    mount();
    expect(await screen.findByTestId("flow-result-missing-img")).toBeTruthy();
    expect(screen.getByTestId("flow-node-image").textContent).not.toContain(c.node.made);
    expect(screen.getByTestId("flow-result-reload-img")).toBeTruthy();
  });

  it("a \"+\" menu with nothing that can be added still takes focus, and Escape closes it", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i"] } });
    await screen.findByTestId("canvas-board");
    const plus = screen.getByTestId("plus-img");
    plus.focus();
    fireEvent.click(plus);
    const menu = await screen.findByTestId("quick-menu");
    expect(within(menu).getAllByRole("menuitem").every((i) => i.getAttribute("aria-disabled") === "true")).toBe(true);
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("quick-menu")).toBeNull();
    // And from outside it too: the board's own key handler closes an open menu.
    fireEvent.click(plus);
    await screen.findByTestId("quick-menu");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("quick-menu")).toBeNull();
  });

  it("short of credits, the dock offers the top-ups (a link) instead of a Make that would be refused", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    await screen.findByTestId("generate-panel");
    const props = panel.props[panel.props.length - 1];
    act(() => (props.onQuote as (q: unknown) => void)({ state: "short", credits: 400 }));
    const key = await waitFor(() => {
      const el = screen.getByTestId("dock-quote");
      if (el.getAttribute("data-state") !== "topup") throw new Error("not yet");
      return el;
    });
    expect(key.textContent).toBe(c.dock.topUp);
    expect(key.getAttribute("href")).toBe("/chronos/credits#topups");
    expect(panel.generateClicks).toBe(0);
  });

  it("when the price cannot form, \"Get price\" says why beside it", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount();
    await screen.findByTestId("canvas-board");
    openNode("img");
    await screen.findByTestId("generate-panel");
    const props = panel.props[panel.props.length - 1];
    act(() => (props.onQuote as (q: unknown) => void)({ state: "blocked", why: "This model needs a plan." }));
    expect((await screen.findByTestId("dock-why")).textContent).toBe("This model needs a plan.");
    expect(screen.getByTestId("dock-quote").getAttribute("data-state")).toBe("price");
  });

  it("\"Make\" names the credits in the reader's own plural (ru)", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    render(
      <I18nProvider locale="ru">
        <ShellProvider operator={false} tools={UNKNOWN_TOOLS}>
          <StudioCanvas data={{ orgId: ORG, models: [], unavailable: [], plans: null, dna: null, defaultStyleKitId: null, effects: [] }} userId="u1" channel="chronos" filmStudio={false} />
        </ShellProvider>
      </I18nProvider>,
    );
    await screen.findByTestId("canvas-board");
    openNode("img");
    await screen.findByTestId("generate-panel");
    const props = panel.props[panel.props.length - 1];
    act(() => (props.onQuote as (q: unknown) => void)({ state: "ready", credits: 2 }));
    await waitFor(() => expect(screen.getByTestId("dock-quote").textContent).toBe("Создать · 2 кредита"));
    act(() => (props.onQuote as (q: unknown) => void)({ state: "ready", credits: 5 }));
    await waitFor(() => expect(screen.getByTestId("dock-quote").textContent).toBe("Создать · 5 кредитов"));
  });

  it("the Video tile lays the clip out past the picture's open composer, not under it", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("tile-video"));
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes).toHaveLength(3));
    const nodes = JSON.parse(window.localStorage.getItem(KEY)!).nodes as { kind: string; x: number }[];
    const image = nodes.find((n) => n.kind === "image")!;
    const clip = nodes.find((n) => n.kind === "animate")!;
    expect(clip.x - image.x).toBeGreaterThanOrEqual(COMPOSER_W);
  });

  it("keys typed in a card's composer stay in it: Backspace, N and arrows leave the board alone", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    mount({ tools: { state: "known", sold: ["t2i", "i2v"] } });
    await screen.findByTestId("canvas-board");
    fireEvent.click(screen.getByTestId("plus-img"));
    fireEvent.click(within(await screen.findByTestId("quick-menu")).getByTestId("quick-animate"));
    const box = await waitFor(() => {
      const el = document.querySelector('[data-testid^="inline-composer-"]');
      if (!el) throw new Error("no composer yet");
      return el as HTMLElement;
    });
    await waitFor(() => expect(JSON.parse(window.localStorage.getItem(KEY)!).nodes).toHaveLength(2));
    const before = JSON.parse(window.localStorage.getItem(KEY)!);
    const inside = within(box).getByRole("button", { name: "generate" });
    inside.focus();
    for (const key of ["Backspace", "Delete", "n", "ArrowRight", "ArrowDown"]) fireEvent.keyDown(inside, { key });
    await new Promise((r) => setTimeout(r, 300));
    const after = JSON.parse(window.localStorage.getItem(KEY)!);
    expect(after.nodes).toEqual(before.nodes);
    expect(screen.queryByTestId("canvas-palette")).toBeNull();
  });
});

describe("hidden behind the Studio's Plan column: each guard pinned (Lens M2)", () => {
  const press = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    });
  const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? "{}") as { nodes?: { id: string; x: number }[] };
  const selectClip = async () => {
    store({ nodes: [node("p", "prompt", -400, { draft: "a fox" }), node("clip", "video", 0)], wires: [{ id: "w1", from: "p", to: "clip" }] });
    const r = mount();
    await screen.findByTestId("canvas-board");
    fireEvent.click(await screen.findByTestId("lane-seg-clip"));
    await waitFor(() => expect(document.querySelector('[data-node-id="clip"]')!.className).toContain("is-sel"));
    return r;
  };

  it("a selected card survives Backspace, Delete and the arrows while hidden; shown, Delete removes it", async () => {
    const { rerender } = await selectClip();
    rerender(canvasTree({ active: false }));
    for (const key of ["Backspace", "Delete", "ArrowRight", "ArrowDown"]) press({ key });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(document.querySelector('[data-node-id="clip"]')).not.toBeNull();
    expect(stored().nodes?.find((n) => n.id === "clip")?.x).toBe(0);
    rerender(canvasTree({ active: true }));
    press({ key: "Delete" });
    expect(document.querySelector('[data-node-id="clip"]')).toBeNull();
  });

  it("⌘K reaches the app's own listener, with its metaKey, untouched", async () => {
    const heard: KeyboardEvent[] = [];
    const app = (e: KeyboardEvent) => heard.push(e);
    window.addEventListener("keydown", app);
    mount({ active: false });
    await screen.findByTestId("canvas-first-run");
    press({ key: "k", metaKey: true });
    window.removeEventListener("keydown", app);
    expect(heard.some((e) => e.key === "k" && e.metaKey && !e.defaultPrevented)).toBe(true);
    expect(screen.queryByTestId("canvas-palette")).toBeNull();
  });

  it("a file dropped on the hidden board adds nothing (the add path outside the overlays)", async () => {
    store({ nodes: [node("img", "image")], wires: [] });
    const { rerender } = mount();
    const board = await screen.findByTestId("canvas-board");
    rerender(canvasTree({ active: false }));
    const asset = JSON.stringify({ id: PIC, kind: "image", name: "a.png" });
    const dataTransfer = { types: ["application/x-nightshift-asset"], getData: () => asset, dropEffect: "" };
    fireEvent.drop(board, { dataTransfer, clientX: 10, clientY: 10 });
    expect(document.querySelectorAll('[data-kind="asset"]')).toHaveLength(0);
    rerender(canvasTree({ active: true }));
    fireEvent.drop(board, { dataTransfer, clientX: 10, clientY: 10 });
    expect(document.querySelectorAll('[data-kind="asset"]')).toHaveLength(1);
  });

  it("hydrates the same loading board when the phone switches to Chat before the board arrives", () => {
    expect(renderToString(canvasTree({ active: false }))).toBe(renderToString(canvasTree({ active: true })));
  });

  it("the project bar stays in the header with Canvas / Timeline; only its search is gone while hidden (Lens M3)", async () => {
    const slot = document.createElement("div");
    slot.id = "studio-bar-slot";
    document.body.appendChild(slot);
    try {
      const { rerender } = mount({ filmStudio: true });
      await waitFor(() => expect(slot.querySelector("[data-testid=canvas-search]")).not.toBeNull());
      rerender(canvasTree({ filmStudio: true, active: false }));
      expect(slot.querySelector("[data-testid=view-timeline]")).not.toBeNull();
      expect(slot.querySelector("[data-testid=canvas-search]")).toBeNull();
    } finally {
      slot.remove();
    }
  });
});

describe("hidden behind the Studio's Plan column (active false)", () => {
  const press = (init: KeyboardEventInit) =>
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    });
  it("what it had open closes, ⌘K and N open nothing (the app keeps ⌘K), and nothing can be added; shown again, it works", async () => {
    const appPalette = vi.fn();
    window.addEventListener("keydown", appPalette);
    const { rerender } = mount();
    await screen.findByTestId("canvas-first-run");
    fireEvent.click(screen.getByTestId("recipe-blank"));
    press({ key: "n" });
    expect(await screen.findByTestId("canvas-palette")).toBeTruthy();
    rerender(canvasTree({ active: false }));
    expect(screen.queryByTestId("canvas-palette")).toBeNull();
    press({ key: "k", metaKey: true });
    press({ key: "n" });
    expect(screen.queryByTestId("canvas-palette")).toBeNull();
    expect(appPalette).toHaveBeenCalled();
    expect(document.querySelector("[data-kind]")).toBeNull();
    rerender(canvasTree({ active: true }));
    press({ key: "n" });
    const pal = await screen.findByTestId("canvas-palette");
    fireEvent.click(within(pal).getByTestId("add:voice"));
    expect(document.querySelector('[data-kind="voice"]')).toBeTruthy();
    window.removeEventListener("keydown", appPalette);
  });
});
