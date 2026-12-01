import { CalendarDays, CreditCard, TrendingDown, UsersRound, Wallet } from "lucide-react";
import { OwnerPlanChanges } from "@/components/owner-console/OwnerPlanChanges";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { block, peopleView } from "@/lib/owner-console/facts-view";
import { int, pct, usd } from "@/lib/owner-analytics/format";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

/** Owner Console — Users & plans, from the owner's facts. Owner check first; read-only. */
export default async function OwnerConsoleUsers({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const u = f.users;
  const head = { title: c.sections.users.title, subtitle: c.sections.users.subtitle };
  const range = await readTrendRange(searchParams);
  const load = await loadOwnerFacts({ trend: "signups", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/users")} retryHref="/owner/users" />
      </OwnerPage>
    );
  }
  const b = block(load.facts.people);
  const n = (v: number) => int(v, locale);
  const money = (v: number) => usd(v, locale);
  const percent = (v: number) => pct(v, locale);
  const revenue = load.facts.revenue.state === "unknown" ? null : load.facts.revenue.value;
  return (
    <OwnerPage {...head} actions={b.ok && <AsOf iso={b.asOf} f={f} />}>
      <div className="oc-stack">
        {!b.ok ? (
          <Gap why={b.why} f={f} />
        ) : (
          (() => {
            const p = peopleView(b.doc);
            const signupTrend = load.signupTrend?.map(({ y }) => y);
            return (
              <>
                <section className="oc-stack oc-signup-kpis">
                  <Kpis label={c.sections.users.title}>
                    <Kpi label={t.ownerAnalytics.signups} icon={<UsersRound size={16} />}><Count n={p.signups.total} f={f} format={n} /></Kpi>
                    <Kpi label={f.kpi.paying} icon={<CreditCard size={16} />}><Count n={p.payingTotal} f={f} format={n} /></Kpi>
                    <Kpi label={f.kpi.mrr} icon={<Wallet size={16} />}>
                      {revenue ? <FactValue fact={revenue.mrr} f={f} format={money} /> : <Count n={null} f={f} format={money} />}
                    </Kpi>
                    <Kpi label={f.kpi.churn} icon={<TrendingDown size={16} />}>
                      {revenue ? <FactValue fact={revenue.monthly_churn_30d} f={f} format={percent} /> : <Count n={null} f={f} format={percent} />}
                    </Kpi>
                    <Kpi label={range === "30d" ? u.d30 : u.d7} icon={<CalendarDays size={16} />} trend={signupTrend}>
                      <Count n={range === "30d" ? p.signups.d30 : p.signups.d7} f={f} format={n} />
                    </Kpi>
                  </Kpis>
                </section>
                <div className={load.signupTrend ? "oc-dashboard-grid oc-dashboard-grid-primary" : "oc-stack"}>
                  {load.signupTrend && load.period && (
                    <OwnerTrendCard title={t.ownerAnalytics.signupsOverTime} unit="count" t={t}
                      series={[{ key: "signups", label: t.ownerAnalytics.signups, points: load.signupTrend }]}
                      detail={{ href: `/owner-analytics/users?period=${range}`, label: c.tools.analyticsUsers }}
                      toolbar={{ route: "/owner/users", period: load.period, what: "users.signups" }}
                    />
                  )}
                  <div className="oc-stack">
                    <OwnerReadout layout="ring" title={u.paying} f={f} format={n}
                      items={p.paying.map(({ plan, count }) => ({ label: plan, count }))}
                      empty={p.payingTotal === null ? f.tag.unknown : u.noPlans}
                    />
                    <OwnerReadout layout="tiles" title={u.trialing} f={f} format={n}
                      items={p.trialing.map(({ plan, count }) => ({ label: plan, count }))}
                      empty={u.noPlans}
                    />
                  </div>
                </div>
                <div className="oc-dashboard-grid oc-ledger-grid">
                  <OwnerPlanChanges rows={p.recent} f={f} />
                  <OwnerReadout title={u.plans} layout="tiles" f={f} format={n}
                    items={[
                      { label: u.pastDue, count: p.pastDue, tone: "warn" },
                      { label: u.cancelling, count: p.cancelling, tone: "warn" },
                      { label: u.canceled30, count: p.canceledD30, tone: "fail" },
                    ]}
                    link={{ href: "/owner/subscriptions", label: c.sections.subscriptions.title }}
                  />
                </div>
                <OwnerDetails label={c.dashboard.details}>
                  <h2 className="oc-h2">{u.signups}</h2>
                  <Kpis label={u.signups}>
                    <Kpi label={u.d1}><Count n={p.signups.d1} f={f} format={n} /></Kpi>
                    <Kpi label={u.d7}><Count n={p.signups.d7} f={f} format={n} /></Kpi>
                    <Kpi label={u.d30}><Count n={p.signups.d30} f={f} format={n} /></Kpi>
                    <Kpi label={u.unconfirmed}><Count n={p.signups.unconfirmedD30} f={f} format={n} /></Kpi>
                  </Kpis>
                  <h2 className="oc-h2">{u.signedIn}</h2>
                  <Kpis label={u.signedIn}>
                    <Kpi label={u.d7} hint={u.signedInFloor}><Count n={p.signedIn.d7} f={f} format={n} /></Kpi>
                    <Kpi label={u.d30} hint={u.signedInFloor}><Count n={p.signedIn.d30} f={f} format={n} /></Kpi>
                  </Kpis>
                </OwnerDetails>
                {p.internalExcluded && <p className="oc-note">{u.internal}</p>}
              </>
            );
          })()
        )}
        <OwnerTools section={ownerSection("users")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
