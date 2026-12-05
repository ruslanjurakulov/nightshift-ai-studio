"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { SegmentedSwitch } from "@/components/ui/SegmentedSwitch";
import { StateBlock } from "@/components/states/StateBlock";
import { DEFAULT_RANGE, MAX_VIDEOS, RANGE_DAYS, type RangeDays } from "@/lib/resultsDashboard/aggregate";
import type { ChannelSummary, ResultsPayload } from "@/lib/resultsDashboard/payload";
import { Freshness, HistoryList, KpiRow, PlatformCards, TopVideos, VideoTable, type VideoSort } from "@/components/results/ResultsParts";

type ReportQuery = { channel: string | null; days: RangeDays };
type Reading = { query: ReportQuery; payload: ResultsPayload | null };
type VideoPaths = Readonly<Partial<Record<string, string>>>;

/** The answer is trusted only when it has the shape this page draws; anything else is an error, not an empty dashboard. */
export function isPayload(v: unknown): v is ResultsPayload {
  if (!v || typeof v !== "object") return false;
  const p = v as Record<string, unknown>;
  return (
    Array.isArray(p.channels) &&
    Array.isArray(p.videos) &&
    Array.isArray(p.history) &&
    Array.isArray(p.platforms) &&
    typeof p.kpis === "object" &&
    p.kpis !== null &&
    typeof p.freshness === "object" &&
    p.freshness !== null &&
    typeof p.sources === "object" &&
    p.sources !== null
  );
}

/**
 * The per-user results dashboard (NIGHTSHIFT_RESULTS_DASHBOARD, default off).
 *
 * One read, /api/results, repeated when the channel or the period changes. The page only draws what the server already
 * stored. While a different period loads, the last reading for that channel stays on screen, marked busy.
 */
export function ResultsDashboard({ initialChannel, videoPaths, channelsHref }: { initialChannel: string | null; videoPaths: VideoPaths; channelsHref: string }) {
  const { t, fmt } = useI18n();
  const r = t.resultsDashboard;
  const ids = useId();
  // null is "all channels"; a channel is always its id, so a channel literally called "all" cannot be mistaken for it.
  const [query, setQuery] = useState<ReportQuery>({ channel: initialChannel, days: DEFAULT_RANGE });
  const { channel, days } = query;
  const [sort, setSort] = useState<VideoSort>("views");
  const [reading, setReading] = useState<Reading | null>(null);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const statusRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    const { channel, days } = query;
    (async () => {
      try {
        const search = channel === null ? `range=${days}` : `channel=${encodeURIComponent(channel)}&range=${days}`;
        const res = await fetch(`/api/results?${search}`, { signal: ctrl.signal, headers: { accept: "application/json" } });
        if (ctrl.signal.aborted) return;
        if (res.status === 404 && channel !== null) {
          // The channel is not (or no longer) this workspace's: fall back to the whole workspace instead of an error.
          setQuery({ channel: null, days });
          return;
        }
        const body: unknown = await res.json().catch(() => null);
        if (ctrl.signal.aborted) return;
        if (!res.ok || !isPayload(body)) throw new Error("bad_answer");
        setChannels(body.channels);
        setReading({ query, payload: body });
      } catch {
        if (!ctrl.signal.aborted) setReading({ query, payload: null });
      }
    })();
    return () => ctrl.abort();
  }, [query]);

  // The Retry key disappears with the error block; focus moves to the status line so a keyboard or screen-reader user is not dropped on the page body.
  const retry = useCallback(() => {
    setQuery((current) => ({ ...current }));
    statusRef.current?.focus();
  }, []);
  const payload = reading?.query.channel === channel ? reading.payload : null;
  const busy = reading?.query !== query;
  const selected = payload?.channels.find((c) => c.id === payload.selected) ?? null;
  const rangeOptions = RANGE_DAYS.map((d) => ({ value: String(d), label: r.range[`d${d}` as "d7" | "d28" | "d90"] }));

  return (
    <div className="rd" aria-busy={busy}>
      <p className="rd-small">{r.firstVersion}</p>

      <div className="rd-controls">
        <label className="rd-field" htmlFor={`${ids}-channel`}>
          <span className="rd-label">{r.channelLabel}</span>
          <select id={`${ids}-channel`} className="ns-field" value={channel ?? ""} onChange={(e) => setQuery({ channel: e.target.value || null, days })}>
            <option value="">{r.allChannels}</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.connected ? c.name : fmt(r.channelDisconnected, { name: c.name })}
              </option>
            ))}
            {/* The selected channel must stay a valid option before the first answer arrives. */}
            {channel !== null && !channels.some((c) => c.id === channel) && <option value={channel}>{channel}</option>}
          </select>
        </label>
        <div className="rd-field">
          <span className="rd-label">{r.rangeLabel}</span>
          <SegmentedSwitch label={r.rangeLabel} options={rangeOptions} value={String(days)} onChange={(v) => setQuery({ channel, days: Number(v) as RangeDays })} />
        </div>
        <p className="rd-small rd-hint" role="status" tabIndex={-1} ref={statusRef}>
          {busy && payload ? r.updating : fmt(r.rangeHint, { days })}
        </p>
      </div>

      {!busy && !payload && (
        <StateBlock
          tone="fail"
          role="alert"
          title={r.errorTitle}
          actions={
            <button type="button" className="btn-quiet" onClick={retry}>
              {r.retry}
            </button>
          }
        >
          {r.errorBody}
        </StateBlock>
      )}

      {busy && !payload && (
        <div className="rd-skeleton" role="status" aria-label={r.loading}>
          <span className="rd-sr">{r.loading}</span>
          <div className="rd-skel" />
          <div className="rd-skel" />
          <div className="rd-skel rd-skel-tall" />
        </div>
      )}

      {payload && (
        <div className="rd-content">
          <Content
            payload={payload}
            disconnected={selected !== null && !selected.connected}
            sort={sort}
            onSort={setSort}
            videoPaths={videoPaths}
            channelsHref={channelsHref}
          />
        </div>
      )}
    </div>
  );
}

