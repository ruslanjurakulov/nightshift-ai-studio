"use client";

import { useEffect, useState, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { useI18n } from "@/lib/i18n/context";

type Phase = "loading" | "ready" | "failed";

/** The main video may be paused at its first frame. Wait for decoded data, even when it never plays. */
export function PreviewFeedback({ video, still, children, onRetry }: {
  video: RefObject<HTMLVideoElement | null>;
  still: boolean;
  children: ReactNode;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  const [phase, setPhase] = useState<Phase>("loading");
  useEffect(() => {
    // A cached video can deliver loadeddata before hydration attaches the handlers.
    const el = video.current;
    if (el && !still) {
      if (el.error) setPhase("failed");
      else if (el.readyState >= 2) setPhase("ready");
    }
  }, [still, video]);

  if (still) return <>{children}</>;
  function mark(e: SyntheticEvent, state: Phase) {
    // The blur-fit backdrop is a second video. Only the main picture decides readiness.
    if (e.target === video.current) setPhase(state);
  }
  return (
    <div className="contents"
      onLoadStartCapture={(e) => mark(e, "loading")}
      onLoadedDataCapture={(e) => mark(e, "ready")}
      onCanPlayCapture={(e) => mark(e, "ready")}
      onErrorCapture={(e) => mark(e, "failed")}>
      {children}
      {phase !== "ready" && (
        <div className="editor-preview-message" data-phase={phase}>
          <p className="m-0" aria-live="polite">{phase === "failed" ? t.editor.core.previewFailed : t.editor.core.previewLoading}</p>
          {phase === "failed" && <button type="button" onClick={() => {
            setPhase("loading");
            onRetry();
          }}>{t.editor.core.retryPreview}</button>}
        </div>
      )}
    </div>
  );
}
