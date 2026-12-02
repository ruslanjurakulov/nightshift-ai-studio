import { ArrowUpRight, CircleAlert, CreditCard, Receipt, Repeat2, UsersRound, Wallet } from "lucide-react";
import Link from "next/link";
import { OwnerPlanChanges } from "@/components/owner-console/OwnerPlanChanges";
import { OwnerTrendCard } from "@/components/owner-console/OwnerTrendCard";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, Tag, when } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { block, peopleView } from "@/lib/owner-console/facts-view";
import { currencyCode, fill, int, pct, usd } from "@/lib/owner-analytics/format";
import { majorUnits } from "@/lib/owner-analytics/tax";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { ownerTrendHref, readTrendRange, type TrendSearch } from "@/lib/owner-console/trend";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

/** Owner Console — Users & plans, from the owner's facts. Owner check first; read-only. */
export default async function OwnerConsoleUsers({ searchParams }: { searchParams?: TrendSearch }) {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const u = f.users;
  const a = c.customerAnalytics;
  const d = t.ownerAnalytics;
  const head = c.sections.users;
  const range = await readTrendRange(searchParams);
  const subscriptionsHref = ownerTrendHref("/owner/subscriptions", range);
  const load = await loadOwnerFacts({ trend: "signups", range });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner/users")} retryHref="/owner/users" />
      </OwnerPage>
    );
  }
  const b = block(load.facts.people);
  const tools = <OwnerTools section={ownerSection("users")} c={c} nav={t.nav} />;
  if (!b.ok) {
    return <OwnerPage {...head}><div className="oc-stack"><Gap why={b.why} f={f} />{tools}</div></OwnerPage>;
  }

  const p = peopleView(b.doc);
  const n = (v: number) => int(v, locale);
  const money = (v: number) => usd(v, locale);
  const percent = (v: number) => pct(v, locale);
  const revenue = load.facts.revenue.state === "unknown" ? null : load.facts.revenue.value;
  const growth = load.customerGrowth;
  const purchases = load.customerPurchases;
  const subs = purchases?.subscriptions;
  const series = growth ? [
    { key: "accounts", label: a.confirmedAccounts, points: growth.map(({ x, accounts }) => ({ x, y: accounts })) },
    { key: "paid", label: a.firstPayments, points: growth.map(({ x, firstPaid }) => ({ x, y: firstPaid })) },
    { key: "new", label: a.newInPeriod, points: growth.map(({ x, newAccounts }) => ({ x, y: newAccounts })) },
  ] : null;
  const amountLabel = (minor: number | null, currency: string | null) => {
    const value = majorUnits(minor, currency);
    if (value === null || currency === null) return null;
    return currency === "USD" ? money(value) : currencyCode(value, currency, locale);
  };

  return (
    <OwnerPage {...head} actions={<AsOf iso={b.asOf} f={f} />}>
      <div className="oc-stack">
        <Kpis label={head.title}>
          <Kpi label={a.confirmedAccounts} icon={<UsersRound size={16} />} trend={growth?.map(({ accounts }) => accounts)}>
            <Count n={p.signups.total} f={f} format={n} />
          </Kpi>
          <Kpi label={f.kpi.paying} icon={<CreditCard size={16} />}><Count n={p.payingTotal} f={f} format={n} /></Kpi>
          <Kpi label={f.kpi.mrr} icon={<Wallet size={16} />}>
            {revenue ? <FactValue fact={revenue.mrr} f={f} format={money} /> : <Tag state="unknown" f={f} />}
          </Kpi>
          <Kpi label={a.repeats} icon={<Repeat2 size={16} />}
            hint={purchases ? fill(a.repeatScope, { n: n(purchases.repeat), total: n(purchases.buyers) }) : undefined}>
            <Count n={purchases?.repeatRate ?? null} f={f} format={percent} />
          </Kpi>
        </Kpis>

        <div className="oc-dashboard-grid oc-customer-main">
          <OwnerTrendCard title={a.growth} description={a.growthScope} unit="count" t={t} series={series}
            detail={{ href: "/owner-analytics/users?period=" + range, label: c.tools.analyticsUsers }}
            toolbar={load.period ? { route: "/owner/users", period: load.period, what: "users.growth" } : undefined}
          />
          <OwnerReadout title={a.topPlans} f={f} format={n}
            items={p.paying.slice(0, 5).map(({ plan, count }) => ({ label: plan, count }))}
            empty={p.payingTotal === null ? f.tag.unknown : u.noPlans}
            link={{ href: subscriptionsHref, label: c.sections.subscriptions.title }}
          >
            <p className="oc-note">{u.paying}</p>
          </OwnerReadout>
          <div className="oc-stack oc-detail-rail">
            <section className="oc-card oc-customer-churn">
              <div className="oc-chart-head"><h2 className="oc-h2"><CircleAlert size={16} aria-hidden />{a.churnAlerts}</h2></div>
              <dl className="oc-customer-churn-metrics">
                <div><dt>{u.cancelling}</dt><dd><Count n={p.cancelling} f={f} format={n} /></dd></div>
                <div><dt>{f.kpi.churn}</dt><dd>{revenue ? <FactValue fact={revenue.monthly_churn_30d} f={f} format={percent} /> : <Tag state="unknown" f={f} />}</dd></div>
              </dl>
            </section>
            <section className="oc-card oc-customer-payments">
              <div className="oc-chart-head">
                <h2 className="oc-h2"><Receipt size={16} aria-hidden />{a.recentPayments}</h2>
                <Link href={subscriptionsHref} className="oc-tool oc-customer-payments-link" aria-label={c.sections.subscriptions.title} title={c.sections.subscriptions.title}>
                  <ArrowUpRight size={15} aria-hidden />
                </Link>
              </div>
              {subs?.length ? (
                <ul className="oc-record-list">
                  {subs.map((row, index) => (
                    <li key={row.at + "-" + index}>
                      <div><bdi>{row.item ?? d.kindPlan}</bdi><span className="oc-why">{row.charge === "renewal" ? d.renewal : row.charge === "initial" ? d.initial : d.kindPlan}</span></div>
                      <div><bdi>{amountLabel(row.amountMinor, row.currency) ?? <Tag state="unknown" f={f} />}</bdi><span className="oc-why">{when(row.at, f)}</span></div>
                    </li>
                  ))}
                </ul>
              ) : <p className="oc-note">{subs ? a.noPayments : a.paymentsUnavailable}</p>}
            </section>
          </div>
        </div>

        <OwnerPlanChanges rows={p.recent} f={f} pagination={c.paymentActivity} locale={locale} />

        <OwnerDetails label={c.dashboard.details}>
          <div className="oc-dashboard-grid">
            <OwnerReadout title={u.plans} layout="tiles" f={f} format={n}
              items={[
                { label: u.pastDue, count: p.pastDue, tone: "warn" },
                { label: u.cancelling, count: p.cancelling, tone: "warn" },
                { label: u.canceled30, count: p.canceledD30, tone: "fail" },
              ]}
              link={{ href: subscriptionsHref, label: c.sections.subscriptions.title }}
            />
            <OwnerReadout title={u.trialing} layout="rows" f={f} format={n}
              items={p.trialing.map(({ plan, count }) => ({ label: plan, count }))}
              empty={u.noPlans}
            />
          </div>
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
        {tools}
      </div>
    </OwnerPage>
  );
}
