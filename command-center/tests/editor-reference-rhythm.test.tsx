// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReferenceRhythm } from "@/components/editor/ReferenceRhythm";
import { useTimelineMarkers } from "@/components/timeline/useTimelineMarkers";
import { useReferenceGuide } from "@/components/editor/useReferenceGuide";
import { beatsFor } from "@/lib/editorBeats";
import { visualCutsFor } from "@/lib/editorReferenceCuts";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/editorReferenceCuts", () => ({ visualCutsFor: vi.fn(), VISUAL_SCAN_SECONDS: 60 }));
vi.mock("@/lib/editorBeats", () => ({ beatsFor: vi.fn(), MAX_BEATS: 5000 }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

function Editor({ seek }: { seek: (at: number) => void }) {
  const markers = useTimelineMarkers({ kind: "editor", userId: "u", orgId: "o", projectId: "p" }, 25, 5);
  const guide = useReferenceGuide(null, 25, 5);
  return <I18nProvider locale="en"><ReferenceRhythm markers={markers} position={2} duration={5} guide={guide} onReview={frame => { guide.select(frame); seek(frame / 25); }} canSplit={false} onSplit={() => {}} /></I18nProvider>;
}

it("maps local beats to unique in-range project frames and keeps only explicitly selected markers", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:ref"; static revokeObjectURL = revoke; });
  vi.mocked(beatsFor).mockResolvedValue({ status: "ready", beats: [0.501, 0.503, 2, 3, 4] });
  const seek = vi.fn();
  render(<Editor seek={seek} />);
  fireEvent.click(screen.getByText("Reference rhythm"));
  fireEvent.change(await screen.findByLabelText("Reference video or audio"), { target: { files: [new File(["ref"], "ref.mp4")] } });
  const buttons = await screen.findAllByRole("button", { name: /^Keep marker/ });
  expect(buttons).toHaveLength(2);
  expect(localStorage.length).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Go to 00:00:02:13" }));
  expect(seek).toHaveBeenCalledWith(2.52);
  fireEvent.click(buttons[0]);
  expect(screen.getByRole("button", { name: /^Marker added/ }).hasAttribute("disabled")).toBe(true);
  expect(localStorage.getItem(localStorage.key(0)!)).toBe("[2520000]");
  expect(revoke).toHaveBeenCalledWith("blob:ref");
});

it("cancels a superseded video scan and ignores its late result", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:shot"; static revokeObjectURL = revoke; });
  let complete!: (result: Awaited<ReturnType<typeof visualCutsFor>>) => void;
  vi.mocked(visualCutsFor).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  vi.mocked(visualCutsFor).mockResolvedValueOnce({ status: "ready", points: [1] });
  render(<Editor seek={vi.fn()} />);
  fireEvent.click(screen.getByText("Reference rhythm"));
  fireEvent.change(await screen.findByLabelText("Find in reference"), { target: { value: "picture" } });
  const picker = screen.getByLabelText("Reference video");
  const choose = (name: string) => fireEvent.change(picker, { target: { files: [new File(["video"], name)] } });
  choose("old.mp4");
  const signal = vi.mocked(visualCutsFor).mock.calls[0][3];
  fireEvent.click(screen.getByRole("button", { name: "Cancel scan" }));
  expect(signal.aborted).toBe(true);
  choose("new.mp4");
  await screen.findByRole("button", { name: "Go to 00:00:03:00" });
  await act(async () => complete({ status: "ready", points: [2] }));
  expect(screen.queryByRole("button", { name: "Go to 00:00:04:00" })).toBeNull();
  expect(screen.getByText("new.mp4")).toBeTruthy();
  expect(revoke).toHaveBeenCalledTimes(2);
});
