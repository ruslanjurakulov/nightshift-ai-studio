"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { ArrowUp } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";

/** Past two screens, the header is far enough away to want a shortcut back. */
const SHOW_AFTER = 2;
/** The floating shortcut appears after scrolling back up by this many pixels. */
const UP_BY = 24;

/**
 * Back to the top of a long page (logs, the audit trail, a video's detail).
 *
 * The floating shortcut shows after scrolling back up. On ordinary phone
 * pages the docked shortcut sits at the foot of the page and can be used
 * when the reader reaches it.
 *
 * Hidden means invisible and unclickable, not gone: it stays in the tab order
 * and the accessibility tree, so Tab or End at the bottom of a page still reaches
 * it, and focusing it shows it (`.scroll-top[data-hidden]:focus-visible`).
 *
 * `dock` is for a phone layout that has the bottom tab bar: the button then
 * sits above the bar (see `.scroll-top[data-dock]`) rather than over a tab.
 */
export function ScrollToTop({ dock = false }: { dock?: boolean }) {
  const { t } = useI18n();
  const [position, setPosition] = useState<"near-top" | "reading" | "returning">("near-top");

  useEffect(() => {
    let frame = 0;
    let last = window.scrollY;
    let up = 0;
    function update() {
      frame = 0;
      const y = window.scrollY;
      if (y < last) up += last - y;
      else if (y > last) up = 0;
      last = y;
      setPosition(y <= window.innerHeight * SHOW_AFTER ? "near-top" : up >= UP_BY ? "returning" : "reading");
    }
    function onScroll() {
      if (!frame) frame = window.requestAnimationFrame(update);
    }
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  function toTop(event: MouseEvent<HTMLButtonElement>) {
    if (getComputedStyle(event.currentTarget).position === "absolute") {
      document.getElementById("main")?.focus({ preventScroll: true });
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
  }

  return (
    <button
      type="button"
      onClick={toTop}
      aria-label={t.navigation.scrollTop}
      title={t.navigation.scrollTop}
      data-hidden={position === "returning" ? undefined : "true"}
      data-deep={position === "near-top" ? undefined : "true"}
      data-dock={dock ? "true" : undefined}
      className="scroll-top"
    >
      <ArrowUp aria-hidden className="size-[18px]" />
    </button>
  );
}
