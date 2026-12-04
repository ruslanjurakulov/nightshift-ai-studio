"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Publishes the real height of the app's sticky top bar as `--ns-shell-h` on
 * <html>, so the shell-wide `scroll-padding-top` (globals.css) keeps a control
 * focused by keyboard out from under the bar. The bar is not a fixed height (it
 * wraps on a phone, and a larger text size changes it), so it is measured. The
 * editor publishes its own `--ns-header-h` (useStickyOffsets); this one is the
 * shell's and is never removed by it.
 */
export function ShellOffsets() {
  const pathname = usePathname();

  useEffect(() => {
    const root = document.documentElement;
    const header = document.querySelector<HTMLElement>("header[data-customer-topbar], header[data-operator-topbar]");
    if (!header) return;
    const operatorTopbar = header.hasAttribute("data-operator-topbar");
    const measure = () => {
      const height = Math.ceil(header.getBoundingClientRect().height);
      // Leave room to read and reach page actions when the operator header wraps or text is enlarged.
      const sticky = !operatorTopbar || height <= window.innerHeight / 3;
      if (operatorTopbar) header.toggleAttribute("data-operator-topbar-sticky", sticky);
      root.style.setProperty("--ns-shell-h", `${sticky ? height : 0}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(header);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      header.removeAttribute("data-operator-topbar-sticky");
      root.style.removeProperty("--ns-shell-h");
    };
  }, [pathname]);
  return null;
}
