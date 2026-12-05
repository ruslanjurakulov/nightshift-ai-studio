"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { AlertTriangle, Download, Eye, FileText, Loader2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import {
  canRetryDownload,
  downloadRefusal,
  exportSubtitleUrl,
  libraryDownloadUrl,
  type DownloadRefusal,
} from "@/lib/libraryDownload";

type Kind = "original" | "captions";

/** A key that cannot be pressed reads as one: the shared button classes have no disabled look of their own. */
const OFF = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 disabled:cursor-not-allowed disabled:opacity-50";

/**
 * "Download original" and "Preview" of one library file, always as two
 * different addresses (lib/libraryDownload.ts), plus "Subtitles (SRT)" where
 * the export had captions or a film master names its own captions file.
 *
 * A download (original, SRT) is checked before the browser is sent: one
 * ranged byte of the same address, under the same session. A refusal then
 * reads as a sentence here instead of a saved file that holds a JSON error.
 * Preview is a plain link opened in a new tab (a check before it would make
 * the browser block the tab as a pop-up); a refusal there is a short page in
 * the reader's language from the route itself.
 *
 * While a check runs the keys are aria-disabled, not disabled: a disabled key
 * drops the keyboard to <body>, out of the Library's dialog. Reading only:
 * nothing here renders, queues or spends.
 */
