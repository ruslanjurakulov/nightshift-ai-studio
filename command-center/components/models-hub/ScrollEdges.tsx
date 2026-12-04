"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A horizontal scroll region whose frame says which edge still has content behind it (data-scroll-start / data-scroll-end),
 * so the stylesheet can draw an edge shadow there. The cue used to be background layers interpolating the panel token, and in
 * the dark theme that token is itself a gradient: the whole declaration was invalid and the table lost its cue. Attributes set
 * straight on the frame, not React state, so scrolling never re-renders the table.
 */
export function ScrollEdges({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const f = frame.current;
    const s = scroller.current;
    if (!f || !s) return;
    const update = () => {
      // One pixel of slack: a zoomed page reports fractional widths, and a cue that never clears at the end reads as "more".
      const more = s.scrollWidth - s.clientWidth;
      toggle(f, "data-scroll-start", s.scrollLeft > 1);
      toggle(f, "data-scroll-end", more > 1 && s.scrollLeft < more - 1);
    };
    update();
    s.addEventListener("scroll", update, { passive: true });
    // A phone turned sideways, or a table that grew, changes which edges overflow without any scroll.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    ro?.observe(s);
    window.addEventListener("resize", update);
    return () => {
      s.removeEventListener("scroll", update);
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  return (
    <div ref={frame} className="mh-scroll-frame">
      {/* A focusable scroll region: on a phone the table is wider than its card, and a keyboard must be able to scroll it. */}
      <div ref={scroller} className={className} tabIndex={0} role="region" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

function toggle(el: HTMLElement, name: string, on: boolean) {
  if (on) el.setAttribute(name, "");
  else el.removeAttribute(name);
}
