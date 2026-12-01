import { OwnerRevenueTrend } from "@/components/owner-console/OwnerRevenueTrend";
import { Activity, ChartNoAxesCombined, Coins, CreditCard, Users, Wallet } from "lucide-react";
import { OwnerPlanChangeRows } from "@/components/owner-console/OwnerPlanChangeRows";
import { OwnerReadout } from "@/components/owner-console/OwnerReadout";
import { Suspense } from "react";
import { getDictionary } from "@/lib/i18n/server";
import { AiKpiSkeleton } from "@/components/owner-console/AiKpiCards";
import { OwnerProviderBalance } from "@/components/owner-console/OwnerProviderBalance";
import { OwnerDetails, OwnerPage, OwnerTools } from "@/components/owner-console/OwnerPage";
import { AsOf, Count, FactValue, FactsUnavailable, Gap, Kpi, Kpis, Tag } from "@/components/owner-console/OwnerFacts";
import { ownerSection } from "@/lib/owner-console/nav";
import { block, healthView, peopleView } from "@/lib/owner-console/facts-view";
import { fill, int, pct, usd } from "@/lib/owner-analytics/format";
import { mfaVerifyUrl } from "@/lib/security/admin-mfa";
import { requireOwnerConsole } from "@/lib/server/owner-console";
import { loadOwnerFacts } from "./_facts";
import { OwnerAiKpis } from "./_kpis";

export const dynamic = "force-dynamic";

/**
 * Owner Console — Overview: the platform at a glance, from the owner's facts. It checks the platform owner itself first (the
 * layout's 404 is not a lock on a page). Read-only: every tile links on to the page that holds its detail.
 */
