"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseFilmId } from "@/lib/films";
import { observeFilmTopic } from "@/lib/studio/film-realtime";
import { startPolling, type PollVerdict } from "@/lib/studio/timeline";
import { coerceFilmLive, coerceRunLive, filmGraph, runGraph, type FilmReading, type LiveGraph } from "@/lib/studio/liveGraph";

/** A project, a queue-backend run (render_jobs id), or an Actions-backend run: its channel and the moment it was dispatched. */
export type LiveTarget = { kind: "film"; id: string } | { kind: "run"; id: string } | { kind: "window"; channel: string; since: string; hold?: string | null };

export type LiveLoad =
  | { state: "loading" }
  /** key: the plan this reading is of. A reading of the previous plan can still be on screen for one render after a switch. */
  | { state: "ready"; graph: LiveGraph; film: FilmReading | null; key?: string; realtimeTopic?: string }
  /** The read failed (network, 5xx, an answer that is not one): retried with backoff; the last good graph stays on screen. */
  | { state: "error" }
  | { state: "notFound" }
  | { state: "expired" }
  /** The feature is not there (0166 not applied, Supabase not configured). */
  | { state: "unavailable" };

const POLL_MS = 6000;
const RECONCILE_MS = 30_000;
const HINT_MS = 160;
const TERMINAL: LiveLoad["state"][] = ["notFound", "expired", "unavailable"];
const IDLE: LiveLoad = { state: "loading" };

function urlOf(t: LiveTarget): string {
  if (t.kind === "film") return `/api/films/${encodeURIComponent(t.id)}/live`;
  if (t.kind === "run") return `/api/agent/runs/${encodeURIComponent(t.id)}`;
  const hold = t.hold ? `&hold=${encodeURIComponent(t.hold)}` : "";
  return `/api/agent/runs/window?channel=${encodeURIComponent(t.channel)}&since=${encodeURIComponent(t.since)}${hold}`;
}

async function readLive(t: LiveTarget): Promise<LiveLoad> {
  let res: Response;
  try {
    res = await fetch(urlOf(t), { cache: "no-store", credentials: "same-origin" });
  } catch {
    return { state: "error" };
  }
  if (res.status === 401) return { state: "expired" };
  if (res.status === 404 || (t.kind === "film" && res.status === 403)) return { state: "notFound" };
  if (res.status === 503) return { state: "unavailable" };
  if (!res.ok) return { state: "error" };
  const json: unknown = await res.json().catch(() => null);
  if (t.kind === "film") {
    const film = coerceFilmLive(json);
    if (!film) return { state: "error" };
    const id = parseFilmId(t.id);
    const topic = (json as { realtime_topic?: unknown }).realtime_topic;
    const realtimeTopic = id === film.film.view.film.id && topic === `film:${id}` ? topic : undefined;
    return { state: "ready", graph: filmGraph(film), film, realtimeTopic };
  }
  const run = coerceRunLive(json);
  return run.job || run.window ? { state: "ready", graph: runGraph(run), film: null } : { state: "error" };
}

/**
 * One plan's live graph, read every few seconds through the read-only live routes. It only ever GETs: nothing here starts, retries or
 * prices a step (CLAUDE.md rule 3). It survives a refresh because nothing lives in the browser: the URL names the plan and every read
 * is the database's answer. It pauses while the tab is hidden, backs off on a failed read (keeping the last good graph, marked stale),
 * and stops once every step has settled or the plan is gone.
 */
export function useLiveGraph(target: LiveTarget | null, enabled = true) {
  const [load, setLoad] = useState<LiveLoad>(IDLE);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [connectedTopic, setConnectedTopic] = useState<string | null>(null);
  const shown = useRef<LiveLoad>(load);
  shown.current = load;
  // Which plan, and which effect run, a read belongs to: an answer for the previous plan must never show for the new one.
  const gen = useRef(0);
  const key = target ? (target.kind === "window" ? `window:${target.channel}:${target.since}` : `${target.kind}:${target.id}`) : null;

  const accept = useCallback((next: LiveLoad, from: number) => {
    if (from !== gen.current) return;
    if (next.state === "ready") {
      setLoad(next);
      setStale(false);
    } else if (shown.current.state !== "ready" || TERMINAL.includes(next.state)) {
      setLoad(next);
      setStale(false);
    } else {
      setStale(true);
    }
  }, []);

  const read = useCallback(async (): Promise<PollVerdict> => {
    if (!target) return "stop";
    const from = gen.current;
    const read = await readLive(target);
    const next: LiveLoad = read.state === "ready" ? { ...read, key: key ?? undefined } : read;
    accept(next, from);
    if (from !== gen.current || TERMINAL.includes(next.state)) return "stop";
    if (next.state === "ready") return next.graph.settled ? "stop" : "ok";
    return "error";
    // The target object is rebuilt each render; its key is what names the plan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, accept]);

  const pollRef = useRef<ReturnType<typeof startPolling> | null>(null);

  useEffect(() => {
    if (!key) {
      setLoadedFor(null);
      setLoad(IDLE);
      setStale(false);
      return;
    }
    // Hiding the Plan tab pauses its reader; the same target can resume from its last event list.
    if (!enabled) return;
    setLoadedFor(key);
    gen.current += 1;
    // The same plan again (a reader that paused while hidden, then resumed): its last reading stays on screen until the next lands.
    setLoad((l) => (l.state === "ready" && l.key === key ? l : { state: "loading" }));
    setStale(false);
    const poll = startPolling(read, POLL_MS);
    pollRef.current = poll;
    poll.refresh();
    const onVisible = () => {
      if (poll.stopped) return;
      if (document.hidden) poll.pause();
      else poll.resume();
    };
    document.addEventListener("visibilitychange", onVisible);
    if (document.hidden) poll.pause();
    return () => {
      gen.current += 1;
      poll.stop();
      pollRef.current = null;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, read, enabled]);

  // Only an authorized /live read can offer a topic. Messages are wakeups, never a source of project data.
  const topic = enabled && load.state === "ready" && load.key === key && !load.graph.settled ? load.realtimeTopic : undefined;
  useEffect(() => {
    const poll = pollRef.current;
    if (!topic || !poll) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelRefresh = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const refresh = () => {
      if (document.hidden || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        poll.refresh();
      }, HINT_MS);
    };
    const disconnect = observeFilmTopic(topic, {
      change: refresh,
      connection: (online) => {
        setConnectedTopic(online ? topic : null);
        poll.setInterval(online ? RECONCILE_MS : POLL_MS);
        if (online) refresh();
        else cancelRefresh();
      },
    });

    return () => {
      cancelRefresh();
      setConnectedTopic((current) => current === topic ? null : current);
      poll.setInterval(POLL_MS);
      disconnect?.();
    };
  }, [topic]);

  /** Explicit refresh also works after automatic polling stopped. Reads only. */
  const retry = useCallback(() => {
    setLoad((l) => (l.state === "ready" ? l : { state: "loading" }));
    const poll = pollRef.current;
    if (poll?.stopped) poll.restart();
    else poll?.refresh();
  }, []);

  // A URL change or a closed project switch takes effect before the next poll sets up.
  const mine = key !== null && loadedFor === key;
  return { load: mine ? load : IDLE, stale: mine && stale, retry, realtime: mine && topic !== undefined && topic === connectedTopic };
}
