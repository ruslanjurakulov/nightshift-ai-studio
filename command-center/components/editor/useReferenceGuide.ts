"use client";

import { useEffect, useMemo, useState } from "react";
import { MAX_BEATS } from "@/lib/editorBeats";

export type ReferenceMode = "audio" | "picture";
type Plan = { mode: ReferenceMode; anchor: number; points: number[] };
type State = { key: string | null; plan: Plan | null; temporary: boolean; selected: number | null };

function readPlan(store: Storage, key: string) {
  const raw = store.getItem(key);
  if (!raw || raw.length > 160_000) return null;
  let plan: Plan;
  try { plan = JSON.parse(raw); } catch { return null; }
  if (!plan || !["audio", "picture"].includes(plan.mode) || !Number.isFinite(plan.anchor) || plan.anchor < 0 ||
      !Array.isArray(plan.points) || plan.points.length > MAX_BEATS ||
      !plan.points.every(t => typeof t === "number" && Number.isFinite(t) && t >= 0)) return null;
  return plan;
}

/** Reference times are project-relative guides. Only accepting an edit changes the timeline document. */
export function useReferenceGuide(key: string | null, fps: number, duration: number) {
  const [scanning, setScanning] = useState(false);
  const [state, setState] = useState<State>({ key: null, plan: null, temporary: false, selected: null });
  useEffect(() => {
    setScanning(false);
    let store: Storage | null = null;
    try { if (key) store = window.localStorage; } catch { /* Storage can be disabled for this origin. */ }
    function restore() {
      let plan: Plan | null = null;
      let temporary = !store;
      try { if (key && store) plan = readPlan(store, key); } catch { temporary = true; }
      setState({ key, plan, temporary, selected: null });
    }
    restore();
    function sync(event: StorageEvent) {
      if (key && store && event.storageArea === store && (event.key === key || event.key === null)) restore();
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);

  const plan = state.key === key && !scanning ? state.plan : null;
  const frames = useMemo(() => {
    if (!plan || !Number.isFinite(fps) || fps <= 0) return [];
    const points = plan.points.map(t => Math.round((plan.anchor + t) * fps))
      .filter(frame => Number.isSafeInteger(frame) && frame >= 0 && frame < duration * fps);
    return [...new Set(points)].sort((a, b) => a - b);
  }, [plan, duration, fps]);
  function replace(next: Plan | null) {
    let temporary = !key;
    try {
      if (key && next) localStorage.setItem(key, JSON.stringify(next));
      if (key && !next) localStorage.removeItem(key);
    } catch { temporary = true; }
    setState({ key, plan: next, temporary, selected: null });
  }
  // Store a time rather than a frame so a project FPS change keeps the review at the same instant.
  const selected = state.selected !== null && plan ? Math.round(state.selected * fps) : null;
  function select(frame: number) {
    setState(current => current.key === key ? { ...current, selected: frame / fps } : current);
  }
  return { plan, frames, selected, select, replace, setScanning, temporary: state.temporary };
}
export type ReferenceGuide = ReturnType<typeof useReferenceGuide>;