export default async function OwnerConsoleOverview() {
  await requireOwnerConsole();
  const { t, locale } = await getDictionary();
  const c = t.ownerConsole;
  const f = c.facts;
  const load = await loadOwnerFacts({ trend: "overview" });
  if (!load.ok) {
    return (
      <OwnerPage title={c.sections.overview.title} subtitle={c.sections.overview.subtitle}>
        <FactsUnavailable kind={load.kind} f={f} verifyHref={mfaVerifyUrl("/owner")} retryHref="/owner" />
      </OwnerPage>
    );
  }
  const { facts } = load;
  const people = block(facts.people);
  const health = block(facts.health);
  const p = people.ok ? peopleView(people.doc) : null;
  const h = health.ok ? healthView(health.doc) : null;
  const rev = facts.revenue.state === "unknown" ? null : facts.revenue.value;
  const plan = facts.providers.state === "unknown" ? null : facts.providers.value.plan;
  const money = (v: number) => usd(v, locale);
  const n = (v: number) => int(v, locale);
  const spend = load.providerSpend;
  const finance = load.finance;
  const d = t.ownerAnalytics;

  return (
    <OwnerPage title={c.sections.overview.title} subtitle={c.sections.overview.subtitle} actions={<AsOf iso={facts.as_of} f={f} />}>
      <div className="oc-stack">
        <Kpis label={c.sections.overview.title}>
          <Kpi label={f.kpi.net30d} icon={<Wallet size={16} />} trend={load.revenueTrend?.map(({ net }) => net)}>
            {rev ? <FactValue fact={rev.net_before_fees_30d} f={f} format={money} /> : <Count n={null} f={f} format={money} />}
          </Kpi>
          <Kpi label={d.providerSpend} icon={<Coins size={16} />} trend={spend?.trend ?? undefined}><Count n={finance?.spend ?? null} f={f} format={money} /></Kpi>
          <Kpi label={d.grossProfit} icon={<ChartNoAxesCombined size={16} />}><Count n={finance?.grossProfit ?? null} f={f} format={money} /></Kpi>
          <Kpi label={f.kpi.paying} icon={<CreditCard size={16} />}><Count n={p?.payingTotal ?? null} f={f} format={n} /></Kpi>
        </Kpis>
        <div className="oc-dashboard-grid oc-dashboard-grid-three">
          <OwnerProviderBalance providers={facts.providers} c={c} locale={locale} />
          <OwnerReadout title={c.modelAnalytics.topSpend} f={f} format={money}
            items={spend?.top.map(({ provider, usd }) => ({ label: provider, count: usd })) ?? []}
            empty={spend ? d.noData : d.readFailed} link={{ href: "/owner/providers", label: c.sections.providers.title }}
          />
          <OwnerReadout layout="tiles" title={c.dashboard.runway} f={f} format={n}
            items={plan ? [
              { label: f.providers.fine, count: plan.fine.length, tone: "ok" },
              { label: f.providers.due, count: plan.due.length, tone: "warn" },
              { label: f.providers.unknown, count: plan.unknown.length },
            ] : []} empty={f.tag.unknown}
            link={{ href: "/owner-analytics/runway", label: c.tools.runway }}
          />
        </div>
        <div className="oc-dashboard-grid oc-finance-grid">
          <OwnerReadout layout="tiles" title={c.sections.users.title} f={f} format={n}
            items={p ? [
              { label: f.users.total, count: p.signups.total },
              { label: f.kpi.paying, count: p.payingTotal, tone: "ok" },
              { label: f.kpi.signups7d, count: p.signups.d7 },
              { label: f.users.pastDue, count: p.pastDue, tone: "warn" },
            ] : []} empty={f.tag.unknown}
            link={{ href: "/owner/users", label: c.tools.customers }}
          >
            {p && p.recent.length > 0 && <OwnerPlanChangeRows rows={p.recent.slice(0, 3)} f={f} />}
          </OwnerReadout>
          <OwnerReadout layout="rows" title={c.dashboard.financeSnapshot} f={f} format={money}
            items={[
              { label: f.kpi.net30d, count: finance?.net ?? (rev?.net_before_fees_30d.state === "measured" ? rev.net_before_fees_30d.value : null) },
              { label: d.providerSpend, count: finance?.spend ?? null },
            ]}
            featured={{ label: d.grossProfit, count: finance?.grossProfit ?? null, tone: (finance?.grossProfit ?? 0) < 0 ? "fail" : "ok" }}
            link={{ href: "/owner/revenue", label: c.sections.revenue.title }}
          />
        </div>
        <OwnerDetails label={c.dashboard.details}>
          <Suspense fallback={<AiKpiSkeleton a={c.assistant} />}>
            <OwnerAiKpis c={c} locale={locale} verifyHref={mfaVerifyUrl("/owner")} />
          </Suspense>
          {load.revenueTrend && <OwnerRevenueTrend trend={load.revenueTrend} t={t} />}
          {(p || h) && <div className="oc-dashboard-grid">
            {p && <OwnerReadout layout="ring" title={c.dashboard.planMix} f={f} format={n}
              items={p.paying.map(({ plan, count }) => ({ label: plan, count }))}
              empty={p.payingTotal === null ? f.tag.unknown : f.users.noPlans}
              link={{ href: "/owner/subscriptions", label: c.sections.subscriptions.title }}
            />}
            {h && <OwnerReadout title={c.dashboard.serviceStatus} f={f} format={n}
              items={[
                { label: f.health.creative, count: h.creative.queued },
                { label: f.health.render, count: h.render.queued },
                { label: f.health.critical, count: h.alerts.critical, tone: "fail" },
              ]}
              link={{ href: "/owner/health", label: c.sections.health.title }}
            />}
          </div>}
          <Kpis label={c.sections.overview.title}>
            <Kpi label={f.kpi.signups7d} icon={<Users size={16} />}>{p ? <Count n={p.signups.d7} f={f} format={n} /> : <Gap why={people.ok ? "" : people.why} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.mrr}>{rev ? <FactValue fact={rev.mrr} f={f} format={money} /> : <Gap why={facts.revenue.state === "unknown" ? facts.revenue.why : ""} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.churn}>{rev ? <FactValue fact={rev.monthly_churn_30d} f={f} format={(v) => pct(v, locale)} /> : <Gap why={facts.revenue.state === "unknown" ? facts.revenue.why : ""} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.due} hint={plan && plan.unknown.length > 0 ? `${f.providers.unknown}: ${plan.unknown.length}` : undefined}>
              {plan ? (
                plan.due.length + plan.unknown.length + plan.fine.length === 0 ? (
                  <span className="oc-why">{f.providers.none}</span>
                ) : (
                  <span className="oc-fact">
                    <span className="oc-val">{fill(f.dueOf, { n: plan.due.length, total: plan.due.length + plan.unknown.length + plan.fine.length })}</span>{" "}
                    <Tag state="estimated" f={f} />
                  </span>
                )
              ) : (
                <Gap why={facts.providers.state === "unknown" ? facts.providers.why : ""} f={f} inline />
              )}
            </Kpi>
            <Kpi label={f.kpi.critical} icon={<Activity size={16} />}>{h ? <Count n={h.alerts.critical} f={f} format={n} /> : <Gap why={health.ok ? "" : health.why} f={f} inline />}</Kpi>
            <Kpi label={f.kpi.doctor}>
              {h ? <span className={h.doctor.verdict === "fail" ? "oc-flag-fail" : undefined}>{f.doctor[h.doctor.verdict]}</span> : <Gap why={health.ok ? "" : health.why} f={f} inline />}
            </Kpi>
          </Kpis>
        </OwnerDetails>
        <OwnerTools section={ownerSection("overview")} c={c} note={f.moreTools} />
      </div>
    </OwnerPage>
  );
}
