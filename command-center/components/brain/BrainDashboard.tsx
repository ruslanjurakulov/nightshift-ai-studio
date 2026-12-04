"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowUpRight, Clock3, Coins, Database, Film, Radio, RefreshCw, Sparkles, type LucideIcon } from "lucide-react";
import { BrainActivity, BrainBar, BrainOverview } from "./BrainActivity";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { formatNumber } from "@/lib/number-format";
import { formatDay, formatDayTime } from "@/lib/date-format";
import { pluralText, type PluralForms } from "@/lib/plural";
import { ReadRetryButton } from "@/components/ReadError";
import { StateBlock } from "@/components/states/StateBlock";
import { LocalTime } from "@/components/ui/LocalTime";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import {
  QUESTIONS_THEME,
  SPEND_TOOLS,
  forecast,
  minutesAgo,
  usedShare,
  warnUsed,
  type BrainFacts,
  type BrainFactsRead,
  type BrainProjectRead,
  type ChannelRead,
} from "@/lib/brain/dashboard";

/** The minute hand: "fetched N min ago" stays true while the page is open, without a reload. It starts at the server's
 *  render time so the first paint matches the server's HTML (no hydration mismatch), then follows the clock. */
function useNow(start: string): number {
  const [now, setNow] = useState(() => {
    const t = Date.parse(start);
    return Number.isNaN(t) ? 0 : t;
  });
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  return now;
}

/** The app's own formatters: raw Intl renders Uzbek differently in Node and Chromium, which is a hydration mismatch. */
function useFormat(locale: string) {
  const n = (v: number, maxFraction = 2) => formatNumber(v, locale, maxFraction);
  const date = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isNaN(t) ? iso : formatDay(new Date(t), locale, "UTC");
  };
  return { n, date };
}

/** The plural form by the count, the count itself in the app's number format (pluralText alone writes a bare 12345). */
function viewsText(forms: PluralForms, v: number, locale: string): string {
  const shell = Object.fromEntries(Object.entries(forms).map(([k, f]) => [k, f.replace("{n}", "{count}")])) as PluralForms;
  return fmt(pluralText(shell, v, locale), { count: formatNumber(v, locale) });
}

/** An unknown or hidden figure is a word, not a number: small and muted, so it never reads as a measurement. */
function Missing({ children }: { children: React.ReactNode }) {
  return <span className="text-sm font-normal text-[var(--color-muted)]">{children}</span>;
}

/** Every number read from somewhere else says when it was read. */
function Fetched({ iso, now }: { iso: string | null; now: number }) {
  const { t } = useI18n();
  const td = t.brainDash;
  const m = minutesAgo(iso, now);
  return (
    <span className="inline-flex items-center gap-1 text-xs text-[var(--color-muted)]" data-fetched={m ?? "unknown"}>
      <Clock3 aria-hidden className="size-3.5" />
      {m === null ? td.fetchedUnknown : m === 0 ? td.fetchedNow : fmt(td.fetched, { n: m })}
    </span>
  );
}

function Card({ title, icon: Icon, right, children }: { title: string; icon: LucideIcon; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="brain-card" aria-label={title}>
      <header className="brain-card-header">
        <h2><Icon aria-hidden size={16} />{title}</h2>
        {right}
      </header>
      {children}
    </section>
  );
}

function Figure({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="brain-figure">
      <div className="brain-figure-label">{label}</div>
      <div className="brain-figure-value">{value}</div>
      {sub ? <div className="text-xs text-[var(--color-muted)]">{sub}</div> : null}
    </div>
  );
}

