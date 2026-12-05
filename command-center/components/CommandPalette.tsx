"use client";

import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { navigate } from "@/lib/editor-nav";
import { createClient } from "@/lib/supabase/client";
import { channelPath, orgWide, scopeQuery, type ChannelScope } from "@/lib/channels";
import { useI18n } from "@/lib/i18n/context";
import type { Dictionary } from "@/lib/i18n";
import { relativeTime } from "@/lib/format";
import { agentLabel } from "@/lib/agent-names";
import { useChannelPath } from "@/lib/channels-client";
import { ownerChannelHref } from "@/lib/owner-console/tool-routes";
import { uploadedOnly } from "@/lib/heldVideos";
import { useNavigation } from "@/components/navigation/NavigationProvider";
import { sectionAllowed, splitPath } from "@/lib/navigation";
import { useOverlay } from "@/components/a11y/useOverlay";
// The production pages' look (group G3), loaded app-wide from here because the palette is mounted by the layout.
import "@/app/(app)/app-pages-g3.css";

/** The palette's one command that is not a place: it has no href of its own. */
const BACK_ID = "a:back";

type NavKey = keyof Dictionary["nav"];
const NAV: { href: string; key: NavKey; hotkey?: string }[] = [
  { href: "/home", key: "home" },
  { href: "/command-center", key: "command", hotkey: "d" },
  { href: "/channels", key: "channels", hotkey: "h" },
  { href: "/studio", key: "studio" },
  { href: "/brain", key: "brain" },
  { href: "/research", key: "research" },
  // The Videos shelf itself: /videos is only a redirect to it now (lib/studioRoutes ZOMBIE_SECTIONS).
  { href: "/studio?shelf=videos", key: "videos", hotkey: "v" },
  { href: "/pipeline", key: "pipeline", hotkey: "p" },
  { href: "/agents", key: "agents" },
  { href: "/jobs", key: "jobs" },
  { href: "/topics", key: "topics" },
  { href: "/analytics", key: "analytics", hotkey: "a" },
  { href: "/measurement", key: "measure" },
  { href: "/portfolio", key: "portfolio" },
  { href: "/models", key: "models" },
  { href: "/margin", key: "margin" },
  { href: "/billing", key: "billing" },
  { href: "/credits", key: "credits" },
  { href: "/usage", key: "usage" },
  { href: "/feedback-loop", key: "feedback" },
  { href: "/intelligence-map", key: "intelligence", hotkey: "i" },
  { href: "/intelligence", key: "advisory" },
  { href: "/decisions", key: "decisions", hotkey: "c" },
  { href: "/learning", key: "learning", hotkey: "n" },
  { href: "/memory", key: "memory", hotkey: "m" },
  { href: "/autonomy", key: "autonomy", hotkey: "u" },
  { href: "/time-machine", key: "timeMachine", hotkey: "t" },
  { href: "/errors", key: "errors" },
  { href: "/logs", key: "logs", hotkey: "l" },
  { href: "/integrations", key: "integrations" },
  { href: "/getting-started", key: "onboarding" },
  { href: "/organization", key: "organization" },
  { href: "/marketing", key: "marketing" },
  { href: "/alerts", key: "alerts" },
  { href: "/audit", key: "audit" },
];

interface Item {
  id: string;
  section: "nav" | "videos" | "events";
  label: string;
  sub?: string;
  href: string;
  channelId?: string | null;
}

type VideoResult = { video_id: string; title: string | null; topic: string | null; channel_id: string | null };
type EventResult = { event_key: string; event: string; agent: string | null; ts: string; video_id: string | null; channel_id: string | null };
type SearchData = { scopeKey: string; videos: VideoResult[]; events: EventResult[]; failed: boolean };

function isTyping(el: EventTarget | null): boolean {
  const t = el as HTMLElement | null;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
}

/**
 * Command palette (Cmd/Ctrl+K) + G-then-key navigation + a shortcuts help
 * panel. Searches real videos and recent events (fetched lazily on open via the
 * authenticated browser client, so RLS applies). Mounted once in the app shell.
 */
