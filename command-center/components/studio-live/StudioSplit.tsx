"use client";

import { createContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n/context";
import { BRAIN_BRIEF_EVENT, BRAIN_RESET_EVENT, onBrainActivity, onBrainHandoff, type BrainPhase } from "@/lib/brain/canvas-events";
import { STUDIO_SPLIT } from "@/lib/brain/dock-nav";
import { StudioAiDock } from "@/components/brain/StudioAiDock";
import { StudioScenarioContext, type ScenarioOffer } from "./scenario-offer";
import { SegTabs, tabPanelProps } from "./SegTabs";
import { StudioReviewRegistration, type ChatReviewTarget } from "./price-review";

const NARROW = "(max-width: 1023px)";
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SplitTab = "chat" | "plan" | "canvas";
/**
 * Below 1024 px the Studio is one three-way tablist (Chat · Plan · My canvas); the Plan column then hides its own Plan / My canvas
 * switch and shows what the third tab says. Null at a desk, where the column keeps its own switch.
 */
export const StudioSplitContext = createContext<{
  tab: SplitTab;
  setTab: (t: SplitTab) => void;
  review: ChatReviewTarget | null;
  openReview: (sessionId: string) => void;
} | null>(null);

/**
 * The Studio page with Nightshift AI: the chat and the column beside it (PlanColumn). From 1024 px they sit side by side. Below, the
 * plan stacked under a full-height chat was never seen (Pixel H4), so they are tabs, one at a time, all kept mounted (a half typed
 * message, the plan's state and the person's canvas survive a switch).
 *
 * The first send of a conversation opens the plan; later sends do not, since the person may be typing a follow-up. A chip above the
 * chat says what the plan is doing and opens it; the Chat tab carries a dot when an answer lands while the person is elsewhere.
 * Only the current conversation's activity counts: another one's (a wait that outlived a New chat) moves nothing here.
 */
export function StudioSplit({
  chat,
  column,
  initialSession = null,
  dockScope,
  dockEntry = null,
  withCanvas = true,
}: {
  chat: ReactNode;
  column: ReactNode;
  initialSession?: string | null;
  dockScope: string;
  dockEntry?: string | null;
  withCanvas?: boolean;
}) {
  const { t } = useI18n();
  const p = t.studioLive.plan;
  const [narrow, setNarrow] = useState(false);
  const params = useSearchParams();
  // A refresh after Create (?brain=&film= of this conversation): the film is made on the Plan tab, so the page opens there (Pixel M5).
  const [tab, setTabState] = useState<SplitTab>(() => {
    const film = params?.get("film") ?? null;
    return initialSession && params?.get("brain") === initialSession && film && SESSION.test(film) ? "plan" : "chat";
  });
  const [phase, setPhase] = useState<BrainPhase | null>(null);
  const [hasPlan, setHasPlan] = useState(!!initialSession);
  const [unread, setUnread] = useState(false);
  const current = useRef<string | null>(initialSession);
  // A first send is under way: its "thinking" named no session, so its `end` may name the one the response made (or none).
  const firstSend = useRef(false);
  // Sessions whose activity arrived while not the current one (a wait that outlived a New chat): never a first send's own `end`.
  const foreign = useRef<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(false);
  const [review, setReview] = useState<ChatReviewTarget | null>(null);
  const focusReviewFor = useRef<string | null>(null);
  const chatPane = useRef<HTMLDivElement>(null);
  const [offer, setOffer] = useState<ScenarioOffer | null>(null);
  const scenarios = useMemo(() => ({ offer, setOffer }), [offer]);
  const shownTab = !withCanvas && tab === "canvas" ? "plan"
    : collapsed && tab === "chat" ? (!withCanvas || hasPlan || phase || offer ? "plan" : "canvas") : tab;
  const rootRef = useRef<HTMLDivElement>(null);
  const focusTab = useRef<SplitTab | null>(null);
  const tabRef = useRef(shownTab);
  tabRef.current = shownTab;
  const setTab = useCallback((next: SplitTab) => {
    if (tabRef.current !== next) {
      // The tab bar itself manages arrow-key focus. A button or composer inside a pane that closes needs a visible destination.
      const activePanel = document.activeElement?.closest('[role="tabpanel"]');
      focusTab.current = activePanel && rootRef.current?.dataset.tab && rootRef.current.contains(activePanel) ? next : null;
    }
    setTabState(next);
    if (next === "chat") setUnread(false);
  }, []);
  const onDockChange = useCallback((closed: boolean, fromButton: boolean) => {
    setCollapsed(closed);
    if (fromButton && !closed) setTab("chat");
  }, [setTab]);
  function openReview(sessionId: string) {
    focusReviewFor.current = sessionId;
    setTab("chat");
  }
  useLayoutEffect(() => {
    if (focusTab.current === shownTab) {
      focusTab.current = null;
      if (narrow && !focusReviewFor.current) document.getElementById(`${STUDIO_SPLIT}-tab-${shownTab}`)?.focus();
    }
    const sessionId = focusReviewFor.current;
    if (!sessionId || shownTab !== "chat" || collapsed) return;
    focusReviewFor.current = null;
    const target = review?.sessionId === sessionId && review.element.isConnected ? review.element : chatPane.current;
    target?.focus();
  }, [shownTab, collapsed, review, narrow]);
  // A URL change that did not come from the current turn drops the previous conversation's tab status.
  const brain = params?.get("brain") ?? null;
  const lastBrain = useRef(brain);
  useEffect(() => {
    const was = lastBrain.current;
    lastBrain.current = brain;
    if (was !== brain && brain !== current.current) {
      current.current = brain;
      setPhase(null);
      setHasPlan(!!brain);
      setUnread(false);
    }
  }, [brain]);
  const lastDockEntry = useRef(dockEntry);
  useEffect(() => {
    const previous = lastDockEntry.current;
    lastDockEntry.current = dockEntry;
    if (dockEntry === "new" && previous !== dockEntry) setTab("chat");
  }, [dockEntry, setTab]);
  useEffect(() => {
    const reset = () => {
      current.current = null;
      focusReviewFor.current = null;
      setPhase(null);
      setHasPlan(false);
      setTab("chat");
    };
    window.addEventListener(BRAIN_RESET_EVENT, reset);
    return () => window.removeEventListener(BRAIN_RESET_EVENT, reset);
  }, [setTab]);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const m = window.matchMedia(NARROW);
    setNarrow(m.matches);
    const on = () => setNarrow(m.matches);
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  useEffect(
    () =>
      onBrainActivity((a) => {
        if (a.action === "choose" && !a.replayed) {
          current.current = a.session_id;
          setHasPlan(true);
          setPhase(a.phase === "planning" ? "planning" : "thinking");
          return;
        }
        if (a.phase === "thinking" && !a.replayed) {
          current.current = a.session_id;
          firstSend.current = a.session_id === null;
          setPhase("thinking");
          if (a.session_id === null) {
            setHasPlan(false);
            setTab("plan");
          }
          return;
        }
        // The first send ended with no answer announced (an answer's brief names the session before its `end`): the panel's alert
        // is in the chat, so at 360px the person is taken back there rather than left on an empty plan (Probe on M1). Its session,
        // if the response made one, is the current one from now on.
        if (a.phase === "end" && firstSend.current && current.current === null && !(a.session_id && foreign.current.has(a.session_id))) {
          firstSend.current = false;
          current.current = a.session_id;
          setPhase(null);
          setTab("chat");
          return;
        }
        if (a.session_id !== current.current) {
          if (a.session_id) foreign.current.add(a.session_id);
          return;
        }
        if (a.phase === "end") firstSend.current = false;
        setPhase(a.phase === "end" ? null : a.phase);
      }),
    [setTab],
  );
  useEffect(() => {
    const on = (e: Event) => {
      const sid = (e as CustomEvent<{ session_id?: unknown }>).detail?.session_id;
      if (typeof sid !== "string" || !SESSION.test(sid)) return;
      current.current = sid;
      setHasPlan(true);
      // An answer landed: if the person is not in the chat, the Chat tab says so.
      if (tabRef.current !== "chat") setUnread(true);
    };
    window.addEventListener(BRAIN_BRIEF_EVENT, on);
    return () => window.removeEventListener(BRAIN_BRIEF_EVENT, on);
  }, []);
  // Create went through: the film is made on the Plan tab (the board in place of the old live page), so that is where the person is
  // taken, as the first send takes them to the plan. Another conversation's handoff moves nothing.
  useEffect(
    () =>
      onBrainHandoff((h) => {
        if (h.session_id !== current.current) return;
        setHasPlan(true);
        setTab("plan");
      }),
    [setTab],
  );

  const chip =
    narrow && shownTab === "chat" && (phase || hasPlan) ? (
      <button type="button" className="ds-chip studio-split-chip" onClick={() => setTab("plan")} data-testid="studio-plan-chip">
        {phase === "thinking" ? p.chip.planning : phase === "planning" ? p.chip.storyboard : p.chip.open}
      </button>
    ) : null;
  // Below 1024 px the chat fills the window from where it starts down to the app's tab bar: where it starts (under the banner, the
  // header, the tabs and the chip) is measured, as the canvas measures its own top (--cv-top), so the composer is never under the
  // tab bar (Pixel L-a: 78-82 px under it with a fixed guess).
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!narrow || !root) return;
    const size = () => {
      const dock = root.querySelector<HTMLElement>(".ns-ai-dock");
      if (dock) root.style.setProperty("--split-dock-top", `${Math.max(0, dock.getBoundingClientRect().top + window.scrollY)}px`);
    };
    size();
    window.addEventListener("resize", size);
    return () => window.removeEventListener("resize", size);
  }, [narrow, shownTab, phase, hasPlan]);
  // Plan and Canvas share a panel element. Name it after the active tab as the user navigates between them.
  const panelProps = (id: "chat" | "plan") => narrow ? tabPanelProps(STUDIO_SPLIT, id, id === "plan" && shownTab === "canvas" ? "canvas" : id) : {};
  return (
    <StudioScenarioContext.Provider value={scenarios}>
      <StudioSplitContext.Provider value={narrow ? { tab: shownTab, setTab, review, openReview } : null}>
        <div ref={rootRef} className="studio-split grid min-w-0 gap-4" data-tab={narrow ? shownTab : undefined} data-testid="studio-split">
          {!withCanvas && <h1 className="sr-only">{t.nav.nightshiftAi}</h1>}
          {narrow ? (
            <SegTabs
              items={[
                ...(collapsed ? [] : [{ id: "chat" as const, label: p.views.chat, dot: unread ? p.views.unread : undefined }]),
                { id: "plan" as const, label: p.views.plan },
                ...(withCanvas ? [{ id: "canvas" as const, label: p.canvas }] : []),
              ]}
              value={shownTab}
              onChange={setTab}
              label={p.views.label}
              idBase={STUDIO_SPLIT}
              // One tabpanel holds both the plan and the canvas (the column): "canvas" controls it too.
              panelFor={(id) => (id === "chat" ? "chat" : "plan")}
              className="cv-tok plan-switch studio-split-tabs"
              testIdBase="studio-tab"
            />
          ) : null}
          <StudioAiDock
            scope={dockScope}
            entry={dockEntry}
            onCollapsedChange={onDockChange}
            panelHidden={narrow && shownTab !== "chat"}
            contentHidden={narrow && shownTab === "chat"}
            panel={<StudioReviewRegistration.Provider value={narrow ? setReview : null}>
              <div ref={chatPane} {...panelProps("chat")} tabIndex={-1} className="studio-split-chat min-w-0">{chip}{chat}</div>
            </StudioReviewRegistration.Provider>}
          >
            <div {...panelProps("plan")} className="studio-split-plan min-w-0">{column}</div>
          </StudioAiDock>
        </div>
      </StudioSplitContext.Provider>
    </StudioScenarioContext.Provider>
  );
}
