import { CardHead, HubFrame, HubState, Kpi, hubContext } from "@/components/owner-analytics/HubFrame";
import { DataTable } from "@/components/owner-analytics/DataTable";
import { Bars } from "@/components/owner-analytics/DrillChart";
import { RunwayVolume } from "@/components/owner-analytics/RunwayVolume";
import { ReportReadWarning } from "@/components/owner-analytics/ReportReadWarning";
import { readRunway } from "@/lib/server/owner-runway";
import { providerRunways } from "@/lib/owner-analytics/runway";
import {
  RUNWAY_MODEL_FORMATS,
  RUNWAY_PROVIDER_FORMATS,
  type RunwayColumnFormat,
  runwayModelsTable,
  runwayProvidersTable,
} from "@/lib/owner-analytics/runway-tables";
import { fill, int, num, tashkentDateTime, usd } from "@/lib/owner-analytics/format";
import { HubLink } from "@/components/models-hub/HubLink";
import "../owner-analytics.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Owner analytics — provider runway. Per paid provider and per model: what was spent (24 h, 7 days, since the first top-up),
 * what is left and how that is known, and when it runs out at the 7-day pace. Built on the Billing page's own ledger
 * (lib/billing.ts) so the two pages agree. The period picker does not change it: a runway is always measured up to now.
 * Owner-only; read-only.
 */
export default async function OwnerAnalyticsRunway({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { access, ctx } = await hubContext(await searchParams);
  if (access !== "owner") return <HubState state={access} ctx={ctx} />;
  const { d, locale } = ctx;
  const nowMs = ctx.now.getTime();
  const data = await readRunway(nowMs);
  if (!data) return <HubState state="not_configured" ctx={ctx} />;
  // 0286: 0184's job counts refused for the code. The balances still read, but a runway without them is not the measurement.
  if (data.activitySecondFactor) return <HubState state="second_factor" ctx={ctx} />;
  const rows = providerRunways(data);
  const money$ = (n: number) => usd(n, locale);
  const days = (n: number) => num(n, locale, 1);
  const n$ = (n: number) => int(n, locale);
  const kinds: Record<Exclude<RunwayColumnFormat, undefined>, (n: number) => string> = {
    usd: money$,
    count: n$,
    units: (n) => num(n, locale, 2),
    days,
  };
  // Each table's formats live beside its columns (runway-tables.ts), so a column added there cannot shift these.
  const formatsOf = (list: readonly RunwayColumnFormat[]) => list.map((k) => (k ? kinds[k] : undefined));
  const empty = rows.filter((r) => r.status === "empty").map((r) => r.name);
  const low = rows.filter((r) => r.status === "low").map((r) => r.name);
  const anyRead = !(data.topupsUnread && data.balancesUnread && data.studioUnread && data.probesUnread && data.pipelineUnread);
  if (!anyRead) return <HubState state="error" ctx={ctx} />;

  return (
    <HubFrame ctx={ctx} section="runway">
      <p className="oa-note">{fill(d.runwayAsOf, { when: tashkentDateTime(new Date(nowMs).toISOString()) })} · {d.runwayFromNow}</p>
      {rows.length > 0 && (
        <>
          <div className="oa-grid-kpi">
            <Kpi label={d.runwayProviders} value={rows.length} format={n$} ctx={ctx} />
            <Kpi label={d.runwayLow} value={low.length} format={n$} ctx={ctx} />
            <Kpi label={d.runwayEmpty} value={empty.length} format={n$} ctx={ctx} />
          </div>
          <div className="oa-cols">
            <section className="oa-card">
              <h2>{d.runwayLeft}</h2>
              <Bars unit="usd" data={rows.map((r) => ({ key: r.id, label: r.name, value: r.left }))} />
            </section>
            <section className="oa-card">
              <h2>{d.runwayBurn7d}</h2>
              <Bars unit="usd" data={rows.map((r) => ({ key: r.id, label: r.name, value: r.perDay7d }))} />
            </section>
          </div>
        </>
      )}
      <p className="oa-note">{d.runwayMethod}</p>
      {empty.length > 0 && (
        <p className="oa-note" data-tone="warn" role="status">
          {fill(d.runwayEmptyNote, { names: empty.join(", ") })}
        </p>
      )}
      {low.length > 0 && (
        <p className="oa-note" data-tone="warn" role="status">
          {fill(d.runwayLowNote, { names: low.join(", ") })}
        </p>
      )}
      {(data.topupsUnread || data.balancesUnread || data.studioUnread || data.probesUnread || data.pipelineUnread || data.settings === null) && (
        <ReportReadWarning message={d.runwayPartialRead} retryFocusId="oa-runway-providers-title" />
      )}
      {data.activity.missing && (
        <p className="oa-note" data-tone="warn" role="status">
          {d.runwayNotEnabled}
        </p>
      )}
      {(data.activityUnread || data.registry === null) && !data.activity.missing && (
        <p className="oa-note" data-tone="warn" role="status">
          {d.runwayEmptyUncheckedNote}
        </p>
      )}
      {data.lastSyncMs !== null && <p className="oa-note">{fill(d.runwayPipelineAsOf, { when: tashkentDateTime(new Date(data.lastSyncMs).toISOString()) })}</p>}
      {data.horizonCapped && <p className="oa-note" data-tone="warn">{d.runwayHorizon}</p>}

      <section className="oa-card">
        <CardHead title={d.runwayProviders} what="runway.providers" ctx={ctx} headingId="oa-runway-providers-title" />
        <DataTable
          table={runwayProvidersTable(d, rows, nowMs, ctx.present)}
          id="oa-runway-providers" label={d.runwayProviders}
          unknownText={d.unknown}
          emptyText={d.runwayNoProviders}
          format={formatsOf(RUNWAY_PROVIDER_FORMATS)}
        />
      </section>

      {rows.length > 0 && (
        <section className="oa-card">
          <h2>{d.runwayAtVolume}</h2>
          <RunwayVolume rows={rows.map((r) => ({ id: r.id, name: r.name, left: r.left, perDay7d: r.perDay7d, empty: r.status === "empty" }))} />
        </section>
      )}

      <section className="oa-card">
        <CardHead title={d.runwayModels} what="runway.models" ctx={ctx} note={d.runwayModelsNote} />
        <DataTable
          table={runwayModelsTable(d, rows, nowMs, ctx.present)}
          id="oa-runway-models" label={d.runwayModels}
          unknownText={d.unknown}
          emptyText={d.runwayNoModels}
          format={formatsOf(RUNWAY_MODEL_FORMATS)}
        />
        {/* Owner-only page (access === "owner" above): every model's price, balance and failures together. */}
        <HubLink label={ctx.t.modelsHub.links.hub} />
      </section>
    </HubFrame>
  );
}
