"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** Refresh the current route while work is pending. Only reads from a visible tab count toward the limit. */
export function useRouteRefreshPolling(pending: boolean, intervalMs: number, checkLimit: number): boolean {
  const router = useRouter();
  const [gaveUp, setGaveUp] = useState(false);

  useEffect(() => {
    setGaveUp(false);
    if (!pending) return;
    let checks = 0;
    let timer: number | undefined;
    let nextReadAt = 0;

    function read() {
      if (document.visibilityState !== "visible") return;
      if (checks === checkLimit) {
        setGaveUp(true);
        return;
      }
      checks++;
      nextReadAt = performance.now() + intervalMs;
      router.refresh();
      timer = window.setTimeout(read, intervalMs);
    }

    function visibilityChanged() {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      const delay = nextReadAt - performance.now();
      if (delay <= 0) read();
      else timer = window.setTimeout(read, delay);
    }

    if (document.visibilityState === "visible") timer = window.setTimeout(read, intervalMs);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [pending, intervalMs, checkLimit, router]);

  return gaveUp;
}
