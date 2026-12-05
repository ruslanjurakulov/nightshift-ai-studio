import "server-only";
import type { Dictionary } from "@/lib/i18n";
import type { Table } from "@/lib/owner-analytics/export";
import type { PeriodSelection } from "@/lib/owner-analytics/period";
import {
  HISTORY_FROM,
  breakdownTable,
  cohortTable,
  customerGrowthTable,
  executiveTable,
  financeSeriesTable,
  funnelTable,
  jobsSeriesTable,
  jobsTable,
  overviewTable,
  planCohortTable,
  recurringRevenueTable,
  revenueEventsTable,
  revenueItemsTable,
  revenueKindsTable,
  revenueKpis,
  revenueSeriesTable,
  signupsTable,
} from "@/lib/owner-analytics/kpis";
import { applyScope, moneySeries, summarize } from "@/lib/owner-analytics/money";
import { executiveMetrics, financeSeries } from "@/lib/owner-console/finance";
import { providerSpendActivity } from "@/lib/owner-console/models";
import { readCostEntries, readCostEntriesCounted, readFxRates, readJobs, readMoney, readPeople, readSpend, type ReadFailure } from "./owner-analytics";
import { monthlyResults, summarizeSpend } from "@/lib/owner-analytics/costs";
import { costEntriesTable, monthlyTable, spendModelsTable, spendProvidersTable } from "@/lib/owner-analytics/cost-tables";
import { tashkentDayStartUtc } from "@/lib/owner-analytics/period";
import { monthlyTotals, periodTotals, quarterlyTotals, registerRows, registerTable, totalsSummaryTable, totalsTable } from "@/lib/owner-analytics/tax";
import { readActivityFor, readCohortActivity, readMoneyFor } from "./owner-analytics-data";
import { readRunway } from "./owner-runway";
import { providerRunways } from "@/lib/owner-analytics/runway";
import { runwayModelsTable, runwayProvidersTable } from "@/lib/owner-analytics/runway-tables";

/** Every table the hub can export, by the name its export button sends. Anything else is refused before anything is read. */
export const EXPORTABLE = [
  "overview.kpis",
  "overview.executive",
  "revenue.series",
  "revenue.mrr",
  "revenue.kinds",
  "revenue.items",
  "revenue.events",
  "finance.series",
  "users.signups",
  "users.growth",
  "users.funnel",
  "users.locale",
  "users.acquisition",
  "users.cohorts",
  "users.plan_cohorts",
  "usage.models",
  "usage.series",
  "costs.providers",
  "costs.models",
  "costs.monthly",
  "costs.entries",
  "tax.totals",
  "tax.register",
  "tax.monthly",
  "tax.quarterly",
  "report.full",
  "runway.providers",
  "runway.models",
] as const;
export type Exportable = (typeof EXPORTABLE)[number];
export const isExportable = (v: unknown): v is Exportable => typeof v === "string" && (EXPORTABLE as readonly string[]).includes(v);

/**
 * The table for an export, rebuilt from the database for this request — never from anything the browser sent but the name and
 * the period. The same builders the page renders with, so the file matches the screen.
 */
