import { createClient } from "@/lib/supabase/server";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { ErrorState } from "@/components/ReadError";
import { EmptyState, StatCard } from "@/components/ui";
import { Section } from "@/components/g3/Section";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { getDictionary } from "@/lib/i18n/server";
import { PageHeader } from "@/components/PageHeader";
import { getChannelScope } from "@/lib/channels-server";
import { scopeQuery } from "@/lib/channels";
import { fmt } from "@/lib/i18n";
import type { SystemEventRow } from "@/lib/types";
import { JobStatusLamp, type JobStatus } from "@/components/jobs/JobStatusLamp";
import { JobIdentifier } from "@/components/jobs/JobIdentifier";
import { relativeTime, statusTone, storedMs } from "@/lib/format";
import "./job-queue.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const EVENT_LIMIT = 500;
type JobEvent = Pick<SystemEventRow, "job_id" | "video_id" | "agent" | "ts" | "status" | "event" | "duration_ms">;

interface DerivedJob {
  id: string;
  keyedBy: "job_id" | "video_id";
  status: JobStatus;
  agents: string[];
  events: number;
  latestEvent: string;
  firstRecordedAt: string | null;
  lastRecordedAt: string | null;
  durationMs: number | null;
}

function jobStatusFrom(status: JobEvent["status"]): JobStatus {
  const recorded = status?.trim().toLowerCase();
  switch (statusTone(recorded)) {
    case "run":
      return "RUNNING";
    case "fail":
      return "FAILED";
    case "ok":
      return "COMPLETED";
    default:
      return recorded === "queued" ? "QUEUED" : "UNKNOWN";
  }
}

function deriveJobs(events: JobEvent[]): DerivedJob[] {
  // A full window may have cut off older events: a job whose earliest event is the window's oldest one may have
  // started earlier, so a span measured from it would be a guess presented as a measurement.
  const windowFull = events.length >= EVENT_LIMIT;
  const windowTimes = events.map((e) => storedMs(e.ts)).filter((time) => time !== null);
  const windowOldest = windowFull && windowTimes.length ? Math.min(...windowTimes) : null;
  // Group by job_id when present; otherwise treat a video's run as one job
  // keyed by video_id. Events with neither key aren't jobs (they're system
  // passes) and are left out here.
  const groups = new Map<string, { keyedBy: "job_id" | "video_id"; rows: JobEvent[] }>();
  for (const e of events) {
    let key: string | null = null;
    let keyedBy: "job_id" | "video_id" = "job_id";
    if (e.job_id) {
      key = `job:${e.job_id}`;
      keyedBy = "job_id";
    } else if (e.video_id) {
      key = `vid:${e.video_id}`;
      keyedBy = "video_id";
    }
    if (!key) continue;
    const g = groups.get(key);
    if (g) g.rows.push(e);
    else groups.set(key, { keyedBy, rows: [e] });
  }

  const jobs: DerivedJob[] = [];
  for (const { keyedBy, rows } of groups.values()) {
    // rows are newest-first (query order).
    const latest = rows[0];
    const times = rows.map((r) => storedMs(r.ts)).filter((time) => time !== null);
    const first = times.length ? Math.min(...times) : null;
    const last = storedMs(latest.ts);
    const status = jobStatusFrom(latest.status);

    // Duration: prefer an explicit duration_ms on the latest event; else the
    // wall-clock span of the job's events when it's finished.
    let durationMs = latest.duration_ms ?? null;
    const startCutOff = windowOldest !== null && first !== null && first <= windowOldest;
    if (durationMs === null && !startCutOff && (status === "COMPLETED" || status === "FAILED") && first !== null && last !== null && last > first) {
      durationMs = last - first;
    }

    jobs.push({
      id: keyedBy === "job_id" ? (latest.job_id as string) : (latest.video_id as string),
      keyedBy,
      status,
      agents: Array.from(new Set(rows.map((r) => r.agent).filter((a): a is string => Boolean(a)))),
      events: rows.length,
      latestEvent: latest.event,
      firstRecordedAt: first === null ? null : new Date(first).toISOString(),
      lastRecordedAt: last === null ? null : new Date(last).toISOString(),
      durationMs,
    });
  }

  // Active (running) first, then failed, then by most recent activity.
  const rank: Record<JobStatus, number> = { RUNNING: 0, FAILED: 1, QUEUED: 2, COMPLETED: 3, UNKNOWN: 4 };
  return jobs.sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
    return (storedMs(b.lastRecordedAt) ?? Number.MIN_SAFE_INTEGER) - (storedMs(a.lastRecordedAt) ?? Number.MIN_SAFE_INTEGER);
  });
}

