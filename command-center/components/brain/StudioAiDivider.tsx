"use client";

import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { useI18n } from "@/lib/i18n/context";

const MIN_WIDTH = 280;
const DEFAULT_WIDTH = 360;
const MAX_WIDTH = 520;

/** A desktop window splitter. Remember the requested width so resizing the window cannot overwrite it. */
export function StudioAiDivider({ layout, panelId, scope }: {
  layout: RefObject<HTMLDivElement | null>;
  panelId: string;
  scope: string;
}) {
  const { t, fmt } = useI18n();
  const [preferred, setPreferred] = useState(DEFAULT_WIDTH);
  const [maximum, setMaximum] = useState(MAX_WIDTH);
  const minimum = Math.min(MIN_WIDTH, maximum);
  const clamp = (n: number) => Math.max(minimum, Math.min(n, maximum));
  const width = clamp(preferred);
  const drag = useRef<{ id: number; x: number; width: number; previous: number } | null>(null);
  const storageKey = `ns.studio-ai.width:${scope}`;

  useLayoutEffect(() => {
    let saved = DEFAULT_WIDTH;
    try {
      const value = Number(sessionStorage.getItem(storageKey));
      if (Number.isInteger(value) && value >= MIN_WIDTH && value <= MAX_WIDTH) saved = value;
    } catch { /* The divider also works without storage. */ }
    setPreferred(saved);
  }, [storageKey]);

  useLayoutEffect(() => {
    const grid = layout.current;
    if (!grid) return;
    const measure = () => {
      const w = grid.getBoundingClientRect().width;
      if (w > 0) setMaximum(Math.min(MAX_WIDTH, Math.floor(w / 2)));
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(grid);
    return () => observer?.disconnect();
  }, [layout]);

  useLayoutEffect(() => {
    layout.current?.style.setProperty("--studio-ai-width", `${width}px`);
  }, [layout, width]);

  function remember(next: number) {
    setPreferred(next);
    try { sessionStorage.setItem(storageKey, String(next)); } catch { /* This visit still keeps the width. */ }
  }

  function update(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    const next = clamp(Math.round(start.width + event.clientX - start.x));
    if (done) {
      drag.current = null;
      if (next !== start.width) remember(next);
      else setPreferred(start.previous);
    } else setPreferred(next);
  }

  function cancel(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== e.pointerId) return;
    setPreferred(drag.current.previous);
    drag.current = null;
  }

  return (
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t.aiChat.shell.resize}
      aria-controls={panelId} aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width}
      aria-valuetext={fmt(t.aiChat.shell.panelWidth, { n: width })} title={t.aiChat.shell.resize}
      className="ns-ai-divider"
      onKeyDown={(e) => {
        let next: number;
        switch (e.key) {
          case "ArrowLeft": next = width - 16; break;
          case "ArrowRight": next = width + 16; break;
          case "Home": next = minimum; break;
          case "End": next = maximum; break;
          default: return;
        }
        e.preventDefault();
        remember(clamp(next));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 || e.isPrimary === false || drag.current) return;
        e.preventDefault();
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, width, previous: preferred };
      }}
      onPointerMove={(e) => update(e, false)} onPointerUp={(e) => update(e, true)}
      onPointerCancel={cancel} onLostPointerCapture={cancel} onDoubleClick={() => remember(DEFAULT_WIDTH)}
    />
  );
}
