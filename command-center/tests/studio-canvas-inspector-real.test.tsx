// @vitest-environment jsdom
/**
 * The canvas inspector with the REAL composer (components/studio/GeneratePanel), not a stub.
 *
 * What would break without these: a second press on the same quote starting (and paying for) a second job, whose id then
 * replaces the first on the node so the first job drops off the canvas; and a working node offering Generate at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/studio",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, scroll: _s, ...rest }: { href: string; children: ReactNode; scroll?: boolean }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));
vi.mock("@/lib/credits-live", async (orig) => ({ ...(await orig<typeof import("@/lib/credits-live")>()), refreshCredits: vi.fn() }));

import { I18nProvider } from "@/lib/i18n/context";
import { ShellProvider } from "@/components/shell/ShellContext";
import { Inspector } from "@/components/studio-canvas/Inspector";
import { UNKNOWN_TOOLS } from "@/lib/tool-availability";
import { newNode, type CanvasState } from "@/lib/studio/canvas";
import type { StudioModel } from "@/lib/creative/studio";
import type { NodeStatus } from "@/components/studio-canvas/nodeState";
import { dictionaries } from "@/lib/i18n";
import { resetCreditsLive, seedCredits } from "@/lib/credits-live";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const MODELS = [{ id: "pic", displayName: "Picture", capabilities: ["t2i"], beta: false }] as unknown as StudioModel[];
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
let fetchMock: ReturnType<typeof vi.fn>;
const creates = () => fetchMock.mock.calls.filter(([u, init]) => u === "/api/creative/jobs" && (init as RequestInit | undefined)?.method === "POST");

beforeEach(() => {
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/creative/quote") return json({ quote: { credits: 4 } });
    if (url.startsWith("/api/creative/jobs") && init?.method === "POST") return json({ job: { id: "j1" } });
    if (url.startsWith("/api/style-kits")) return json({ error: "not_available" }, 503);
    if (url.startsWith("/api/media")) return json({ available: true, assets: [], uploads: [] });
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  resetCreditsLive();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

function mount(status: NodeStatus, onCreated = vi.fn(), onPressing?: (on: boolean, token: string) => void, userId?: string, models = MODELS) {
  const n = newNode("image", 0, 0, "img", { draft: "a fox on a snowy ridge" });
  const state: CanvasState = { nodes: [n], wires: [], view: { x: 0, y: 0, k: 1 } };
  return render(
    <I18nProvider locale="en">
      <ShellProvider operator={false} tools={UNKNOWN_TOOLS} userId={userId}>
        <Inspector
          node={n}
          state={state}
          jobs={new Map()}
          status={status}
          closed={false}
          data={{ orgId: ORG, models, unavailable: [], plans: null, dna: null, defaultStyleKitId: null, effects: [] }}
          previews={new Map()}
          nodeName={() => "Image"}
          sheet={false}
          onClose={vi.fn()}
          onDraft={vi.fn()}
          onCreated={onCreated}
          onPressing={onPressing}
          onWire={vi.fn()}
          onDisconnect={vi.fn()}
          onEffect={vi.fn()}
        />
      </ShellProvider>
    </I18nProvider>,
  );
}

describe("the canvas inspector with the real composer", () => {
  it("repeats the same paid request after a lost response and an unreadable success", async () => {
    let post = 0;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/creative/quote") return json({ quote: { credits: 4 } });
      if (url === "/api/creative/jobs" && init?.method === "POST") {
        post++;
        if (post === 1) return Promise.reject(new TypeError("response lost after commit"));
        if (post === 2) return Promise.resolve(new Response("unreadable answer", { status: 201 }));
        if (post === 3) return json({ error: "unauthorized" }, 401);
        return json({ job: { id: "j1" }, replay: true });
      }
      if (url.startsWith("/api/media")) return json({ available: true, assets: [], uploads: [] });
      return json({}, 404);
    });
    const onCreated = vi.fn();
    const view = mount("idle", onCreated);
    const generate = () => screen.getByRole("button", { name: /^Generate/ });
    await waitFor(() => expect(generate()).toHaveProperty("disabled", false));
    fireEvent.click(generate());
    await screen.findByText(dictionaries.en.creative.startUnconfirmed);
    act(() => seedCredits(ORG, { balance: 4, reserved: 4, available: 0 }));
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(generate());
    await waitFor(() => expect(creates()).toHaveLength(2));
    await screen.findByText(dictionaries.en.creative.startUnconfirmed);
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(generate());
    await screen.findByText(/Sign in to generate/);
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(generate());
    await waitFor(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith("j1"));
    const bodies = creates().map(([, init]) => (init as RequestInit).body);
    expect(bodies).toEqual([bodies[0], bodies[0], bodies[0], bodies[0]]);
    act(() => resetCreditsLive());
    expect(generate()).toHaveProperty("disabled", true);
    fireEvent.change(view.container.querySelector("textarea")!, { target: { value: "a deer in the snow" } });
    await waitFor(() => expect(generate()).toHaveProperty("disabled", false));
    fireEvent.click(generate());
    await waitFor(() => expect(creates()).toHaveLength(5));
    const next = JSON.parse(String((creates()[4][1] as RequestInit).body));
    expect(next.idempotency_key).not.toBe(JSON.parse(String(bodies[0])).idempotency_key);
  });

  it("recovers the original price and key after remount before the first response, for the same account only", async () => {
    let price = 4;
    let first = true;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/creative/quote") return json({ quote: { credits: price } });
      if (url === "/api/creative/jobs" && init?.method === "POST") {
        if (first) {
          first = false;
          return new Promise<Response>(() => {});
        }
        return json({ job: { id: "j1" }, replay: true });
      }
      if (url.startsWith("/api/media")) return json({ available: true, assets: [], uploads: [] });
      return json({}, 404);
    });
    const button = () => screen.getByRole("button", { name: /^Generate/ });
    const firstView = mount("idle", vi.fn(), undefined, USER);
    await waitFor(() => expect(button()).toHaveProperty("disabled", false));
    fireEvent.click(button());
    expect(creates()).toHaveLength(1);
    const receiptKey = Object.keys(sessionStorage).find((key) => key.includes(":creative:"))!;
    expect(receiptKey).toBeTruthy();
    expect(sessionStorage.getItem(receiptKey)).not.toContain("a fox on a snowy ridge");
    firstView.unmount();

    price = 9;
    const otherView = mount("idle", vi.fn(), undefined, "other-account");
    await screen.findByRole("button", { name: /9 credits/ });
    expect(screen.queryByText(dictionaries.en.creative.startUnconfirmed)).toBeNull();
    otherView.unmount();

    const retired = mount("idle", vi.fn(), undefined, USER, [{ ...MODELS[0], id: "replacement", displayName: "Replacement" }]);
    await screen.findByText(dictionaries.en.creative.startUnconfirmedUnavailable);
    expect(await screen.findByRole("button", { name: /9 credits/ })).toHaveProperty("disabled", true);
    expect(creates()).toHaveLength(1);
    retired.unmount();

    const onCreated = vi.fn();
    mount("idle", onCreated, undefined, USER);
    await screen.findByText(dictionaries.en.creative.startUnconfirmed);
    fireEvent.click(screen.getByRole("button", { name: /4 credits/ }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith("j1"));
    expect(creates()[1][1]).toMatchObject({ body: (creates()[0][1] as RequestInit).body });
    expect(sessionStorage.getItem(receiptKey)).toBeNull();
  });

  it("one quote makes one job: presses after the first wait for a fresh quote", async () => {
    const onCreated = vi.fn();
    mount("idle", onCreated);
    const key = await waitFor(() => {
      const b = screen.getByRole("button", { name: /^Generate/ }) as HTMLButtonElement;
      if (b.disabled) throw new Error("not quoted yet");
      return b;
    });
    fireEvent.click(key);
    fireEvent.click(key);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("j1"));
    fireEvent.click(key);
    await new Promise((r) => setTimeout(r, 50));
    expect(creates()).toHaveLength(1);
    expect((screen.getByRole("button", { name: /^Generate/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a working node offers no Generate at all, and says why", () => {
    mount("working");
    expect(screen.queryByRole("button", { name: /^Generate/ })).toBeNull();
    expect(screen.getByTestId("inspector-busy").textContent).toBe(dictionaries.en.studioCanvas.inspector.busy);
  });

  it("the press is reported until its POST ends, even when the inspector closed meanwhile (the page's one-job guard)", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/creative/quote") return json({ quote: { credits: 4 } });
      if (url.startsWith("/api/creative/jobs") && init?.method === "POST") {
        await held;
        return json({ job: { id: "j1" } });
      }
      if (url.startsWith("/api/media")) return json({ available: true, assets: [], uploads: [] });
      return json({}, 404);
    });
    const onCreated = vi.fn();
    const events: boolean[] = [];
    const view = mount("idle", onCreated, (on) => events.push(on));
    const key = await waitFor(() => {
      const b = screen.getByRole("button", { name: /^Generate/ }) as HTMLButtonElement;
      if (b.disabled) throw new Error("not quoted yet");
      return b;
    });
    fireEvent.click(key);
    await waitFor(() => expect(events).toEqual([true]));
    // The inspector closes mid-POST: that must not report the press as over (a reopened form would offer Generate again).
    view.unmount();
    expect(events).toEqual([true]);
    release();
    await waitFor(() => expect(events).toEqual([true, false]));
    // The job still reaches the page, before the press is reported over.
    expect(onCreated).toHaveBeenCalledWith("j1");
    expect(creates()).toHaveLength(1);
  });
});
