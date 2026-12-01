import { Activity, ArrowUpRight, BellRing, CircleAlert, ListOrdered, MonitorCog, RefreshCw, Server } from "lucide-react";
import Link from "next/link";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactsUnavailable, Gap, Kpi, Kpis, Table, Tag, when } from "@/components/owner-console/OwnerFacts";
import { getDictionary } from "@/lib/i18n/server";
import { fill, int } from "@/lib/owner-analytics/format";
import { block, channelNeedsLook, healthView } from "@/lib/owner-console/facts-view";
import { ownerSection } from "@/lib/owner-console/nav";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

export default async function OwnerConsoleHealth({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const hz = f.health;
  const d = t.ownerAnalytics;
  const head = c.sections.health;
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "jobs", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/health")} retryHref="/owner/health" />
      </OwnerPage>
    );
  }
  const b = block(load.facts.health);
  const tools = <OwnerTools section={ownerSection("health")} c={c} note={hz.ci} />;
  if (!b.ok) {
    return <OwnerPage {...head}><div className="oc-stack"><Gap why={b.why} f={f} />{tools}</div></OwnerPage>;
  }

  const h = healthView(b.doc);
  const n = (v: number) => int(v, locale);
  const count = (value: number | null) => <Count n={value} f={f} format={n} />;
  const sum = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
  const workersKnown = Array.isArray(b.doc.workers) && b.doc.workers.length === h.workers.length;
  const fresh = workersKnown ? h.workers.filter((worker) => worker.stale === false).length : null;
  const stale = workersKnown ? h.workers.filter((worker) => worker.stale === true).length : null;
  const unclassified = fresh === null || stale === null ? null : h.workers.length - fresh - stale;
  const trend = load.jobsTrend;
  const series = trend?.series
    ? [
        { key: "ok", label: d.jobsSucceeded, points: trend.series.map(({ x, ok }) => ({ x, y: ok })) },
        { key: "failed", label: d.jobsFailed, points: trend.series.map(({ x, failed }) => ({ x, y: failed })) },
      ]
    : null;
  const queues = [{ label: hz.creative, facts: h.creative }, { label: hz.render, facts: h.render }];
  const affectedChannels = h.channels.filter(channelNeedsLook).slice(0, 4);

  return (
    <OwnerPage {...head} actions={<>
      <AsOf iso={b.asOf} f={f} />
      <a href={`/owner/health?period=${range}`} className="oc-tool oc-health-refresh">
        <RefreshCw size={15} aria-hidden />{hz.refresh}
      </a>
    </>}>
      <div className="oc-stack">
        <Kpis>
          <Kpi label={hz.freshWorkers} icon={<Server size={16} />} hint={stale !== null && stale > 0 ? fill(hz.staleWorkers, { n: n(stale) }) : undefined}>
            {count(fresh)}
          </Kpi>
          <Kpi label={hz.queuedJobs} icon={<ListOrdered size={16} />}>{count(sum(h.creative.queued, h.render.queued))}</Kpi>
          <Kpi label={hz.failedJobs} tone="fail" icon={<CircleAlert size={16} />}>{count(sum(h.creative.failed24h, h.render.failed24h))}</Kpi>
          <Kpi label={hz.doctor} icon={<Activity size={16} />} hint={h.doctor.at === null ? undefined : when(h.doctor.at, f)}>
            <span className={h.doctor.verdict === "fail" ? "oc-flag-fail" : undefined}>{f.doctor[h.doctor.verdict]}</span>
          </Kpi>
        </Kpis>

        <div className="oc-dashboard-grid oc-dashboard-grid-three oc-infra-summary">
          <OwnerReadout layout="ring" title={hz.workerHealth} f={f} format={n}
            items={h.workers.length > 0 ? [
              { label: hz.fresh, count: fresh, tone: "ok" },
              { label: hz.stale, count: stale, tone: "warn" },
              { label: f.tag.unknown, count: unclassified },
            ] : []}
            empty={workersKnown ? hz.noWorkers : f.tag.unknown}
            link={h.workers.length > 0 ? { href: "#worker-heartbeats", label: hz.workerDetails } : undefined}
          />
          {trend && (
            <OwnerTrendCard title={hz.jobTrend} description={hz.jobTrendNote} series={series} unit="count" t={t} height={104}
              detail={{ href: `/owner-analytics/usage?period=${trend.period.preset}`, label: hz.jobAnalytics }}
              toolbar={{ route: "/owner/health", period: trend.period, what: "usage.series" }}
              unavailable={trend.truncated ? hz.jobTrendLimited : d.readFailed}
            />
          )}
          <section className="oc-card oc-health-card">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><BellRing size={17} aria-hidden />{hz.alerts}</h2>
              <Link href="/alerts" className="oc-tool">{c.tools.alerts}<ArrowUpRight size={14} aria-hidden /></Link>
            </div>
            <dl className="oc-health-alerts">
              <div data-tone={h.alerts.criticalPlatform !== null && h.alerts.criticalPlatform > 0 ? "fail" : undefined}><dt>{hz.criticalPlatform}</dt><dd>{count(h.alerts.criticalPlatform)}</dd></div>
              <div data-tone={h.alerts.critical !== null && h.alerts.critical > 0 ? "fail" : undefined}><dt>{hz.critical}</dt><dd>{count(h.alerts.critical)}</dd></div>
              <div data-tone={h.alerts.warn !== null && h.alerts.warn > 0 ? "warn" : undefined}><dt>{hz.warn}</dt><dd>{count(h.alerts.warn)}</dd></div>
            </dl>
            <p className="oc-note">{hz.alertsNote}</p>
          </section>
        </div>

        <div className="oc-dashboard-grid oc-infra-details">
          {h.workers.length > 0 && (
            <section className="oc-card oc-health-workers" id="worker-heartbeats">
              <h2 className="oc-h2">{hz.workerDetails}</h2>
              <p className="oc-note">{hz.workerNote}</p>
              <Table caption={hz.workerDetails} head={[hz.workers, d.kind, hz.workerState, hz.lastHeartbeat]}>
                {h.workers.map((w) => (
                  <tr key={w.id}>
                    <th scope="row"><bdi>{w.id}</bdi></th>
                    <td><bdi>{w.kind ?? d.unknown}</bdi></td>
                    <td>
                      {w.stale === null ? <Tag state="unknown" f={f} /> : (
                        <span className="oc-health-status" data-tone={w.stale ? "warn" : "ok"}>{w.stale ? hz.stale : hz.fresh}</span>
                      )}
                      {w.state && <bdi className="oc-why"> {w.state}</bdi>}
                    </td>
                    <td className="oc-nowrap">{when(w.updatedAt, f)}</td>
                  </tr>
                ))}
              </Table>
            </section>
          )}
          <section className="oc-card oc-health-card">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><CircleAlert size={15} aria-hidden />{hz.channelWatch}</h2>
              <Link href="/alerts" className="oc-tool">{c.tools.alerts}<ArrowUpRight size={14} aria-hidden /></Link>
            </div>
            {affectedChannels.length > 0 ? (
              <ul className="oc-record-list oc-channel-status-list">
                {affectedChannels.map((channel) => {
                  const failures = channel.failures24h ?? 0;
                  const held = channel.held ?? 0;
                  const credentials = channel.rejected || channel.tokenStored === false ||
                    (channel.credentialStatus !== null && channel.credentialStatus !== "connected");
                  return (
                    <li key={channel.id}>
                      <bdi>{channel.name ?? channel.id}</bdi>
                      <div>
                        {failures > 0 && <span className="oc-flag-fail">{hz.colFail24} · {n(failures)}</span>}
                        {held > 0 && <span className="oc-flag">{hz.colHeld} · {n(held)}</span>}
                        {credentials && <span className="oc-flag">{hz.colYoutube}</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="oc-note">{h.channels.length ? hz.channelsClear : hz.noChannels}</p>}
          </section>
        </div>

        <div className="oc-dashboard-grid oc-infra-bottom">
          <section className="oc-card oc-health-card">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><MonitorCog size={17} aria-hidden />{hz.queues}</h2>
              <Link href="/jobs" className="oc-tool">{c.tools.jobs}<ArrowUpRight size={14} aria-hidden /></Link>
            </div>
            <Table caption={hz.queues} head={[hz.queueType, hz.queued, hz.running, hz.failed24, hz.oldest]}>
              {queues.map(({ label, facts }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{count(facts.queued)}</td>
                  <td>{count(facts.running)}</td>
                  <td>{count(facts.failed24h)}</td>
                  <td className="oc-nowrap">{facts.queued === 0 ? f.none : when(facts.oldestQueuedAt, f)}</td>
                </tr>
              ))}
            </Table>
            <dl className="oc-health-queue-notes">
              <div><dt>{hz.stuck}</dt><dd>{count(h.creative.stuck)}</dd></div>
              <div><dt>{hz.quota24}</dt><dd>{count(h.creative.quotaFailed24h)}</dd></div>
            </dl>
          </section>
          <OwnerReadout title={c.dashboard.serviceStatus} layout="tiles" f={f} format={n}
            items={[
              { label: hz.running, count: sum(h.creative.running, h.render.running), tone: "ok" },
              { label: hz.queued, count: sum(h.creative.queued, h.render.queued) },
              { label: hz.failed24, count: sum(h.creative.failed24h, h.render.failed24h), tone: "fail" },
            ]}
            link={{ href: "/jobs", label: c.tools.jobs }}
          />
        </div>
        <p className="oc-note">{hz.queueNote}</p>

        <OwnerDetails label={hz.channels}>
          <section className="oc-card">
            <h2 className="oc-h2">{hz.channels}</h2>
            {h.channels.length === 0 ? (
              <p className="oc-note">{hz.noChannels}</p>
            ) : (
              <Table caption={hz.channels} head={[hz.colChannel, hz.colLastRun, hz.colFail24, hz.colFail7, hz.colHeld, hz.colYoutube]}>
                {h.channels.map((ch) => (
                  <tr key={ch.id}>
                    <td>
                      <div className="font-medium"><bdi>{ch.name ?? ch.id}</bdi></div>
                      <div className="oc-why">
                        <bdi>{ch.id}</bdi>
                        {channelNeedsLook(ch) && <span className="oc-flag"> · {hz.needsLook}</span>}
                      </div>
                    </td>
                    <td className="oc-nowrap">{when(ch.lastRunAt, f)}</td>
                    <td>{count(ch.failures24h)}</td>
                    <td>{count(ch.failures7d)}</td>
                    <td>{count(ch.held)}</td>
                    <td>
                      {ch.tokenStored === false ? (
                        <span className="oc-flag">{hz.ytNoToken}</span>
                      ) : ch.rejected ? (
                        // A refusal after the last check outranks a still-connected credential row.
                        <span className="oc-flag-fail">{hz.ytRejected}</span>
                      ) : ch.credentialStatus === "connected" ? (
                        hz.yt.connected
                      ) : ch.credentialStatus && Object.hasOwn(hz.yt, ch.credentialStatus) ? (
                        <span className="oc-flag">{hz.yt[ch.credentialStatus as keyof typeof hz.yt]}</span>
                      ) : (
                        <Tag state="unknown" f={f} />
                      )}
                      {ch.credentialCheckedAt !== undefined && ch.credentialCheckedAt !== null && (
                        <div className="oc-why">
                          {hz.checked.split("{time}")[0]}
                          {when(ch.credentialCheckedAt, f)}
                          {hz.checked.split("{time}")[1]}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            {h.lookbackDays !== null && <p className="oc-note">{fill(hz.lookback, { days: h.lookbackDays })}</p>}
          </section>
        </OwnerDetails>
        {tools}
      </div>
    </OwnerPage>
  );
}
