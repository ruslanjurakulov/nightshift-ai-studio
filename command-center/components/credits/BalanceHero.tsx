"use client";

import { ArrowDown } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { formatCredits } from "@/lib/credits";
import type { BalanceSplit, GenerationRates } from "@/lib/plans";
import { useDay } from "@/components/usage/useDay";
import { Equivalents } from "@/components/credits/Equivalents";
import { Meter } from "@/components/ui/Meter";
import { Timecode } from "@/components/ui/Timecode";
import "./balance-hero.css";

/**
 * The top of the Credits page: what can be spent now, what is held by jobs in
 * progress, and where the available credits come from (plan credits that
 * expire with the billing period, top-up packs with their own expiry, bonus
 * credits). Every figure comes from a read (lib/plans.ts balanceSplit); an
 * unread one says "unknown", and a source the account does not have is not
 * listed — never a made-up 0.
 */
export function BalanceHero({
  split,
  rates,
  offers,
  extraOff = false,
  spendableNow,
}: {
  split: BalanceSplit;
  rates: GenerationRates | null;
  /** Which purchase sections exist further down the page (the buttons jump to them). */
  offers: { plans: boolean; packs: boolean };
  /** The extra-credits switch is off (0094): pack credits are kept but not used for new runs. */
  extraOff?: boolean;
  /** The usage summary's spendable amount when top-up packs are switched off. */
  spendableNow?: number;
}) {
  const { t, locale } = useI18n();
  const day = useDay();
  const cp = t.credits;
  const p = t.creditsPage;
  const available = spendableNow ?? split.available;
  // An unread held amount would be drawn as none held (a fully lit ladder): no meter until it is known.
  const meterFits = available !== null && split.held !== null && (split.total === null
    || Math.round(available * 100) + Math.round(split.held * 100) <= Math.round(split.total * 100));
  const figure = (n: number | null) => <Timecode value={n} locale={locale} unknown={t.common.unknown} wrapGroups />;
  const spoken = (n: number | null) => (n === null ? t.common.unknown : formatCredits(n, locale));
  const expiry = (source: "plan" | "pack" | "other", at: string | null | undefined) => {
    if (at === undefined) return p.expiryUnavailable;
    if (at === null) return source === "plan" ? null : p.noExpiry;
    const date = day(at);
    return fmt(source === "plan" ? p.planExpires : source === "pack" ? p.packExpires : p.otherExpires, { date });
  };

  return (
    // The one lit desk of this page: the balance, with the way to add to it.
    <section className="panel ns-desk bal-desk" aria-labelledby="balance-title">
      <div className="bal-main">
        <h2 id="balance-title" className="t-panel" tabIndex={-1}>
          {p.balanceTitle}
        </h2>

        <div className="flex flex-col gap-2">
          <span className="text-sm text-[var(--color-muted)]">{cp.available}</span>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span
              className="t-figure bal-figure"
              style={{ color: available === null ? "var(--color-idle)" : "var(--color-fg)" }}
              data-balance-available
            >
              {figure(available)}
            </span>
            {available !== null && <span className="text-base text-[var(--color-muted)]">{p.unit}</span>}
          </div>
          {/* The balance as a VU ladder: lit = free to spend, hatched = held for
              running work. Drawn only from real figures; unread, there is no meter. */}
          {meterFits && (
            <Meter
              value={available}
              held={split.held}
              max={split.total}
              size="lg"
              segments={24}
              label={cp.available}
              valueText={`${spoken(available)} ${cp.available}${split.held ? `, ${spoken(split.held)} ${cp.reserved}` : ""}`}
              scale={split.total !== null ? { from: formatCredits(0, locale), to: formatCredits(split.total, locale) } : undefined}
              className="mt-1"
            />
          )}
          {available !== null && <Equivalents credits={available} rates={rates} />}
        </div>

        <dl className="bal-facts">
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-[var(--color-muted)]">{cp.reserved}</dt>
            <dd className="text-[22px] font-semibold" style={{ color: split.held === null ? "var(--color-idle)" : undefined }}>
              {figure(split.held)}
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-sm text-[var(--color-muted)]">{cp.balance}</dt>
            <dd className="text-[22px] font-semibold" style={{ color: split.total === null ? "var(--color-idle)" : undefined }}>
              {figure(split.total)}
            </dd>
          </div>
        </dl>
        {split.held !== null && <p className="-mt-2 text-sm leading-relaxed text-[var(--color-muted)]">{p.heldHint}</p>}

        {(offers.packs || offers.plans) && (
          <div className="balance-actions flex flex-wrap gap-2">
            {offers.packs && (
              <a href="#topups" className="btn-primary text-sm">
                <span className="min-w-0">{p.getMore}</span>
                <ArrowDown className="size-3.5 shrink-0" aria-hidden />
              </a>
            )}
            {offers.plans && (
              <a href="#plans" className={`${offers.packs ? "btn-quiet" : "btn-primary"} text-sm`}>
                <span className="min-w-0">{p.seePlans}</span>
                <ArrowDown className="size-3.5 shrink-0" aria-hidden />
              </a>
            )}
          </div>
        )}
      </div>

      {split.sources && split.sources.length > 0 && (
        <div className="bal-side flex flex-col gap-2">
          <h3 className="text-sm font-medium">{p.sourcesTitle}</h3>
          <ul className="flex flex-col" role="list">
            {split.sources.map((s) => {
              const when = expiry(s.source, s.expiresAt);
              return (
                <li
                  key={s.source}
                  className="balance-source border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-1"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[15px]">{p.source[s.source]}</span>
                    {when && <span className="text-sm text-[var(--color-muted)]">{when}</span>}
                    {extraOff && s.source === "pack" && (
                      <span className="text-sm text-[var(--color-warn)]" data-source-off>
                        {t.usage.credits.sourceOff}
                      </span>
                    )}
                  </div>
                  <span className="balance-source-value text-base font-semibold">{figure(s.credits)}</span>
                </li>
              );
            })}
          </ul>
          {!extraOff && <p className="text-sm text-[var(--color-muted)]">{p.spendOrder}</p>}
        </div>
      )}
    </section>
  );
}
