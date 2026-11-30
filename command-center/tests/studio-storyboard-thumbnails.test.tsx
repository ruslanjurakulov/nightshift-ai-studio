// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLiveLaneMedia } from "@/components/studio-live/LiveLane";
import { useMediaUrls } from "@/components/studio-timeline/useTimelineData";
import { planCards, PlanList } from "@/components/studio-live/PlanBoard";
import { coerceFilmLive, filmGraph, type FilmReading } from "@/lib/studio/liveGraph";
import { planItems } from "@/lib/studio/planGrid";
import { en } from "@/lib/i18n/en";
import { filmJson, sceneJson, S1 } from "./films-fixtures";

vi.mock("@/lib/i18n/context", () => ({ useI18n: () => ({ t: en }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const FRAME = "f1000000-0000-4000-8000-000000000001";
const CLIP = "f1000000-0000-4000-8000-000000000002";
const OTHER = "f1000000-0000-4000-8000-000000000003";
const reading = (frame: string, clip: string | null = null) => coerceFilmLive({
  film: filmJson({ status: "running" }, [sceneJson(S1, 0, {
    first_frame: "asset", first_frame_asset_id: frame, current_version: 1,
    takes: clip ? [{ id: "take", kind: "clip", status: "completed", shot_index: 1, version: 1, attempt: 1, result_asset_id: clip }] : [],
  })]),
  takes: [], segments: [],
})!;
const response = (kind: string, urls: Record<string, string>) =>
  new Response(JSON.stringify({ asset: { kind }, urls, served: true }));

function List({ film, onOpen }: { film: FilmReading; onOpen: (id: string) => void }) {
  const media = useLiveLaneMedia(film);
  return <PlanList cards={planCards(en, planItems(filmGraph(film)), {
    onOpen, enter: new Map(), selected: null, live: true, urls: media.urls, refresh: media.refreshThumbnail,
  })} />;
}

it("loads visible storyboard images, falls back to a real poster, and keeps the scene button when both files fail", async () => {
  let visible!: () => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      visible = () => callback([{ isIntersecting: true }]);
    }
    observe() {} disconnect() {}
  });
  const fetch = vi.fn(async (url: string) => url.endsWith(FRAME)
    ? response("image", { thumb: "/still.webp", original: "/full.png" })
    : response("video", { thumb: "/poster.webp", original: "/original.mp4" }));
  vi.stubGlobal("fetch", fetch);
  const open = vi.fn();
  const { rerender } = render(<List film={reading(FRAME, CLIP)} onOpen={open} />);
  await waitFor(() => expect(visible).toBeTypeOf("function"));
  const button = screen.getByTestId("plan-card-scene#1");
  const thumb = () => button.querySelector("img");
  expect(thumb()).toBeNull();
  act(() => visible());
  expect(thumb()?.getAttribute("src")).toBe("/still.webp");
  expect(thumb()?.getAttribute("loading")).toBe("lazy");
  fireEvent.click(thumb()!);
  expect(open).toHaveBeenCalledWith("scene#1:clip");
  fireEvent.error(thumb()!);
  expect(thumb()?.getAttribute("src")).toBe("/poster.webp");
  fireEvent.error(thumb()!);
  expect(button.querySelector(".psc-thumb-slot")).toBeNull();
  rerender(<List film={reading(FRAME, CLIP)} onOpen={open} />);
  expect(screen.getByTestId("plan-card-scene#1")).toBe(button);
  expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual([`/api/media/${FRAME}`, `/api/media/${CLIP}`].sort());
});

it("shows the poster when an older graph carries only the clip step of a scene", () => {
  const graph = filmGraph(reading(FRAME, CLIP));
  const items = planItems({ ...graph, nodes: graph.nodes.filter(node => node.kind !== "keyframe") });
  const cards = planCards(en, items, {
    onOpen: () => {}, enter: new Map(), selected: null, live: true,
    urls: new Map([[CLIP, { thumbnailVariant: "/clip.webp", thumb: "/clip.webp", play: null, kind: "video", durationS: null }]]),
  });
  const card = cards.find(item => item.kind === "scene");
  expect(card?.poster).toEqual([CLIP, "/clip.webp"]);
  expect(card?.frame).toBeUndefined();
});

it("never substitutes full images or playable videos for a missing thumbnail variant", async () => {
  const readingValue = reading(FRAME, CLIP);
  const fetch = vi.fn(async (url: string) => url.endsWith(FRAME)
    ? response("image", { original: "/full.png" })
    : response("video", { proxy: "/review.mp4", original: "/original.mp4" }));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useLiveLaneMedia(readingValue));
  await waitFor(() => expect(result.current.urls.size).toBe(2));
  const card = planCards(en, planItems(filmGraph(readingValue)), {
    selected: null, enter: new Map(), onOpen: vi.fn(), live: true, urls: result.current.urls,
  }).find((c) => c.kind === "scene");
  expect(card?.frame).toBeUndefined();
  expect(card?.poster).toBeUndefined();
});

