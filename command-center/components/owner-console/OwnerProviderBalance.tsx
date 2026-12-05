import { ownerToolHref } from "@/lib/owner-console/tool-routes";
import { ArrowUpRight, Wallet } from "lucide-react";
import Link from "next/link";
import { ScrollToHash } from "@/components/navigation/ScrollToHash";
import type { OwnerConsoleDictionary } from "@/lib/i18n/owner-console/en";
import { fill, num, usd } from "@/lib/owner-analytics/format";
import type { PlanLine } from "@/lib/owner-analytics/payment-plan";
import type { OwnerFacts } from "@/lib/owner-console/facts-types";
import type { ReactNode } from "react";
import { Gap, Tag, when } from "./OwnerFacts";

type ProviderCopy = OwnerConsoleDictionary["facts"]["providers"];

export function providerAmount(value: number | null, unit: string, locale: string, p: ProviderCopy) {
  if (value === null) return null;
  if (unit === "usd") return usd(value, locale);
  return fill(p.nativeUnit, { n: num(value, locale, 0), unit: Object.hasOwn(p.units, unit) ? p.units[unit as keyof typeof p.units] : unit });
}

export function providerReasonClass(line: PlanLine) {
  return line.reason === "empty" ? "oc-flag-fail" : line.reason === "runs_out" ? "oc-flag" : "oc-why";
}

export function OwnerProviderBalance({ providers, c, locale, selected, controls, title }: {
  providers: OwnerFacts["providers"];
  c: OwnerConsoleDictionary;
  locale: string;
  selected?: PlanLine;
  controls?: ReactNode;
  title?: string;
}) {
  const f = c.facts;
  const p = f.providers;
  const m = c.modelAnalytics;
  const plan = providers.state === "unknown" ? null : providers.value.plan;
  const current = selected ?? plan?.due[0] ?? plan?.unknown[0] ?? plan?.fine[0];
  const cell = (v: string | null) => v ?? <Tag state="unknown" f={f} />;
  const coverage = current?.left != null && current.amount != null && current.amount > 0
    ? Math.max(0, Math.min(1, current.left / current.amount))
    : null;

  return (
    <section id="provider-monitor" className="oc-card oc-provider-watch" tabIndex={-1}>
      <ScrollToHash focusId="provider-monitor" />
      <div className="oc-chart-head"><h2 className="oc-h2"><Wallet size={16} aria-hidden />{title ?? m.balanceWatch}</h2>{controls}</div>
      {providers.state === "unknown" ? <Gap why={providers.why} f={f} /> : current ? (
        <>
          <div className="oc-provider-watch-name">
            <span className="oc-vendor-mark" aria-hidden>{Array.from(current.name.trim())[0] ?? "·"}</span>
            <strong><bdi>{current.name}</bdi></strong>
            <span className={`oc-provider-state ${providerReasonClass(current)}`}>{p.reason[current.reason]}</span>
          </div>
          <dl className="oc-provider-balance">
            <div>
              <dt>{p.colLeft}</dt>
              <dd>{cell(providerAmount(current.left, current.unit, locale, p))} {current.left !== null && <Tag state={current.basis} f={f} />}</dd>
            </div>
            <div><dt>{p.colPace}</dt><dd>{cell(providerAmount(current.perDay, current.unit, locale, p))}</dd></div>
            <div><dt>{p.colRunsOut}</dt><dd>{current.runsOutOn === "never" ? p.never : cell(current.runsOutOn)}</dd></div>
            <div><dt>{m.balanceDate}</dt><dd>{when(current.asOf ?? null, f)}</dd></div>
          </dl>
          {coverage !== null && plan && (
            <progress className="oc-provider-coverage" data-reason={current.reason} value={coverage} max={1} aria-label={fill(p.plan, { days: plan.days })} />
          )}
          <div className="oc-actions">
            {current.topUpUrl && (
              <a className="oc-tool" href={current.topUpUrl} target="_blank" rel="noopener noreferrer">
                {p.topUp}<ArrowUpRight size={14} aria-hidden /><span className="sr-only"> {p.newTab}</span>
              </a>
            )}
            <Link href={ownerToolHref("/owner-analytics/runway")} className="oc-tool">{c.tools.runway}<ArrowUpRight size={14} aria-hidden /></Link>
          </div>
        </>
      ) : <p className="oc-note">{p.none}</p>}
    </section>
  );
}