export function CommandPalette({ scope, channelSlugs, operator = false, ownerCommand = false }: {
  scope: ChannelScope;
  channelSlugs?: Record<string, string>;
  operator?: boolean;
  ownerCommand?: boolean;
}) {
  // Only the places this viewer's rail offers; the layout would bounce the rest.
  const nav = useMemo(() => NAV.filter((n) => sectionAllowed(n.href.slice(1), operator)), [operator]);
  const router = useRouter();
  const { segments: [section] } = splitPath(usePathname());
  // Keep the creative editors' launcher and keyboard interactions intact.
  const readableSearch = !operator && !["studio", "editor", "create", "workflows", "character-studio", "ads"].includes(section);
  const { t, locale } = useI18n();
  // Navigation commands stay in the current channel. Search hits can belong to another channel in this workspace.
  const path = useChannelPath();
  const destination = useCallback((href: string, channelId?: string | null) => {
    const slug = channelId && channelSlugs && Object.hasOwn(channelSlugs, channelId) ? channelSlugs[channelId] : null;
    const workspaceHref = slug ? channelPath(slug, href) : path(href);
    return ownerCommand ? ownerChannelHref(workspaceHref) : workspaceHref;
  }, [channelSlugs, ownerCommand, path]);
  const { canGoBack, goBack } = useNavigation();
  const [open, setOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [data, setData] = useState<SearchData | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  const mousePosition = useRef<[number, number] | null>(null);
  const listId = useId();
  const helpRef = useRef<HTMLDivElement>(null);
  const helpTitleId = useId();

  // A workspace switch immediately hides the old results and cancels any read still in flight.
  const scopeKey = JSON.stringify(orgWide(scope));
  const searchData = data?.scopeKey === scopeKey ? data : null;

  useEffect(() => {
    if (!open || searchData) return;
    const supabase = createClient();
    const controller = new AbortController();
    const { signal } = controller;
    const current = JSON.parse(scopeKey) as ChannelScope;
    async function load() {
      const empty = { scopeKey, videos: [], events: [], failed: false };
      if (!supabase) {
        // No client means videos and events were never read: "no results" would be a guess.
        setData({ ...empty, failed: true });
        return;
      }
      try {
        const [videos, events] = await Promise.all([
          uploadedOnly(scopeQuery(supabase.from("videos").select("video_id,title,topic,channel_id"), current))
            .order("published_at", { ascending: false }).limit(50).abortSignal(signal),
          scopeQuery(supabase.from("system_events").select("event_key,event,agent,ts,video_id,channel_id"), current, { nullIsGlobal: true })
            .order("ts", { ascending: false }).limit(100).abortSignal(signal),
        ]);
        if (!signal.aborted) setData({ scopeKey, videos: videos.data ?? [], events: events.data ?? [], failed: !!(videos.error || events.error) });
      } catch {
        if (!signal.aborted) setData({ ...empty, failed: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [open, scopeKey, searchData]);

  const openPalette = useCallback(() => {
    setOpen(true);
    setQuery("");
    setActive(0);
  }, []);

  // Global hotkeys: Cmd/Ctrl+K, "?" for help, and G-then-key navigation.
  useEffect(() => {
    let pendingG = false;
    let gTimer: ReturnType<typeof setTimeout> | null = null;

    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        setQuery("");
        setActive(0);
        return;
      }
      if (isTyping(e.target)) return;
      if (e.key === "?") {
        e.preventDefault();
        setHelp((v) => !v);
        return;
      }
      if (pendingG) {
        const target = nav.find((n) => n.hotkey === e.key.toLowerCase());
        pendingG = false;
        if (gTimer) clearTimeout(gTimer);
        if (target) {
          e.preventDefault();
          // Out of (or into) the editor's project page by a full load (lib/editor-nav.ts).
          navigate(destination(target.href), router);
        }
        return;
      }
      if (e.key.toLowerCase() === "g") {
        pendingG = true;
        gTimer = setTimeout(() => (pendingG = false), 1400);
      }
    }
    function onOpenEvent() {
      openPalette();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("chronos:palette-open", onOpenEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("chronos:palette-open", onOpenEvent);
      if (gTimer) clearTimeout(gTimer);
    };
  }, [destination, nav, openPalette, router]);

  // Escape closes either dialog from anywhere inside it and hands focus back to
  // whatever opened it; the palette lands on its search field.
  useOverlay(open, { onClose: () => setOpen(false), container: paletteRef, initialFocus: inputRef });
  useOverlay(help, { onClose: () => setHelp(false), container: helpRef });
  useEffect(() => {
    if (!open) mousePosition.current = null;
  }, [open]);

  const navItems: Item[] = useMemo(
    () => nav.map((n) => ({ id: `n:${n.href}`, section: "nav" as const, label: t.nav[n.key], href: n.href })),
    [nav, t],
  );

  // Read on every render rather than memoised: whether there is anywhere to go
  // back to changes with each navigation, and nothing else would say so.
  const canBack = open && canGoBack();

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const back: Item[] = canBack ? [{ id: BACK_ID, section: "nav", label: t.navigation.back, href: "" }] : [];
    const base = [...back, ...navItems];
    if (!q) return base;
    const videos: Item[] = (searchData?.videos ?? []).map((video) => ({
      id: `v:${video.video_id}`, section: "videos", label: video.title ?? video.video_id,
      sub: video.topic ?? undefined, href: `/videos/${encodeURIComponent(video.video_id)}`, channelId: video.channel_id,
    }));
    const events: Item[] = (searchData?.events ?? []).map((event) => ({
      id: `e:${event.event_key}`, section: "events", label: event.event,
      sub: `${event.agent ? agentLabel(event.agent, t.ownerShell.agentNames) : t.common.system} · ${relativeTime(event.ts, locale)}`,
      href: event.video_id ? `/videos/${encodeURIComponent(event.video_id)}` : operator ? "/logs" : "/command-center",
      channelId: event.channel_id,
    }));
    return [...base, ...videos, ...events].filter((i) => i.label.toLowerCase().includes(q) || (i.sub ?? "").toLowerCase().includes(q)).slice(0, 40);
  }, [query, navItems, searchData, canBack, t, locale, operator]);

  const activeIndex = Math.min(active, Math.max(0, results.length - 1));
  const activeResult = readableSearch ? results[activeIndex]?.id : undefined;
  useEffect(() => {
    paletteRef.current?.querySelector('.g3-pal-list [data-active="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, activeResult, open]);

  function choose(item: Item) {
    setOpen(false);
    if (item.id === BACK_ID) goBack();
    else navigate(destination(item.href, item.channelId), router);
  }

  function onListKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(Math.min(activeIndex + 1, Math.max(0, results.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(Math.max(activeIndex - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[activeIndex]) choose(results[activeIndex]);
    }
  }

  const sectionLabel: Record<Item["section"], string> = {
    nav: t.ops.paletteNav,
    videos: t.ops.paletteVideos,
    events: t.ops.paletteEvents,
  };

  const Results = readableSearch ? "div" : "ul";
  const Notice = readableSearch ? "div" : "li";
  const rows = open && results.map((item, i) => {
    const row = {
      onClick: () => choose(item),
      className: "g3-pal-row",
      "data-active": i === activeIndex ? "true" : undefined,
    };
    const content = (
      <>
        <span className={readableSearch ? "g3-pal-label" : "min-w-0 truncate"}>{item.label}</span>
        {item.sub && <span className="g3-pal-sub">{item.sub}</span>}
      </>
    );
    return (
      <Fragment key={item.id}>
        {(i === 0 || results[i - 1].section !== item.section) && (
          <li role="presentation" aria-hidden={readableSearch || undefined} className="g3-pal-group">
            {sectionLabel[item.section]}
          </li>
        )}
        {readableSearch ? (
          <li
            {...row}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === activeIndex}
            onPointerMove={({ pointerType, clientX, clientY }) => {
              // Keyboard scrolling can put a row under a stationary pointer.
              const previous = mousePosition.current;
              if (pointerType === "mouse" && previous && (previous[0] !== clientX || previous[1] !== clientY)) setActive(i);
            }}
          >
            {content}
          </li>
        ) : (
          <li><button {...row} type="button" onMouseEnter={() => setActive(i)}>{content}</button></li>
        )}
      </Fragment>
    );
  });

  return (
    <>
      {open && (
        <div
          className="scrim-enter g3-pal-scrim"
          onClick={() => setOpen(false)}
          onPointerMove={readableSearch ? ({ pointerType, clientX, clientY }) => {
            if (pointerType === "mouse") mousePosition.current = [clientX, clientY];
          } : undefined}
        >
          <div
            ref={paletteRef}
            role="dialog"
            aria-modal="true"
            aria-label={t.ops.shortcutsPalette}
            tabIndex={-1}
            className="sheet-enter g3-pal"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="g3-pal-head">
              <Search aria-hidden className="size-[18px] shrink-0 text-[var(--color-muted)]" strokeWidth={1.9} />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
                onKeyDown={onListKey}
                placeholder={t.ops.palettePlaceholder}
                aria-label={t.ops.palettePlaceholder}
                role={readableSearch ? "combobox" : undefined}
                aria-expanded={readableSearch ? results.length > 0 : undefined}
                aria-controls={readableSearch ? listId : undefined}
                aria-autocomplete={readableSearch ? "list" : undefined}
                aria-activedescendant={activeResult ? `${listId}-${activeIndex}` : undefined}
                className="g3-pal-input"
              />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t.ops.shortcutsClose}
                className="sheet-close shrink-0"
              >
                ✕
              </button>
            </div>
            <Results className="g3-pal-list">
              {/* Shown before typing too: the pages listed below are not everything there is to find. */}
              {searchData?.failed && (
                <Notice className="g3-pal-empty flex flex-wrap items-center justify-center gap-2">
                  <span role="status">{t.ux.errorTitle}</span>
                  <button type="button" className="btn-quiet min-h-11" onClick={() => {
                    inputRef.current?.focus();
                    setData(null);
                  }}>{t.ux.errorRetry}</button>
                </Notice>
              )}
              {results.length === 0 && !searchData?.failed && (
                <Notice className="g3-pal-empty" role="status">{searchData ? t.ops.paletteNoResults : t.ux.loading}</Notice>
              )}
              {readableSearch ? (
                <ul id={listId} className="g3-pal-options" role="listbox" aria-label={t.ops.shortcutsPalette} hidden={results.length === 0}>
                  {rows}
                </ul>
              ) : rows}
            </Results>
            <div className="g3-pal-foot">{t.ops.paletteHint}</div>
          </div>
        </div>
      )}

      {help && (
        <div className="scrim-enter g3-pal-scrim" data-center="true" onClick={() => setHelp(false)}>
          <div
            ref={helpRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={helpTitleId}
            tabIndex={-1}
            className="sheet-enter g3-pal g3-help"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <h2 id={helpTitleId} className="t-panel">{t.ops.shortcutsTitle}</h2>
              <button
                type="button"
                onClick={() => setHelp(false)}
                aria-label={t.ops.shortcutsClose}
                className="sheet-close -mr-1 -mt-1 shrink-0"
              >
                ✕
              </button>
            </div>
            <dl className="mt-3 flex flex-col gap-2">
              {[
                { k: "⌘/Ctrl + K", v: t.ops.shortcutsPalette },
                { k: "G → D / V / A / P / L / I / T", v: t.ops.shortcutsGoto },
                { k: "?", v: t.ops.shortcutsHelp },
                { k: "Esc", v: t.ops.shortcutsClose },
              ].map((row) => (
                <div key={row.k} className="flex items-center justify-between gap-4">
                  <dd className="text-sm text-[var(--color-muted)]">{row.v}</dd>
                  <dt className="g3-kbd">{row.k}</dt>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </>
  );
}
