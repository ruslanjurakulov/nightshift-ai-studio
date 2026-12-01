import { ArrowUpRight, Coins, Cpu, Gauge, Plug } from "lucide-react";
import { ExportButtons } from "@/components/owner-analytics/Controls";
import { OwnerModelTable } from "@/components/owner-console/OwnerModelTable";
import { OwnerRunwaySummary } from "@/components/owner-console/OwnerRunwaySummary";
import { OwnerPeriodLinks } from "@/components/owner-console/OwnerPeriodLinks";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { OwnerProviderBalance, providerAmount, providerReasonClass } from "@/components/owner-console/OwnerProviderBalance";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactsUnavailable, Kpi, Kpis, Table, Tag } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";
import { fill, int, pct, usd } from "@/lib/owner-analytics/format";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { selectionQuery } from "@/lib/owner-analytics/period";
import { EXPORT_REAUTH_MINUTES } from "@/lib/server/owner-analytics";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "../_facts";
import "@/app/(app)/[channel]/owner-analytics/owner-analytics.css";

export const dynamic = "force-dynamic";

/**
 * Owner Console — Providers & payments: the payment plan from the owner's facts (the provider runway, built on the Billing
 * ledger). It never pays: each line links to the provider's own page, and the owner tops up there. Owner check first.
 */
