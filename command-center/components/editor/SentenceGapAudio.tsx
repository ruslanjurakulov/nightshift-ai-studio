"use client";

import { useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { isGapQuiet, silenceEnvelopeFor } from "@/lib/editorSilence";
import type { EditorAsset } from "@/lib/editor";

export function SentenceGapAudio({ asset, start, end }: {
  asset: EditorAsset; start: number; end: number;
}) {
  const w = useI18n().t.editor.core.sentencePlan;
  const [status, setStatus] = useState<"measuring" | "quiet" | "audible" | "unreadable" | null>(null);
  async function measure() {
    if (!asset.viewUrl) return;
    setStatus("measuring");
    try {
      const sound = await silenceEnvelopeFor(asset.id, asset.viewUrl, asset.durationS ?? null);
      const quiet = sound.status === "ready" ? isGapQuiet(sound, start, end) : null;
      setStatus(quiet === null ? "unreadable" : quiet ? "quiet" : "audible");
    } catch {
      setStatus("unreadable");
    }
  }
  return <div className="grid min-w-0 justify-items-start gap-1">
    <button type="button" className="btn-quiet min-h-11" onClick={measure} disabled={status === "measuring"}>{w.checkGap}</button>
    {status && <p role="status" className="m-0 text-sm">{w[status]}</p>}
  </div>;
}