export async function buildExport(
  what: Exportable,
  sel: PeriodSelection,
  t: Dictionary,
  present: boolean,
): Promise<{ ok: true; table: Table } | { ok: false; reason: ReadFailure }> {
  const d = t.ownerAnalytics;
  const p = sel.current;
  const inc = sel.includeInternal;
  const done = (table: Table) => {
    if (inc) table.preamble = [...(table.preamble ?? []), d.includedInternal];
    return { ok: true as const, table };
  };
  if (what === "finance.series" || what === "overview.executive") {
    const period = { ...p, to: new Date(Math.min(Date.now(), Date.parse(p.to))).toISOString() };
    const [money, spend] = await Promise.all([readMoney(HISTORY_FROM, period.to), readSpend(period.from, period.to)]);
    if (!money.ok) return money;
    if (!spend.ok && spend.reason === "second_factor") return spend;
    if (money.truncated) return { ok: false, reason: "error" };
    const providerSpend = spend.ok && !spend.truncated ? providerSpendActivity(applyScope(spend.data, inc), period) : undefined;
    const rows = applyScope(money.data, inc);
    if (what === "overview.executive") return done(executiveTable(t, executiveMetrics(summarize(rows, period), providerSpend), period, present));
    return done(financeSeriesTable(t, financeSeries(moneySeries(rows, period), providerSpend?.trend ?? null), period, present));
  }
  if (what.startsWith("overview.") || what.startsWith("revenue.") || what === "users.plan_cohorts") {
    const money = await readMoneyFor(sel);
    if (!money.ok) return money;
    const rows = applyScope(money.data, inc);
    if (what === "users.plan_cohorts") return done(planCohortTable(d, rows, p, present));
    if (what === "revenue.series") return done(revenueSeriesTable(d, rows, p, present));
    if (what === "revenue.mrr") {
      if (money.truncated) return { ok: false, reason: "error" };
      const to = new Date(Math.min(Date.now(), Date.parse(p.to))).toISOString();
      return done(recurringRevenueTable(t, rows, { ...p, to }, present));
    }
    if (what === "revenue.events") return done(revenueEventsTable(d, rows, p, present));
    if (what === "revenue.kinds") return done(revenueKindsTable(d, summarize(rows, p), p, present));
    if (what === "revenue.items") return done(revenueItemsTable(d, summarize(rows, p), p, present));
    const activity = await readActivityFor(sel);
    const act = activity && activity.read.ok ? applyScope(activity.read.data, inc) : null;
    const k = revenueKpis(rows, act, p);
    const prev = sel.previous ? revenueKpis(rows, activity?.previous ? act : null, sel.previous) : null;
    return done(overviewTable(d, k, prev, p, present));
  }
  if (what.startsWith("runway.")) {
    // A runway is measured up to now, whatever period is picked (the page says the same).
    const nowMs = Date.now();
    const data = await readRunway(nowMs);
    if (!data) return { ok: false, reason: "error" };
    if (data.activitySecondFactor) return { ok: false, reason: "second_factor" };
    const rows = providerRunways(data);
    return done(what === "runway.providers" ? runwayProvidersTable(d, rows, nowMs, present) : runwayModelsTable(d, rows, nowMs, present));
  }
  if (what.startsWith("tax.")) {
    const money = await readMoneyFor(sel);
    if (!money.ok) return money;
    const fx = await readFxRates(p.startDay, p.endDay);
    // Without 0185 the register is still a register, in each payment's own currency: every UZS cell reads "no rate stored",
    // and the file says why. A rates read that FAILED is not that: the file would say "no rate stored" of rates that exist.
    // The totals use no rate, so a failed rates read does not stop that file.
    if (!fx.ok && fx.reason !== "missing" && what !== "tax.totals") return fx;
    const rates = fx.ok ? fx.data : [];
    const scoped = applyScope(money.data, inc);
    const rows = registerRows(scoped, rates, p);
    // The same totals the page shows, from the same function; a failed costs read makes expenses unknown, never 0.
    const [entries, spend] = await Promise.all([
      readCostEntriesCounted(`${p.startDay.slice(0, 7)}-01`, `${p.endDay.slice(0, 7)}-01`),
      readSpend(p.from, p.to),
    ]);
    // 0286: a read refused for the code refuses the file; it never becomes an "unknown" cell in a file that looks complete.
    for (const r of [fx, entries, spend]) if (!r.ok && r.reason === "second_factor") return r;
    const totals = periodTotals(
      scoped,
      {
        entries: entries.ok ? entries.data.rows : null,
        droppedEntries: entries.ok ? entries.data.dropped : 0,
        spend: spend.ok ? applyScope(spend.data, inc) : null,
      },
      p,
      { money: money.truncated, entries: entries.ok && entries.truncated, spend: spend.ok && spend.truncated },
    );
    const table =
      what === "tax.totals"
        ? totalsSummaryTable(d, totals, p, present)
        : what === "tax.register"
          ? registerTable(d, rows, p, present, totals)
          : totalsTable(d, what === "tax.monthly" ? monthlyTotals(rows) : quarterlyTotals(rows), what === "tax.monthly" ? d.monthlyTotals : d.quarterlyTotals, p, present, totals);
    // A cut read of money or rates is said in the file itself: a row whose rate was not read would otherwise say "no rate stored".
    if (money.truncated || (fx.ok && fx.truncated)) table.preamble = [...(table.preamble ?? []), d.truncated];
    if (!fx.ok && what !== "tax.totals") table.preamble = [...(table.preamble ?? []), d.fxNotEnabled];
    return done(table);
  }
  if (what === "report.full") {
    // The full report is several tables; this single-table builder answers with its first. buildReport() gives all of them.
    const all = await buildReport(sel, t, present);
    if (!all.ok) return all;
    return done(all.tables[0]);
  }
  if (what.startsWith("costs.")) {
    const fromMonth = `${p.startDay.slice(0, 7)}-01`;
    const toMonth = `${p.endDay.slice(0, 7)}-01`;
    if (what === "costs.entries") {
      const e = await readCostEntries(fromMonth, toMonth);
      if (!e.ok) return e;
      return done(costEntriesTable(d, e.data, p, present));
    }
    const spend = await readSpend(p.from, p.to);
    if (!spend.ok) return spend;
    const sp = summarizeSpend(applyScope(spend.data, inc), p);
    if (what === "costs.providers") return done(spendProvidersTable(d, sp, p, present));
    if (what === "costs.models") return done(spendModelsTable(d, sp, p, present));
    const [money, e] = await Promise.all([readMoneyFor(sel), readCostEntries(fromMonth, toMonth)]);
    if (!money.ok) return money;
    if (!e.ok) return e;
    return done(monthlyTable(d, monthlyResults(applyScope(money.data, inc), applyScope(spend.data, inc), e.data, p, tashkentDayStartUtc), p, present));
  }
  if (what === "usage.models" || what === "usage.series") {
    const jobs = await readJobs(p.from, p.to);
    if (!jobs.ok) return jobs;
    if (what === "usage.models") return done(jobsTable(d, applyScope(jobs.data, inc), p, present));
    if (jobs.truncated) return { ok: false, reason: "error" };
    return done(jobsSeriesTable(d, jobs.data, p, present, inc));
  }
  const peopleRead = await readPeople();
  if (!peopleRead.ok) return peopleRead;
  const people = applyScope(peopleRead.data, inc);
  if (what === "users.signups") return done(signupsTable(d, people, p, present));
  if (what === "users.growth") {
    if (peopleRead.truncated) return { ok: false, reason: "error" };
    return done(customerGrowthTable(t, people, p, present));
  }
  if (what === "users.funnel") return done(funnelTable(d, people, p, present));
  if (what === "users.locale") return done(breakdownTable(d, people, p, present, "locale"));
  if (what === "users.acquisition") return done(breakdownTable(d, people, p, present, "acquisition"));
  const cohort = await readCohortActivity(sel);
  if (!cohort.read.ok) return cohort.read;
  return done(cohortTable(d, people, applyScope(cohort.read.data, inc), cohort.fromMonth, p, present));
}

/**
 * The full report: the overview, revenue by source and item, the signup funnel and, when 0184 is applied, the month-by-month
 * result. Each table is the one the page renders. A part that cannot be read is left out and said so in the notes — the report
 * does not stop for it, and does not fill it with zeros.
 */
export async function buildReport(
  sel: PeriodSelection,
  t: Dictionary,
  present: boolean,
): Promise<{ ok: true; tables: Table[]; missing: string[] } | { ok: false; reason: ReadFailure }> {
  const parts: Exportable[] = ["overview.kpis", "revenue.kinds", "revenue.items", "users.funnel", "costs.monthly"];
  const tables: Table[] = [];
  const missing: string[] = [];
  for (const what of parts) {
    const r = await buildExport(what, sel, t, present);
    if (r.ok) tables.push(r.table);
    else if (what === "overview.kpis") return r; // without the headline figures there is no report
    // 0286: the session is refused, not one part missing: the owner is asked for the code, never handed a thinner report.
    else if (r.reason === "second_factor") return r;
    else missing.push(what);
  }
  return { ok: true, tables, missing };
}
