"use client";

import { useEffect } from "react";

/**
 * Publishes the real height of the app's sticky top bar as `--ns-shell-h` on
 * <html>, so the shell-wide `scroll-padding-top` (globals.css) keeps a control
 * focused by keyboard out from under the bar. The bar is not a fixed height (it
 * wraps on a phone, and a larger text size changes it), so it is measured. The
 * editor publishes its own `--ns-header-h` (useStickyOffsets); this one is the
 * shell's and is never removed by it.
 */
export function ShellOffsets() {
  useEffect(() => {
    const root = document.documentElement;
    const header = document.querySelector<HTMLElement>("header.sticky");
    if (!header) return;
    const customerTopbar = header.hasAttribute("data-customer-topbar");
    const measure = () => {
      const height = Math.ceil(header.getBoundingClientRect().height);
      const sticky = !customerTopbar || height <= window.innerHeight / 3;
      if (customerTopbar) header.toggleAttribute("data-customer-topbar-sticky", sticky);
      root.style.setProperty("--ns-shell-h", `${sticky ? height : 0}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(header);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      header.removeAttribute("data-customer-topbar-sticky");
      root.style.removeProperty("--ns-shell-h");
    };
  }, []);
  return null;
}
