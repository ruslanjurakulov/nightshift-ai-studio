"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type TimelineMarkerScope = {
  kind: "film" | "editor";
  userId: string;
  orgId: string;
  projectId: string;
};

export type TimelineMarker = { frame: number; seconds: number; inRange: boolean };
type Feedback = { type: "added" | "removed" | "duplicate"; frame: number } | { type: "full" };

type MarkerState = {
  key: string | null;
  points: readonly number[];
  persistent: boolean;
  feedback: Feedback | null;
};

const MAX_MARKERS = 1000;
const TICKS_PER_SECOND = 1_000_000;
const NO_POINTS: readonly number[] = [];

function storageKey(scope: TimelineMarkerScope | null): string | null {
  if (!scope?.userId || !scope.orgId || !scope.projectId) return null;
  return `nightshift:timeline-markers:v1:${JSON.stringify([scope.kind, scope.userId, scope.orgId, scope.projectId])}`;
}

function parsePoints(raw: string | null): readonly number[] {
  if (!raw || raw.length > 20_000) return NO_POINTS;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return NO_POINTS;
    return [...new Set(value.filter((point): point is number => Number.isSafeInteger(point) && point >= 0))]
      .sort((a, b) => a - b).slice(0, MAX_MARKERS);
  } catch {
    return NO_POINTS;
  }
}

function frameValid(fps: number): boolean {
  return Number.isSafeInteger(fps) && fps > 0;
}

function pointFrame(point: number, fps: number): number {
  return Math.round(point / TICKS_PER_SECOND * fps);
}

function resolveMarkers(points: readonly number[], fps: number, duration: number): TimelineMarker[] {
  if (!frameValid(fps)) return [];
  const frames = new Map<number, TimelineMarker>();
  for (const point of points) {
    const frame = pointFrame(point, fps);
    if (!Number.isSafeInteger(frame)) continue;
    const seconds = frame / fps;
    const inRange = duration > 0 && point <= Math.round(duration * TICKS_PER_SECOND) && seconds <= duration + 1e-9;
    // Two absolute times can occupy one frame after an FPS change. Keep both
    // stored times so restoring the frame rate can resolve them again.
    const previous = frames.get(frame);
    if (!previous || inRange) frames.set(frame, { frame, seconds, inRange });
  }
  return [...frames.values()];
}

export function useTimelineMarkers(scope: TimelineMarkerScope | null, fps: number, duration: number) {
  const key = storageKey(scope);
  const [state, setState] = useState<MarkerState>({ key: null, points: NO_POINTS, persistent: true, feedback: null });
  const latest = useRef(state);

  const publish = useCallback((next: MarkerState) => {
    latest.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    if (!key) {
      publish({ key, points: NO_POINTS, persistent: true, feedback: null });
      return;
    }
    try {
      publish({ key, points: parsePoints(window.localStorage.getItem(key)), persistent: true, feedback: null });
    } catch {
      publish({ key, points: NO_POINTS, persistent: false, feedback: null });
    }

    const sync = (event: StorageEvent) => {
      if ((event.key !== key && event.key !== null) || !latest.current.persistent) return;
      try {
        const store = window.localStorage;
        if (event.storageArea !== store) return;
        publish({ key, points: parsePoints(store.getItem(key)), persistent: true, feedback: null });
      } catch {
        // The browser may withdraw storage access while this page is open.
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, publish]);

  const ready = key !== null && state.key === key;
  const resolvedPoints = ready ? state.points : NO_POINTS;
  const markers = useMemo(() => resolveMarkers(resolvedPoints, fps, duration), [resolvedPoints, fps, duration]);
  const canAdd = ready && frameValid(fps) && Number.isFinite(duration) && duration > 0;

  const readCurrent = useCallback(() => {
    const current = latest.current;
    if (!key || current.key !== key || !current.persistent) return current;
    try {
      return { ...current, points: parsePoints(window.localStorage.getItem(key)) };
    } catch {
      return current;
    }
  }, [key]);

  const write = useCallback((current: MarkerState, points: readonly number[], feedback: Feedback) => {
    if (!key) return;
    let persistent = true;
    try {
      window.localStorage.setItem(key, JSON.stringify(points));
    } catch {
      persistent = false;
    }
    publish({ ...current, points, persistent, feedback });
  }, [key, publish]);

  const add = useCallback((seconds: number): boolean => {
    const current = readCurrent();
    if (!canAdd || current.key !== key || !Number.isFinite(seconds) || seconds < 0 || seconds > duration + 1e-9) return false;
    const last = Math.floor(duration * fps + 1e-9);
    // Match the frame shown by the timeline's frame timecode at this position.
    const frame = Math.min(last, Math.floor(seconds * fps + 1e-9));
    const point = Math.round(frame / fps * TICKS_PER_SECOND);
    if (!Number.isSafeInteger(point)) return false;
    if (resolveMarkers(current.points, fps, duration).some((mark) => mark.frame === frame && mark.inRange)) {
      publish({ ...current, feedback: { type: "duplicate", frame } });
      return false;
    }
    if (current.points.length >= MAX_MARKERS) {
      publish({ ...current, feedback: { type: "full" } });
      return false;
    }
    write(current, [...current.points, point].sort((a, b) => a - b), { type: "added", frame });
    return true;
  }, [canAdd, duration, fps, key, publish, readCurrent, write]);

  const remove = useCallback((frame: number): boolean => {
    const current = readCurrent();
    if (!ready || current.key !== key || !frameValid(fps)) return false;
    const points = current.points.filter((point) => pointFrame(point, fps) !== frame);
    if (points.length === current.points.length) return false;
    write(current, points, { type: "removed", frame });
    return true;
  }, [fps, key, readCurrent, ready, write]);

  return { available: key !== null, canAdd, fps, markers, persistent: !ready || state.persistent,
    feedback: ready ? state.feedback : null, add, remove };
}

export type TimelineMarkerModel = ReturnType<typeof useTimelineMarkers>;
