"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { StudioAiDivider } from "./StudioAiDivider";
import { REOPEN_STUDIO_AI } from "@/lib/brain/dock-nav";
import { useI18n } from "@/lib/i18n/context";

const DockContext = createContext<{
  panelId: string;
  closeButton: RefObject<HTMLButtonElement | null>;
  collapse: () => void;
  reveal: () => void;
} | null>(null);

export function useRevealStudioAi() {
  return useContext(DockContext)?.reveal;
}

export function StudioAiCollapseButton() {
  const dock = useContext(DockContext);
  const { t } = useI18n();
  if (!dock) return null;
  const label = t.aiChat.shell.collapse;
  return (
    <button ref={dock.closeButton} type="button" aria-label={label} data-tip={label}
      aria-expanded={true} aria-controls={dock.panelId} onClick={dock.collapse} className="chat-act shrink-0">
      <PanelLeftClose aria-hidden size={18} />
    </button>
  );
}

export function StudioAiDock({ panel, children, scope, entry, panelHidden, contentHidden, onCollapsedChange }: {
  panel: ReactNode;
  children: ReactNode;
  scope: string;
  entry: string | null;
  panelHidden?: boolean;
  contentHidden?: boolean;
  onCollapsedChange?: (collapsed: boolean, fromButton: boolean) => void;
}) {
  const { t } = useI18n();
  const panelId = useId();
  const preference = `ns.studio-ai.dock:${scope}`;
  const initialChatEntry = useRef(entry !== null);
  const [collapsed, setCollapsed] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const focusToggle = useRef(false);
  const layout = useRef<HTMLDivElement>(null);

  // Studio also writes ?brain after its first answer. That update belongs to the current visit and must not reopen a hidden dock.
  useEffect(() => {
    let closed = false;
    try {
      closed = !initialChatEntry.current && sessionStorage.getItem(preference) === "closed";
    } catch {
      // No stored preference if the browser blocked the read.
    }
    setCollapsed(closed);
    onCollapsedChange?.(closed, false);
  }, [onCollapsedChange, preference]);

  const lastEntry = useRef(entry);
  useEffect(() => {
    const previous = lastEntry.current;
    lastEntry.current = entry;
    if (entry !== "new" || previous === entry) return;
    setCollapsed(false);
    onCollapsedChange?.(false, false);
  }, [entry, onCollapsedChange]);

  function showCollapsed(next: boolean) {
    focusToggle.current = true;
    setCollapsed(next);
    onCollapsedChange?.(next, true);
    try {
      if (next) sessionStorage.setItem(preference, "closed");
      else sessionStorage.removeItem(preference);
    } catch {
      // The control still works when the browser does not allow storage.
    }
  }

  useLayoutEffect(() => {
    if (focusToggle.current) {
      focusToggle.current = false;
      (collapsed ? openButton : closeButton).current?.focus();
    }
  }, [collapsed]);

  return (
    <DockContext.Provider value={{ panelId, closeButton, collapse: () => showCollapsed(true), reveal: () => { if (collapsed) showCollapsed(false); } }}>
      <div ref={layout} className={collapsed ? "grid min-w-0 gap-1" : "ns-ai-split grid min-w-0 gap-4"}>
        {collapsed && (
          <button ref={openButton} id={REOPEN_STUDIO_AI} type="button"
            aria-expanded={false} aria-controls={panelId} aria-label={t.aiChat.shell.expand} title={t.aiChat.shell.expand}
            className="btn-quiet min-h-11 min-w-11 justify-self-start" onClick={() => showCollapsed(false)}>
            <PanelLeftOpen aria-hidden size={18} /> {t.aiChat.title}
          </button>
        )}
        <div id={panelId} hidden={collapsed || panelHidden} className="min-w-0">{panel}</div>
        {!collapsed && <StudioAiDivider layout={layout} panelId={panelId} scope={scope} />}
        <div hidden={contentHidden} className="min-w-0">{children}</div>
      </div>
    </DockContext.Provider>
  );
}
