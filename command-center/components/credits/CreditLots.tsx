"use client";

import { useI18n } from "@/lib/i18n/context";
import { formatCredits } from "@/lib/credits";
import type { CreditLot } from "@/lib/plans";
import type { PlanRead } from "@/lib/server/plans";
import { ErrorState } from "@/components/ReadError";
import { EmptyState } from "@/components/ui";
import "./credit-records.css";

/** The workspace's credit lots in spend order, followed by spent and expired lots. */
export function CreditLots({ read }: { read: Exclude<PlanRead<CreditLot[]>, { state: "unsupported" }> }) {
  const { t, locale } = useI18n();
  const p = t.plans;
  const date = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" });

  return (
    <section className="panel credit-records flex flex-col gap-3 p-5 sm:p-6" aria-labelledby="lots-title">
      <h2 id="lots-title" className="t-section" tabIndex={-1}>
        {p.lotsTitle}
      </h2>
      {read.state === "failed" ? (
        <ErrorState compact message={p.lotsReadFailed} retryFocusId="lots-title" />
      ) : (
        <>
          <p className="text-sm text-[var(--color-muted)]">{p.lotsLead}</p>
          {read.value.length === 0 ? (
            <EmptyState>{p.lotsEmpty}</EmptyState>
          ) : (
            <ul className="credit-record-list" role="list">
              {read.value.map((lot) => {
                // The spend query excludes expired lots before the expiry job settles the balance.
                const available = lot.expired ? 0 : lot.remaining - lot.held;
                return (
                  <li key={lot.id} className="credit-record-row" data-lot-id={lot.id}>
                    <div className="credit-record-summary">
                      <h3 className="text-sm font-semibold" data-lot-source>{p.source[lot.source]}</h3>
                      <dl>
                        <dt>{p.colExpires}</dt>
                        <dd data-lot-expiry data-expired={lot.expired || undefined}>
                          {lot.expiresAt ? (
                            <>
                              {lot.expired && <span className="credit-lot-expired">{p.expired} · </span>}
                              <time dateTime={lot.expiresAt}>{date.format(new Date(lot.expiresAt))}</time>
                            </>
                          ) : p.never}
                        </dd>
                      </dl>
                    </div>
                    <dl className="credit-record-values">
                      <div>
                        <dt>{p.colRemaining}</dt>
                        <dd className="font-semibold" data-lot-available>{formatCredits(available, locale)}</dd>
                      </div>
                      <div>
                        <dt>{p.colAmount}</dt>
                        <dd>{formatCredits(lot.amount, locale)}</dd>
                      </div>
                      {lot.held > 0 && (
                        <div>
                          <dt>{p.colHeld}</dt>
                          <dd data-lot-held>{formatCredits(lot.held, locale)}</dd>
                        </div>
                      )}
                    </dl>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