function durationLabel(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

async function readEvents(): Promise<JobEvent[] | null> {
  try {
    const [supabase, scope] = await Promise.all([createClient(), getChannelScope()]);
    if (!supabase) return null;
    const { data, error } = await scopeQuery(
      supabase.from("system_events").select("job_id, video_id, agent, ts, status, event, duration_ms"),
      scope, { nullIsGlobal: true },
    )
      .order("ts", { ascending: false })
      .limit(EVENT_LIMIT);
    return error || !Array.isArray(data) ? null : data;
  } catch {
    return null;
  }
}

export default async function JobsPage() {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const [{ t, locale }, events] = await Promise.all([getDictionary(), readEvents()]);
  const header = <PageHeader icon="jobs" title={t.jobs.title} titleFocusId="jobs-heading" subtitle={t.jobs.subtitle} />;
  if (events === null) {
    return (
      <div className="rhythm ns-open">
        {header}
        <ErrorState message={t.jobs.dbErr} retryFocusId="jobs-heading" />
      </div>
    );
  }

  const jobs = deriveJobs(events);
  const running = jobs.filter((j) => j.status === "RUNNING").length;
  const failed = jobs.filter((j) => j.status === "FAILED").length;
  const completed = jobs.filter((j) => j.status === "COMPLETED").length;

  return (
    <div className="rhythm ns-open stagger-enter">
      {header}

      <div className="g3-figures [overflow-wrap:anywhere]">
        <StatCard label={t.jobs.jobs} value={<AnimatedNumber value={jobs.length} />} sub={fmt(t.jobs.jobsSub, { n: EVENT_LIMIT })} />
        <StatCard label={t.jobs.running} value={<AnimatedNumber value={running} />} tone={running ? "run" : "idle"} sub={running ? t.jobs.inProgress : t.jobs.noneActive} />
        <StatCard label={t.jobs.failed} value={<AnimatedNumber value={failed} />} tone={failed ? "fail" : "ok"} sub={failed ? t.jobs.needsAttention : t.jobs.none} />
        <StatCard label={t.jobs.completed} value={<AnimatedNumber value={completed} />} tone="ok" sub={t.jobs.finishedOk} />
      </div>

      <Section title={t.jobs.panel} desk>
        {jobs.length === 0 ? (
          <EmptyState>{t.jobs.empty}</EmptyState>
        ) : (
          <>
            <table className="g3-table" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">{t.jobs.thJob}</th>
                  <th scope="col" role="columnheader">{t.jobs.thAgents}</th>
                  <th scope="col" role="columnheader">{t.jobs.thLatest}</th>
                  <th scope="col" role="columnheader">{t.jobs.thStarted}</th>
                  <th scope="col" role="columnheader">{t.jobs.thCompleted}</th>
                  <th scope="col" role="columnheader">{t.jobs.thDuration}</th>
                  <th scope="col" role="columnheader">{t.jobs.thStatus}</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {jobs.map((j) => (
                  <tr key={`${j.keyedBy}-${j.id}`} role="row">
                    <td className="g3-cell-main" role="cell" data-label={t.jobs.thJob}>
                      <JobIdentifier value={j.id} />
                      <div className="g3-sub">{j.keyedBy === "job_id" ? t.jobs.byJobId : t.jobs.byVideo}</div>
                    </td>
                    <td role="cell" data-label={t.jobs.thAgents}>
                      <div className="tnum text-sm text-[var(--color-primary)]">
                        {j.agents.length ? j.agents.join(", ") : t.common.system}
                      </div>
                      <div className="tnum g3-sub">{fmt(t.jobs.eventsN, { n: j.events })}</div>
                    </td>
                    <td className="tnum g3-sub" role="cell" data-label={t.jobs.thLatest}>{j.latestEvent}</td>
                    <td className="tnum g3-sub" role="cell" data-label={t.jobs.thStarted}>{j.firstRecordedAt ? relativeTime(j.firstRecordedAt, locale) : t.common.dash}</td>
                    <td className="tnum g3-sub" role="cell" data-label={t.jobs.thCompleted}>
                      {j.lastRecordedAt ? relativeTime(j.lastRecordedAt, locale) : t.common.dash}
                    </td>
                    <td className="tnum g3-sub" role="cell" data-label={t.jobs.thDuration}>{j.durationMs === null ? t.common.dash : durationLabel(j.durationMs)}</td>
                    <td className="g3-cell-status" role="cell" data-label={t.jobs.thStatus}>
                      <JobStatusLamp status={j.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="g3-sub tnum">{t.jobs.readOnly}</p>
          </>
        )}
      </Section>
    </div>
  );
}
