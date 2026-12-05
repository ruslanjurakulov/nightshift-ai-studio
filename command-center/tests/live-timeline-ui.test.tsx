// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveTimeline, liveTimelineSpan } from "@/components/studio-live/LiveTimeline";
import { dictionaries, fmt } from "@/lib/i18n";
import { laneRows, type LaneRowWords } from "@/lib/studio/liveLaneRows";
import type { AudioPiece, LiveLane, VideoPiece } from "@/lib/studio/liveLane";

vi.mock("@/lib/i18n/context", async () => {
  const { dictionaries } = await import("@/lib/i18n");
  return { useI18n: () => ({ t: dictionaries.en, locale: "en" }) };
});

afterEach(cleanup);

const strings = dictionaries.en.studioLive;
const words: LaneRowWords = {
  clip: strings.kinds.clip,
  shot: strings.lane.shot,
  voice: strings.kinds.voice,
  master: strings.lane.master.name,
  state: strings.lane.state,
  failedWith: strings.lane.failedWith,
  failure: () => "Failed",
  fmt,
};

const shot = (scene: number, overrides: Partial<VideoPiece> = {}): VideoPiece => ({
  id: `v:scene-${scene}:1`,
  track: "video",
  sceneId: `scene-${scene}`,
  scene,
  shot: 1,
  tag: `clip-${scene}`,
  takeId: null,
  assetId: null,
  state: "pending",
  start: 0,
  startKnown: false,
  length: 4,
  lengthBasis: "planned",
  fileS: null,
  error: null,
  ...overrides,
});

const voice: AudioPiece = {
  id: "a:narration",
  track: "audio",
  sceneId: null,
  scene: null,
  shot: null,
  tag: "voice",
  takeId: null,
  assetId: null,
  state: "pending",
  start: 0,
  startKnown: true,
  length: 16,
  lengthBasis: "planned",
  fileS: null,
  error: null,
};

const sequence = (clips: VideoPiece[], audio: AudioPiece[] = [], planned: number | null = 16): LiveLane => ({
  film: "project",
  video: clips,
  audio,
  master: null,
  planned,
  landed: [...clips, ...audio].filter((piece) => piece.state === "landed").length,
  total: clips.length + audio.length,
  stop: null,
});

describe("Live edit timeline", () => {
  it("keeps ordered, proportionate slots as the worker updates them and only shows the actual landed thumbnail", () => {
    const onPick = vi.fn();
    const first = shot(1);
    const second = shot(2, { start: 4, length: 12, state: "working", takeId: "active" });
    const initial = sequence([first, second]);
    const clip = () => screen.getByTestId(`lane-seg-${second.id}`);
    const { rerender } = render(<LiveTimeline lane={initial} rows={laneRows(initial, words)} music={null} position={null} selected={null} onPick={onPick} />);

    const video = within(screen.getByTestId("live-timeline-video"));
    expect(video.getAllByRole("button").map((button) => button.dataset.laneSeg)).toEqual([first.id, second.id]);
    expect(clip().style.left).toBe("25%");
    expect(clip().style.width).toBe("75%");
    expect(clip().getAttribute("aria-label")).toContain("Making · 12 s · Planned");
    expect(clip().querySelector("img")).toBeNull();
    expect(screen.queryByTestId("live-timeline-playhead")).toBeNull();
    fireEvent.click(clip());
    expect(onPick).toHaveBeenCalledWith(second.id);

    const complete = sequence([first, { ...second, assetId: "landed", state: "landed", startKnown: true, lengthBasis: "measured", fileS: 18 }]);
    rerender(<LiveTimeline lane={complete} rows={laneRows(complete, words, new Map([["landed", "/poster.jpg"]]))} music={null} position={4} selected={second.id} onPick={onPick} landedIds={[second.id]} />);

    expect(clip().querySelector("img")?.getAttribute("src")).toBe("/poster.jpg");
    expect(clip().getAttribute("aria-pressed")).toBe("true");
    expect(clip().dataset.landing).toBe("true");
    expect(clip().dataset.basis).toBe("measured");
    expect(clip().getAttribute("aria-label")).toContain("Made · 12 s");
    expect(screen.getByTestId("live-timeline-playhead").style.left).toBe("25%");
  });

  it("aligns evidenced narration and linked music to the film ruler and delegates seeking", () => {
    const onSeek = vi.fn();
    const onPick = vi.fn();
    const initial = sequence([shot(1)], [voice]);
    const { rerender } = render(<LiveTimeline lane={initial} rows={laneRows(initial, words)} music={null} position={null} selected={null} onPick={vi.fn()} />);
    expect(screen.queryByTestId("live-timeline-narration")).toBeNull();
    expect(screen.queryByTestId("live-timeline-music")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();

    const working = sequence([shot(1)], [{ ...voice, state: "working", takeId: "voice-take", length: 12, lengthBasis: "requested" }]);
    rerender(<LiveTimeline lane={working} rows={laneRows(working, words)} music={{ assetId: "song", length: 16 }} position={5} selected={null} onPick={onPick} onSeek={onSeek} />);

    const narration = within(screen.getByTestId("live-timeline-narration")).getByRole("button");
    expect(narration.style.left).toBe("0%");
    expect(narration.style.width).toBe("75%");
    expect(narration.getAttribute("aria-label")).toContain("Requested");
    const music = within(screen.getByTestId("live-timeline-music")).getByTestId("lane-seg-a:music");
    expect(music.style.width).toBe("100%");
    expect(music.dataset.basis).toBe("planned");
    fireEvent.click(music);
    expect(onPick).toHaveBeenCalledWith("a:music");
    const seek = screen.getByRole("slider", { name: strings.timeline.seek });
    expect(seek.getAttribute("aria-valuetext")).toBe("00:00:05:00");
    fireEvent.change(seek, { target: { value: "8" } });
    expect(onSeek).toHaveBeenCalledWith(8);
  });

  it("keeps unknowable or fully trimmed shots outside the ruler without giving them fictitious space", () => {
    const unknowable = shot(1, { start: null, length: null, lengthBasis: null });
    const trimmed = shot(2, { state: "landed", assetId: "ready", length: 0, lengthBasis: "measured", startKnown: true });
    const onPick = vi.fn();
    const lane = sequence([unknowable, trimmed], [], null);
    render(<LiveTimeline lane={lane} rows={laneRows(lane, words)} music={null} position={null} selected={null} onPick={onPick} />);

    expect(liveTimelineSpan(lane)).toBe(0);
    expect(screen.queryByTestId("live-timeline-ruler")).toBeNull();
    const outside = screen.getByRole("button", { name: /Timing unavailable/ });
    expect(outside.style.width).toBe("");
    expect(screen.getByRole("button", { name: /No footage kept/ })).toBeTruthy();
    fireEvent.click(outside);
    expect(onPick).toHaveBeenCalledWith(unknowable.id);
  });
});
