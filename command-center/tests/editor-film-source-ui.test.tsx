// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TimelineEditor } from "@/components/editor/TimelineEditor";
import { fmt } from "@/lib/i18n";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import type { EditorAsset, TimelineDoc } from "@/lib/editor";
import cut from "./fixtures/film-editor-cut.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/night-owl/editor/p" }));

const PROJECT = "0b000000-0000-4000-8000-00000000000b";
const BASE_SOURCE = "/test/film-master/original";
const original = (generation: number) => `${BASE_SOURCE}?generation=${generation}`;
const NARRATION = "/test/editable/n01";
const MUSIC = "/test/editable/m1";
const EDITOR = en.editor;
const doc = { ...cut.doc, film_mix: { format: 2, caption_mode: "both", dialogue: [], sound: cut.sound } } as unknown as TimelineDoc;
const assets = Object.fromEntries(cut.doc.tracks.flatMap((track) => track.clips.map((clip): [string, EditorAsset] => [
  clip.asset_id,
  { id: clip.asset_id, kind: track.kind === "A" ? "audio" : "video", name: clip.id, durationS: 13,
    width: 720, height: 1280, viewUrl: `/test/editable/${clip.id}`, thumbUrl: null },
])));

function mount(matchesImport = true) {
  return render(<I18nProvider locale="en">
    <TimelineEditor projectId={PROJECT} title="The river" rev={1} doc={doc}
      filmSource={{ url: original(1), matchesImport }} assets={assets} exports={[]} videos={[]} userId="editor" />
  </I18nProvider>);
}
const audio = (target: HTMLElement) => Array.from(target.querySelectorAll("audio"));
const entries = (target: HTMLElement) => audio(target).map((el) => el.getAttribute("src"));

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Editing an imported Film cut with its approved master", () => {
  it("gives the original player its native keys while an editable shot is selected", async () => {
    mount();
    const clips = within(screen.getByRole("list", { name: EDITOR.clipsTrack }));
    const shots = clips.getAllByRole("button");
    fireEvent.click(shots[0]);
    const playhead = screen.getByRole("slider", { name: EDITOR.playhead }) as HTMLInputElement;
    const start = playhead.value;
    fireEvent.click(screen.getByText(EDITOR.core.originalFilm));
    const player = await screen.findByLabelText(EDITOR.core.originalFilm);
    for (const key of [" ", "ArrowRight", "Delete"]) {
      expect(fireEvent.keyDown(player, { key })).toBe(true);
    }
    expect(playhead.value).toBe(start);
    expect(clips.getAllByRole("button")).toHaveLength(shots.length);
    expect(screen.getByRole("button", { name: EDITOR.play })).toBeTruthy();
  });

  it("auditions the original mix until a keyboard trim, switches to actual tracks, and restores the original after Undo", () => {
    const { container } = mount();
    expect(entries(container)).toEqual([original(1)]);
    expect(screen.getByText(EDITOR.core.originalFilm)).toBeTruthy();
    const play = vi.mocked(HTMLMediaElement.prototype.play);
    fireEvent.click(screen.getByRole("button", { name: EDITOR.play }));
    expect(play.mock.contexts).toContain(audio(container)[0]);
    const end = screen.getByRole("slider", { name: fmt(EDITOR.trimEnd, { n: 1 }) });
    const oldEnd = Number(end.getAttribute("aria-valuenow"));
    fireEvent.keyDown(end, { key: "ArrowLeft", shiftKey: true });
    expect(Number(end.getAttribute("aria-valuenow"))).toBeLessThan(oldEnd);
    expect(entries(container)).toEqual(expect.arrayContaining([NARRATION, MUSIC]));
    expect(entries(container)).not.toContain(original(1));
    expect(play.mock.contexts).toContain(audio(container).find((el) => el.getAttribute("src") === MUSIC));
    expect(screen.getByText(EDITOR.core.originalFilm)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: EDITOR.undo }));
    expect(entries(container)).toEqual([original(1)]);
  });

  it("starts an edited saved revision with the editable mix and leaves the original available for comparison", () => {
    const { container } = mount(false);
    expect(entries(container)).toEqual(expect.arrayContaining([NARRATION, MUSIC]));
    expect(entries(container)).not.toContain(original(1));
    expect(screen.getByText(EDITOR.core.originalFilm)).toBeTruthy();
  });

  it("requests each renewed signed URL after expiry and falls back to tracks when the master disappears", async () => {
    const fetchProject = vi.fn()
      .mockResolvedValueOnce(Response.json({ assets, exports: [], rev: 1, filmSource: { url: original(2), matchesImport: true } }))
      .mockResolvedValueOnce(Response.json({ assets, exports: [], rev: 1, filmSource: { url: original(3), matchesImport: true } }))
      .mockResolvedValueOnce(Response.json({ assets, exports: [], rev: 1 }));
    vi.stubGlobal("fetch", fetchProject);
    const { container } = mount();
    fireEvent.error(audio(container)[0]);
    await waitFor(() => expect(entries(container)).toEqual([original(2)]));
    fireEvent.error(audio(container)[0]);
    await waitFor(() => expect(entries(container)).toEqual([original(3)]));
    fireEvent.error(audio(container)[0]);
    await waitFor(() => expect(screen.queryByText(EDITOR.core.originalFilm)).toBeNull());
    expect(entries(container)).toEqual(expect.arrayContaining([NARRATION, MUSIC]));
    expect(fetchProject).toHaveBeenCalledTimes(3);
  });
});
