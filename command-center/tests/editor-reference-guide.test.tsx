// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReferenceGuideLane, ReferenceGuideSteps } from "@/components/editor/ReferenceGuideLane";
import { useReferenceGuide } from "@/components/editor/useReferenceGuide";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it("restores only project timing, rescales to the current fps and hides out-of-range points", () => {
  const plan = { mode: "picture" as const, anchor: 2, points: [0.51, 0.51, 2] };
  const usePlan = ({ key, fps, duration }: { key: string; fps: number; duration: number }) => useReferenceGuide(key, fps, duration);
  const hook = renderHook(usePlan, { initialProps: { key: "project-a", fps: 25, duration: 5 } });
  act(() => hook.result.current.replace(plan));
  expect(hook.result.current.frames).toEqual([63, 100]);
  expect(JSON.parse(localStorage.getItem("project-a")!)).toEqual(plan);
  hook.rerender({ key: "project-b", fps: 25, duration: 5 });
  expect(hook.result.current.frames).toEqual([]);
  hook.unmount();
  const restored = renderHook(usePlan, { initialProps: { key: "project-a", fps: 30, duration: 4 } });
  expect(restored.result.current.frames).toEqual([75]);
  act(() => restored.result.current.replace(null));
  expect(localStorage.getItem("project-a")).toBeNull();
});

it("rejects malformed timing on restore and keeps a failed storage write usable in memory", () => {
  localStorage.setItem("project", '{"mode":"audio","anchor":0,"points":[null,3]}');
  const hook = renderHook(() => useReferenceGuide("project", 24, 4));
  expect(hook.result.current.plan).toBeNull();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  act(() => hook.result.current.replace({ mode: "audio", anchor: 0, points: [1] }));
  expect(hook.result.current.frames).toEqual([24]);
  expect(hook.result.current.temporary).toBe(true);
});

it("maps a click on the zoomed strip to its nearest point and reaches adjacent frames with the keyboard", () => {
  const review = vi.fn();
  render(<I18nProvider locale="en"><ReferenceGuideLane fps={25} duration={8} frames={[25, 26, 75]}
    mode="picture" playhead={1.04} onReview={review} /></I18nProvider>);
  const slider = screen.getByRole("slider", { name: /Reference guide/ });
  vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(-100, 0, 800, 44));
  fireEvent.click(slider, { clientX: 195 });
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  fireEvent.keyDown(slider, { key: "End" });
  expect(review.mock.calls).toEqual([[75], [25], [75]]);
  expect(slider.getAttribute("aria-valuenow")).toBe("2");
});

it("offers a touch target for neighbouring points that share the same display pixel", () => {
  const review = vi.fn();
  const steps = (at: number) => <I18nProvider locale="en"><ReferenceGuideSteps frames={[25, 26, 7000]}
    fps={25} playhead={at} onReview={review} /></I18nProvider>;
  const ui = render(steps(1));
  expect(screen.getByRole("button", { name: "Previous point" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next point" }));
  expect(review).toHaveBeenLastCalledWith(26);
  ui.rerender(steps(280));
  expect(screen.getByRole("button", { name: "Next point" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Previous point" }));
  expect(review).toHaveBeenLastCalledWith(26);
});

it("suspends previous suggestions during analysis and restores them if the replacement fails", () => {
  const hook = renderHook(() => useReferenceGuide("project", 25, 5));
  act(() => hook.result.current.replace({ mode: "picture", anchor: 0, points: [1, 2] }));
  act(() => hook.result.current.setScanning(true));
  expect(hook.result.current.frames).toEqual([]);
  expect(localStorage.getItem("project")).toBeTruthy();
  act(() => hook.result.current.setScanning(false));
  expect(hook.result.current.frames).toEqual([25, 50]);
});