function Note({ tone = "muted", children }: { tone?: "muted" | "warn" | "fail"; children: React.ReactNode }) {
  const color = tone === "warn" ? "var(--color-warn)" : tone === "fail" ? "var(--color-fail)" : "var(--color-muted)";
  return (
    <p className="m-0 flex min-w-0 items-start gap-2 break-words text-sm" style={{ color }}>
      {tone !== "muted" ? <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" /> : null}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

type RefreshResult =
  | { state: "idle" | "busy" | "limit" | "forbidden" | "not_connected" | "failed" }
  | { state: "asked"; revision: string | null }
  | { state: "recent"; nextAt: number | null };

const REFRESH_POLL_MS = 15_000;
const REFRESH_POLL_LIMIT = 20;

/** Queue one request. While it runs, read the dashboard again without making any more requests to the worker. */
function RefreshKey({ channelId, canRefresh, refreshing, revision, readInterrupted }: {
  channelId: string;
  canRefresh: boolean;
  refreshing: boolean;
  revision: string | null;
  readInterrupted: boolean;
}) {
  const { t, locale } = useI18n();
  const tc = t.brainDash.channel;
  const router = useRouter();
  const busy = useRef(false);
  const [result, setResult] = useState<RefreshResult>({ state: "idle" });
  const [gaveUp, setGaveUp] = useState(false);
  const [checking, startCheck] = useTransition();
  const state = result.state === "asked" && result.revision !== revision ? "idle" : result.state;
  const pending = refreshing || state === "asked";
  const nextAt = result.state === "recent" ? result.nextAt : null;

  useEffect(() => {
    if (!pending || readInterrupted) return;
    setGaveUp(false);
    let checks = 0;
    const timer = setInterval(() => {
      if (++checks > REFRESH_POLL_LIMIT) {
        clearInterval(timer);
        setGaveUp(true);
        return;
      }
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_POLL_MS);
    return () => clearInterval(timer);
  }, [pending, readInterrupted, router]);

  useEffect(() => {
    if (nextAt === null) return;
    const timer = setTimeout(() => {
      setResult((current) => current.state === "recent" && current.nextAt === nextAt ? { state: "idle" } : current);
    }, Math.max(0, nextAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextAt]);

  async function ask() {
    if (busy.current) return;
    busy.current = true;
    setResult({ state: "busy" });
    try {
      const res = await fetch("/api/brain/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel_id: channelId }),
      });
      const body = (await res.json().catch(() => ({}))) as { status?: string; error?: string; next_at?: string };
      if (res.ok) {
        const timestamp = typeof body.next_at === "string" ? Date.parse(body.next_at) : NaN;
        setResult(body.status === "recent"
          ? { state: "recent", nextAt: Number.isFinite(timestamp) ? timestamp : null }
          : { state: "asked", revision });
        router.refresh();
      } else {
        setResult({ state: body.error === "daily_limit" ? "limit"
          : body.error === "forbidden" ? "forbidden"
          : body.error === "not_connected" ? "not_connected"
          : "failed" });
      }
    } catch {
      setResult({ state: "failed" });
    } finally {
      busy.current = false;
    }
  }
  // Below editor the route refuses (S10's 42501), so the key is not offered; the sentence says who can ask.
  if (!canRefresh) return <p className="m-0 text-xs text-[var(--color-muted)]">{tc.refreshForbidden}</p>;
  const checkOnly = readInterrupted || (pending && gaveUp);
  const cannotAsk = (state === "recent" && nextAt !== null) ||
    state === "limit" || state === "forbidden" || state === "not_connected";
  const loading = checking || state === "busy";
  const blocked = loading || (!checkOnly && (pending || cannotAsk));
  const bad = state === "failed" || state === "limit" || state === "forbidden" || state === "not_connected";
  const next = nextAt === null ? null : formatDayTime(new Date(nextAt), locale);
  const message =
    checkOnly && pending ? tc.refreshCheckPaused
    : state === "asked" && !refreshing ? tc.refreshAsked
    : state === "recent" ? (next ? fmt(tc.refreshRecentUntil, { time: next }) : tc.refreshRecent)
    : state === "not_connected" ? tc.notConnected
    : state === "limit" ? tc.budget
    : state === "forbidden" ? tc.refreshForbidden
    : state === "failed" ? tc.refreshFailed
    : "";
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <button
        type="button"
        className="btn-quiet min-h-11 text-sm aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
        // aria-disabled, not disabled: a disabled button drops keyboard focus to <body>. The busy ref and this guard refuse
        // the second press instead.
        onClick={() => {
          if (blocked) return;
          if (checkOnly) startCheck(() => router.refresh());
          else void ask();
        }}
        aria-disabled={blocked}
        aria-busy={loading}
        data-refresh={state}
      >
        <RefreshCw aria-hidden className={`size-4 shrink-0 ${loading ? "motion-safe:animate-spin" : ""}`} />
        {checkOnly ? (checking ? tc.refreshChecking : tc.refreshCheck) : tc.refresh}
      </button>
      <span
        role="status"
        aria-live="polite"
        className="inline-flex items-start gap-1.5 text-xs"
        style={{ color: state === "failed" ? "var(--color-fail)" : bad ? "var(--color-warn)" : "var(--color-muted)" }}
      >
        {bad ? <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : null}
        {message}
      </span>
    </div>
  );
}

/** "Try again" re-reads the page on the server; it asks nothing else. */
function RetryKey() {
  const { t } = useI18n();
  const router = useRouter();
  return (
    <button type="button" className="btn-quiet min-h-11 text-sm" onClick={() => router.refresh()}>
      <RefreshCw aria-hidden className="size-4" />
      {t.brainDash.retry}
    </button>
  );
}

function ChannelCard({ read, now, canRefresh, researchHref, readInterrupted }: {
  read: ChannelRead;
  now: number;
  canRefresh: boolean;
  researchHref: string | null;
  readInterrupted: boolean;
}) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const tc = td.channel;
  const c = td.overview;
  const path = useChannelPath();
  const { n, date } = useFormat(locale);
  const fetchedAt = "fetchedAt" in read ? read.fetchedAt : null;
  const channelId = read.state !== "failed" && "channelId" in read ? read.channelId : null;
  const refreshing = read.state === "refreshing" || (read.state === "ok" && read.refreshing === true);
  const revision = ("requestFinishedAt" in read ? read.requestFinishedAt : null) ?? fetchedAt;
  const missing = (v: number | null) => (v === null ? <Missing>{td.unknown}</Missing> : n(v));
  const attention = readInterrupted || read.state === "failed" || read.state === "not_connected" || read.state === "budget_exhausted" ||
    read.state === "not_enabled" || ("remedy" in read && read.remedy !== null);
  const status = attention ? c.attention : refreshing ? c.updating : read.state === "ok" ? c.ready : read.state === "pick_channel" ? c.choose : c.waiting;
  const tone = attention ? "warn" : refreshing ? "pending" : read.state === "ok" ? "ok" : "idle";
  const gained = read.state === "ok" ? read.analytics?.subsGained ?? null : null;
  const lost = read.state === "ok" ? read.analytics?.subsLost ?? null : null;
  const maxChange = Math.max(gained ?? 0, lost ?? 0);
  const net = gained !== null && lost !== null ? gained - lost : null;
  const connect = (
    <Link href={path("/channels")} className="btn-quiet min-h-11 text-sm no-underline">
      {tc.connect}
    </Link>
  );
  return (
    <Card title={c.monitoring} icon={Radio} right={<span className="brain-status" data-tone={tone}>{status}</span>}>
      <div className="brain-reading">
        <strong dir="auto">{read.state === "ok" && read.title ? read.title : tc.title}</strong>
        <Fetched iso={fetchedAt} now={now} />
      </div>
      {readInterrupted ? (
        <StateBlock compact tone="warn" role="status" data-channel-stale actions={canRefresh ? undefined : <RetryKey />}>
          {read.state === "ok" ? tc.readInterrupted : td.readFailed}
        </StateBlock>
      ) : refreshing ? <Note>{tc.refreshing}</Note> : null}
      {read.state === "ok" ? (
        <>
          <div className="brain-inline-stat"><span>{tc.videoCount}</span><strong>{missing(read.videoCount)}</strong></div>
          {read.analytics ? (
            <div className="brain-inset" data-analytics="">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="t-label">{tc.analytics}</span>
                {read.analytics.dataThrough ? (
                  <span className="text-xs text-[var(--color-muted)]">{fmt(tc.dataThrough, { date: date(read.analytics.dataThrough) })}</span>
                ) : null}
              </div>
              <div className="brain-channel-figures">
                <Figure label={tc.views} value={missing(read.analytics.views)} />
                <Figure label={tc.minutesWatched} value={missing(read.analytics.minutesWatched)} />
              </div>
              <div className="brain-growth">
                <div className="brain-inline-stat"><span>{c.net}</span><strong>{net === null ? missing(null) : `${net > 0 ? "+" : ""}${n(net)}`}</strong></div>
                <div>
                  <div className="brain-inline-stat"><span>{c.gained}</span><strong>{missing(gained)}</strong></div>
                  <BrainBar value={gained} max={maxChange} />
                </div>
                <div data-color="pink">
                  <div className="brain-inline-stat"><span>{c.lost}</span><strong>{missing(lost)}</strong></div>
                  <BrainBar value={lost} max={maxChange} />
                </div>
              </div>
            </div>
          ) : <Note>{c.noAnalytics}</Note>}
          {read.topUploads.length ? (
            <div className="flex flex-col gap-1">
              <div id="brain-channel-uploads-title" className="t-label">{tc.topRecentUploads}</div>
              <ol className="brain-ranking brain-channel-ranking" role="list" aria-labelledby="brain-channel-uploads-title">
                {read.topUploads.map((v) => (
                  <li key={v.videoId}>
                    <div className="brain-ranking-label">
                      <span dir="auto">{v.title ?? v.videoId}</span>
                      {v.privacy && v.privacy !== "public" ? (
                        <span className="shrink-0 rounded-full border border-[var(--color-border)] px-1.5 text-[11px] text-[var(--color-muted)]" data-privacy={v.privacy}>
                          {tc.privacy[v.privacy]}
                        </span>
                      ) : null}
                      <span className="ml-auto shrink-0 tabular-nums text-[var(--color-muted)]">
                        {v.views === null ? td.unknown : viewsText(t.brainDash.projects.views, v.views, locale)}
                      </span>
                    </div>
                    <BrainBar value={v.views} max={read.topUploads[0]?.views ?? 0} />
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          {read.themes.length ? (
            <div className="flex flex-col gap-1.5">
              <div className="t-label">{tc.themes}</div>
              <ul className="m-0 flex flex-wrap gap-1.5 p-0">
                {read.themes.map((th) => (
                  <li key={th.label} className="brain-chip">
                    {th.label === QUESTIONS_THEME ? tc.questions : th.label}
                    {th.count !== null ? (
                      <span className="ml-1 tabular-nums text-[var(--color-muted)]">
                        <span className="sr-only">, </span>
                        {n(th.count)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
              <p className="m-0 text-xs text-[var(--color-muted)]">{tc.themesSource}</p>
            </div>
          ) : null}
        </>
      ) : read.state === "not_connected" ? (
        <StateBlock compact actions={connect}>{tc.notConnected}</StateBlock>
      ) : read.state === "budget_exhausted" ? (
        <StateBlock compact tone="warn">{tc.budget}</StateBlock>
      ) : read.state === "refreshing" ? null : read.state === "no_data" ? (
        // Numbers read from another YouTube account are withheld (S10); the remedy line below says so instead of "none yet".
        read.remedy === "channel_mismatch" ? null : <Note>{tc.noData}</Note>
      ) : read.state === "failed" ? (
        <StateBlock compact tone="fail" role="alert" actions={<RetryKey />}>{td.readFailed}</StateBlock>
      ) : read.state === "pick_channel" ? (
        <Note>{tc.pickChannel}</Note>
      ) : read.state === "no_channel" ? (
        <StateBlock compact actions={connect}>{tc.noChannel}</StateBlock>
      ) : (
        <Note>{tc.waiting}</Note>
      )}
      {/* Only the codes whose fix the state's own sentence does not already say. */}
      {"remedy" in read && read.remedy ? (
        <StateBlock
          compact
          tone="warn"
          data-remedy={read.remedy}
          actions={read.remedy === "reconnect" ? connect : undefined}
        >
          {tc.remedy[read.remedy]}
        </StateBlock>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {researchHref && (
          <Link href={researchHref} className="btn-quiet min-h-11 gap-2 text-sm no-underline">
            <Sparkles aria-hidden className="size-4" /> {tc.openResearchPlan}
          </Link>
        )}
        {channelId && read.state !== "not_connected" && read.state !== "budget_exhausted" && (
          <RefreshKey
            key={channelId}
            channelId={channelId}
            canRefresh={canRefresh}
            refreshing={refreshing}
            revision={revision}
            readInterrupted={readInterrupted}
          />
        )}
      </div>
      <p className="m-0 text-xs text-[var(--color-muted)]">{tc.lag}</p>
    </Card>
  );
}

function CreditsCard({ facts, now }: { facts: BrainFacts; now: number }) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const tc = td.credits;
  const path = useChannelPath();
  const { n, date } = useFormat(locale);
  const f = forecast(facts, now);
  const share = usedShare(facts.plan);
  const pct = share === null ? null : Math.round(share * 100);
  const c = td.overview;
  const [period, setPeriod] = useState<14 | 30>(14);
  const toolSpend = period === 14 ? facts.spend14 : facts.spend30;
  const spent = SPEND_TOOLS.map((tool) => ({ tool, credits: toolSpend[tool] }))
    .filter(({ credits }) => credits !== 0)
    .sort((a, b) => Math.abs(b.credits) - Math.abs(a.credits));
  const max = Math.abs(spent[0]?.credits ?? 0);
  return (
    <Card title={c.creditsTitle} icon={Coins} right={<Fetched iso={facts.generatedAt} now={now} />}>
      {facts.spendable === "exempt" ? (
        <Note>{tc.exempt}</Note>
      ) : (
        <>
          <Figure
            label={tc.balance}
            value={facts.spendable === null ? <Missing>{td.unknown}</Missing> : n(facts.spendable)}
            sub={
              facts.renewsAt
                ? fmt(tc.renews, { date: date(facts.renewsAt) })
                : facts.endsAt
                  ? fmt(tc.ends, { date: date(facts.endsAt) })
                  : undefined
            }
          />
          {warnUsed(facts.plan) && pct !== null ? (
            <div className="flex flex-col items-start gap-2">
              <Note tone="warn">{fmt(tc.warn, { pct })}</Note>
              <Link href={path("/credits")} className="btn-quiet min-h-11 text-sm no-underline">
                {tc.buy}
              </Link>
            </div>
          ) : pct !== null ? (
            <p className="m-0 text-xs text-[var(--color-muted)]">{fmt(tc.used, { pct })}</p>
          ) : null}
          <div className="brain-inset" data-forecast={f.state}>
            <span className="self-start rounded-full bg-[var(--color-panel-2)] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--color-muted)]">
              {td.estimate}
            </span>
            {f.state === "estimate" ? (
              <>
                <p className="m-0 text-sm font-semibold">{fmt(tc.lastsUntil, { date: date(f.runsOutOn) })}</p>
                <p className="m-0 text-xs text-[var(--color-muted)]">{fmt(tc.perDay, { n: n(f.avgPerDay, 3) })}</p>
                {facts.renewsAt ? (
                  <p className="m-0 text-xs text-[var(--color-muted)]">{fmt(tc.beforeRenewal, { date: date(facts.renewsAt) })}</p>
                ) : null}
              </>
            ) : f.state === "past_renewal" ? (
              <>
                <p className="m-0 text-sm font-semibold">{fmt(tc.pastRenewal, { date: date(f.renewsAt) })}</p>
                <p className="m-0 text-xs text-[var(--color-muted)]">{fmt(tc.perDay, { n: n(f.avgPerDay, 3) })}</p>
              </>
            ) : (
              <p className="m-0 text-sm text-[var(--color-muted)]">{f.state === "no_spend" ? tc.noSpend : tc.noForecast}</p>
            )}
            <p className="m-0 text-xs text-[var(--color-muted)]">{tc.scheduledNote}</p>
          </div>
        </>
      )}
      {facts.spendable !== "exempt" && (
        <div className="brain-tools">
          <div className="brain-card-header">
            <span id="brain-tool-spend-title" className="brain-figure-label">{period === 14 ? c.byTool14 : c.byTool30}</span>
            <div className="brain-segment" role="group" aria-label={c.toolSpendPeriod}>
              <button type="button" aria-pressed={period === 14} onClick={() => setPeriod(14)}>{c.days14}</button>
              <button type="button" aria-pressed={period === 30} onClick={() => setPeriod(30)}>{c.days30}</button>
            </div>
          </div>
          {spent.length ? (
            <ul className="brain-ranking" role="list" aria-labelledby="brain-tool-spend-title">
              {spent.map(({ tool, credits }) => (
                <li key={tool} data-tool={tool} data-color={credits < 0 ? "green" : undefined}>
                  <div className="brain-ranking-label">
                    <span>{tc.tools[tool]}</span>
                    <div className="brain-tool-value">
                      <strong>{n(credits)}</strong>
                      {credits < 0 && <span>{c.netToolRefund}</span>}
                    </div>
                  </div>
                  <BrainBar value={Math.abs(credits)} max={max} />
                </li>
              ))}
            </ul>
          ) : <Note>{c.noToolSpend}</Note>}
        </div>
      )}
    </Card>
  );
}

export function BrainProjectCard({ read }: { read: BrainProjectRead }) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const router = useRouter();
  const c = t.brainDash.activeProject;
  const card = useRef<HTMLDivElement>(null);
  const retryFocused = useRef(false);

  useEffect(() => {
    if (read.state === "failed" || !retryFocused.current) return;
    retryFocused.current = false;
    if (document.activeElement !== document.body) return;
    const target = card.current?.querySelector("a") ?? card.current ?? document.getElementById("main");
    target?.focus();
  }, [read.state]);

  if (read.state === "hidden") return null;

  let body: React.ReactNode;
  if (read.state === "ok") {
    const { project } = read;
    const story = project.status === "draft" || project.status === "planning" || project.status === "planned";
    const href = story ? path(`/create/projects/${project.id}`) : path(`/studio?view=live&film=${project.id}`);
    const film = filmStudioStrings(locale);
    body = (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p dir="auto" className="m-0 font-medium [overflow-wrap:anywhere]">{project.title || c.untitled}</p>
          <p className="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-1 pt-1 text-xs text-[var(--color-muted)]">
            <span>{film.status[project.status]}</span>
            {project.updatedAt && <span>{film.list.changed} <LocalTime iso={project.updatedAt} locale={locale} /></span>}
          </p>
        </div>
        <Link className="brain-project-action btn-quiet min-h-11 text-sm no-underline" href={href}>
          <span>{story ? c.openStoryboard : c.openLive}</span><ArrowUpRight aria-hidden size={16} />
        </Link>
      </div>
    );
  } else if (read.state === "failed") {
    body = (
      <StateBlock tone="fail" role="alert" actions={
        <ReadRetryButton retryFocusId="brain-active-project" onRetry={() => {
          retryFocused.current = card.current?.contains(document.activeElement) ?? false;
          router.refresh();
        }} />
      }>
        {c.failed}
      </StateBlock>
    );
  } else if (read.state === "empty") {
    body = (
      <StateBlock compact actions={
        <Link className="brain-project-action btn-quiet min-h-11 text-sm no-underline" href={path("/studio?shelf=projects")}>{c.browse}</Link>
      }>
        {c.empty}
      </StateBlock>
    );
  } else {
    body = <p className="m-0 text-sm text-[var(--color-muted)]">{c.unavailable}</p>;
  }

  return (
    <div
      ref={card}
      id="brain-active-project"
      tabIndex={-1}
      className="min-w-0"
      data-testid="brain-active-project"
      data-state={read.state}
      onFocus={(event) => {
        const target = event.target;
        if (!target.matches(".brain-project-action:focus-visible")) return;
        requestAnimationFrame(() => {
          if (document.activeElement !== target) return;
          const { left, top, width, height } = target.getBoundingClientRect();
          const hit = document.elementFromPoint(left + width / 2, top + height / 2);
          if (!target.contains(hit)) target.scrollIntoView({ block: "center", behavior: "instant" });
        });
      }}
    >
      <Card title={c.title} icon={Film}>{body}</Card>
    </div>
  );
}

function ProjectsCard({ facts }: { facts: BrainFacts }) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const c = td.overview;
  const path = useChannelPath();
  const { n, date } = useFormat(locale);
  const stat = (value: number | null) => value === null ? td.unknown : n(value);
  const columns = [
    ["views", c.viewCount], ["likes", c.likes], ["comments", c.comments], ["snapshotDate", c.snapshot],
  ] as const;
  return (
    <Card title={c.recent} icon={Film}>
      {facts.recentVideos.length === 0 ? (
        <StateBlock compact actions={<Link href={path("/create")} className="btn-quiet min-h-11 text-sm no-underline">{td.projects.create}</Link>}>
          {td.projects.empty}
        </StateBlock>
      ) : (
        <div className="brain-table-wrap">
          <table className="brain-table" role="table" aria-label={c.recent}>
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">{c.title}</th>
                {columns.map(([key, label]) => <th key={key} scope="col" role="columnheader">{label}</th>)}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {facts.recentVideos.map((video) => {
                const videoPath = `/videos/${encodeURIComponent(video.videoId)}`;
                const href = video.channelId ? `/${encodeURIComponent(video.channelId)}${videoPath}` : path(videoPath);
                return (
                  <tr key={`${video.channelId ?? ""}:${video.videoId}`} role="row">
                    <th scope="row" role="rowheader"><Link href={href}><span dir="auto">{video.title ?? video.videoId}</span><ArrowUpRight aria-hidden size={13} /></Link></th>
                    {columns.map(([key, label]) => (
                      <td key={key} role="cell" className={key === "snapshotDate" ? "brain-table-snapshot" : undefined}>
                        <span className="brain-table-label" aria-hidden>{label}</span>
                        <span>{key === "snapshotDate"
                          ? (video.snapshotDate ? date(video.snapshotDate) : td.unknown)
                          : stat(video[key])}</span>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function MemoryCard({ facts }: { facts: BrainFacts }) {
  const { t, locale } = useI18n();
  const td = t.brainDash;
  const tm = td.memory;
  const path = useChannelPath();
  const { n } = useFormat(locale);
  const rows: { label: string; count: number | null }[] = [
    { label: tm.characters, count: facts.memory.characters },
    { label: tm.styleKits, count: facts.memory.styleKits },
    { label: tm.brand, count: facts.memory.brandDomains },
  ];
  const nothing = rows.every((r) => r.count === 0);
  // Characters and styles are edited on Brand look; brand websites have no page of their own here, so no link claims one.
  const look = (label: string) => (
    <Link href={path("/studio/look")} className="btn-quiet min-h-11 self-start text-sm no-underline">
      {label}
    </Link>
  );
  return (
    <Card title={tm.title} icon={Database}>
      <p className="m-0 text-xs text-[var(--color-muted)]">{tm.subtitle}</p>
      {nothing ? (
        <StateBlock compact actions={look(tm.save)}>{tm.empty}</StateBlock>
      ) : (
        <>
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-3">
            {rows.map((r) => (
              <li key={r.label} className="min-w-0">
                <Figure label={r.label} value={r.count === null ? <Missing>{td.unknown}</Missing> : n(r.count)} />
              </li>
            ))}
          </ul>
          {look(tm.manage)}
        </>
      )}
    </Card>
  );
}

/**
 * The Nightshift Brain dashboard. It only reads: the facts the server read
 * as the person (brain_org_facts, 0201) and the channel's research reading.
 * "Try again" re-reads the page; nothing here renders, charges or publishes.
 */
export function BrainDashboard({
  read,
  channel,
  renderedAt,
  canRefresh,
  activeProject,
  researchHref,
}: {
  activeProject: React.ReactNode;
  researchHref: string | null;
  read: BrainFactsRead;
  channel: ChannelRead;
  /** When the server read this, so the clock starts where the server's HTML did. */
  renderedAt: string;
  /** Editor or above in the open workspace: presentation only, the refresh route and S10's function check again. */
  canRefresh: boolean;
}) {
  const { t } = useI18n();
  const td = t.brainDash;
  const path = useChannelPath();
  const now = useNow(renderedAt);
  const [lastChannelRead, setLastChannelRead] = useState(channel);
  const channelStale = channel.state === "failed" && channel.channelId !== undefined &&
    (lastChannelRead.state === "ok" || lastChannelRead.state === "no_data" || lastChannelRead.state === "refreshing") &&
    lastChannelRead.channelId === channel.channelId;
  // Replace the snapshot for every conclusive read, including access loss and channel changes.
  if (!channelStale && lastChannelRead !== channel) setLastChannelRead(channel);
  const displayedChannel = channelStale ? lastChannelRead : channel;
  // The channel's numbers come from their own reader, so a failed or missing facts read never hides them.
  const factsState =
    read.state === "ok" ? null : (
      <section className="brain-card" aria-label={t.brainDash.credits.title} data-brain-state={read.state}>
        {read.state === "failed" ? (
          <StateBlock tone="fail" role="alert" actions={<RetryKey />}>{td.readFailed}</StateBlock>
        ) : read.state === "not_found" ? (
          <StateBlock
            tone="warn"
            actions={
              <Link href={path("/organization")} className="btn-quiet min-h-11 text-sm no-underline">
                {td.switchWorkspace}
              </Link>
            }
          >
            {td.notMember}
          </StateBlock>
        ) : (
          <StateBlock
            actions={
              <Link href={path("/home")} className="btn-quiet min-h-11 text-sm no-underline">
                {td.goHome}
              </Link>
            }
          >
            {td.notAvailable}
          </StateBlock>
        )}
      </section>
    );
  const facts = read.state === "ok" ? read.facts : null;
  return (
    <div className="brain-dashboard" data-brain-state={read.state}>
      <BrainOverview facts={facts} channel={displayedChannel} channelStale={channelStale} />
      <div className="brain-layout">
        <div className="brain-stack">
          {activeProject}
          {facts ? <><BrainActivity facts={facts} /><ProjectsCard facts={facts} /></> : factsState}
        </div>
        <div className="brain-stack">
          <ChannelCard read={displayedChannel} now={now} canRefresh={canRefresh} researchHref={researchHref} readInterrupted={channelStale} />
          {facts && <><CreditsCard facts={facts} now={now} /><MemoryCard facts={facts} /></>}
        </div>
      </div>
      <details className="brain-retention">
        <summary>{td.retention.title}</summary>
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-[var(--color-muted)]">
          <li>{td.retention.published}</li>
          <li>{td.retention.unpublished}</li>
          <li>{td.retention.memory}</li>
        </ul>
      </details>
    </div>
  );
}
