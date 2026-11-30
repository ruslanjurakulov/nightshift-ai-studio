// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReferenceRhythm } from "@/components/editor/ReferenceRhythm";
import { useTimelineMarkers } from "@/components/timeline/useTimelineMarkers";
import { beatsFor } from "@/lib/editorBeats";
import { I18nProvider } from "@/lib/i18n/context";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/editorBeats", () => ({ beatsFor: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

function Editor({ seek }: { seek: (at: number) => void }) {
  const markers = useTimelineMarkers({ kind: "editor", userId: "u", orgId: "o", projectId: "p" }, 25, 5);
  return <I18nProvider locale="en"><ReferenceRhythm markers={markers} position={2} duration={5} onSeek={seek} /></I18nProvider>;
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
