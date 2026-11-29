// @vitest-environment jsdom
/**
 * The editor's keyboard shortcuts, timeline zoom, snap switch and the
 * shortcuts help, in a browser-like DOM. The maths is tested in
 * editor-timeline-view.test.ts and editor-shortcuts.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/chronos/editor/p",
}));

import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";
import { fmt } from "@/lib/i18n";
import { TimelineEditor } from "@/components/editor/TimelineEditor";
import { TimelineOverview } from "@/components/editor/TimelineOverview";
import { newDocForAsset, type EditorAsset } from "@/lib/editor";

/** The zoom readout lives in the timeline-view toolbar; the clip colour panel also shows "N%" readouts. */
const zoomText = (re: RegExp) => within(screen.getByRole("group", { name: en.editor.view.toolbar })).getByText(re);


const te = en.editor;
const tv = te.view;
const A = "11111111-1111-4111-8111-111111111111";
const ASSET: EditorAsset = {
  id: A, kind: "video", name: "beach.mp4", durationS: 10, width: 1920, height: 1080,
  viewUrl: "/api/media/file/a/proxy?sig=1", thumbUrl: null,
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}", { status: 502 }))));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(locale: "en" | "ru" | "uz" = "en") {
  return render(
    <I18nProvider locale={locale}>
      <TimelineEditor
        projectId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        title="Trip"
        rev={1}
        doc={newDocForAsset(ASSET)!}
        exports={[]}
        assets={{ [A]: ASSET }}
        videos={[ASSET]}
      />
    </I18nProvider>,
  );
}
const clipButtons = () => within(screen.getByRole("list", { name: te.clipsTrack })).getAllByRole("button");
const playhead = () => screen.getByRole("slider", { name: te.playhead }) as HTMLInputElement;
const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  fireEvent.keyDown(target, { key: k, ...init });

describe("keyboard shortcuts", () => {
  it("Space plays and pauses", () => {
    mount();
    expect(screen.getByRole("button", { name: te.play })).toBeTruthy();
    key(" ");
    expect(screen.getByRole("button", { name: te.pause })).toBeTruthy();
    key(" ");
    expect(screen.getByRole("button", { name: te.play })).toBeTruthy();
  });

  it("S splits the clip at the playhead, and Ctrl+Z undoes it", () => {
    mount();
    fireEvent.change(playhead(), { target: { value: "4" } });
    key("s");
    expect(clipButtons()).toHaveLength(2);
    key("z", { ctrlKey: true });
    expect(clipButtons()).toHaveLength(1);
    // outside the clip nothing happens
    fireEvent.change(playhead(), { target: { value: "0" } });
    key("s");
    expect(clipButtons()).toHaveLength(1);
  });

  it("Delete removes the selected clip (never the last one) and Backspace does the same", () => {
    mount();
    fireEvent.change(playhead(), { target: { value: "4" } });
    key("s");
    expect(clipButtons()).toHaveLength(2);
    fireEvent.click(clipButtons()[1]);
    key("Delete");
    expect(clipButtons()).toHaveLength(1);
    key("Backspace");
    expect(clipButtons()).toHaveLength(1);
  });

  it("the arrows step the playhead a frame, Shift a second", () => {
    mount();
    fireEvent.change(playhead(), { target: { value: "4" } });
    key("ArrowRight");
    expect(Number(playhead().value)).toBeCloseTo(4 + 1 / 30, 2);
    key("ArrowLeft", { shiftKey: true });
    expect(Number(playhead().value)).toBeCloseTo(3 + 1 / 30, 2);
    key("ArrowLeft", { shiftKey: true });
    key("ArrowLeft", { shiftKey: true });
    key("ArrowLeft", { shiftKey: true });
    key("ArrowLeft", { shiftKey: true });
    expect(Number(playhead().value)).toBe(0);
  });

  it("does nothing while the cursor is in a text field", () => {
    mount();
    const title = screen.getByLabelText(te.projectTitle) as HTMLInputElement;
    title.focus();
    key(" ", {}, title);
    key("s", {}, title);
    key("Delete", {}, title);
    key("ArrowRight", {}, title);
    expect(screen.getByRole("button", { name: te.play })).toBeTruthy();
    expect(Number(playhead().value)).toBe(0);
  });

  it("leaves Space to a focused button and the arrows to a focused slider", () => {
    mount();
    const play = screen.getByRole("button", { name: te.play });
    key(" ", {}, play);
    expect(screen.getByRole("button", { name: te.play })).toBeTruthy();
    fireEvent.change(playhead(), { target: { value: "4" } });
    key("ArrowRight", {}, playhead());
    expect(Number(playhead().value)).toBe(4);
  });
});

