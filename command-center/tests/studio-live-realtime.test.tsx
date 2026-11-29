// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILM, filmJson } from "./films-fixtures";

const h = vi.hoisted(() => ({ channel: vi.fn(), removeChannel: vi.fn(), realtime: { setAuth: vi.fn() } }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => h }));

import { useLiveGraph } from "../components/studio-live/useLiveGraph";

const target = { kind: "film" as const, id: FILM };
const liveURL = `/api/films/${FILM}/live`;
const TOPIC = `film:${FILM}`;
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

let receive: () => void;
let connection: (status: string) => void;
let response: () => Response;
const film = (topic: string | null = TOPIC, status = "running") => new Response(JSON.stringify({
  film: filmJson({ status }), segments: [], takes: [], realtime_topic: topic,
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  response = () => film();
  const socket = {
    on: vi.fn((type, options, callback) => {
      expect(type).toBe("broadcast");
      expect(options).toEqual({ event: "film_changed" });
      receive = callback;
      return socket;
    }),
    subscribe: vi.fn((callback) => {
      connection = callback;
      return socket;
    }),
  };
  h.channel.mockReset().mockReturnValue(socket);
  h.removeChannel.mockReset().mockResolvedValue("ok");
  h.realtime.setAuth.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => response()));
});

afterEach(async () => {
  cleanup();
  await Promise.resolve();
  await Promise.resolve();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("private Film change hints", () => {
  it("pauses a hidden plan without losing its reading or displaying it for a different target", async () => {
    const { result, rerender } = renderHook(({ id, enabled }) => useLiveGraph({ kind: "film", id }, enabled), {
      initialProps: { id: FILM, enabled: true },
    });
    await wait(0);
    const previous = result.current.load;
    expect(previous.state).toBe("ready");
    rerender({ id: FILM, enabled: false });
    expect(result.current.load).toBe(previous);
    expect(h.removeChannel).toHaveBeenCalledOnce();
    await wait(30_001);
    expect(fetch).toHaveBeenCalledTimes(1);
    rerender({ id: "0f000000-0000-4000-8000-0000000000f2", enabled: false });
    expect(result.current.load.state).toBe("loading");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("joins only after the authenticated read, debounces hints and reconciles at a slower rate", async () => {
    const { result, unmount } = renderHook(() => useLiveGraph(target));
    expect(h.channel).not.toHaveBeenCalled();
    await wait(0);
    expect(h.channel).toHaveBeenCalledOnce();
    expect(h.channel).toHaveBeenCalledWith(TOPIC, { config: { private: true } });
    expect(result.current.realtime).toBe(false);
    act(() => connection("SUBSCRIBED"));
    expect(result.current.realtime).toBe(true);
    receive();
    receive();
    await wait(159);
    expect(fetch).toHaveBeenCalledTimes(1);
    await wait(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    await wait(29_999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenLastCalledWith(liveURL, { cache: "no-store", credentials: "same-origin" });
    unmount();
    expect(h.removeChannel).toHaveBeenCalledOnce();
    receive();
    await wait(30_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("loads the browser session before the private channel join", async () => {
    let authenticated = () => {};
    h.realtime.setAuth.mockImplementationOnce(() => new Promise<void>((resolve) => { authenticated = resolve; }));
    renderHook(() => useLiveGraph(target));
    await wait(0);
    expect(h.realtime.setAuth).toHaveBeenCalledOnce();
    expect(h.channel).not.toHaveBeenCalled();
    await act(async () => { authenticated(); });
    expect(h.channel).toHaveBeenCalledWith(TOPIC, { config: { private: true } });
  });

  it("returns to 6-second polling when disconnected, then rereads promptly after reconnecting", async () => {
    const { result } = renderHook(() => useLiveGraph(target));
    await wait(0);
    act(() => connection("SUBSCRIBED"));
    await wait(160);
    act(() => connection("CHANNEL_ERROR"));
    expect(result.current.realtime).toBe(false);
    receive();
    await wait(5_999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await wait(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    act(() => connection("SUBSCRIBED"));
    await wait(160);
    expect(result.current.realtime).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it.each([null, "film:another-thing"])("falls back without a matching advertised topic (%s)", async (topic) => {
    response = () => film(topic);
    const { result } = renderHook(() => useLiveGraph(target));
    await wait(0);
    await wait(6000);
    expect(h.channel).not.toHaveBeenCalled();
    expect(result.current.realtime).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([[401, "expired"], [403, "notFound"], [404, "notFound"]] as const)("leaves the topic when the next authenticated read returns %i", async (status, state) => {
    const { result } = renderHook(() => useLiveGraph(target));
    await wait(0);
    act(() => connection("SUBSCRIBED"));
    await wait(160);
    response = () => new Response(null, { status });
    receive();
    await wait(160);
    expect(result.current.load.state).toBe(state);
    expect(result.current.realtime).toBe(false);
    expect(h.removeChannel).toHaveBeenCalledOnce();
  });

  it("shares a channel and waits for the last leave before reopening that topic", async () => {
    let finishLeave: (result: string) => void = () => {};
    h.removeChannel.mockImplementationOnce(() => new Promise<string>((resolve) => { finishLeave = resolve; }));
    const first = renderHook(() => useLiveGraph(target));
    const second = renderHook(() => useLiveGraph(target));
    await wait(0);
    expect(h.channel).toHaveBeenCalledOnce();
    first.unmount();
    expect(h.removeChannel).not.toHaveBeenCalled();
    second.unmount();
    expect(h.removeChannel).toHaveBeenCalledOnce();

    const returned = renderHook(() => useLiveGraph(target));
    await wait(0);
    expect(h.channel).toHaveBeenCalledOnce();
    await act(async () => { finishLeave("ok"); });
    expect(h.channel).toHaveBeenCalledTimes(2);
    act(() => connection("SUBSCRIBED"));
    expect(returned.result.current.realtime).toBe(true);
  });

  it("can explicitly refresh after automatic polling has stopped", async () => {
    response = () => film(TOPIC, "failed");
    const { result } = renderHook(() => useLiveGraph(target));
    await wait(0);
    expect(result.current.load).toMatchObject({ state: "ready", graph: { settled: true } });
    await wait(6000);
    expect(fetch).toHaveBeenCalledTimes(1);

    response = () => film(TOPIC, "running");
    act(() => result.current.retry());
    await wait(0);
    expect(result.current.load).toMatchObject({ state: "ready", graph: { settled: false } });
    expect(h.channel).toHaveBeenCalledOnce();
  });
});
