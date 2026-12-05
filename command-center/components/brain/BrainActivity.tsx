"use client";

import { useState } from "react";
import { Activity, Coins, Eye, Film, Users } from "lucide-react";
import { formatDay } from "@/lib/date-format";
import { fmt } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/context";
import { formatNumber } from "@/lib/number-format";
import { netCredits, type BrainFacts, type ChannelRead, type DayPoint } from "@/lib/brain/dashboard";
import { BrainVideoLink } from "./BrainVideoLink";

export function BrainOverview({ facts, channel, channelStale = false }: {
  facts: BrainFacts | null;
  channel: ChannelRead;
  channelStale?: boolean;
}) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const c = td.overview;
  const known = channel.state === "ok" ? channel : null;
  const metrics = [
    { label: c.subscribers, value: known?.subscribers, state: known?.subscribersHidden ? td.hidden : null, icon: Users, color: "green", stale: channelStale },
    { label: c.views, value: known?.views, state: null, icon: Eye, color: "violet", stale: channelStale },
    { label: c.videos, value: facts?.videosTotal, state: null, icon: Film, color: "blue" },
    { label: c.credits, value: facts?.spendable, state: facts?.spendable === "exempt" ? c.exempt : null, icon: Coins, color: "green" },
  ];

  return (
    <dl className="brain-metrics">
      {metrics.map(({ label, value, state, icon: Icon, color, stale }) => (
        <div key={label} className="brain-card brain-metric" data-color={color}>
          <span className="brain-icon" aria-hidden><Icon size={19} /></span>
          <dt>{label}</dt>
          <dd data-known={typeof value === "number"}>
            {state ?? (typeof value === "number" ? formatNumber(value, locale) : td.unknown)}
            {stale && typeof value === "number" && (
              <span className="block text-xs font-normal leading-normal text-[var(--color-muted)]">{td.channel.lastReading}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CreditActivity({ daily }: { daily: readonly DayPoint[] }) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const label = td.credits;
  const n = (value: number) => formatNumber(value, locale);
  const date = (iso: string) => {
    const parsed = Date.parse(iso);
    return Number.isNaN(parsed) ? iso : formatDay(new Date(parsed), locale, "UTC");
  };
  if (!daily.length) return <p className="brain-chart-empty">{td.overview.noHistory}</p>;

  const max = Math.max(0, ...daily.map(({ credits }) => credits));
  const min = Math.min(0, ...daily.map(({ credits }) => credits));
  const scale = max - min;
  if (scale === 0) return <p className="brain-chart-empty">{td.overview.zeroNet}</p>;

  const baseline = (-min / scale) * 100;
  const total = netCredits(daily);
  const peak = daily.reduce((a, b) => a.credits >= b.credits ? a : b);
  const refund = daily.reduce((a, b) => a.credits <= b.credits ? a : b);
  // Give the zero label room when most credits fall on one side of the axis.
  const ticks = [...new Set([max, 0, min])].filter((tick) => tick === 0 || Math.abs(tick) / scale >= 0.2);

  return (
    <figure className="brain-chart">
      <figcaption>{label.trend}</figcaption>
      <div className="brain-chart-axes" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} className="brain-chart-tick" style={{ bottom: `${((tick - min) / scale) * 100}%` }}>{n(tick)}</span>
        ))}
        <div className="brain-credit-plot">
          <div className="brain-chart-baseline" style={{ bottom: `${baseline}%` }} />
          {daily.map(({ day, credits }) => (
            <div key={day} className="brain-credit-column" title={`${date(day)} · ${n(credits)}`}>
              <span data-refund={credits < 0} style={{
                bottom: `${credits < 0 ? ((credits - min) / scale) * 100 : baseline}%`,
                height: `${(Math.abs(credits) / scale) * 100}%`,
              }} />
            </div>
          ))}
        </div>
      </div>
      <div className="brain-chart-dates" aria-hidden="true">
        <span>{date(daily[0].day)}</span><span>{date(daily[daily.length - 1].day)}</span>
      </div>
      <p className="brain-chart-note"><strong>{fmt(label.trendTotal, { total: n(total) })}</strong></p>
      <ul className="brain-chart-legend">
        {peak.credits > 0 && <li>{fmt(label.trendPeak, { amount: n(peak.credits), day: date(peak.day) })}</li>}
        {refund.credits < 0 && (
          <li data-color="green">{fmt(label.trendRefund, { amount: n(-refund.credits), day: date(refund.day) })}</li>
        )}
      </ul>
      <details className="brain-chart-details">
        <summary>{td.overview.dailyValues}</summary>
        <dl>{daily.map(({ day, credits }) => (
          <div key={day}><dt><time dateTime={day}>{date(day)}</time></dt><dd>{n(credits)}</dd></div>
        ))}</dl>
      </details>
    </figure>
  );
}

export function BrainBar({ value, max }: { value: number | null; max: number }) {
  if (value === null) return null;
  const width = max > 0 ? Math.max(0, Math.min(value / max, 1)) * 100 : 0;
  return <div className="brain-bar" aria-hidden="true"><span style={{ width: `${width}%` }} /></div>;
}

function VideoActivity({ videos, videoHrefs }: {
  videos: BrainFacts["recentVideos"];
  videoHrefs: Readonly<Partial<Record<string, string>>>;
}) {
  const { t, locale } = useI18n();
  const c = t.brainDash.overview;
  const measured = videos.flatMap((video) => video.views === null ? [] : [{ ...video, views: video.views }])
    .sort((a, b) => b.views - a.views).slice(0, 5);
  const max = measured[0]?.views ?? 0;

  if (!measured.length) return <p className="brain-chart-empty">{c.noViews}</p>;

  return (
    <figure className="brain-chart">
      <figcaption>{c.videoScope}</figcaption>
      <ol className="brain-ranking brain-video-ranking" role="list">
        {measured.map((video) => {
          const href = Object.hasOwn(videoHrefs, video.videoId) ? videoHrefs[video.videoId] : undefined;
          const snapshot = video.snapshotDate ? Date.parse(video.snapshotDate) : NaN;
          return (
            <li key={video.videoId}>
              <div className="brain-ranking-label">
                <BrainVideoLink title={video.title ?? video.videoId} href={href} />
                <strong>{formatNumber(video.views, locale)}</strong>
              </div>
              <BrainBar value={video.views} max={max} />
              {video.snapshotDate && Number.isFinite(snapshot) && (
                <p className="brain-ranking-date">
                  <span>{c.snapshot}</span>
                  <time dateTime={video.snapshotDate}>{formatDay(new Date(snapshot), locale, "UTC")}</time>
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

export function BrainActivity({ facts, videoHrefs = {} }: {
  facts: BrainFacts;
  videoHrefs?: Readonly<Partial<Record<string, string>>>;
}) {
  const { t } = useI18n();
  const c = t.brainDash.overview;
  const exempt = facts.spendable === "exempt";
  const [selected, setSelected] = useState<"credits" | "videos">(exempt ? "videos" : "credits");
  const view = exempt ? "videos" : selected;

  return (
    <section className="brain-card" aria-labelledby="brain-activity-title">
      <header className="brain-card-header">
        <h2 id="brain-activity-title"><Activity size={16} aria-hidden />{c.activity}</h2>
        {!exempt && <div className="brain-segment" role="group" aria-label={c.activity}>
          <button type="button" aria-pressed={view === "credits"} onClick={() => setSelected("credits")}>{c.creditsTab}</button>
          <button type="button" aria-pressed={view === "videos"} onClick={() => setSelected("videos")}>{c.videosTab}</button>
        </div>}
      </header>
      {view === "credits" ? <CreditActivity daily={facts.daily} /> : <VideoActivity videos={facts.recentVideos} videoHrefs={videoHrefs} />}
    </section>
  );
}