describe("zoom and snap", () => {
  it("the buttons zoom in and out and fit; at the ends they read as unavailable but keep focus", () => {
    mount();
    const level = () => zoomText(/%$/).textContent;
    const out = screen.getByRole("button", { name: tv.zoomOut });
    const inn = screen.getByRole("button", { name: tv.zoomIn });
    const fit = screen.getByRole("button", { name: tv.fitLabel });
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 100 }));
    expect(out.getAttribute("aria-disabled")).toBe("true");
    expect(fit.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(inn);
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 150 }));
    expect(out.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(inn);
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 225 }));
    const strip = screen.getByRole("group", { name: te.timeline }).firstElementChild as HTMLElement;
    expect(strip.style.minWidth).toContain("225%");
    fireEvent.click(fit);
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 100 }));
  });

  it("+ - and 0 zoom from the keyboard; Ctrl+wheel over the timeline zooms too", () => {
    mount();
    const level = () => zoomText(/%$/).textContent;
    key("+");
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 150 }));
    key("-");
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 100 }));
    key("+");
    key("0");
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 100 }));
    const scroller = screen.getByRole("group", { name: te.timeline });
    // a plain wheel scrolls as before
    fireEvent.wheel(scroller, { deltaY: -120 });
    expect(level()).toBe(fmt(tv.zoomLevel, { pct: 100 }));
    const ev = new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      scroller.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(true);
    expect(Number((level() ?? "").replace(/\D/g, ""))).toBeGreaterThan(100);
  });

  it("measures the clip lane on initial mount without waiting for resize or counting a label past the last frame", () => {
    const scroller = document.createElement("div");
    const lane = scroller.appendChild(document.createElement("div"));
    Object.defineProperty(scroller, "clientWidth", { value: 250, configurable: true });
    Object.defineProperty(scroller, "scrollWidth", { value: 1020 });
    Object.defineProperty(lane, "clientWidth", { value: 1000 });
    const ui = <I18nProvider locale="en">
      <TimelineOverview scroller={scroller} clips={[]} playhead={0} total={10} onFollowPlayback={() => {}} />
    </I18nProvider>;
    const first = render(ui);
    expect(screen.getByRole("slider", { name: te.core.overview.pan }).getAttribute("max")).toBe("750");
    first.unmount();
    Object.defineProperty(scroller, "clientWidth", { value: 1000 });
    render(ui);
    expect(screen.queryByRole("slider", { name: te.core.overview.pan })).toBeNull();
  });

  it("pans the full-cut overview at Fit without seeking, and returns to a paused frame at the same zoom", () => {
    mount();
    const scroller = screen.getByRole("group", { name: te.timeline });
    const copy = te.core.overview;
    expect(screen.queryByRole("slider", { name: copy.pan })).toBeNull();
    // A cut with multiple tracks can overflow even before the user zooms.
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 250 });
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 1000 });
    fireEvent.scroll(scroller);
    const overview = screen.getByRole("slider", { name: copy.pan });
    fireEvent.change(playhead(), { target: { value: "4" } });
    const selection = screen.getByRole("button", { name: /beach.mp4/, pressed: true });
    overview.focus();
    key("End", {}, overview);
    expect(scroller.scrollLeft).toBe(750);
    expect(Number(playhead().value)).toBe(4);
    expect(overview.getAttribute("aria-valuetext")).toBe(fmt(copy.range, { from: "0:07.5", to: "0:10.0" }));
    key("PageUp", {}, overview);
    expect(scroller.scrollLeft).toBe(500);
    key("ArrowLeft", {}, overview);
    expect(scroller.scrollLeft).toBe(475);
    key("Home", {}, overview);
    expect(scroller.scrollLeft).toBe(0);
    fireEvent.change(overview, { target: { value: "700" } });
    expect(scroller.scrollLeft).toBe(700);
    fireEvent.click(screen.getByRole("button", { name: copy.locate }));
    expect(scroller.scrollLeft).toBe(275);
    expect(Number(playhead().value)).toBe(4);
    expect(selection.getAttribute("aria-pressed")).toBe("true");
    expect(zoomText(/%$/).textContent).toBe(fmt(tv.zoomLevel, { pct: 100 }));
    Object.defineProperty(scroller, "clientWidth", { value: 1000 });
    fireEvent.scroll(scroller);
    expect(screen.queryByRole("slider", { name: copy.pan })).toBeNull();
  });

  it("the snap switch is a toggle button that starts on", () => {
    mount();
    const snap = screen.getByRole("button", { name: tv.snap });
    expect(snap.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(snap);
    expect(snap.getAttribute("aria-pressed")).toBe("false");
    expect(snap.getAttribute("aria-describedby")).toBeTruthy();
  });
});

describe("the shortcuts help", () => {
  it("opens a dialog with the keys, Escape closes it and focus goes back to the button", () => {
    mount();
    const opener = screen.getByRole("button", { name: tv.shortcuts });
    opener.focus();
    fireEvent.click(opener);
    const dlg = screen.getByRole("dialog", { name: tv.shortcutsTitle });
    expect(within(dlg).getByText(tv.scPlay)).toBeTruthy();
    expect(within(dlg).getByText(tv.scSplit)).toBeTruthy();
    expect(document.activeElement).toBe(within(dlg).getByRole("button", { name: tv.close }));
    // keys pressed inside the dialog do not drive the editor
    key(" ", {}, within(dlg).getByRole("button", { name: tv.close }));
    expect(screen.getByRole("button", { name: te.play })).toBeTruthy();
    fireEvent.keyDown(dlg, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("the close button closes it too", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: tv.shortcuts }));
    fireEvent.click(screen.getByRole("button", { name: tv.close }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("translations", () => {
  it("ru and uz have every key of the view group, and the zoom label keeps its placeholder", () => {
    const keys = Object.keys(tv).sort();
    expect(Object.keys(ru.editor.view).sort()).toEqual(keys);
    expect(Object.keys(uz.editor.view).sort()).toEqual(keys);
    for (const d of [en, ru, uz]) expect(d.editor.view.zoomLevel).toContain("{pct}");
  });

  it("the toolbar reads in Russian", () => {
    mount("ru");
    expect(screen.getByRole("button", { name: ru.editor.view.shortcuts })).toBeTruthy();
    expect(screen.getByRole("button", { name: ru.editor.view.snap })).toBeTruthy();
  });
});