export default async function OwnerConsoleProviders({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const pv = f.providers;
  const m = c.modelAnalytics;
  const d = t.ownerAnalytics;
  const head = { title: c.sections.providers.title, subtitle: c.sections.providers.subtitle };
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "models", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/providers")} retryHref="/owner/providers" />
      </OwnerPage>
    );
  }
  const prov = load.facts.providers;
  const plan = prov.state === "unknown" ? null : prov.value.plan;
  const total = plan === null ? null : plan.due.length + plan.fine.length + plan.unknown.length;
  const view = load.modelAnalytics;
  const models = view?.models;
  const spend = view?.spend;
  const count = (value: number) => int(value, locale);
  const currency = (value: number) => usd(value, locale);
  const query = view ? selectionQuery({ current: { ...view.period, preset: "custom" }, compare: false }) : undefined;

  const amountIn = (v: number | null, unit: string) => providerAmount(v, unit, locale, pv);
  const cell = (v: string | null) => v ?? <Tag state="unknown" f={f} />;
  const topUp = (line: PlanLine) => line.topUpUrl && (
    <a className="oc-tool oc-nowrap" href={line.topUpUrl} target="_blank" rel="noopener noreferrer">
      {pv.topUp} <ArrowUpRight size={14} aria-hidden />
      <span className="sr-only"> {pv.newTab}</span>
    </a>
  );
  const runOut = (line: PlanLine) => line.runsOutOn === "never" ? pv.never : cell(line.runsOutOn);

  const rows = (lines: PlanLine[]) =>
    lines.map((l) => (
      <tr key={l.provider}>
        <td>
          <div className="font-medium">{l.name}</div>
          <div className={providerReasonClass(l)}>{pv.reason[l.reason]}</div>
          {l.autoRecharge && <div className="oc-why">{pv.autoRecharge}</div>}
        </td>
        <td>
          {cell(amountIn(l.left, l.unit))} {l.left !== null && <Tag state={l.basis} f={f} />}
        </td>
        <td>{cell(amountIn(l.perDay, l.unit))}</td>
        <td className="oc-nowrap">{runOut(l)}</td>
        <td className="oc-nowrap">{l.payBy ?? f.none}</td>
        <td>
          {cell(amountIn(l.amount, l.unit))}
          {l.amount !== null && (
            <div className="oc-why">{l.minimumTopUp === null ? pv.noMinimum : fill(pv.minimum, { amount: amountIn(l.minimumTopUp, l.unit) ?? "" })}</div>
          )}
        </td>
        <td>{topUp(l) ?? f.none}</td>
      </tr>
    ));
  const cols = [pv.colProvider, pv.colLeft, pv.colPace, pv.colRunsOut, pv.colPayBy, pv.colAmount, pv.topUp];

  return (
    <OwnerPage {...head} actions={<>
      <AsOf iso={load.facts.as_of} f={f} />
      {view && <OwnerPeriodLinks route="/owner/providers" period={view.period} d={d} />}
    </>}>
      <div className="oc-stack">
        <Kpis>
          <Kpi label={m.tracked} icon={<Plug size={16} />}><Count n={total} f={f} format={count} /></Kpi>
          <Kpi label={m.models} icon={<Cpu size={16} />}><Count n={models?.models ?? null} f={f} format={count} /></Kpi>
          <Kpi label={m.spend} icon={<Coins size={16} />} trend={spend?.trend ?? undefined} hint={spend?.incomplete ? m.spendPartial : undefined}>
            {cell(spend?.usd == null ? null : currency(spend.usd))}
          </Kpi>
          <Kpi label={d.successRate} icon={<Gauge size={16} />} hint={models ? fill(m.finished, { n: count(models.finished) }) : undefined}>
            {cell(models?.success == null ? null : pct(models.success, locale))}
          </Kpi>
        </Kpis>
        {view && <p className="oc-note">{m.scope}</p>}
        <div className="oc-dashboard-grid oc-dashboard-grid-three oc-api-main">
          <OwnerProviderBalance providers={prov} c={c} locale={locale} />
          <OwnerReadout title={m.topSpend} f={f} format={currency}
            items={spend?.top.map((row) => ({ label: row.provider, count: row.usd })) ?? []}
            empty={spend ? d.noData : view?.truncated.spend ? m.incomplete : d.readFailed}
            link={{ href: `/owner-analytics/costs?period=${range}`, label: c.tools.costs }}
          />
          <OwnerReadout layout="ring" title={m.modelMix} f={f} format={count}
            items={models ? [
              ...models.mix.map(([label, value]) => ({ label, count: value })),
              ...(models.other > 0 ? [{ label: m.other, count: models.other }] : []),
            ] : []}
            empty={models ? d.noData : view?.truncated.jobs ? m.incomplete : d.readFailed}
            link={{ href: `/owner-analytics/usage?period=${range}`, label: c.tools.analyticsUsage }}
          />
        </div>

        {plan && total !== 0 && (
          <div className="oc-dashboard-grid oc-api-lower">
            <OwnerRunwaySummary plan={plan} c={c} locale={locale} />
            <section className="oc-card oc-provider-summary">
              <div className="oc-chart-head">
                <h2 className="oc-h2"><Plug size={15} aria-hidden />{m.providerOverview}</h2>
              </div>
              <Table caption={m.providerOverview} head={[pv.colProvider, pv.colLeft, pv.colPace, pv.colRunsOut]}>
                {[...plan.due, ...plan.unknown, ...plan.fine].slice(0, 5).map((line) => (
                  <tr key={line.provider}>
                    <th scope="row"><bdi>{line.name}</bdi><span className={`oc-provider-status ${providerReasonClass(line)}`}>{pv.reason[line.reason]}</span></th>
                    <td>{cell(amountIn(line.left, line.unit))}</td>
                    <td>{cell(amountIn(line.perDay, line.unit))}</td>
                    <td>{runOut(line)}</td>
                  </tr>
                ))}
              </Table>
            </section>
          </div>
        )}

        {view && (
          <section className="oc-card oc-revenue-chart oc-model-usage">
            <div className="oc-chart-head">
              <h2 className="oc-h2"><Cpu size={17} aria-hidden />{d.jobsByModel}</h2>
              {models && query !== undefined && (
                <ExportButtons key={query} query={query} what="usage.models" formats={["csv"]} title={d.jobsByModel} reauthMinutes={EXPORT_REAUTH_MINUTES} />
              )}
            </div>
            {models && models.unrouted > 0 && <p className="oc-note">{fill(m.unrouted, { n: count(models.unrouted) })}</p>}
            {models ? <OwnerModelTable key={query} rows={models.rows} /> : <p className="oc-note" role="status">{view.truncated.jobs ? m.incomplete : d.readFailed}</p>}
          </section>
        )}

        {plan && total !== 0 && (
          <OwnerDetails label={fill(pv.plan, { days: plan.days })}>
            <section className="oc-card">
              <h2 className="oc-h2">{pv.due}</h2>
              {plan.due.length === 0 ? (
                <p className="oc-note">{plan.unknown.length ? m.dueUnknown : fill(pv.noDue, { days: plan.days })}</p>
              ) : <Table caption={pv.due} head={cols}>{rows(plan.due)}</Table>}
            </section>
            {([[pv.unknown, plan.unknown], [pv.fine, plan.fine]] as const).map(([label, lines]) => lines.length > 0 && (
              <section className="oc-card" key={label}>
                <h2 className="oc-h2">{label}</h2>
                <Table caption={label} head={cols}>{rows(lines)}</Table>
              </section>
            ))}
          </OwnerDetails>
        )}
        <OwnerTools section={ownerSection("providers")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
