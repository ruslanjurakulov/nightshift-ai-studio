import type { PaymentPlan } from "@/lib/owner-analytics/payment-plan";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { fill, int } from "@/lib/owner-analytics/format";
import { Tag } from "./OwnerFacts";
import { providerAmount } from "./OwnerProviderBalance";
import { OwnerReadout } from "./OwnerReadout";

export function OwnerRunwaySummary({ plan, c, locale }: {
  plan: PaymentPlan | null;
  c: OwnerConsoleDictionary;
  locale: string;
}) {
  const f = c.facts;
  const p = f.providers;
  const next = plan?.due[0] ?? plan?.unknown[0] ?? plan?.fine[0];
  const amount = next ? providerAmount(next.amount, next.unit, locale, p) : null;
  return (
    <OwnerReadout title={c.dashboard.runway} layout="tiles" f={f} format={(n) => int(n, locale)}
      items={plan ? [
        { label: p.fine, count: plan.fine.length, tone: "ok" },
        { label: p.unknown, count: plan.unknown.length },
        { label: p.due, count: plan.due.length, tone: "warn" },
      ] : []}
      empty={f.tag.unknown} link={{ href: "/owner-analytics/runway", label: c.tools.runway }}
    >
      {plan && (
        <>
          {next && (
            <dl className="oc-provider-forecast">
              <div><dt>{p.colProvider}</dt><dd><bdi>{next.name}</bdi></dd></div>
              <div><dt>{p.colPayBy}</dt><dd>{next.payBy ?? <Tag state="unknown" f={f} />}</dd></div>
              <div><dt>{p.colAmount}</dt><dd>{amount ?? <Tag state="unknown" f={f} />}</dd></div>
            </dl>
          )}
          <p className="oc-note">{fill(p.planNote, { days: plan.days })}</p>
        </>
      )}
    </OwnerReadout>
  );
}
