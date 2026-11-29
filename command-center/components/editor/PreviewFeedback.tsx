"use client";

import { useEffect, useState, type RefObject } from "react";
import { useI18n } from "@/lib/i18n/context";

type Phase = "loading" | "ready" | "failed";

/** Wait for the main video's decoded first frame, including when it stays paused. */
export function PreviewFeedback({ monitor, video, onRetry }: {
  monitor: RefObject<HTMLElement | null>;
  video: RefObject<HTMLVideoElement | null>;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>("loading");
  useEffect(() => {
    const box = monitor.current;
    if (!box) return;
    // Clip effects can replace the video element. Listen on the stable monitor and ignore overlays and blur backdrops.
    const update = (event: Event) => {
      if (event.target !== video.current) return;
      if (event.type === "error") setPhase("failed");
      else if (event.type === "loadstart") setPhase("loading");
      else setPhase("ready");
    };
    const events = ["loadstart", "loadeddata", "canplay", "error"];
    for (const event of events) box.addEventListener(event, update, true);
    // A cached video can deliver loadeddata before hydration attaches listeners.
    const el = video.current;
    if (el?.error) setPhase("failed");
    else if (el && el.readyState >= 2) setPhase("ready");
    return () => {
      for (const event of events) box.removeEventListener(event, update, true);
    };
  }, [monitor, video]);

  if (phase === "ready") return null;
  return (
    <div className="editor-preview-message" data-phase={phase}>
      <p className="m-0" aria-live="polite">{phase === "failed" ? t.editor.core.previewFailed : t.editor.core.previewLoading}</p>
      {phase === "failed" && <button type="button" onClick={() => {
        setPhase("loading");
        onRetry();
      }}>{t.editor.core.retryPreview}</button>}
    </div>
  );
}
