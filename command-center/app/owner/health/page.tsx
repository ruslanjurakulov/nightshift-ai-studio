import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { Activity, ArrowUpRight, BellRing, Database, ListOrdered, MonitorCog, RefreshCw, Server } from "lucide-react";
import Link from "next/link";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactsUnavailable, Gap, Kpi, Kpis, Table, Tag, when } from "@/components/owner-console/OwnerFacts";
import { getDictionary } from "@/lib/i18n/server";
import { fill, int } from "@/lib/owner-analytics/format";
import { block, channelNeedsLook, channelsNeedingLook, healthView } from "@/lib/owner-console/facts-view";
import { ownerSection } from "@/lib/owner-console/nav";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { PROVIDER_PROBE_SAMPLE_LIMIT } from "@/lib/server/owner-infrastructure";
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
  const tools = <OwnerTools section={ownerSection("health")} c={c} nav={t.nav} note={hz.ci} />;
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
  const flaggedChannels = channelsNeedingLook(h.channels);
  const affectedChannels = flaggedChannels.slice(0, 4);
  const moreFlagged = flaggedChannels.length - affectedChannels.length;
  const backlog = sum(h.creative.queued, h.render.queued);
  const running = sum(h.creative.running, h.render.running);
  const failed = sum(h.creative.failed24h, h.render.failed24h);
  const probeLatencies = load.providerProbeLatencies;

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
          <Kpi label={hz.queueBacklog} icon={<ListOrdered size={16} />}>{count(backlog)}</Kpi>
          <Kpi label={hz.storageUsed} icon={<Database size={16} />} hint={hz.telemetryUnavailable}><Tag state="unknown" f={f} /></Kpi>
          <Kpi label={hz.uptime} icon={<Activity size={16} />} hint={hz.telemetryUnavailable}><Tag state="unknown" f={f} /></Kpi>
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
          <OwnerReadout title={hz.queueStatus} f={f} format={n}
            items={queues.map(({ label, facts }) => ({ label, count: facts.queued }))}
            link={{ href: "#background-jobs", label: hz.backgroundJobs }}
          >
            <p className="oc-note">{hz.queueSnapshot}</p>
            <dl className="oc-infra-tile-strip">
              <div><dt>{hz.running}</dt><dd>{count(running)}</dd></div>
              <div data-tone={failed ? "fail" : undefined}><dt>{hz.failed24}</dt><dd>{count(failed)}</dd></div>
              <div data-tone={h.creative.stuck ? "warn" : undefined}><dt>{hz.stuck}</dt><dd>{count(h.creative.stuck)}</dd></div>
            </dl>
          </OwnerReadout>
          <OwnerReadout title={hz.providerLatency} f={f} format={(value) => fill(hz.latencyMs, { n: n(value) })}
            items={probeLatencies?.map(({ provider, milliseconds }) => ({ label: provider, count: milliseconds })) ?? []}
            empty={probeLatencies ? hz.noProbes : hz.probesUnavailable}
            link={{ href: "/owner/providers", label: c.sections.providers.title }}
          >
            {probeLatencies && probeLatencies.length > 0 && (
              <p className="oc-note">{fill(hz.probeScope, { limit: n(PROVIDER_PROBE_SAMPLE_LIMIT) })}</p>
            )}
          </OwnerReadout>
        </div>

        <div className="oc-dashboard-grid oc-infra-details">
          <section className="oc-card oc-health-workers" id="worker-heartbeats">
            <div className="oc-chart-head"><h2 className="oc-h2"><Server size={17} aria-hidden />{hz.serverStorage}</h2></div>
            <p className="oc-note">{hz.workerNote}</p>
            {h.workers.length > 0 ? (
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
            ) : <p className="oc-note">{workersKnown ? hz.noWorkers : f.tag.unknown}</p>}
            <dl className="oc-infra-tile-strip">
              {[hz.cpu, hz.memory, hz.disk].map((label) => (
                <div key={label}><dt>{label}</dt><dd><Tag state="unknown" f={f} /></dd></div>
              ))}
            </dl>
          </section>
          <section className="oc-card oc-health-card">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><BellRing size={17} aria-hidden />{hz.recentIncidents}</h2>
              <Link href={ownerToolHref("/alerts")} className="oc-tool">{c.tools.alerts}<ArrowUpRight size={14} aria-hidden /></Link>
            </div>
            <p className="oc-note">{hz.alertsNote}</p>
            <dl className="oc-infra-tile-strip">
              <div data-tone={h.alerts.criticalPlatform ? "fail" : undefined}><dt>{hz.criticalPlatform}</dt><dd>{count(h.alerts.criticalPlatform)}</dd></div>
              <div data-tone={h.alerts.critical ? "fail" : undefined}><dt>{hz.critical}</dt><dd>{count(h.alerts.critical)}</dd></div>
              <div data-tone={h.alerts.warn ? "warn" : undefined}><dt>{hz.warn}</dt><dd>{count(h.alerts.warn)}</dd></div>
            </dl>
            {affectedChannels.length > 0 ? (
              <ul className="oc-record-list oc-channel-status-list" aria-label={hz.channelWatch}>
                {affectedChannels.map((channel) => {
                  // null is a count the facts did not carry: it reads "unknown", never 0 (rule 5).
                  const failures = channel.failures24h;
                  const held = channel.held;
                  const credentials = channel.rejected || channel.tokenStored === false ||
                    (channel.credentialStatus !== null && channel.credentialStatus !== "connected");
                  return (
                    <li key={channel.id}>
                      <bdi>{channel.name ?? channel.id}</bdi>
                      <div>
                        {failures === null
                          ? <span className="oc-flag">{hz.colFail24} · {f.tag.unknown}</span>
                          : failures > 0 && <span className="oc-flag-fail">{hz.colFail24} · {n(failures)}</span>}
                        {held === null
                          ? <span className="oc-flag">{hz.colHeld} · {f.tag.unknown}</span>
                          : held > 0 && <span className="oc-flag">{hz.colHeld} · {n(held)}</span>}
                        {credentials && <span className="oc-flag">{hz.colYoutube}</span>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="oc-note">{h.channels.length ? hz.channelsClear : hz.noChannels}</p>}
            {moreFlagged > 0 && <p className="oc-note">{fill(hz.moreFlagged, { n: n(moreFlagged) })}</p>}
          </section>
        </div>

        <div className="oc-dashboard-grid oc-infra-bottom">
          <section className="oc-card oc-health-card" id="background-jobs">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><MonitorCog size={17} aria-hidden />{hz.backgroundJobs}</h2>
              <Link href={ownerToolHref("/jobs")} className="oc-tool">{c.tools.jobs}<ArrowUpRight size={14} aria-hidden /></Link>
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
          <section className="oc-card oc-infra-environment">
            <div className="oc-chart-head"><h2 className="oc-h2"><Activity size={17} aria-hidden />{hz.environments}</h2></div>
            <p className="oc-note">{hz.environmentsUnavailable}</p>
            <dl className="oc-infra-tile-strip">
              {[hz.production, hz.staging, hz.development].map((label) => (
                <div key={label}><dt>{label}</dt><dd><Tag state="unknown" f={f} /></dd></div>
              ))}
            </dl>
            <dl className="oc-health-alerts">
              <div data-tone={h.doctor.verdict === "fail" ? "fail" : undefined}>
                <dt>{hz.doctor}</dt>
                <dd>{f.doctor[h.doctor.verdict]}{h.doctor.at != null && <> · {when(h.doctor.at, f)}</>}</dd>
              </div>
            </dl>
          </section>
        </div>
        <p className="oc-note">{hz.queueNote}</p>

        {trend && (
          <OwnerDetails label={hz.jobTrend}>
            <OwnerTrendCard title={hz.jobTrend} description={hz.jobTrendNote} series={series} unit="count" t={t}
              detail={{ href: `/owner-analytics/usage?period=${trend.period.preset}`, label: hz.jobAnalytics }}
              toolbar={{ route: "/owner/health", period: trend.period, what: "usage.series" }}
              unavailable={trend.truncated ? hz.jobTrendLimited : d.readFailed}
            />
          </OwnerDetails>
        )}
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
