"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Share, SquarePlus } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { INSTALL_HINT_DELAY_MS, INSTALL_HINT_KEY, isIosSafari, isStandalone } from "@/lib/install-hint";
import { CUSTOMER_HOME, HOME, splitPath } from "@/lib/navigation";

/** Chromium's install prompt event; not in lib.dom. */
type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Route = "android" | "ios";

function seen(): boolean {
  try {
    return window.localStorage.getItem(INSTALL_HINT_KEY) !== null;
  } catch {
    // A private window may block storage. The mounted component still remembers the offer.
    return false;
  }
}

function remember() {
  try {
    window.localStorage.setItem(INSTALL_HINT_KEY, "1");
  } catch {
    /* a convenience, not a record */
  }
}

/**
 * A short, dismissible "Add Nightshift to your home screen" card for a signed-in phone or tablet.
 *
 * It is mounted by the signed-in layout only, so no public page carries it, and it renders nothing until it has
 * stayed on a signed-in start screen for the quiet delay. The card flows after the page content and appears once
 * per device. An Android offer can arrive on any app route; its native prompt stays available until Home can show it.
 */
export function InstallHint() {
  const { t } = useI18n();
  const pathname = usePathname();
  const { segments } = splitPath(pathname);
  const onStartPage = segments.length === 1 && [CUSTOMER_HOME, HOME].includes(`/${segments[0]}`);
  const [route, setRoute] = useState<Route | null>(null);
  const [visiblePath, setVisiblePath] = useState<string | null>(null);
  const shown = useRef(false);
  const prompt = useRef<InstallPromptEvent | null>(null);
  const card = useRef<HTMLElement>(null);

  const markSeen = useCallback(() => {
    if (shown.current) return;
    shown.current = true;
    remember();
  }, []);

  const close = useCallback(() => {
    const section = card.current;
    if (section?.contains(document.activeElement)) section.closest("main")?.focus({ preventScroll: true });
    markSeen();
    prompt.current = null;
    setVisiblePath(null);
  }, [markSeen]);

  useEffect(() => {
    const standalone = isStandalone(
      window.matchMedia("(display-mode: standalone)").matches,
      (navigator as Navigator & { standalone?: boolean }).standalone,
    );
    // A touch screen is the phone and the tablet; a mouse-and-keyboard desktop has the browser's own install button.
    const touch = window.matchMedia("(pointer: coarse)").matches;
    if (standalone || !touch || seen()) return;

    const onPrompt = (e: Event) => {
      e.preventDefault();
      if (shown.current) return;
      prompt.current = e as InstallPromptEvent;
      setRoute("android");
    };
    const onInstalled = () => {
      close();
      setRoute(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    if (isIosSafari(navigator.userAgent, navigator.maxTouchPoints)) setRoute("ios");
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [close]);

  useEffect(() => {
    setVisiblePath(null);
    if (!onStartPage || !route || shown.current) return;
    const timer = window.setTimeout(() => {
      if (seen()) return;
      setVisiblePath(pathname);
    }, INSTALL_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [onStartPage, pathname, route]);

  useEffect(() => {
    const section = card.current;
    if (!section) return;
    if (typeof IntersectionObserver === "undefined") {
      markSeen();
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry && entry.intersectionRatio >= 0.5 && card.current === section) {
        markSeen();
        observer.disconnect();
      }
    }, { threshold: 0.5 });
    observer.observe(section);
    return () => observer.disconnect();
  }, [visiblePath, markSeen]);

  if (!route || visiblePath !== pathname) return null;
  const h = t.installHint;

  async function add() {
    const event = prompt.current;
    close();
    if (!event) return;
    try {
      await event.prompt();
      await event.userChoice;
    } catch {
      /* the browser refused to prompt twice; the tip is already gone and will not return */
    }
  }

  return (
    <section ref={card} className="install-hint" data-install-hint={route} aria-labelledby="install-hint-title">
      <div className="install-hint-body">
        <span className="install-hint-icon" aria-hidden>
          {route === "ios" ? <Share className="size-5" /> : <SquarePlus className="size-5" />}
        </span>
        <div className="min-w-0">
          <p id="install-hint-title" className="install-hint-title">{h.title}</p>
          <p className="install-hint-text">{route === "ios" ? h.ios : h.android}</p>
        </div>
      </div>
      <div className="install-hint-actions">
        {route === "android" && (
          <button type="button" className="btn-primary" onClick={add}>
            {h.add}
          </button>
        )}
        <button type="button" className="btn-quiet" onClick={close}>
          {route === "ios" ? h.gotIt : h.notNow}
        </button>
      </div>
    </section>
  );
}
