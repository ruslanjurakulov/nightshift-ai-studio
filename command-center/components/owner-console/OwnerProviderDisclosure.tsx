"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function OwnerProviderDisclosure({ label, children }: { label: string; children: ReactNode }) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const disclosure = details.current;
    const options = list.current;
    if (!open || !disclosure || !options) return;

    const viewport = window.visualViewport;
    const placeList = () => {
      const anchor = (options.offsetParent ?? disclosure).getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const header = disclosure.closest(".oc-root")?.querySelector(".oc-top")?.getBoundingClientRect();
      const visibleTop = header?.height ? Math.max(top, header.bottom) : top;
      const above = anchor.top - visibleTop - 16;
      const below = bottom - anchor.bottom - 16;
      const placeAbove = below < options.scrollHeight && above > below;
      disclosure.dataset.side = placeAbove ? "top" : "bottom";
      options.style.setProperty("--provider-picker-height", `${Math.max(0, placeAbove ? above : below)}px`);
    };
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !disclosure.contains(event.target)) disclosure.open = false;
    };

    placeList();
    window.addEventListener("resize", placeList);
    window.addEventListener("scroll", placeList, { passive: true });
    viewport?.addEventListener("resize", placeList);
    viewport?.addEventListener("scroll", placeList);
    document.addEventListener("pointerdown", closeOutside);
    return () => {
      window.removeEventListener("resize", placeList);
      window.removeEventListener("scroll", placeList);
      viewport?.removeEventListener("resize", placeList);
      viewport?.removeEventListener("scroll", placeList);
      document.removeEventListener("pointerdown", closeOutside);
    };
  }, [open]);

  return (
    <details
      ref={details}
      className="oc-provider-picker"
      onToggle={(event) => setOpen(event.currentTarget.open)}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.open = false;
        summary.current?.focus({ preventScroll: true });
      }}
    >
      <summary ref={summary} className="oc-tool">{label}<ChevronDown size={14} aria-hidden /></summary>
      <ul ref={list}>{children}</ul>
    </details>
  );
}
