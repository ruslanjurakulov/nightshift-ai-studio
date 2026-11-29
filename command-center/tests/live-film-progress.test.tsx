// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveFilmProgress } from "@/components/studio-live/LiveFilmProgress";
import { I18nProvider } from "@/lib/i18n/context";
import { coerceFilmLive } from "@/lib/studio/liveGraph";
import { filmJson, sceneJson, S1 } from "./films-fixtures";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
afterEach(cleanup);
const at = "2026-11-28T18:45:39Z";
const take = (id: string, extra: Record<string, unknown> = {}) => ({
  id, kind: "clip", shot_index: 1, status: "running", version: 2, attempt: 1, ...extra,
});
const segment = { id: "current", status: "running", assembly_status: "planned", created_at: at };
const report = (id: string, progress: unknown) => ({ id, status: "running", progress, progress_at: at });
function reading(takes: ReturnType<typeof take>[], reports: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return coerceFilmLive({
    film: filmJson({ status: "running" }, [sceneJson(S1, 0, { current_version: 2, shot_count: 1, takes })]),
    segments: [segment], takes: reports, ...extra,
  })!;
}
function view(r: ReturnType<typeof reading>, stale = false, onInspect = vi.fn()) {
  return <I18nProvider locale="en"><LiveFilmProgress reading={r} stale={stale} onInspect={onInspect} /></I18nProvider>;
}

describe("measured progress in the current Film cut", () => {
  it("inspects the exact stage only when the user selects its active work row", () => {
    const inspect = vi.fn();
    const { rerender } = render(view(reading([take("shot")], [report("shot", 10)]), false, inspect));
    rerender(view(reading([take("shot")], [report("shot", 20)]), false, inspect));
    expect(inspect).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Generating scene 1, shot 1" });
    fireEvent.click(button);
    expect(inspect).toHaveBeenCalledWith("scene#1:clip", button);
  });
  it("shows the active scene/shot and its last reported number, including 0", () => {
    const a = reading([take("shot")], [report("shot", 0)]);
    const { rerender } = render(view(a));
    expect(screen.getByRole("progressbar", { name: "Generating scene 1, shot 1" }).getAttribute("value")).toBe("0");
    rerender(view(reading([take("shot")], [report("shot", 37.5)])));
    expect(screen.getByText("37.5%")).toBeTruthy();
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe(at);
  });

  it("ignores an older version, a superseded attempt, and progress retained on a completed row", () => {
    const takes = [
      take("old", { version: 1 }), take("first", { status: "superseded" }), take("retry", { attempt: 2 }),
      take("frame", { kind: "keyframe", shot_index: 0, status: "completed" }),
    ];
    render(view(reading(takes, [report("old", 85), report("first", 97), report("retry", 12), report("frame", 100)])));
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(screen.getByText("12%")).toBeTruthy();
  });

  it("shows the stage when progress is unknown, including on a pre-0246 installation", () => {
    const { rerender } = render(view(reading([take("shot")], [], {
      typical: [{ model: "m", capability: "i2v", basis: "yours", median_s: 88, n: 4 }],
    })));
    expect(screen.getByText("Generating scene 1, shot 1")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    rerender(view(reading([take("shot")], [{ ...report("shot", 104), vendor_state: "queued" }])));
    expect(screen.getByText("Queued")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("also shows running film-wide narration and caption takes", () => {
    const film = { ...filmJson({ status: "running" }), takes: [
      take("voice", { kind: "narration", shot_index: 0 }), take("subs", { kind: "captions", shot_index: 0 }),
    ] };
    render(view(reading([], [report("subs", 66)], { film })));
    expect(screen.getByText("Generating narration")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Creating captions" })).toBeNull();
    expect(screen.getByRole("progressbar", { name: "Creating captions" }).getAttribute("value")).toBe("66");
  });

  it("uses only the current assembly's measured percent and hides stale or finished activity", () => {
    const current = { ...segment, assembly_status: "running", assembly_progress: 51.25, assembly_progress_at: at };
    const previous = { ...segment, id: "previous", created_at: "2026-11-27", assembly_status: "running", assembly_progress: 90 };
    const assembled = reading([take("shot")], [report("shot", 42)], { segments: [current, previous] });
    const { rerender } = render(view(assembled));
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(screen.getByRole("progressbar", { name: "Assembling the final video" }).getAttribute("value")).toBe("51.25");
    rerender(view(assembled, true));
    expect(screen.queryByRole("list")).toBeNull();
    rerender(view(reading([], [], { segments: [{ ...current, status: "settled", assembly_status: "completed" }, previous] })));
    expect(screen.queryByRole("list")).toBeNull();
  });
});
