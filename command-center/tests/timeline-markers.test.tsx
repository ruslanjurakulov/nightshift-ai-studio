// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markerTimecode, TimelineMarkers, useTimelineMarkers, type TimelineMarkerScope } from "@/components/timeline/TimelineMarkers";
import type { Locale } from "@/lib/i18n/core";

const film: TimelineMarkerScope = { kind: "film", userId: "user-a", orgId: "org-a", projectId: "film-a" };

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("timeline marker storage", () => {
  it("marks the frame currently displayed and does not duplicate a frame", () => {
    const { result } = renderHook(() => useTimelineMarkers(film, 30, 5));
    act(() => {
      expect(result.current.add(1.029)).toBe(true);
      expect(result.current.add(1.03)).toBe(false);
    });
    expect(result.current.markers).toEqual([{ frame: 30, seconds: 1, inRange: true }]);
    expect(result.current.feedback).toEqual({ type: "duplicate", frame: 30 });
    expect(markerTimecode(30, 30)).toBe("00:00:01:00");
    expect(markerTimecode(60 * 3600 + 24, 60)).toBe("01:00:00:24");
  });

  it("persists and isolates all workspace, member, project, and surface identities", () => {
    type MarkerProps = { scope: TimelineMarkerScope | null };
    const mount = (scope: TimelineMarkerScope) => renderHook<ReturnType<typeof useTimelineMarkers>, MarkerProps>(
      ({ scope }) => useTimelineMarkers(scope, 25, 120),
      { initialProps: { scope } });
    const first = mount(film);
    act(() => { first.result.current.add(60.44); });
    first.unmount();

    const { result, rerender } = mount(film);
    expect(result.current.markers).toEqual([{ frame: 1511, seconds: 60.44, inRange: true }]);
    for (const scope of [{ ...film, orgId: "org-b" }, { ...film, userId: "user-b" }, { ...film, projectId: "film-b" },
      { ...film, kind: "editor" as const }]) {
      rerender({ scope });
      expect(result.current.markers).toEqual([]);
    }
    rerender({ scope: null });
    expect(result.current.available).toBe(false);
    expect(result.current.add(1)).toBe(false);
    rerender({ scope: film });
    expect(result.current.markers).toHaveLength(1);
  });

  it("keeps markers outside shortened cuts and handles collisions after an FPS change", () => {
    const { result, rerender } = renderHook(({ fps, duration }) => useTimelineMarkers(film, fps, duration),
      { initialProps: { fps: 60, duration: 5 } });
    act(() => {
      result.current.add(2);
      result.current.add(121 / 60);
    });
    expect(result.current.markers.map((m) => m.frame)).toEqual([120, 121]);
    rerender({ fps: 25, duration: 5 });
    expect(result.current.markers).toEqual([{ frame: 50, seconds: 2, inRange: true }]);
    rerender({ fps: 60, duration: 1.5 });
    expect(result.current.markers.every((m) => !m.inRange)).toBe(true);
    rerender({ fps: 60, duration: 5 });
    expect(result.current.markers.map((m) => m.frame)).toEqual([120, 121]);
    rerender({ fps: 29.97, duration: 5 });
    expect(result.current.canAdd).toBe(false);
    expect(result.current.markers).toEqual([]);
  });

  it("refreshes this project's points before writing and sees a cross-tab change", () => {
    const { result } = renderHook(() => useTimelineMarkers(film, 25, 5));
    act(() => { result.current.add(1); });
    const key = localStorage.key(0)!;
    localStorage.setItem(key, "[1000000,2000000]");
    act(() => { result.current.add(3); });
    expect(result.current.markers.map((m) => m.seconds)).toEqual([1, 2, 3]);
    localStorage.setItem(key, "[3000000]");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage })); });
    expect(result.current.markers.map((m) => m.seconds)).toEqual([3]);
  });

  it("keeps state usable after storage writes fail and discards corrupt stored data", () => {
    const { result, unmount } = renderHook(() => useTimelineMarkers(film, 25, 5));
    act(() => { result.current.add(1); });
    const key = localStorage.key(0)!;
    const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("Storage full"); });
    act(() => {
      result.current.add(2);
      result.current.add(3);
      result.current.remove(25);
    });
    expect(result.current.persistent).toBe(false);
    expect(result.current.markers.map((m) => m.seconds)).toEqual([2, 3]);
    unmount();
    writes.mockRestore();
    localStorage.setItem(key, "[\"invalid\",-1,3000000,3000000,null]");
    const reloaded = renderHook(() => useTimelineMarkers(film, 25, 5));
    expect(reloaded.result.current.markers.map((m) => m.seconds)).toEqual([3]);
  });
});

function Panel({ locale = "en", duration = 5, onSeek }: { locale?: Locale; duration?: number; onSeek: (s: number) => void }) {
  const model = useTimelineMarkers(film, 30, duration);
  return <TimelineMarkers model={model} locale={locale} position={1.029} onSeek={onSeek} />;
}

describe("timeline marker controls", () => {
  it("adds, jumps and removes from a portalled, named and focusable panel", () => {
    const onSeek = vi.fn();
    const { container } = render(<Panel onSeek={onSeek} />);
    const opener = screen.getByRole("button", { name: "Markers" });
    fireEvent.click(opener);
    const popup = screen.getByRole("dialog", { name: "Markers" });
    expect(container.contains(popup)).toBe(false);
    expect(within(popup).getByText("Your markers are saved in this browser.")).toBeTruthy();
    const add = within(popup).getByRole("button", { name: "Add marker" });
    expect(add.getAttribute("aria-keyshortcuts")).toBe("M");
    fireEvent.click(add);
    expect(screen.getByRole("status").textContent).toBe("Marker added at 00:00:01:00.");
    fireEvent.click(screen.getByRole("button", { name: "Jump to marker at 00:00:01:00" }));
    expect(onSeek).toHaveBeenCalledWith(1);
    expect(screen.queryByRole("dialog", { name: "Markers" })).toBeNull();

    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Remove marker at 00:00:01:00" }));
    expect(screen.getByText("No markers yet.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add marker" }));
  });

  it.each([["uz", "Markerlar", "Marker qoʻshish"], ["ru", "Метки", "Добавить метку"]] as const)(
    "keeps the controls labeled in %s", (locale, title, add) => {
      render(<Panel locale={locale} onSeek={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: title }));
      expect(within(screen.getByRole("dialog", { name: title })).getByRole("button", { name: add })).toBeTruthy();
    },
  );

  it("refuses an out-of-range jump, keeps removal available, and restores focus on Escape", async () => {
    const onSeek = vi.fn();
    const { rerender } = render(<Panel onSeek={onSeek} />);
    const opener = screen.getByRole("button", { name: "Markers" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("button", { name: "Add marker" }));
    rerender(<Panel duration={0.5} onSeek={onSeek} />);
    const jump = screen.getByRole<HTMLButtonElement>("button", { name: "Jump to marker at 00:00:01:00, Outside the current cut" });
    expect(jump.disabled).toBe(true);
    fireEvent.click(jump);
    expect(onSeek).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove marker at 00:00:01:00" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Markers" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
