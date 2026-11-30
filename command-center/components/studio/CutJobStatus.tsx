"use client";

import { Clapperboard } from "lucide-react";
import { useEffect, useState } from "react";
import { useChannelPath } from "@/lib/channels-client";
import { completedCutHref, sameVideoCut, type ClipReturnTarget } from "@/lib/creative/improve";
import { coerceJobs, failureReason, isActiveStatus, isUnsuccessful, statusView, type StudioJob } from "@/lib/creative/studio";
import { useI18n } from "@/lib/i18n/context";

/** A shared desk can have newer jobs from other people. Follow the acknowledged job by its own id. */
export function CutJobStatus({ initial, context }: {
  initial: StudioJob;
  context?: { project: string; target: ClipReturnTarget };
}) {
  const { t } = useI18n();
  const path = useChannelPath();
  const [job, setJob] = useState(initial);
  const [read, setRead] = useState<"ok" | "stale" | "gone">("ok");

  useEffect(() => {
    if (!isActiveStatus(initial.status)) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const res = await fetch(`/api/creative/jobs/${encodeURIComponent(initial.id)}`, { cache: "no-store", signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        if (res.status === 404) {
          setRead("gone");
          return;
        }
        if (!res.ok) throw new Error("Job unavailable");
        const [next] = coerceJobs([(await res.json())?.job]);
        if (ctrl.signal.aborted) return;
        if (!next || next.id !== initial.id || !sameVideoCut(next, initial.params)) throw new Error("Unexpected job");
        setJob(next);
        setRead("ok");
        if (!isActiveStatus(next.status)) return;
      } catch {
        if (ctrl.signal.aborted) return;
        setRead("stale");
      }
      timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [initial]);

  if (read === "gone") return <span>{t.regionEdit.jobGone}</span>;
  const href = completedCutHref(job, context?.project, context?.target);
  return (
    <span>
      {statusView(t, job.status).label}
      {read === "stale" && <> · {t.regionEdit.jobStale}</>}
      {isUnsuccessful(job.status) && <> · {failureReason(t, job)}</>}
      {href && (
        <span className="mt-2 flex">
          <a className="btn-primary min-h-11 w-full justify-center gap-2" href={path(href)}>
            <Clapperboard aria-hidden className="size-4 shrink-0" />
            {t.improveAi.reviewOriginalCut}
          </a>
        </span>
      )}
    </span>
  );
}
