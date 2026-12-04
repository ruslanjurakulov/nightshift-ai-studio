"use client";

import { Clapperboard } from "lucide-react";
import { useEffect, useState } from "react";
import { ClipRangePlayer } from "@/components/media/ClipRangePlayer";
import { useMediaUrls } from "@/components/studio-timeline/useTimelineData";
import { useChannelPath } from "@/lib/channels-client";
import { completedCutHref, editorCutParams, sameVideoCut, type ClipReturnTarget } from "@/lib/creative/improve";
import { coerceJobs, creditsLine, failureReason, isActiveStatus, isUnsuccessful, statusView, type StudioJob } from "@/lib/creative/studio";
import { useI18n } from "@/lib/i18n/context";

/** A shared desk can have newer jobs from other people. Follow the acknowledged job by its own id. */
export function CutJobStatus({ id, initial, context, receiptOrg, onPrepare }: {
  id: string;
  initial?: StudioJob;
  /** The full receipt shows the submitted instruction and billing for the current workspace. */
  receiptOrg?: string;
  onPrepare?: (job?: StudioJob) => void;
  context?: { project: string; target: ClipReturnTarget };
}) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [lastJob, setJob] = useState(initial);
  const [read, setRead] = useState<"ok" | "stale" | "gone">("ok");

  const project = context?.project;
  const target = context?.target;
  useEffect(() => {
    if (initial && !isActiveStatus(initial.status)) return;
    const expected = initial?.params ?? (project && target ? editorCutParams(project, target) : null);
    if (!expected) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch(`/api/creative/jobs/${encodeURIComponent(id)}`, { cache: "no-store", signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (res.status === 404) {
          setRead("gone");
          return;
        }
        if (!res.ok) throw new Error("Job unavailable");
        const row = (await res.json())?.job;
        const [next] = coerceJobs([row]);
        if (ctrl.signal.aborted) return;
        if (!next) throw new Error("Incomplete job");
        const matches = next.id === id && sameVideoCut(next, expected);
        if (receiptOrg && (!matches || row.org_id !== receiptOrg)) {
          setRead("gone");
          return;
        }
        if (!matches) throw new Error("Unexpected job");
        setJob(next);
        setRead("ok");
        if (!isActiveStatus(next.status)) return;
      } catch {
        if (ctrl.signal.aborted) return;
        setRead("stale");
      }
      timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [id, initial, receiptOrg, project, target]);

  const job = read === "gone" ? undefined : lastJob;
  const message = read === "gone" ? t.regionEdit.jobGone
    : read === "stale" ? t.regionEdit.jobUnreadable : t.regionEdit.jobLoading;
  const href = job ? completedCutHref(job, context?.project, context?.target) : null;
  return <>
    {job ? (
      <span>
        {receiptOrg && typeof job.params.prompt === "string" && (
          <span className="mb-2 block break-words whitespace-pre-wrap">{job.params.prompt}</span>
        )}
        <span>{statusView(t, job.status).label}</span>
        {receiptOrg && <span className="text-[var(--color-muted)]"> · {creditsLine(t, job, locale)}</span>}
        {read === "stale" && <> · {t.regionEdit.jobStale}</>}
        {isUnsuccessful(job.status) && <> · {failureReason(t, job)}</>}
        {href && receiptOrg && target && (
          <ResultPreview key={`${job.result_asset_ids[0]}:${previewAttempt}`} id={job.result_asset_ids[0]}
            seconds={target.outS - target.inS} retry={() => setPreviewAttempt(n => n + 1)} />
        )}
        {href && (
          <span className="mt-2 flex">
            <a className="btn-primary min-h-11 w-full justify-center gap-2" href={path(href)}>
              <Clapperboard aria-hidden className="size-4 shrink-0" />
              {t.improveAi.reviewOriginalCut}
            </a>
          </span>
        )}
      </span>
    ) : <span>{message}</span>}
    {onPrepare && (
      <span className="mt-3 block">
        <button type="button" className="btn-quiet min-h-11" onClick={() => onPrepare(job)}>
          {t.improveAi.newCutEdit}
        </button>
      </span>
    )}
  </>;
}

function ResultPreview({ id, seconds, retry }: { id: string; seconds: number; retry: () => void }) {
  const { t } = useI18n();
  const { urls } = useMediaUrls([id]);
  const asset = urls.get(id);
  const [failed, setFailed] = useState(false);
  if (!asset) return <span className="mt-3 block">{t.gen.sourceLoading}</span>;
  if (failed || asset.kind !== "video" || !asset.play) {
    return <span className="mt-3 flex flex-wrap items-center gap-2">
      {t.improveAi.previewFailed}
      <button type="button" className="btn-quiet min-h-11" onClick={retry}>
        {t.gen.sourceRetry}
      </button>
    </span>;
  }
  return <span className="mt-3 block">
    <ClipRangePlayer kind="video" label={t.improveAi.resultPreview} src={asset.play}
      start={0} end={Math.min(seconds, asset.durationS ?? seconds)} onError={() => setFailed(true)} />
  </span>;
}
