"use client";

import { useContext, useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { I18nContext } from "@/lib/i18n/public-context";
import "./owner-table-scroll.css";

export function OwnerTableScroll({ caption, children, scrollRef, scrollClassName = "oc-table-wrap" }: {
  caption: string;
  children: ReactNode;
  scrollRef?: Ref<HTMLDivElement>;
  scrollClassName?: string;
}) {
  const id = useId();
  const i18n = useContext(I18nContext);
  const hint = i18n?.full ? i18n.t.ownerConsole.facts.tableScrollHint : undefined;
  const port = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useImperativeHandle(scrollRef, () => port.current!, []);

  useEffect(() => {
    const node = port.current;
    if (!node) return;
    const measure = () => setOverflow(node.scrollWidth > node.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // The data can widen or narrow the table without resizing its scrollport.
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => observer.disconnect();
  }, []);

  const described = overflow && Boolean(hint);
  return (
    <div className="oc-table-scroll">
      <p className="oc-table-scroll-hint" id={id} hidden={!described}>{hint}</p>
      <div ref={port} className={scrollClassName} role="region" aria-label={caption} aria-describedby={described ? id : undefined} tabIndex={0}>
        {children}
      </div>
    </div>
  );
}