export function AssetDownloads({
  assetId,
  preview,
  captions = false,
  captionExportId,
  width = null,
  height = null,
  compact = false,
  viewerScoped = false,
}: {
  assetId: string;
  /** "ready": the preview copy exists (a video's 480p proxy). "missing": it should exist and does not, so the button is
   *  shown disabled and says so. "none": this kind of file has no separate preview; no button. */
  preview: "ready" | "missing" | "none";
  /** Offer the SRT of the export's captions. "film": a film master's own captions file (S4 G3), served as SRT by the same
   *  address; its "none" is said as the film's, not an export's. */
  captions?: boolean | "film";
  /** Pin the subtitle to this finished export when used by the editor. */
  captionExportId?: string;
  width?: number | null;
  height?: number | null;
  /** Smaller buttons, for a card. */
  compact?: boolean;
  /** The viewer replaces these controls when the selected file changes. */
  viewerScoped?: boolean;
}) {
  const { t } = useI18n();
  const td = t.assetDownload;
  const here = usePathname();
  const id = useId();
  const pending = useRef<AbortController | null>(null);
  const keys = { original: useRef<HTMLButtonElement>(null), captions: useRef<HTMLButtonElement>(null) };
  const [state, setState] = useState<{ kind: Kind; busy: boolean; refusal: DownloadRefusal | null } | null>(null);

  useLayoutEffect(() => {
    if (viewerScoped) return () => pending.current?.abort();
  }, [viewerScoped]);

  const originalUrl = libraryDownloadUrl(assetId, "original");
  const previewUrl = libraryDownloadUrl(assetId, "preview");
  const captionsUrl = captionExportId ? exportSubtitleUrl(assetId, captionExportId, "srt") : libraryDownloadUrl(assetId, "captions");
  if (!originalUrl || !previewUrl) return null;

  async function save(kind: Kind, trigger: HTMLButtonElement) {
    const url = kind === "original" ? originalUrl : captionsUrl;
    // A second press before the first answer must not start a second download.
    if (pending.current || !url) return;
    const controller = new AbortController();
    pending.current = controller;
    // The retry button leaves the viewer as soon as its check starts.
    if (viewerScoped && document.activeElement === trigger) keys[kind].current?.focus();
    setState({ kind, busy: true, refusal: null });
    let refusal: DownloadRefusal | null = null;
    try {
      const res = await fetch(url, {
        headers: { Range: "bytes=0-0" },
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (res.ok) {
        await res.body?.cancel().catch(() => {});
        if (controller.signal.aborted) return;
        const a = document.createElement("a");
        a.href = url;
        a.rel = "noopener";
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        const body = (await res.json().catch(() => ({}))) as { error?: unknown };
        refusal = downloadRefusal(res.status, body.error);
      }
    } catch {
      refusal = "failed";
    } finally {
      pending.current = null;
    }
    if (controller.signal.aborted) return;
    setState({ kind, busy: false, refusal });
    if (!viewerScoped) keys[kind].current?.focus();
  }

  const btn = `${compact ? "btn-quiet min-h-11 text-xs" : "btn-quiet min-h-11 text-sm"} ${OFF}`;
  const primary = `${compact ? "btn-primary min-h-11 text-xs" : "btn-primary min-h-11 text-sm"} ${OFF}`;
  const anyBusy = Boolean(state?.busy);
  const working = (k: Kind) => state?.kind === k && state.busy;
  const refusal = state && !state.busy ? state.refusal : null;
  const which = state?.kind === "captions" ? td.captions : td.original;
  // A film master has no export: "This export has no subtitles" or "export it again" would name something that is not there.
  const filmCaptions = state?.kind === "captions" && captions === "film";
  const sentence = (r: DownloadRefusal) =>
    filmCaptions && r === "no_captions" ? td.noFilmCaptions : filmCaptions && r === "gone" ? td.filmCaptionsGone : td.errors[r];
  const describe = (suffix: string) => (compact ? undefined : `${id}-${suffix}`);

  return (
    <div className="flex min-w-0 flex-col gap-2" data-asset-downloads={assetId}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button
          ref={keys.original}
          type="button"
          className={`${primary} inline-flex items-center gap-1.5 max-sm:w-full max-sm:justify-center`}
          onClick={(event) => void save("original", event.currentTarget)}
          aria-disabled={anyBusy || undefined}
          aria-busy={working("original")}
          aria-describedby={describe("o")}
          data-download="original"
        >
          {working("original") ? (
            <Loader2 aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
          ) : (
            <Download aria-hidden className="size-4 shrink-0" />
          )}
          {/* The label stays while checking (the spinner says it), so the keys beside it do not jump. */}
          <span className="min-w-0 break-words">
            {td.original}
            {width && height ? <span className="whitespace-nowrap"> · {fmt(td.size, { w: width, h: height })}</span> : null}
          </span>
          {working("original") ? <span className="sr-only"> {td.checking}</span> : null}
        </button>
        {preview === "ready" ? (
          <a
            href={previewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`${btn} inline-flex items-center gap-1.5 no-underline`}
            aria-describedby={describe("p")}
            data-download="preview"
          >
            <Eye aria-hidden className="size-4 shrink-0" />
            {td.preview}
            <span className="sr-only"> {td.newTab}</span>
          </a>
        ) : preview === "missing" ? (
          <button
            type="button"
            className={`${btn} inline-flex items-center gap-1.5`}
            aria-disabled
            aria-describedby={`${id}-p`}
            data-download="preview"
          >
            <Eye aria-hidden className="size-4 shrink-0" />
            {td.preview}
          </button>
        ) : null}
        {captions && captionsUrl ? (
          <button
            ref={keys.captions}
            type="button"
            className={`${btn} inline-flex items-center gap-1.5`}
            onClick={(event) => void save("captions", event.currentTarget)}
            aria-disabled={anyBusy || undefined}
            aria-busy={working("captions")}
            data-download="captions"
          >
            {working("captions") ? (
              <Loader2 aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
            ) : (
              <FileText aria-hidden className="size-4 shrink-0" />
            )}
            {td.captions}
            {working("captions") ? <span className="sr-only"> {td.checking}</span> : null}
          </button>
        ) : null}
      </div>
      {compact ? (
        preview === "missing" ? (
          <span id={`${id}-p`} className="sr-only">
            {td.errors.no_preview}
          </span>
        ) : null
      ) : (
        <p className="m-0 break-words text-xs text-[var(--color-muted)]">
          <span id={`${id}-o`}>{td.originalHint}</span>{" "}
          {preview === "none" ? null : (
            <span id={`${id}-p`}>{preview === "ready" ? td.previewHint : td.errors.no_preview}</span>
          )}
        </p>
      )}
      <div role="status" aria-live="polite" className="min-w-0">
        {refusal ? (
          <div className="flex min-w-0 flex-col items-start gap-2" data-download-error={refusal}>
            <p className="m-0 flex min-w-0 items-start gap-2 break-words text-xs text-[var(--color-fail)]">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="font-semibold">{which}:</span> {sentence(refusal)}
              </span>
            </p>
            {canRetryDownload(refusal) && state ? (
              <button type="button" className={`${btn}`} onClick={(event) => void save(state.kind, event.currentTarget)}>
                {td.retry}
              </button>
            ) : refusal === "unauthorized" ? (
              <a className={`${btn} no-underline`} href={`/login?next=${encodeURIComponent(here || "/")}`}>
                {td.signIn}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