function Content({
  payload,
  disconnected,
  sort,
  onSort,
  videoPaths,
  channelsHref,
}: {
  payload: ResultsPayload;
  disconnected: boolean;
  sort: VideoSort;
  onSort: (s: VideoSort) => void;
  videoPaths: VideoPaths;
  channelsHref: string;
}) {
  const { t, fmt } = useI18n();
  const r = t.resultsDashboard;
  if (payload.channels.length === 0) {
    return (
      <StateBlock
        tone="idle"
        title={r.noChannelsTitle}
        actions={
          <Link href={channelsHref} className="btn-quiet">
            {r.openChannels}
          </Link>
        }
      >
        {r.noChannelsBody}
      </StateBlock>
    );
  }
  const none = payload.kpis.videos === 0;
  const unmeasured = payload.kpis.videos > 0 && payload.kpis.measured === 0;
  const scope = payload.selected === null ? r.scopeAll : (payload.channels.find((c) => c.id === payload.selected)?.name ?? payload.selected);
  return (
    <>
      {disconnected && <p className="rd-small" role="status">{r.disconnectedNote}</p>}
      <Freshness payload={payload} />
      {payload.truncated.snapshots && (
        <StateBlock tone="warn" role="status" compact>
          {r.snapshotsTruncated}
        </StateBlock>
      )}
      {none ? (
        <StateBlock tone="idle" title={r.emptyTitle}>
          {fmt(r.emptyBody, { scope, days: payload.rangeDays })}
        </StateBlock>
      ) : (
        <>
          {unmeasured && (
            <StateBlock tone="idle" role="status" compact title={r.noReadingsTitle}>
              {r.noReadingsBody}
            </StateBlock>
          )}
          <KpiRow kpis={payload.kpis} truncatedMax={payload.truncated.videos ? MAX_VIDEOS : null} />
          <TopVideos videos={payload.videos} />
          <VideoTable videos={payload.videos} sort={sort} onSort={onSort} videoPaths={videoPaths} />
          {payload.truncated.videos && <p className="rd-small">{fmt(r.videosTruncated, { max: MAX_VIDEOS })}</p>}
        </>
      )}
      <HistoryList entries={payload.history} truncated={payload.truncated.history} requests={payload.sources.requests} />
      <PlatformCards cards={payload.platforms} manageHref={channelsHref} />
    </>
  );
}