it("a late signed URL from the previous reading cannot appear under the new film", async () => {
  let finish!: (r: Response) => void;
  vi.stubGlobal("fetch", (url: string) => url.endsWith(FRAME) ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(response("image", { thumb: "/new.webp" })));
  const { result, rerender } = renderHook(({ film }) => useLiveLaneMedia(film), { initialProps: { film: reading(FRAME) } });
  rerender({ film: reading(OTHER) });
  await waitFor(() => expect(result.current.urls.has(OTHER)).toBe(true));
  await act(async () => finish(response("image", { thumb: "/old.webp" })));
  expect([...result.current.urls.keys()]).toEqual([OTHER]);
});

it.each([2, 9999999999])("re-signs an expired thumbnail once, keeping playback if the replacement fails (exp=%s)", async (expiry) => {
  const expired = "/poster.webp?exp=1";
  let attempts = 0;
  vi.stubGlobal("fetch", async (url: string) => url.endsWith(CLIP)
    ? response("video", { proxy: "/review.mp4", thumb: ++attempts === 1 ? expired : `/renewed.webp?exp=${expiry}` })
    : response("image", { thumb: "/still.webp" }));
  const value = reading(FRAME, CLIP);
  const { result } = renderHook(() => useLiveLaneMedia(value));
  await waitFor(() => expect(result.current.urls.get(CLIP)?.thumbnailVariant).toBe(expired));
  await act(async () => {
    result.current.refreshThumbnail(CLIP, expired);
    result.current.refreshThumbnail(CLIP, expired);
  });
  const renewed = result.current.urls.get(CLIP)!;
  expect(renewed.thumbnailVariant).toBe(`/renewed.webp?exp=${expiry}`);
  act(() => result.current.refreshThumbnail(CLIP, renewed.thumbnailVariant!));
  expect(attempts).toBe(2);
  expect(result.current.urls.get(CLIP)?.thumbnailVariant).toBeNull();
  expect(result.current.urls.get(CLIP)?.play).toBe("/review.mp4");
});

it("limits concurrent lookups and drops queued assets when their film leaves the board", async () => {
  const finish = new Map<string, (r: Response) => void>();
  const fetch = vi.fn((url: string) => new Promise<Response>((resolve) => finish.set(url, resolve)));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = renderHook(({ ids }) => useMediaUrls(ids, 2), { initialProps: { ids: ["a", "b", "c", "d"] } });
  expect(fetch.mock.calls.map(([u]) => u)).toEqual(["/api/media/a", "/api/media/b"]);
  rerender({ ids: ["x"] });
  await act(async () => finish.get("/api/media/a")!(response("image", {})));
  expect(fetch.mock.calls.map(([u]) => u)).toEqual(["/api/media/a", "/api/media/b", "/api/media/x"]);
});
