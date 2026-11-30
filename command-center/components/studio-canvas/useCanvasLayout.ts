import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { EMPTY_STATE, loadLayout, saveLayout, type CanvasState, type LayoutSave } from "@/lib/studio/canvas";

const SAVE_DELAY_MS = 250;

function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

type OpenLayout = NonNullable<ReturnType<typeof loadLayout>> & { storage: Storage };

/** Each mounted workspace edits and flushes its own sketch. */
export function useCanvasLayout(key: string | null, onSaved: (key: string, state: CanvasState) => void) {
  const [canvas, setState] = useState(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState<LayoutSave["status"]>("saved");
  const active = useRef(false);
  const latest = useRef(EMPTY_STATE);
  const opened = useRef<OpenLayout | null>(null);

  // Navigation can start before a render displays the last edit.
  const setCanvas: Dispatch<SetStateAction<CanvasState>> = useCallback((change) => {
    if (!active.current) return;
    const next = typeof change === "function" ? change(latest.current) : change;
    if (next === latest.current) return;
    latest.current = next;
    setState(next);
  }, []);

  const flush = useCallback((announce = true) => {
    const session = opened.current;
    const state = latest.current;
    if (!key || !session || session.state === state) return;
    const result = saveLayout(session.storage, key, state, session.value);
    if (result.status === "saved") {
      opened.current = { storage: session.storage, state, value: result.value };
      onSaved(key, state);
    }
    if (announce) setSaveStatus(result.status);
  }, [key, onSaved]);

  useEffect(() => {
    active.current = true;
    const storage = key ? browserStorage() : null;
    const existing = key ? loadLayout(storage, key) : null;
    opened.current = storage && existing ? { storage, ...existing } : null;
    setCanvas(existing?.state ?? EMPTY_STATE);
    setSaveStatus(key && !existing ? "unavailable" : "saved");
    setLoaded(true);

    const onPageHide = () => flush();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active.current = false;
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flush(false);
      opened.current = null;
    };
  }, [flush, key, setCanvas]);

  useEffect(() => {
    if (!loaded || !opened.current || opened.current.state === canvas) return;
    const timer = window.setTimeout(flush, SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canvas, flush, loaded]);

  return { canvas, canvasRef: latest, setCanvas, loaded, saveStatus };
}
