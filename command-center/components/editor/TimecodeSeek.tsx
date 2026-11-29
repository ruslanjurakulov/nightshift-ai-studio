"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { formatTimecode } from "@/components/ui/Timecode";
import { useI18n } from "@/lib/i18n/context";
import "./timecode-seek.css";

/** A non-drop-frame HH:MM:SS:FF position in this project, bounded by the last displayed timecode. */
export function parseSeekTimecode(text: string, fps: number, total: number): number | null {
  if (!Number.isInteger(fps) || fps < 1 || fps > 100 || !Number.isFinite(total) || total <= 0) return null;
  const parts = /^(\d{1,2}):([0-5]\d):([0-5]\d):(\d{2})$/.exec(text.trim());
  if (!parts) return null;
  const [, h, m, s, f] = parts;
  if (Number(f) >= fps) return null;
  const frames = ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * fps + Number(f);
  return frames <= Math.floor(total * fps + 1e-9) ? Math.min(frames / fps, total) : null;
}

export function TimecodeSeek({ value, total, fps, onSeek }: {
  value: number;
  total: number;
  fps: number;
  onSeek: (seconds: number) => void;
}) {
  const { t, fmt } = useI18n();
  const copy = t.editor.core.timecode;
  const formatted = formatTimecode(value, "frames", { fps });
  const hintId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const editing = draft !== null;
  useLayoutEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [editing]);

  function close(restore: boolean) {
    restoreFocus.current = restore;
    setDraft(null);
    setInvalid(false);
  }

  function commit() {
    const seconds = parseSeekTimecode(draft ?? "", fps, total);
    if (seconds === null) {
      setInvalid(true);
      field.current?.focus();
      return;
    }
    onSeek(seconds);
    close(true);
  }

  const hint = fmt(copy.format, { end: formatTimecode(total, "frames", { fps }), lastFrame: fps - 1 });
  return (
    <span className="tc-seek" onBlur={(event) => {
      if (editing && !event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
      {draft === null ? (
        <button ref={trigger} type="button" className="tc-seek-open ns-tc"
          data-timecode-trigger=""
          title={copy.label} aria-label={fmt(copy.open, { time: formatted })}
          disabled={!Number.isFinite(total) || total <= 0}
          onClick={() => setDraft(formatted)}>{formatted}</button>
      ) : (
        <>
          <span className="tc-seek-row">
            <input ref={field} className="tc-seek-input" type="text" aria-label={copy.label}
              aria-describedby={hintId} aria-invalid={invalid || undefined} value={draft}
              dir="ltr" spellCheck={false} autoComplete="off" enterKeyHint="go"
              onChange={(event) => { setInvalid(false); setDraft(event.target.value); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Enter") commit();
                else close(true);
              }}
            />
            <button className="tc-seek-apply" type="button" aria-label={copy.apply} title={copy.apply}
              onMouseDown={(event) => event.preventDefault()} onClick={commit}>
              <Check aria-hidden size={16} />
            </button>
          </span>
          <span id={hintId} className={invalid ? "tc-seek-error" : "sr-only"} role={invalid ? "alert" : undefined}>{hint}</span>
        </>
      )}
    </span>
  );
}
