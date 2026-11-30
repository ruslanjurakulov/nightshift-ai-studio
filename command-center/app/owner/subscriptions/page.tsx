import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { Banknote, CircleAlert, CreditCard, UserMinus } from "lucide-react";
import { OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis } from "@/components/owner-console/OwnerFacts";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { getDictionary } from "@/lib/i18n/server";
import { int, usd } from "@/lib/owner-analytics/format";
import { block, peopleView } from "@/lib/owner-console/facts-view";
import { ownerSection } from "@/lib/owner-console/nav";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "../_facts";

export const dynamic = "force-dynamic";

export default async function OwnerSubscriptions() {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const { users, revenue } = f;
  const head = c.sections.subscriptions;
  const load = await loadOwnerFacts({ withRevenueTrend: true });
  if (!load.ok) {
    return (
      <OwnerPage {...head}>
        <FactsUnavailable kind={load.kind} f={f}
          verifyHref={mfaVerifyUrl("/owner/subscriptions")} retryHref="/owner/subscriptions"
        />
      </OwnerPage>
    );
  }

  const b = block(load.facts.people);
  const people = b.ok ? peopleView(b.doc) : null;
  const payments = load.facts.revenue;
  const n = (value: number) => int(value, locale);

  return (
    <OwnerPage {...head}>
      <div className="oc-stack">
        <AsOf iso={load.facts.as_of} f={f} />
        <Kpis>
          <Kpi label={users.paying} icon={<CreditCard size={16} />}><Count n={people?.payingTotal ?? null} f={f} format={n} /></Kpi>
          <Kpi label={users.pastDue} icon={<CircleAlert size={16} />}><Count n={people?.pastDue ?? null} f={f} format={n} /></Kpi>
          <Kpi label={users.canceled30} icon={<UserMinus size={16} />}><Count n={people?.canceledD30 ?? null} f={f} format={n} /></Kpi>
          <Kpi label={f.kpi.mrr} icon={<Banknote size={16} />}>
            {payments.state === "unknown"
              ? <Gap why={payments.why} f={f} inline />
              : <FactValue fact={payments.value.mrr} f={f} format={(value) => usd(value, locale)} />}
          </Kpi>
        </Kpis>
        {!b.ok && <Gap why={b.why} f={f} />}
        <div className="oc-dashboard-grid">
          {people && (
            <>
              <OwnerReadout layout="ring" title={c.dashboard.planMix} f={f} format={n}
                items={people.paying.map(({ plan, count }) => ({ label: plan, count }))}
                empty={people.payingTotal === null ? f.tag.unknown : users.noPlans}
                link={{ href: "/owner/users", label: c.sections.users.title }}
              />
              <OwnerReadout title={users.plans} f={f} format={n}
                items={[
                  { label: users.paying, count: people.payingTotal, tone: "ok" },
                  { label: users.pastDue, count: people.pastDue, tone: "warn" },
                  { label: users.cancelling, count: people.cancelling, tone: "warn" },
                ]}
              />
            </>
          )}
          {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} t={t} />}
          {payments.state !== "unknown" && (
            <OwnerReadout title={revenue.title} f={f} format={n}
              items={[
                { label: revenue.sales, count: payments.value.sales_30d, tone: "ok" },
                { label: revenue.refunds, count: payments.value.refunds_30d, tone: "warn" },
                { label: revenue.disputes, count: payments.value.disputes_30d, tone: "fail" },
              ]}
              link={{ href: "/owner/revenue", label: c.sections.revenue.title }}
            />
          )}
        </div>
        {payments.state !== "unknown" && payments.value.truncated && (
          <p className="oc-note" data-tone="warn" role="status">{revenue.truncated}</p>
        )}
        <OwnerTools section={ownerSection("subscriptions")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
